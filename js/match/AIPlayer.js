import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE, MAX_TIP, RAIL_Z } from '../physics/tuning.js';
import { Table } from '../physics/Table.js';
import { strike } from '../physics/Cloth.js';
import { BREAK_ZONES, zoneAt } from '../ui/StrengthBar.js';
import { buildStickMeshes, TIP_GAP, MAX_PULL } from '../ui/CueStick.js';
import { playableStroke } from '../physics/CueReach.js';
import { PositionSearch } from '../assist/PositionSearch.js';
import { PACE_ERR_GAIN, LEAVE_JUDGE, makeChance, leaveValue, shotValue } from '../assist/ShotOdds.js';
import { gauss } from './gauss.js';

const PULLBACK_TIME = 1.0;    // seconds for the eased backswing
const PAUSE_TIME = 0.35;      // beat at the top of the backswing before striking

// What potting the game ball is worth to a brain, against any leave.
const WIN_VALUE = 3;

// Difficulty is how faithfully the AI executes the shot ShotAdvisor finds.
//   aimErrDeg     σ of the aim error on the cue ball's line. Small values go a
//                 long way: the object ball's error is ~d/2R times larger
//                 (~16× over a 0.9 m gap).
//   powerErr      σ of the multiplicative power error.
//   think         seconds spent sighting the shot.
//   pickRandom    plays any pot it sees, not the best one.
//   minPotScore   below this it defends instead of potting.
//   sprayChance   with no pot on, odds of blasting a ball instead of a safety.
//   safetyPool    how many of the top safeties it can't tell apart.
//   safetyErrMult extra aim error on safeties.
//   bihSamples    cue-ball spots tried with ball in hand.
//   position      'none' centre ball; 'safe' only avoids following into a
//                 pocket; 'analytic' scores the leave on the next ball; 'sim'
//                 refines that with the shadow-physics search.
//   tipErr        σ of where the tip lands, in spin-pad units.
//   brain         chooses by make chance (ShotOdds): which pot, shoot or
//                 play safe, safeties by what they leave, leaves by the
//                 chances they offer (brainPlan). `shots` likeliest pots
//                 played out for position; below `shootP` it plays a safety
//                 that leaves the opponent less than `safeGood`, weighing
//                 `safeties` of them; `belief` scales the error it thinks it
//                 has (below 1 is overconfident).
//   breakTiming   σ of where it stops the timed-break needle (the red window
//                 is ±0.023 wide: easy finds it 6% of the time, pro ~94%).
// Each level is pitched at a player: easy a beginner, medium three months to
// a year in, hard two to five years, pro the aim assist with a top player's
// choices. Pot rates are in-match 8-ball on the billiards table (180 games
// per pairing, Oct 2026); "beats" is the stronger level's share of games.
const PROFILES = {
    // Pots ~23%: random ball choice, never plays safe. Medium beats it ~87%.
    easy:   { aimErrDeg: 0.70, powerErr: 0.18, think: 1.5, pickRandom: true,
              minPotScore: 0, sprayChance: 1.0, safetyPool: 3, safetyErrMult: 1,
              bihSamples: 6, position: 'none', tipErr: 0.15, breakTiming: 0.30 },
    // Pots ~46%: reliable up close, weak past a metre, centre ball. Hard beats
    // it ~83%.
    medium: { aimErrDeg: 0.35, powerErr: 0.08, think: 1.1, pickRandom: false,
              minPotScore: 0, sprayChance: 0.5, safetyPool: 3, safetyErrMult: 2,
              bihSamples: 50, position: 'safe', tipErr: 0.10, breakTiming: 0.10 },
    // Pots ~69% (vs medium): an overconfident brain, plays position on the
    // next ball, safe below 50%. Pro beats it ~4 games in 5.
    hard:   { aimErrDeg: 0.16, powerErr: 0.05, think: 1.0, pickRandom: false,
              minPotScore: 0.02, sprayChance: 0.25, safetyPool: 2, safetyErrMult: 1.4,
              bihSamples: 100, position: 'analytic', tipErr: 0.05, breakTiming: 0.045,
              brain: { shots: 3, shootP: 0.5, safeGood: 0.35, safeties: 4, belief: 0.7 } },
    // Pots ~92%: the full brain, shadow-searched position, safe below 70%.
    pro:    { aimErrDeg: 0.03, powerErr: 0.03, think: 0.8, pickRandom: false,
              minPotScore: 0, sprayChance: 0, safetyPool: 1, safetyErrMult: 1,
              bihSamples: 160, position: 'sim', tipErr: 0.02, breakTiming: 0.012,
              brain: { shots: 6, shootP: 0.7, safeGood: 0.45, safeties: 10, belief: 1 } },
};

/**
 * The AI opponent. The shot comes from ShotAdvisor (shared with the coach);
 * this class applies the difficulty (worse picks, aim, power and tip error)
 * and plays the shot with its own visible cue stick.
 */
class AIPlayer {
    constructor(game){
        this.game = game;
        this.profile = PROFILES.medium;
        this.state = 'idle';  // idle | think | meter | pullback | pause | hold | strike
        this.onShot = null;   // set by MatchManager, fires as the tip lands
        this.plan = null;
        // Pro's shadow search, and the plan before execution error so the
        // search's answer gets fresh error.
        this.search = null;
        this.basePlan = null;
        this.pull = 0;
        // The lag ball during the lag; null means the cue ball.
        this.ball = null;

        this.group = new THREE.Group();  // at the ball centre, yawed to the aim
        this.pitch = new THREE.Group();  // elevation to clear rails/balls behind
        this.stick = new THREE.Group();  // backswing offset
        this.group.add(this.pitch);
        this.pitch.add(this.stick);
        buildStickMeshes(this.stick);
        this.group.visible = false;
        game.scene.add(this.group);
    }

    get advisor(){
        return this.game.gameState.advisor;
    }

    setDifficulty(level){
        this.profile = PROFILES[level] || PROFILES.medium;
    }

    get busy(){
        return this.state !== 'idle';
    }

    /** Down on the cue ball (the lag never touches the spin pad). */
    get addressing(){
        return this.state !== 'idle' && !this.ball;
    }

    /** Plan a shot from the match context and start the stroke sequence. */
    beginTurn(ctx){
        this.plan = this.planShot(ctx);
        this.pull = 0;
        this.timer = this.profile.think;
        this.state = this.plan ? 'think' : 'idle';
        // Show the chosen tip on the spin pad, and the meter for a timed break.
        if (this.plan){
            this.game.gameState.spinControl.setSpin(this.plan.spinX || 0, this.plan.spinY || 0);
            if (this.plan.breakZone) this.game.gameState.aiBreakMeter.show(this.plan.breakAt);
        }
    }

    cancel(){
        this.state = 'idle';
        this.ball = null;
        this.search = null;
        this.group.visible = false;
        // Clear the meter and the spin-pad restriction (gameState may not
        // exist yet during construction).
        if (this.game.gameState){
            this.game.gameState.aiBreakMeter.hide();
            this.releasePad();
        }
    }

    /** Lag: address the lag ball and wait. The backswing then mirrors the
        player's (`setLagPull`) so both cues come through together. */
    addressLag(ball, dir, impulse){
        this.ball = ball;
        this.plan = { dir, impulse, spinY: 0 };
        this.lagPull = Math.max(0.06, Math.min(MAX_PULL, (impulse / MAX_IMPULSE) * MAX_PULL));
        this.pull = 0;
        this.state = 'hold';
    }

    /** Draw the lag stick back in step with the player's own backswing. */
    setLagPull(fraction){
        if (this.state !== 'hold') return;
        this.pull = this.lagPull * Math.max(0, Math.min(1, fraction));
    }

    /** The player has struck: the lag stroke comes through from wherever the
        backswing is. */
    releaseLag(){
        if (this.state !== 'hold') return;
        this.strikeVel = 1.2 + 2.5 * (this.plan.impulse / MAX_IMPULSE);
        this.state = 'strike';
    }

    /** The ball this stroke will strike. */
    get target(){
        return this.ball || this.game.cueball;
    }

    /** The shot this level would play from here, before execution error. */
    choosePlan(ctx){
        if (this.profile.brain) return this.brainPlan(ctx);
        const { targets, opponents = [], tableOpen = false, nextFor = null, rules = null } = ctx;
        const shots = this.advisor.potCandidates(targets);

        let plan = null;
        if (shots.length){
            const shot = this.profile.pickRandom
                ? shots[(Math.random() * shots.length) | 0]
                : shots[0];
            // A disciplined level defends rather than take a desperate pot.
            if (shot.score >= this.profile.minPotScore){
                // 'sim' starts from the analytic answer; planShot hands it to the search.
                const style = this.profile.position === 'sim' ? 'analytic' : this.profile.position;
                const pos = this.advisor.choosePosition(shot, targets, style,
                                                        nextFor ? nextFor(shot.ball) : null);
                plan = {
                    dir: { x: shot.aimDir.x, z: shot.aimDir.z },
                    impulse: pos.power * MAX_IMPULSE,
                    errMult: 1,
                    spinX: pos.x,
                    spinY: pos.y,
                    shot,
                };
            }
        }
        if (!plan) plan = this.planNoPot(targets, opponents, tableOpen, rules);
        return plan;
    }

    /** A plan with execution error applied. Pro's pots also start the shadow
        search; the analytic plan stands in until it answers. */
    planShot(ctx){
        this.search = null;
        const base = this.choosePlan(ctx);
        if (!base) return null;
        this.basePlan = { ...base, dir: { ...base.dir } };
        if (this.profile.position === 'sim' && base.shot && ctx.rules){
            this.search = new PositionSearch(this.game, base.shot,
                ctx.nextFor ? ctx.nextFor(base.shot.ball) : [], ctx.rules, PositionSearch.QUICK,
                0, this.profile.brain ? LEAVE_JUDGE : null);
        }
        return this.applyError({ ...base, dir: { ...base.dir } });
    }

    /** The search has answered: rebuild the plan on its aim, tip and pace,
        with fresh execution error, and show the tip on the pad. */
    adoptSearch(){
        const best = this.search.best;
        this.search = null;
        if (!best) return;
        this.plan = this.applyError({
            ...this.basePlan, dir: { x: best.aimDir.x, z: best.aimDir.z },
            impulse: best.power * MAX_IMPULSE, spinX: best.x, spinY: best.y,
        });
        this.game.gameState.spinControl.setSpin(this.plan.spinX, this.plan.spinY);
    }

    /** Execution error: rotate the aim, scale the power and nudge the tip. On
        a timed break the meter sets the power instead. */
    applyError(plan){
        // Harder strokes are less accurate. Pace matters on its own too: on the
        // snooker table a perfect aim pots 85% at the advisor's pace, 47% at 2.2×.
        const pace = Math.min(1, plan.impulse / MAX_IMPULSE);
        const err = gauss() * this.profile.aimErrDeg * plan.errMult
                    * (1 + PACE_ERR_GAIN * pace) * Math.PI / 180;
        const cp = Math.cos(err), sp = Math.sin(err);
        plan.dir = {
            x: plan.dir.x * cp - plan.dir.z * sp,
            z: plan.dir.x * sp + plan.dir.z * cp,
        };
        plan.impulse = Math.min(plan.maxImpulse || MAX_IMPULSE,
            Math.max(0.1, plan.impulse * (1 + gauss() * this.profile.powerErr)));

        // Tip error, sampled once so the stick strikes the contact it addresses.
        const t = this.profile.tipErr;
        let sx = (plan.spinX || 0) + gauss() * t;
        let sy = (plan.spinY || 0) + gauss() * t;
        const m = Math.hypot(sx, sy);
        if (m > 1){ sx /= m; sy /= m; }
        plan.spinX = sx;
        plan.spinY = sy;

        // Timed break: the zone the AI stops the needle in sets the power,
        // replacing the usual power error.
        if (plan.kind === 'break' && this.game.gameState.timedBreakFor('ai')){
            const roll = this.rollBreakZone();
            plan.breakZone = roll.zone;
            plan.breakAt = roll.at;   // where its needle will stop on the bar
            plan.impulse = roll.zone.power * MAX_IMPULSE;
        }

        return plan;
    }

    /** Where this level stops the timed-break needle: aimed at the middle of
        the red, off by a gaussian `breakTiming`. The raw spot is kept so the
        needle visibly stops there. */
    rollBreakZone(){
        const perfect = BREAK_ZONES[BREAK_ZONES.length - 1];
        const centre = (perfect.from + perfect.to) / 2;
        // Fold overshoots back off the ends; clamping would park the needle
        // on the end of the bar.
        let at = centre + gauss() * this.profile.breakTiming;
        if (at < 0) at = -at;
        if (at > 1) at = 2 - at;
        at = Math.max(0, Math.min(1, at));
        return { at, zone: zoneAt(BREAK_ZONES, at) };
    }

    /** Nothing pottable: break an open rack, else play safe or spray by level.
        With every line blocked, kick off a cushion; only with no kick either
        does it accept the foul. The brain never blasts while a kick is on. */
    planNoPot(targets, opponents, tableOpen, rules = null){
        const advisor = this.advisor;

        if (tableOpen){
            // One legal ball only (9-ball's lowest): the break must go through it.
            const b = advisor.planBreak(targets.length === 1 ? targets[0] : null);
            if (b) return b;
        }

        if (this.profile.brain){
            if (!this.profile.sprayChance || Math.random() >= this.profile.sprayChance){
                const safe = this.brainSafety(targets, opponents, rules);
                if (safe) return safe.plan;
                return advisor.planKick(targets) || advisor.planSpray(targets)
                    || advisor.planSpray(targets, false);
            }
            return advisor.planSpray(targets) || advisor.planKick(targets)
                || advisor.planSpray(targets, false);
        }

        if (Math.random() >= this.profile.sprayChance){
            const s = this.pickSafety(targets, opponents, rules);
            if (s) return s;
        }
        return advisor.planSpray(targets)
            || advisor.planKick(targets)
            || advisor.planSpray(targets, false);
    }

    /** Shot choice by make chance (pro fully, hard as a weaker version).
        Every pot on the table, banks too, by the chance it thinks it has
        (ShotOdds at its own error, scaled by `belief`); the likeliest few
        played out for position with leaves judged by the chances they
        offer; each worth its chance times the ball plus its leave (the game
        ball outweighs any leave). A pot it can't back (below `shootP`) gives
        way to a safety that leaves the opponent less. */
    brainPlan({ targets, opponents = [], tableOpen = false, nextFor = null, rules = null }){
        const game = this.game, advisor = this.advisor, mode = game.mode;
        const brain = this.profile.brain;
        const b = brain.belief;
        const self = { aimErrDeg: this.profile.aimErrDeg * b, powerErr: this.profile.powerErr * b,
                       tipErr: this.profile.tipErr * b };
        const searched = this.profile.position === 'sim';
        if (tableOpen){
            // A packed rack is broken, whatever bank a ball in it might offer.
            const b = advisor.planBreak(targets.length === 1 ? targets[0] : null);
            if (b) return b;
        }

        const shots = game.gameState.aimAssist.candidates(targets, true)
            .map(s => ({ s, p: makeChance(s, self, { pace: s.power, mode, searched }).p }))
            .sort((a, b) => b.p - a.p)
            .slice(0, brain.shots);
        let best = null;
        for (const { s } of shots){
            const nextBalls = nextFor ? nextFor(s.ball) : advisor.nextAfter(s, targets, null);
            const pos = advisor.choosePosition(s, targets, 'analytic', nextBalls, LEAVE_JUDGE);
            const { elev } = playableStroke(game, s.cuePath[0], s.aimDir, 0, pos.y);
            const p = makeChance(s, self, { pace: pos.power, y: pos.y, elev, mode, searched }).p;
            const value = nextBalls.some(b => b !== s.ball && !b.fallen) ? shotValue(p, pos.leave) : p * WIN_VALUE;
            if (!best || value > best.value) best = { s, pos, p, value };
        }

        if (best && best.p < brain.shootP){
            const safe = this.brainSafety(targets, opponents, rules);
            if (safe && safe.oppP < Math.min(brain.safeGood, best.p)) return safe.plan;
        }
        if (!best) return this.planNoPot(targets, opponents, tableOpen, rules);
        const { s, pos } = best;
        return {
            dir: { x: s.aimDir.x, z: s.aimDir.z },
            impulse: pos.power * MAX_IMPULSE,
            errMult: 1,
            spinX: pos.x,
            spinY: pos.y,
            shot: s,
        };
    }

    /** A brain's safety: of the advisor's best few, ranked by the make
        chance each leaves the opponent (judged as a solid player), one of the
        level's `safetyPool` best. Returns { plan, oppP } or null. */
    brainSafety(targets, opponents, rules = null){
        let candidates = this.advisor.safetyCandidates(targets, opponents);
        if (rules && rules.requiresRailAfterContact) candidates = candidates.filter(c => c.railOk);
        const cue = this.game.cueball;
        const ranked = [];
        for (const c of candidates.slice(0, this.profile.brain.safeties)){
            const savedCue = cue.mesh.position.clone();
            const savedBall = c.ball.mesh.position.clone();
            cue.mesh.position.set(c.cueRest.x, Ball.RADIUS, c.cueRest.z);
            c.ball.mesh.position.set(c.objRest.x, Ball.RADIUS, c.objRest.z);
            const left = leaveValue(this.game, opponents, c.cueRest, LEAVE_JUDGE);
            cue.mesh.position.copy(savedCue);
            c.ball.mesh.position.copy(savedBall);
            ranked.push({ plan: { ...c, errMult: this.profile.safetyErrMult }, oppP: left.best ? left.best.p : 0 });
        }
        if (!ranked.length) return null;
        ranked.sort((a, b) => a.oppP - b.oppP);
        const pool = ranked.slice(0, Math.min(this.profile.safetyPool, ranked.length));
        return pool.length === 1 ? pool[0] : pool[(Math.random() * pool.length) | 0];
    }

    /** One of the advisor's ranked safeties. Lower levels pick from a wider
        pool and add aim error. */
    pickSafety(targets, opponents, rules = null){
        let candidates = this.advisor.safetyCandidates(targets, opponents);
        // 9-ball: a safety that leaves both balls short of a cushion is a foul.
        if (rules && rules.requiresRailAfterContact) candidates = candidates.filter(c => c.railOk);
        if (!candidates.length) return null;
        const pool = candidates.slice(0, Math.min(this.profile.safetyPool, candidates.length));
        const pick = pool[(Math.random() * pool.length) | 0];
        return { ...pick, errMult: this.profile.safetyErrMult };
    }

    /** Ball in hand: the best of `bihSamples` sampled cue-ball spots. */
    chooseBallInHand(ctx){
        const best = this.advisor.bestBallInHandSpot(
            ctx.targets, this.profile.bihSamples, ctx.nextFor, this.profile.position,
            this.profile.brain ? { self: this.profile, judge: LEAVE_JUDGE } : null);
        if (!best) return;

        const cue = this.game.cueball;
        const { x, z } = best.spot;
        cue.rigidBody.velocity.set(0, 0, 0);
        cue.rigidBody.angularVelocity.set(0, 0, 0);
        cue.rigidBody.position.set(x, Ball.RADIUS, z);
        cue.rigidBody.sleep();
        cue.mesh.position.set(x, Ball.RADIUS, z);
    }

    /** Where players break from, on the head string. 9-ball: beside a long
        rail, square on the 1, so the push runs through the pack and drives
        the far wing ball at its corner. 8-ball: a few cm off centre, square
        on the head ball (Dr. Dave's power break): the second-row balls leave
        at different speeds toward the side pockets. */
    placeForBreak(rules){
        const side = Math.random() < 0.5 ? -1 : 1;
        const off = rules && rules.id === '9ball' ? RAIL_Z - 0.1 : 0.03 + 0.05 * Math.random();
        const x = -Table.LENGTH / 4, z = side * off;
        const cue = this.game.cueball;
        cue.rigidBody.velocity.set(0, 0, 0);
        cue.rigidBody.angularVelocity.set(0, 0, 0);
        cue.rigidBody.position.set(x, Ball.RADIUS, z);
        cue.rigidBody.sleep();
        cue.mesh.position.set(x, Ball.RADIUS, z);
    }

    /** The stroke the obstruction rules allow, by the player's own rule:
        lowest tip, clamped contact and elevation. The AI never raises the
        elevation slider, so a ball behind the cue ball costs it the draw. */
    resolveStroke(){
        // Height clamped out of the blocked zone, side kept inside the pad.
        const s = playableStroke(this.game, this.target.mesh.position, this.plan.dir,
                                 this.plan.spinX || 0, this.plan.spinY || 0);
        return { yMin: s.yMin, spinX: s.x, spinY: s.y,
                 cx: s.x * MAX_TIP * Ball.RADIUS, cy: s.y * MAX_TIP * Ball.RADIUS, elev: s.elev };
    }

    /** Address the stick along the planned aim, lifted to clear whatever is
        behind, with the current backswing. */
    poseStick(){
        const ballPos = this.target.mesh.position;
        const dir = this.plan.dir;

        this.group.position.copy(ballPos);
        // group +Z is backwards after this yaw, so forward lands on `dir`.
        this.group.rotation.y = Math.atan2(-dir.x, -dir.z);

        const stroke = this.resolveStroke();
        this.pitch.rotation.x = -stroke.elev;

        // Show the restriction on the spin pad; setYMin also lifts the mark
        // out of the blocked zone.
        if (this.addressing) this.game.gameState.spinControl.setYMin(stroke.yMin);

        // Group +X is the shooter's right, as on the player's stick.
        const { cx, cy } = stroke;
        const surf = Math.sqrt(Math.max(Ball.RADIUS * Ball.RADIUS - cx * cx - cy * cy, 1e-6));
        this.stick.position.set(cx, cy, surf + TIP_GAP + this.pull);
    }

    /** Hand the spin pad back once the AI is off the shot. */
    releasePad(){
        const gs = this.game.gameState;
        if (gs) gs.spinControl.setYMin(-1);
    }

    /** Backswing length for the power this shot ended up with. */
    setPullTarget(){
        this.pullTarget = Math.max(0.06,
            Math.min(MAX_PULL, (this.plan.impulse / MAX_IMPULSE) * MAX_PULL));
    }

    update(dt){
        if (this.state === 'idle') return;
        if (!this.plan){ this.cancel(); return; }

        switch (this.state){
            case 'think':
                // Sighting the shot. Pro runs its search here, one
                // simulation per frame.
                this.timer -= dt;
                if (this.search){
                    if (!this.search.done) this.search.step();
                    else this.adoptSearch();
                }
                if (this.timer <= 0 && !this.search){
                    // On a timed break the power comes from the meter first.
                    this.state = this.plan.breakZone ? 'meter' : 'pullback';
                    if (this.state === 'pullback') this.setPullTarget();
                    this.timer = 0;
                }
                break;

            case 'meter':
                // Wait for the needle to stop before the backswing.
                if (this.game.gameState.aiBreakMeter.locked){
                    this.setPullTarget();
                    this.timer = 0;
                    this.state = 'pullback';
                }
                break;

            case 'hold':
                // Down on the lag, waiting for the player's stroke.
                break;

            case 'pullback': {
                // Smoothstepped backswing.
                this.timer += dt / PULLBACK_TIME;
                const t = Math.min(1, this.timer);
                this.pull = this.pullTarget * t * t * (3 - 2 * t);
                if (t >= 1){
                    this.timer = PAUSE_TIME;
                    this.state = 'pause';
                }
                break;
            }

            case 'pause':
                this.timer -= dt;
                if (this.timer <= 0){
                    // Same stroke pacing as the player's stick.
                    this.strikeVel = 1.2 + 2.5 * (this.plan.impulse / MAX_IMPULSE);
                    this.state = 'strike';
                }
                break;

            case 'strike':
                this.pull -= this.strikeVel * dt;
                if (this.pull <= 0){
                    this.pull = 0;
                    this.state = 'idle';
                    this.group.visible = false;
                    if (this.ball){
                        // Lag: a centre-ball push on its own ball. The lag
                        // referee is already watching, so no shot callback.
                        const b = this.ball, d = this.plan.dir, imp = this.plan.impulse;
                        this.ball = null;
                        b.rigidBody.wakeUp();
                        // Struck like the cue ball.
                        const s = strike(d, imp, 0, 0, 0);
                        b.rigidBody.velocity.set(s.v.x, 0, s.v.z);
                        b.rigidBody.angularVelocity.set(s.w.x, s.w.y, s.w.z);
                        return;
                    }
                    this.game.gameState.aiBreakMeter.hide();
                    // Strike from the contact and elevation the restriction
                    // allows. No compensation for power a jacked-up cue drives
                    // into the cloth, same as for the player.

                    const stroke = this.resolveStroke();
                    this.releasePad();
                    this.game.cueball.setSpin(stroke.spinX, stroke.spinY);
                    this.game.cueball.hitDir(this.plan.dir, this.plan.impulse, stroke.elev);
                    if (this.onShot) this.onShot();
                    return;
                }
                break;
        }

        this.poseStick();
        this.group.visible = true;
    }
}

export { AIPlayer };
