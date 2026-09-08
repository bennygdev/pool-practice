import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { Ball } from './Ball.js';
import { MAX_IMPULSE } from './ShotAdvisor.js';
import { BREAK_ZONES, zoneAt } from './StrengthBar.js';
import { buildStickMeshes, gatherStickConstraints, reachableYMin, elevationFor,
         TIP_GAP, MAX_PULL, MAX_TIP } from './CueStick.js';
import { PositionSearch } from './PositionSearch.js';

const PULLBACK_TIME = 1.0;    // seconds for the eased backswing
const PAUSE_TIME = 0.35;      // beat at the top of the backswing before striking

// How much a full-blooded stroke costs in accuracy: aim error is multiplied by
// 1 at a feather touch up to 1 + this at full power. Keeps the levels honest
// about pace rather than letting them blast every shot at no cost.
const PACE_ERR_GAIN = 0.9;

// Difficulty is how faithfully the AI executes the shot ShotAdvisor works out
// — pots AND banks come from the same search, so both carry the same error:
// aimErrDeg — σ of the gaussian error rotated onto the perfect aim line.
//   Note how small these are. The error is applied to the CUE BALL's line, and
//   over a cue-to-object gap of d it displaces the contact point by d·sinσ,
//   which swings the object ball by roughly asin(d·sinσ / 2R) — an amplification
//   of d/2R, about 16x at a 0.9 m gap. A tenth of a degree of cue error is
//   already several degrees of object-ball error, and that is then multiplied
//   again by the length of the pot. Calibrated by measurement, not by feel:
//   see the pot rates quoted against each level below.
// powerErr — σ of the multiplicative error on the recommended power.
// pickRandom — beginners play whatever pot they see, not the best one.
// minPotScore — below this the "best pot" is a desperate one; a thoughtful
//   player (hard) turns it down and defends instead. Pro backs itself anyway.
// sprayChance — with no pot on: odds of blasting a legal ball at full power
//   instead of playing a considered safety.
// safetyPool — the top-N safeties the level can't tell apart (1 = the best).
// safetyErrMult — extra aim error on safeties (defensive touch is a skill).
// bihSamples — candidate cue-ball spots evaluated for ball in hand.
// position — how the level plays for shape: 'none' always centre ball at the
//   pot's pace; 'safe' stop/draw only to avoid following the object ball into
//   a pocket; 'analytic' tip heights and a few paces, leave scored on the next
//   ball, and ball in hand weighed for the run-out; 'sim' the shadow-physics
//   search (phase 3 — plays as 'analytic' until then).
// tipErr — σ of where the tip actually lands, in spin-pad units, on both axes.
//   A shaky cue costs position even when the pot drops.
// breakTiming — with the timed break on, σ of where the AI stops the needle,
//   in bar-fractions either side of the middle of the red. The perfect window
//   is ±0.023 wide, so this reads roughly as: easy finds red 6% of the time,
//   medium 18%, hard 38%, pro ~94% — a pro who misses it is news.
// Pot rates below are measured on the billiards table over random legal
// positions across the whole bed — a harder mix than real play, where balls
// cluster and most pots are short. The snooker table runs lower throughout;
// its tighter pockets are meant to punish, so that gap is the point.
const PROFILES = {
    // 20% overall — 41% near, 6% long. Sees a pot, rarely delivers it.
    easy:   { aimErrDeg: 0.40, powerErr: 0.18, think: 1.5, pickRandom: true,
              minPotScore: 0, sprayChance: 1.0, safetyPool: 3, safetyErrMult: 1,
              bihSamples: 6, position: 'none', tipErr: 0.15, breakTiming: 0.30 },
    // 46% overall — reliable up close, loses the plot past a metre.
    medium: { aimErrDeg: 0.20, powerErr: 0.08, think: 1.1, pickRandom: false,
              minPotScore: 0, sprayChance: 0.5, safetyPool: 3, safetyErrMult: 2,
              bihSamples: 50, position: 'safe', tipErr: 0.10, breakTiming: 0.10 },
    // 70% overall — 93% near, 50% long. Punishes a loose safety, misses the
    // table-length pot often enough that you get back in.
    hard:   { aimErrDeg: 0.10, powerErr: 0.05, think: 1.0, pickRandom: false,
              minPotScore: 0.02, sprayChance: 0.25, safetyPool: 2, safetyErrMult: 1.4,
              bihSamples: 100, position: 'analytic', tipErr: 0.05, breakTiming: 0.045 },
    // 87% overall — 100% near, 69% long, against a perfect-aim ceiling of 88%.
    // Deliberately near that ceiling: pro is meant to feel like the aim assist.
    pro:    { aimErrDeg: 0.03, powerErr: 0.03, think: 0.8, pickRandom: false,
              minPotScore: 0, sprayChance: 0, safetyPool: 1, safetyErrMult: 1,
              bihSamples: 160, position: 'sim', tipErr: 0.02, breakTiming: 0.012 },
};

/** Standard normal via Box-Muller — misses should cluster near the pot, not
    spread uniformly, so near-misses rattle the jaws like a human's would. */
function gauss(){
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * The AI opponent. The shot itself comes from ShotAdvisor (the same brain the
 * player's coach uses); this class is the difficulty and the body: it picks a
 * worse candidate than the best when the level says so, degrades the aim and
 * power it was given, and plays the result with its own visible cue stick — a
 * slow eased backswing whose length matches the shot's power, a beat at the
 * top, then a forward stroke at power-scaled speed that fires the cue ball the
 * moment the tip lands.
 */
class AIPlayer {
    constructor(game){
        this.game = game;
        this.profile = PROFILES.medium;
        this.state = 'idle';  // idle | think | pullback | pause | hold | strike
        this.onShot = null;   // set by MatchManager: fires the moment the tip lands
        this.plan = null;
        // Pro's shadow search for the shot in hand, and the plan before its
        // execution error, so the search's answer can be re-erred fresh.
        this.search = null;
        this.basePlan = null;
        this.pull = 0;
        // Normally the AI strikes the cue ball; during the lag it strikes its
        // own lag ball instead.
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

    /** Down on the cue ball proper — not idle, and not the lag, which is a
        centre-ball push on its own ball and never touches the spin pad. */
    get addressing(){
        return this.state !== 'idle' && !this.ball;
    }

    /** Plan a shot from the match's context — legal targets, the other
        side's balls (for judging safeties), whether a cluster break is on,
        and what comes next after each ball — and start the stroke sequence. */
    beginTurn(ctx){
        this.plan = this.planShot(ctx);
        this.pull = 0;
        this.timer = this.profile.think;
        this.state = this.plan ? 'think' : 'idle';
        // Show the chosen tip contact on the spin pad as the AI settles in —
        // the same control the player uses, moving in real time.
        if (this.plan){
            this.game.gameState.spinControl.setSpin(this.plan.spinX || 0, this.plan.spinY || 0);
            // A timed break is played on the meter in front of you, not decided
            // off screen — put the bar up and let it sweep while the AI settles.
            if (this.plan.breakZone) this.game.gameState.showAIBreakMeter(this.plan.breakAt);
        }
    }

    cancel(){
        this.state = 'idle';
        this.ball = null;
        this.search = null;
        this.group.visible = false;
        // An abandoned turn must not leave its meter on screen, or its spin
        // restriction on the pad. Guarded: this can be reached before
        // GameState has finished constructing.
        if (this.game.gameState){
            this.game.gameState.hideAIBreakMeter();
            this.releasePad();
        }
    }

    /** Lag: get down on the lag ball and wait at address — tip on the ball,
        exactly as the player's cue rests on theirs — while they line up. The
        backswing then tracks theirs (`setLagPull`) so the two cues draw back
        and come through together. */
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

    /** The player has struck — deliver the AI's lag stroke alongside it. The
        stick comes through from wherever their backswing left it. */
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
    choosePlan({ targets, opponents = [], tableOpen = false, nextFor = null, rules = null }){
        const shots = this.advisor.potCandidates(targets);

        let plan = null;
        if (shots.length){
            const shot = this.profile.pickRandom
                ? shots[(Math.random() * shots.length) | 0]
                : shots[0];
            // A desperate best pot (long, thin, or a low-percentage bank) —
            // a disciplined level would rather play safe than donate the table.
            if (shot.score >= this.profile.minPotScore){
                // Position play by level. 'sim' is the shadow search of phase 3;
                // until it lands, Pro plays the analytic search like Hard.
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

    /** A plan with its execution error applied. Pro's pots also start the
        shadow search; the analytic plan stands in until it answers. */
    planShot(ctx){
        this.search = null;
        const base = this.choosePlan(ctx);
        if (!base) return null;
        this.basePlan = { ...base, dir: { ...base.dir } };
        if (this.profile.position === 'sim' && base.shot && ctx.rules){
            this.search = new PositionSearch(this.game, base.shot,
                ctx.nextFor ? ctx.nextFor(base.shot.ball) : [], ctx.rules, PositionSearch.QUICK);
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

    /** Execution error on a finished plan: rotate the aim, scale the power,
        nudge the tip — pace costs precision — and, on a timed break, replace
        the power error with the meter. */
    applyError(plan){
        // Execution error: rotate the aim, scale the power. Pace costs
        // precision — the same stroke thrown harder lands the tip further from
        // where it was aimed — so a delicate pot and a blast at the same ball
        // are not the same shot. It matters most on the snooker table, where a
        // ball arriving fast rattles the jaws instead of dropping (measured:
        // 85% potted at the advisor's pace, 47% at 2.2x it, on a perfect aim).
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

        // The tip lands a little off the spot the level chose, so a shaky cue
        // costs position even when the pot drops. Sampled once here, not per
        // frame, so the stick addresses one contact and strikes that one.
        const t = this.profile.tipErr;
        let sx = (plan.spinX || 0) + gauss() * t;
        let sy = (plan.spinY || 0) + gauss() * t;
        const m = Math.hypot(sx, sy);
        if (m > 1){ sx /= m; sy /= m; }
        plan.spinX = sx;
        plan.spinY = sy;

        // With the timed break on, a break is not stroked freehand — the AI
        // plays the same meter the player does, and the zone it stops in sets
        // the power outright. Its timing error replaces the usual power error
        // rather than stacking on top of it.
        if (plan.kind === 'break' && this.game.gameState.timedBreakFor('ai')){
            const roll = this.rollBreakZone();
            plan.breakZone = roll.zone;
            plan.breakAt = roll.at;   // where its needle will stop on the bar
            plan.impulse = roll.zone.power * MAX_IMPULSE;
        }

        return plan;
    }

    /** Where this level stops the needle on the timed-break meter. Aims at the
        middle of the red and misses by a gaussian `breakTiming`, so the levels
        differ in how tightly they cluster on it rather than in what they are
        trying to do — same as every other skill in the profile. The raw spot
        is kept, not just the zone: the needle you watch stops where it landed,
        so scraping the edge of a band looks like exactly that. */
    rollBreakZone(){
        const perfect = BREAK_ZONES[BREAK_ZONES.length - 1];
        const centre = (perfect.from + perfect.to) / 2;
        // Overshoots fold back off the ends rather than clamping: at the easy
        // level nearly a fifth of the rolls land past the top of the bar, and
        // clamping would pile them all onto the very last pixel — a needle
        // parked dead on the rail every few breaks, which reads as a bug.
        let at = centre + gauss() * this.profile.breakTiming;
        if (at < 0) at = -at;
        if (at > 1) at = 2 - at;
        at = Math.max(0, Math.min(1, at));
        return { at, zone: zoneAt(BREAK_ZONES, at) };
    }

    /** Nothing pottable: break an unbroken rack, else defend by difficulty.
        When every direct line to a legal ball is blocked, kick — bank the cue
        ball off a cushion to reach one — rather than foul on purpose; only
        with no kick on either does the AI accept the foul and blast through. */
    planNoPot(targets, opponents, tableOpen, rules = null){
        const advisor = this.advisor;

        if (tableOpen){
            // One legal ball only (9-ball's lowest): the break must go through it.
            const b = advisor.planBreak(targets.length === 1 ? targets[0] : null);
            if (b) return b;
        }

        if (Math.random() >= this.profile.sprayChance){
            const s = this.pickSafety(targets, opponents, rules);
            if (s) return s;
        }
        return advisor.planSpray(targets)
            || advisor.planKick(targets)
            || advisor.planSpray(targets, false);
    }

    /** Take one of the advisor's ranked safeties. Lower levels can't tell
        their top few apart — any of the pool looks equally good to them — and
        a shaky defensive touch costs extra aim error on top. */
    pickSafety(targets, opponents, rules = null){
        let candidates = this.advisor.safetyCandidates(targets, opponents);
        // 9-ball: a safety that leaves both balls short of a cushion is a foul.
        if (rules && rules.requiresRailAfterContact) candidates = candidates.filter(c => c.railOk);
        if (!candidates.length) return null;
        const pool = candidates.slice(0, Math.min(this.profile.safetyPool, candidates.length));
        const pick = pool[(Math.random() * pool.length) | 0];
        return { ...pick, errMult: this.profile.safetyErrMult };
    }

    /** Ball in hand: sample legal cue-ball spots, keep the one offering the
        best shot on a legal target — and, at the levels that play position,
        the best leave on the ball after it. More samples = better placement. */
    chooseBallInHand(ctx){
        const best = this.advisor.bestBallInHandSpot(
            ctx.targets, this.profile.bihSamples, ctx.nextFor, this.profile.position);
        if (!best) return;

        const cue = this.game.cueball;
        const { x, z } = best.spot;
        cue.rigidBody.velocity.set(0, 0, 0);
        cue.rigidBody.angularVelocity.set(0, 0, 0);
        cue.rigidBody.position.set(x, Ball.RADIUS, z);
        cue.rigidBody.sleep();
        cue.mesh.position.set(x, Ball.RADIUS, z);
    }

    /** What the restriction allows from where the AI is standing, worked out
        from the player's own rule (`reachableYMin` / `elevationFor`) against
        the same constraints: the lowest strikeable tip placement, the contact
        the plan actually gets after that clamp, and the elevation the stroke
        is delivered at. The AI plays auto mode — it never "raises the slider"
        to unlock a jacked-up draw the way you can, so a ball behind the cue
        ball costs it the screw shot exactly as it costs you one. */
    resolveStroke(){
        const dir = this.plan.dir;
        const constraints = gatherStickConstraints(
            this.game, -dir.x, -dir.z, this.target.mesh.position);
        const yMin = reachableYMin(constraints);
        const spinY = Math.max(yMin, this.plan.spinY || 0);
        // Side stays inside the pad's circle once the height is clamped.
        const maxX = Math.sqrt(Math.max(0, 1 - spinY * spinY));
        const spinX = Math.max(-maxX, Math.min(maxX, this.plan.spinX || 0));
        const cx = spinX * MAX_TIP * Ball.RADIUS;
        const cy = spinY * MAX_TIP * Ball.RADIUS;
        return { yMin, spinX, spinY, cx, cy, elev: elevationFor(constraints, cy).elev };
    }

    /** Keep the stick addressed to the cue ball along the planned aim, lifted
        just enough to clear whatever sits behind (same rule as the player's
        stick), with the current backswing applied. */
    poseStick(){
        const ballPos = this.target.mesh.position;
        const dir = this.plan.dir;

        this.group.position.copy(ballPos);
        // group +Z is backwards after this yaw, so forward lands on `dir`.
        this.group.rotation.y = Math.atan2(-dir.x, -dir.z);

        const stroke = this.resolveStroke();
        this.pitch.rotation.x = -stroke.elev;

        // Post the restriction on the spin pad, so an obstructed AI shot shows
        // the red unreachable zone you'd see in its position. setYMin also
        // drags the mark up out of that zone, which is what puts the tip where
        // `resolveStroke` says it can go.
        if (this.addressing) this.game.gameState.spinControl.setYMin(stroke.yMin);

        // Address the contact that survived, with the backswing behind it.
        // Group +X is the shooter's right, as on the player's stick.
        const { cx, cy } = stroke;
        const surf = Math.sqrt(Math.max(Ball.RADIUS * Ball.RADIUS - cx * cx - cy * cy, 1e-6));
        this.stick.position.set(cx, cy, surf + TIP_GAP + this.pull);
    }

    /** Hand the spin pad back once the AI is off the shot. The player's stick
        does this itself while it is up; with it switched off nobody else will. */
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
                // Sighting the shot — the stick rests at address. Pro also
                // plays candidates through the shadow simulation, one per
                // frame, and only gets down once it has its answer.
                this.timer -= dt;
                if (this.search){
                    if (!this.search.done) this.search.step();
                    else this.adoptSearch();
                }
                if (this.timer <= 0 && !this.search){
                    // On a timed break the power isn't settled yet: the AI has
                    // to play the meter for it first.
                    this.state = this.plan.breakZone ? 'meter' : 'pullback';
                    if (this.state === 'pullback') this.setPullTarget();
                    this.timer = 0;
                }
                break;

            case 'meter':
                // Watching its own needle, exactly as you would. The backswing
                // only begins once the sweep has stopped on its number.
                if (this.game.gameState.aiMeterLocked){
                    this.setPullTarget();
                    this.timer = 0;
                    this.state = 'pullback';
                }
                break;

            case 'hold':
                // Down on the lag, waiting for the player to pull the trigger.
                break;

            case 'pullback': {
                // Smoothstepped backswing — deliberate, never snapping.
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
                        // A lag: a plain centre-ball push on its own ball. The
                        // referee is already watching it, so no shot callback.
                        const b = this.ball, d = this.plan.dir, imp = this.plan.impulse;
                        this.ball = null;
                        b.rigidBody.wakeUp();
                        b.rigidBody.applyImpulse(new CANNON.Vec3(d.x * imp, 0, d.z * imp));
                        return;
                    }
                    // The meter has been locked on its number right through the
                    // backswing and the pause; the stroke is the end of reading it.
                    this.game.gameState.hideAIBreakMeter();
                    // Re-assert the tip contact the restriction leaves it (the
                    // pad is still interactive) and strike from there, at the
                    // elevation it was forced to. No compensation for the power
                    // a jacked-up cue drives into the cloth: the backswing it
                    // pulled is the backswing it gets, same as yours.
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
