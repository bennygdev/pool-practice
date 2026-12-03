import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE, MAX_TIP } from '../physics/tuning.js';
import { strike } from '../physics/Cloth.js';
import { BREAK_ZONES, zoneAt } from '../ui/StrengthBar.js';
import { buildStickMeshes, TIP_GAP, MAX_PULL } from '../ui/CueStick.js';
import { playableStroke } from '../physics/CueReach.js';
import { PositionSearch } from '../assist/PositionSearch.js';
import { EscapeSearch } from '../assist/EscapeSearch.js';
import { BankLineCache } from '../assist/BankLineCache.js';
import { PACE_ERR_GAIN, LEAVE_JUDGE, eyeShare, farDeg, objectRun } from '../assist/ShotOdds.js';
import { gauss } from './gauss.js';
import { PROFILES, profileFor } from './AILevels.js';
import { AIStrategy, PotsAhead } from './AIStrategy.js';

const PULLBACK_TIME = 1.0;    // seconds for the eased backswing
const PAUSE_TIME = 0.35;      // beat at the top of the backswing before striking
// Work a frame of the step-up spends on bank lines and on the pick of pot
// (ms). One ball's lines take about 1-2 ms and a pot played for position
// 1-3 ms (measured in this game's lab), so a frame stays near 10 ms.
const STEP_UP_MS = 8;

/**
 * The AI opponent at the table. AIStrategy picks the shot for its level
 * (AILevels); this class adds the level's execution error (aim, power and
 * tip) and plays it with its own visible cue stick, the lag and the timed
 * break included.
 */
class AIPlayer {
    constructor(game){
        this.game = game;
        this.profile = PROFILES.medium;
        this.strategy = new AIStrategy(this);
        this.state = 'idle';  // idle | think | meter | pullback | pause | hold | strike
        this.onShot = null;   // set by MatchManager, fires as the tip lands
        // Set by a snooker match: the plan changed after thinking (the
        // nominated ball may have too).
        this.onPlanned = null;
        this.plan = null;
        // Pro's shadow search or any level's escape search, and the plan
        // before execution error so the search's answer gets fresh error.
        this.search = null;
        this.basePlan = null;
        // Where to put the cue ball with ball in hand, worked out while the
        // AI steps up to the table (thinkInHand).
        this.inHand = null;
        // The bank lines of every ball, worked out while the AI steps up to
        // the table (stepUp) for its plan and thinking to read
        // (BankLineCache).
        this.lines = null;
        // The hard level's pick of pot, worked out while it steps up
        // (PotsAhead).
        this.pots = null;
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

    /** The level, played by the table's own profile (AILevels). */
    setDifficulty(level){
        this.profile = profileFor(level, this.game.mode);
        // A ball-in-hand search or pick of pot under way starts again at
        // the new level.
        this.inHand = null;
        this.pots = null;
    }

    get busy(){
        return this.state !== 'idle';
    }

    /** Down on the cue ball (the lag never touches the spin pad). */
    get addressing(){
        return this.state !== 'idle' && !this.ball;
    }

    /** Plan a shot from the match context and start the stroke sequence.
        The plan, and the thinking after it, read the bank lines worked out
        while the AI stepped up (stepUp). */
    beginTurn(ctx){
        this.plan = this.withLines(() => this.planShot(ctx));
        this.pots = null;
        this.pull = 0;
        this.timer = this.profile.think;
        this.state = this.plan ? 'think' : 'idle';
        if (!this.plan) this.lines = null;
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
        this.inHand = null;
        this.lines = null;
        this.pots = null;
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

    /** A plan with execution error applied. Pro's pots also start the shadow
        search, and every level's escapes the escape search (only the brains
        weigh what an escape leaves); the plan stands in until it answers. */
    planShot(ctx){
        this.search = null;
        const base = this.strategy.choosePlan(ctx);
        if (!base) return null;
        this.basePlan = { ...base, dir: { ...base.dir } };
        if (base.think){
            // Snooker, and the pro's whole-rack plan in pool: still being
            // worked out over the next frames (SnookerStrategy, AIStrategy
            // .rackFlow); the plan stands in until it answers.
            this.search = base.think;
        } else if (base.kind === 'escape'){
            this.search = new EscapeSearch(this.game, base.targets, {
                legal: ctx.targets, rules: ctx.rules, opponents: this.profile.brain ? ctx.opponents : [],
                userElev: 0, maxRails: this.profile.escape.rails,
            });
        } else if (this.profile.position === 'sim' && base.shot && ctx.rules){
            this.search = new PositionSearch(this.game, base.shot,
                ctx.nextFor ? ctx.nextFor(base.shot.ball) : [], ctx.rules, PositionSearch.QUICK,
                0, this.profile.brain ? LEAVE_JUDGE : null);
        }
        return this.applyError({ ...base, dir: { ...base.dir } });
    }

    /** The search has answered: rebuild the plan on its aim, tip and pace,
        with fresh execution error, and show the tip on the pad. An escape's
        line is first misjudged by the level's `escape.errDeg`. With no
        answer the stand-in plan is played (no escape: the foul). */
    adoptSearch(){
        const search = this.search;
        if (search.turn){
            this.adoptTurn(search);
            return;
        }
        const best = search.best;
        this.search = null;
        if (!best){
            // A full search (three cushions) found no way out: the snooker
            // referee takes the ball on as impossible to hit (no miss).
            if (search instanceof EscapeSearch && search.maxRails >= 3) this.plan.noEscape = true;
            return;
        }
        let dir = best.aimDir;
        if (search instanceof EscapeSearch){
            const miss = gauss() * this.profile.escape.errDeg * Math.PI / 180;
            const c = Math.cos(miss), s = Math.sin(miss);
            dir = { x: best.dir.x * c - best.dir.z * s, z: best.dir.x * s + best.dir.z * c };
        }
        this.plan = this.applyError({
            ...this.basePlan, dir: { x: dir.x, z: dir.z },
            impulse: best.power * MAX_IMPULSE, spinX: best.x, spinY: best.y,
        });
        // The ball the escape goes for (the snooker referee's nominated ball
        // and good attempt).
        if (search instanceof EscapeSearch) this.plan.escapeBall = best.ball;
        this.game.gameState.spinControl.setSpin(this.plan.spinX, this.plan.spinY);
        if (this.onPlanned) this.onPlanned();
    }

    /** A turn's thinking is done (SnookerThink, PoolThink): play its plan with
        fresh execution error. Cut short with no plan yet, the stand-in plays. */
    adoptTurn(think){
        this.search = null;
        const plan = think.result();
        if (!plan) return;
        this.basePlan = { ...plan, dir: { ...plan.dir } };
        this.plan = this.applyError({ ...plan, dir: { ...plan.dir } });
        this.game.gameState.spinControl.setSpin(this.plan.spinX, this.plan.spinY);
        if (this.onPlanned) this.onPlanned();
    }

    /** Execution error: on a pot, misjudge where to hit the object ball
        (the eye, `eyeErr`) and, on a long shot, the line to it (`farErr`),
        then rotate the aim (the stroke), scale the power and nudge the tip.
        On a timed break the meter sets the power instead. */
    applyError(plan){
        const shot = plan.shot;
        const pot = shot && shot.cuePath && (!plan.kind || plan.kind === 'pot');
        const turn = a => {
            const c = Math.cos(a), s = Math.sin(a);
            plan.dir = { x: plan.dir.x * c - plan.dir.z * s, z: plan.dir.x * s + plan.dir.z * c };
        };
        // The eye: the cue ball sent to a spot beside the right one, off by
        // a share of the ball's width that grows with the distance to the
        // pocket, however close the cue ball is (ShotOdds.eyeShare).
        if (this.profile.eyeErr && pot){
            const [Q, G] = shot.cuePath;
            const d = Math.max(Math.hypot(G.x - Q.x, G.z - Q.z), Ball.RADIUS);
            const share = eyeShare(this.profile, objectRun(shot));
            turn(Math.atan2(gauss() * share * 2 * Ball.RADIUS, d));
        }
        // A far object ball is harder to line up: the aim off by degrees
        // that grow with the distance between the balls (ShotOdds.farDeg).
        if (this.profile.farErr && pot){
            const [Q, G] = shot.cuePath;
            turn(gauss() * farDeg(this.profile, Math.hypot(G.x - Q.x, G.z - Q.z)) * Math.PI / 180);
        }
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

    /** A frame of the AI's work while it steps up to the table (the beat
        before its turn), so the frame it steps up has little left to do:
        first the bank lines of every ball, a frame's worth at a time
        (BankLineCache: they don't depend on where the cue ball goes, and
        working them out is most of a plan's work on a racked table), then
        with ball in hand (`inHand`) the search for where to put the cue
        ball, then, for a level whose plan starts with it, the pick of pot
        from where the cue ball will be (PotsAhead; not on a break, whose
        spot is drawn as the AI steps up). `ctx` gives the match context. */
    stepUp(ctx, inHand, isBreak = false){
        if (!this.lines || !this.lines.linesFor()) this.lines = new BankLineCache(this.advisor.assist);
        if (!this.lines.done){
            this.lines.step(STEP_UP_MS);
            return;
        }
        if (inHand && !(this.inHand && this.inHand.done)){
            this.thinkInHand(ctx);
            return;
        }
        if (isBreak || !this.strategy.potsAhead) return;
        if (!this.pots) this.pots = new PotsAhead(this.strategy, ctx(), inHand && this.inHand ? this.inHand.spot : null);
        if (!this.pots.done) this.withLines(() => this.pots.step(STEP_UP_MS));
    }

    /** Run `fn` with the bank lines worked out ahead at the aim assist's
        hand (AimAssist.bankCache), so only the AI's own planning reads
        them. */
    withLines(fn){
        const assist = this.advisor.assist, was = assist.bankCache;
        assist.bankCache = this.lines;
        try { return fn(); }
        finally { assist.bankCache = was; }
    }

    /** Ball in hand, while the AI steps up to the table: a frame's worth of
        the search for where to put the cue ball (AIStrategy.inHandSearch),
        so no frame waits on all of it. `ctx` gives the match context, read
        when the search starts. */
    thinkInHand(ctx){
        if (!this.inHand) this.inHand = this.strategy.inHandSearch(ctx());
        this.withLines(() => this.inHand.step());
    }

    /** Ball in hand: put the cue ball where the level picks, from the search
        thinkInHand has worked through (whatever is left of it done now),
        else one done here. */
    chooseBallInHand(ctx){
        const search = this.inHand || this.strategy.inHandSearch(ctx);
        this.inHand = null;
        this.withLines(() => search.run());
        if (search.spot) this.placeCueBall(search.spot);
    }

    /** The break: put the cue ball on the level's break spot. */
    placeForBreak(rules){
        this.placeCueBall(this.strategy.breakSpot(rules));
    }

    /** The cue ball down at rest at (x, z). */
    placeCueBall({ x, z }){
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
                    if (!this.search.done) this.withLines(() => this.search.step());
                    else this.adoptSearch();
                }
                if (this.timer <= 0 && !this.search){
                    // Done thinking: the bank lines are no longer needed.
                    this.lines = null;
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
