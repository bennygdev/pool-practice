import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from './Ball.js';
import { Table } from './Table.js';
import { RAIL_X, RAIL_Z } from './AimAssist.js';
import { buildStickMeshes, gatherStickConstraints, TIP_GAP, MAX_PULL } from './CueStick.js';

const MAX_IMPULSE = 1.5;      // max shot impulse (N·s) — matches StrengthBar
const PULLBACK_TIME = 1.0;    // seconds for the eased backswing
const PAUSE_TIME = 0.35;      // beat at the top of the backswing before striking
const D = Ball.RADIUS * 2;

// Pace-model constants shared with AimAssist / WhiteBall: A = v² eaten per
// metre of roll, a full hit passes ~SLIDE_KEEP of the contact speed to the
// object ball, the strike itself settles to ~SETTLE of launch speed, and once
// the cloth grips, spin converts to cue speed at ROLL_GAIN. TIP_K is ωR/v per
// unit of tip offset (2.5 × the 0.7 max offset), SLIP_DECEL erodes that
// toward natural roll over the approach, SPIN_CAP bounds the converted speed.
const A = 0.65, SLIDE_KEEP = 0.69, SETTLE = 0.6;
const ROLL_GAIN = 2 / 7, TIP_K = 2.5 * 0.7, SLIP_DECEL = 5.0, SPIN_CAP = 1.2;
const RAIL_KEEP = 0.65; // speed a ball keeps off a cushion (see AimAssist)

// Difficulty is how faithfully the AI executes the aim assist's (exact) shot
// — pots AND banks come from the same search, so both carry the same error:
// aimErrDeg — σ of the gaussian error rotated onto the perfect aim line.
// powerErr — σ of the multiplicative error on the recommended power.
// pickRandom — beginners play whatever pot they see, not the best one.
// minPotScore — below this the "best pot" is a desperate one; a thoughtful
//   player (hard) turns it down and defends instead. Pro backs itself anyway.
// sprayChance — with no pot on: odds of blasting a legal ball at full power
//   instead of playing a considered safety.
// safetyPool — the top-N safeties the level can't tell apart (1 = the best).
// safetyErrMult — extra aim error on safeties (defensive touch is a skill).
// bihSamples — candidate cue-ball spots evaluated for ball in hand.
// spinPlay — 'none': always centre ball; 'safe': stop/draw only to avoid
//   following the object ball into a pocket; 'full': picks follow/stop/draw
//   for position on the next ball.
const PROFILES = {
    easy:   { aimErrDeg: 2.60, powerErr: 0.18, think: 1.5, pickRandom: true,
              minPotScore: 0, sprayChance: 1.0, safetyPool: 3, safetyErrMult: 1,
              bihSamples: 6, spinPlay: 'none' },
    medium: { aimErrDeg: 0.90, powerErr: 0.08, think: 1.1, pickRandom: false,
              minPotScore: 0, sprayChance: 0.5, safetyPool: 3, safetyErrMult: 2,
              bihSamples: 50, spinPlay: 'safe' },
    hard:   { aimErrDeg: 0.50, powerErr: 0.05, think: 1.0, pickRandom: false,
              minPotScore: 0.02, sprayChance: 0.25, safetyPool: 2, safetyErrMult: 1.4,
              bihSamples: 100, spinPlay: 'full' },
    pro:    { aimErrDeg: 0.22, powerErr: 0.03, think: 0.8, pickRandom: false,
              minPotScore: 0, sprayChance: 0, safetyPool: 1, safetyErrMult: 1,
              bihSamples: 160, spinPlay: 'full' },
};

/** Standard normal via Box-Muller — misses should cluster near the pot, not
    spread uniformly, so near-misses rattle the jaws like a human's would. */
function gauss(){
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** One cushion bounce, then clamp — good enough for judging a leave. */
function reflect1D(p, lim){
    if (p > lim) p = 2 * lim - p;
    else if (p < -lim) p = -2 * lim - p;
    return Math.max(-lim, Math.min(lim, p));
}

/**
 * The AI opponent: picks a pot (or bank) with AimAssist, degrades it by
 * difficulty, chooses a tip contact (follow/stop/draw) for position, and
 * plays it with its own visible cue stick — a slow eased backswing whose
 * length matches the shot's power, a beat at the top, then a forward stroke
 * at power-scaled speed that fires the cue ball the moment the tip lands.
 * With no pot available it breaks a still-racked cluster, sprays, or plays a
 * positional safety, by difficulty; given ball in hand it samples cue-ball
 * spots and takes the one with the best shot on offer.
 */
class AIPlayer {
    constructor(game){
        this.game = game;
        this.profile = PROFILES.medium;
        this.state = 'idle';  // idle | think | pullback | pause | strike
        this.onShot = null;   // set by MatchManager: fires the moment the tip lands
        this.plan = null;
        this.pull = 0;

        this.group = new THREE.Group();  // at the ball centre, yawed to the aim
        this.pitch = new THREE.Group();  // elevation to clear rails/balls behind
        this.stick = new THREE.Group();  // backswing offset
        this.group.add(this.pitch);
        this.pitch.add(this.stick);
        buildStickMeshes(this.stick);
        this.group.visible = false;
        game.scene.add(this.group);
    }

    setDifficulty(level){
        this.profile = PROFILES[level] || PROFILES.medium;
    }

    get busy(){
        return this.state !== 'idle';
    }

    /** Plan a shot at one of `targets` and start the stroke sequence.
        `opponents` are the other side's balls (for judging safeties);
        `tableOpen` allows the full-power cluster break. */
    beginTurn(targets, opponents = [], tableOpen = false){
        this.plan = this.planShot(targets, opponents, tableOpen);
        this.pull = 0;
        this.timer = this.profile.think;
        this.state = this.plan ? 'think' : 'idle';
        // Show the chosen tip contact on the spin pad as the AI settles in —
        // the same control the player uses, moving in real time.
        if (this.plan){
            this.game.gameState.spinControl.setSpin(0, this.plan.spinY || 0);
        }
    }

    cancel(){
        this.state = 'idle';
        this.group.visible = false;
    }

    planShot(targets, opponents, tableOpen){
        // One best shot per target ball (findBest already falls back to rail
        // shots and one-cushion banks), so easy mode has a pool to pick from.
        const assist = this.game.gameState.aimAssist;
        const shots = [];
        for (const ball of targets){
            const s = assist.findBest([ball]);
            if (s) shots.push(s);
        }

        let plan = null;
        if (shots.length){
            shots.sort((a, b) => b.score - a.score);
            const shot = this.profile.pickRandom
                ? shots[(Math.random() * shots.length) | 0]
                : shots[0];
            // A desperate best pot (long, thin, or a low-percentage bank) —
            // a disciplined level would rather play safe than donate the table.
            if (shot.score >= this.profile.minPotScore){
                plan = {
                    dir: { x: shot.aimDir.x, z: shot.aimDir.z },
                    impulse: shot.power * MAX_IMPULSE,
                    errMult: 1,
                    spinY: this.chooseSpin(shot, targets),
                };
            }
        }
        if (!plan) plan = this.planNoPot(targets, opponents, tableOpen);
        if (!plan) return null;

        // Execution error: rotate the aim, scale the power.
        const err = gauss() * this.profile.aimErrDeg * plan.errMult * Math.PI / 180;
        const cp = Math.cos(err), sp = Math.sin(err);
        plan.dir = {
            x: plan.dir.x * cp - plan.dir.z * sp,
            z: plan.dir.x * sp + plan.dir.z * cp,
        };
        plan.impulse = Math.min(MAX_IMPULSE,
            Math.max(0.1, plan.impulse * (1 + gauss() * this.profile.powerErr)));

        return plan;
    }

    /** Pick the tip contact for a pot: predict where each option leaves the
        cue ball — the same slide/grab model the cue ball itself runs — and
        keep the one that avoids following it into a pocket ('safe') and, at
        'full', leaves the best shot on the next ball. */
    chooseSpin(shot, targets){
        const style = this.profile.spinPlay;
        if (style === 'none') return 0;

        const assist = this.game.gameState.aimAssist;
        const q = shot.cuePath[0], g = shot.cuePath[1];
        const dCue = Math.hypot(g.x - q.x, g.z - q.z);
        if (dCue < 1e-3) return 0;
        const dir = { x: (g.x - q.x) / dCue, z: (g.z - q.z) / dCue };

        const v0 = (shot.power * MAX_IMPULSE / Ball.MASS) * SETTLE;
        const vcSq = v0 * v0 - A * dCue;
        if (vcSq <= 0.04) return 0;
        const vc = Math.sqrt(vcSq);
        const cos2 = shot.cut * shot.cut;
        const sin2 = 1 - cos2;

        // What's left to shoot at after this ball drops (the 8 when it was
        // the last of the group) — position play aims at that.
        let next = targets.filter(b => b !== shot.ball && !b.fallen);
        if (!next.length && shot.ball.id !== 8){
            const eight = this.game.balls.find(b => b.id === 8 && !b.fallen);
            if (eight) next = [eight];
        }

        const options = style === 'safe' ? [0, -0.35, -0.7]
                                         : [-0.7, -0.35, 0, 0.35, 0.7];
        const cue = this.game.cueball;
        let bestY = 0, bestScore = -Infinity;
        for (const y of options){
            // Tip offset sets ωR/v; the cloth erodes it toward natural roll
            // over the approach, then the grab converts what survives.
            const k0 = TIP_K * y;
            const erode = SLIP_DECEL * dCue / Math.max(0.2, v0 * vc);
            const k = k0 < 1 ? Math.min(1, k0 + erode) : Math.max(1, k0 - erode);
            const spinTerm = Math.max(-SPIN_CAP,
                Math.min(SPIN_CAP, ROLL_GAIN * k * vc * cos2));
            const vAfter = vc * sin2 + spinTerm; // along the shot line after the grab
            const run = Math.sign(vAfter) * vAfter * vAfter / A;
            const rx = reflect1D(g.x + dir.x * run, RAIL_X);
            const rz = reflect1D(g.z + dir.z * run, RAIL_Z);

            let score = -0.05 * Math.abs(y); // prefer the natural stroke on ties
            // Never follow (or screw) the cue toward a pocket mouth.
            for (const p of assist.pockets){
                if (Math.hypot(rx - p.x, rz - p.z) < 0.16) score -= 5;
            }
            if (style === 'full' && next.length){
                const saved = cue.mesh.position.clone();
                const wasFallen = shot.ball.fallen;
                cue.mesh.position.set(rx, Ball.RADIUS, rz);
                shot.ball.fallen = true; // it will be in the pocket
                const reply = assist.findBest(next);
                shot.ball.fallen = wasFallen;
                cue.mesh.position.copy(saved);
                if (reply) score += 3 * reply.score;
            }
            if (score > bestScore){ bestScore = score; bestY = y; }
        }
        return bestY;
    }

    /** Nothing pottable: break an unbroken rack, else defend by difficulty.
        When every direct line to a legal ball is blocked, kick — bank the cue
        ball off a cushion to reach one — rather than foul on purpose; only
        with no kick on either does the AI accept the foul and blast through. */
    planNoPot(targets, opponents, tableOpen){
        if (tableOpen){
            const b = this.planBreak();
            if (b) return b;
        }

        if (Math.random() >= this.profile.sprayChance){
            const s = this.planSafety(targets, opponents);
            if (s) return s;
        }
        return this.planSpray(targets)
            || this.planKick(targets)
            || this.planSpray(targets, false);
    }

    /** A still-clustered rack (a break, or a barely-touched one after a foul):
        the proper play at every level is to smash it open at full power. */
    planBreak(){
        const balls = this.game.balls.filter(b => b.id !== 0 && !b.fallen);
        if (balls.length < 8) return null;

        let cx = 0, cz = 0;
        for (const b of balls){ cx += b.mesh.position.x; cz += b.mesh.position.z; }
        cx /= balls.length; cz /= balls.length;

        const packed = balls.filter(b =>
            Math.hypot(b.mesh.position.x - cx, b.mesh.position.z - cz) < 0.3);
        if (packed.length < 8) return null;

        // Drive through the ball of the cluster nearest the cue — the apex,
        // off a fresh rack — so the full blow lands in the pack.
        const cue = this.game.cueball.mesh.position;
        let apex = null, bestD = Infinity;
        for (const b of packed){
            const d = Math.hypot(b.mesh.position.x - cue.x, b.mesh.position.z - cue.z);
            if (d < bestD){ bestD = d; apex = b; }
        }

        return {
            dir: {
                x: (apex.mesh.position.x - cue.x) / bestD,
                z: (apex.mesh.position.z - cue.z) / bestD,
            },
            impulse: MAX_IMPULSE,
            errMult: 1,
        };
    }

    /** Spray and pray: pick a legal ball and hit it as hard as possible —
        wherever everything ends up is where it ends up. Only balls the cue
        can actually reach first count; with `requireClear` off (the last
        resort once kicks have failed too) it blasts through blockers. */
    planSpray(targets, requireClear = true){
        const assist = this.game.gameState.aimAssist;
        const cue = this.game.cueball;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const live = targets.filter(b => {
            if (b.fallen) return false;
            if (!requireClear) return true;
            const dx = b.mesh.position.x - Q.x;
            const dz = b.mesh.position.z - Q.z;
            const d = Math.hypot(dx, dz);
            if (d < D + 0.01) return true; // frozen to the cue — trivially first
            return !assist.sweepBlocked(Q, { x: dx / d, z: dz / d }, d - D, [cue, b]);
        });
        if (!live.length) return null;
        const ball = live[(Math.random() * live.length) | 0];
        const dx = ball.mesh.position.x - Q.x;
        const dz = ball.mesh.position.z - Q.z;
        const d = Math.hypot(dx, dz) || 1;
        return { dir: { x: dx / d, z: dz / d }, impulse: MAX_IMPULSE, errMult: 1 };
    }

    /** One-cushion kick: mirror each legal ball across each cushion line and
        aim the cue at the image, so it banks off the rail into the ball. Both
        legs must be clear; the shortest route wins (least roll = least error).
        Paced to arrive with modest speed, not to smash. The bigger errMult is
        the kick's own difficulty — the base aim error already scales with the
        AI level, so hard/pro find the ball far more often than easy/medium. */
    planKick(targets){
        const assist = this.game.gameState.aimAssist;
        const cue = this.game.cueball;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };

        let best = null;
        for (const ball of targets){
            if (ball.fallen) continue;
            const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
            for (const cushion of assist.cushions){
                const M = { x: C.x, z: C.z };
                if (cushion.axis === 'z') M.z = 2 * cushion.v - C.z;
                else M.x = 2 * cushion.v - C.x;

                let ux = M.x - Q.x, uz = M.z - Q.z;
                const distQM = Math.hypot(ux, uz);
                if (distQM < 1e-6) continue;
                ux /= distQM; uz /= distQM;

                // Where the cue ball meets the cushion — it must lie between
                // the cue and the image, on the rail proper (a mouth swallows
                // the ball: corners at the rail ends, the middles at x ≈ 0).
                let tC;
                if (cushion.axis === 'z'){
                    if (Math.abs(uz) < 1e-6) continue;
                    tC = (cushion.v - Q.z) / uz;
                } else {
                    if (Math.abs(ux) < 1e-6) continue;
                    tC = (cushion.v - Q.x) / ux;
                }
                if (tC <= 0.05 || tC >= distQM) continue;
                const H = { x: Q.x + ux * tC, z: Q.z + uz * tC };
                if (cushion.axis === 'z' &&
                    (Math.abs(H.x) > Table.LENGTH / 2 - 0.1 || Math.abs(H.x) < 0.12)) continue;
                if (cushion.axis === 'x' && Math.abs(H.z) > Table.WIDTH / 2 - 0.1) continue;

                let vx = C.x - H.x, vz = C.z - H.z;
                const leg2 = Math.hypot(vx, vz);
                if (leg2 < D) continue;
                vx /= leg2; vz /= leg2;

                if (assist.sweepBlocked(Q, { x: ux, z: uz }, tC, [cue, ball])) continue;
                if (assist.sweepBlocked(H, { x: vx, z: vz }, leg2 - D, [cue, ball])) continue;

                // Work the pace backwards: arrive at ~0.5 m/s, the cushion
                // keeps RAIL_KEEP of the speed, cloth eats A·d over each leg.
                const vAfter = Math.sqrt(0.25 + A * (leg2 - D));
                const vAtRail = vAfter / RAIL_KEEP;
                const v0 = Math.sqrt(vAtRail * vAtRail + A * tC);
                const impulse = Math.min(MAX_IMPULSE, v0 * Ball.MASS / SETTLE);

                const score = 1 / (1 + tC + leg2);
                if (!best || score > best.score){
                    best = { dir: { x: ux, z: uz }, impulse, errMult: 1.6, score };
                }
            }
        }
        return best;
    }

    /** Positional safety: try full straight hits on each reachable legal ball
        at a few paces, roughly predict where the cue and object ball come to
        rest, and keep the candidate that leaves the opponent the weakest best
        shot (judged by the same findBest they would use). */
    planSafety(targets, opponents){
        const assist = this.game.gameState.aimAssist;
        const cue = this.game.cueball;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };

        const candidates = [];
        for (const ball of targets){
            if (ball.fallen) continue;
            const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
            let ux = C.x - Q.x, uz = C.z - Q.z;
            const d = Math.hypot(ux, uz);
            if (d < D + 0.01) continue;
            ux /= d; uz /= d;

            // The cue must reach the contact unobstructed.
            if (assist.sweepBlocked(Q, { x: ux, z: uz }, d - D, [cue, ball])) continue;

            for (const impulse of [0.35, 0.55, 0.8]){
                // Launch speed settles, cloth eats v² over the approach.
                const v0 = (impulse / Ball.MASS) * SETTLE;
                const vcSq = v0 * v0 - A * (d - D);
                if (vcSq < 0.09) continue; // must arrive with real pace — legal contact
                const vc = Math.sqrt(vcSq);

                // Full hit: the object ball takes most of it and rolls out;
                // the cue follows through a short distance behind it.
                const vOb = SLIDE_KEEP * vc;
                const dOb = vOb * vOb / A;
                const ex = reflect1D(C.x + ux * dOb, RAIL_X);
                const ez = reflect1D(C.z + uz * dOb, RAIL_Z);
                const dCue = (ROLL_GAIN * vc) * (ROLL_GAIN * vc) / A;
                const rx = reflect1D(C.x - ux * D + ux * dCue, RAIL_X);
                const rz = reflect1D(C.z - uz * D + uz * dCue, RAIL_Z);

                // Score the leave with the opponent's own shot search.
                const savedCue = cue.mesh.position.clone();
                const savedBall = ball.mesh.position.clone();
                cue.mesh.position.set(rx, Ball.RADIUS, rz);
                ball.mesh.position.set(ex, Ball.RADIUS, ez);
                const reply = assist.findBest(opponents);
                cue.mesh.position.copy(savedCue);
                ball.mesh.position.copy(savedBall);

                candidates.push({
                    dir: { x: ux, z: uz },
                    impulse,
                    errMult: this.profile.safetyErrMult,
                    score: reply ? -reply.score : 1,
                });
            }
        }
        if (!candidates.length) return null;

        candidates.sort((a, b) => b.score - a.score);
        // Lower levels can't tell their top few safeties apart — any of the
        // pool looks equally good to them.
        const pool = candidates.slice(0, Math.min(this.profile.safetyPool, candidates.length));
        return pool[(Math.random() * pool.length) | 0];
    }

    /** Ball in hand: sample legal cue-ball spots, keep the one offering the
        best shot on a legal target. More samples = better placement sense. */
    chooseBallInHand(targets){
        const assist = this.game.gameState.aimAssist;
        const cue = this.game.cueball;
        const saved = cue.mesh.position.clone();

        const legalSpot = () => {
            for (let t = 0; t < 40; t++){
                const x = (Math.random() * 2 - 1) * RAIL_X;
                const z = (Math.random() * 2 - 1) * RAIL_Z;
                const clear = this.game.balls.every(b =>
                    b === cue || b.fallen ||
                    Math.hypot(b.mesh.position.x - x, b.mesh.position.z - z) > D + 0.002);
                if (clear) return { x, z };
            }
            return null;
        };

        let best = null;
        for (let i = 0; i < this.profile.bihSamples; i++){
            const spot = legalSpot();
            if (!spot) continue;
            cue.mesh.position.set(spot.x, Ball.RADIUS, spot.z);
            const s = assist.findBest(targets);
            const score = s ? s.score : -1;
            if (!best || score > best.score) best = { spot, score };
        }
        cue.mesh.position.copy(saved);
        if (!best) return;

        const { x, z } = best.spot;
        cue.rigidBody.velocity.set(0, 0, 0);
        cue.rigidBody.angularVelocity.set(0, 0, 0);
        cue.rigidBody.position.set(x, Ball.RADIUS, z);
        cue.rigidBody.sleep();
        cue.mesh.position.set(x, Ball.RADIUS, z);
    }

    /** Keep the stick addressed to the cue ball along the planned aim, lifted
        just enough to clear whatever sits behind (same rule as the player's
        stick), with the current backswing applied. */
    poseStick(){
        const ballPos = this.game.cueball.mesh.position;
        const dir = this.plan.dir;

        this.group.position.copy(ballPos);
        // group +Z is backwards after this yaw, so forward lands on `dir`.
        this.group.rotation.y = Math.atan2(-dir.x, -dir.z);

        const bx = -dir.x, bz = -dir.z;
        const constraints = gatherStickConstraints(this.game, bx, bz, ballPos);
        let elev = 0;
        for (const c of constraints){
            const n = Math.atan((c.H - Ball.RADIUS) / c.s);
            if (n > elev) elev = n;
        }
        this.pitch.rotation.x = -elev;

        // Address the planned contact point (the spin pad mirrors it), with
        // the backswing behind it.
        const cy = (this.plan.spinY || 0) * 0.7 * Ball.RADIUS;
        const surf = Math.sqrt(Math.max(Ball.RADIUS * Ball.RADIUS - cy * cy, 1e-6));
        this.stick.position.set(0, cy, surf + TIP_GAP + this.pull);
    }

    update(dt){
        if (this.state === 'idle') return;
        if (!this.plan){ this.cancel(); return; }

        switch (this.state){
            case 'think':
                // Sighting the shot — the stick rests at address.
                this.timer -= dt;
                if (this.timer <= 0){
                    this.pullTarget = Math.max(0.06, (this.plan.impulse / MAX_IMPULSE) * MAX_PULL);
                    this.timer = 0;
                    this.state = 'pullback';
                }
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
                    // Re-assert the planned tip contact (the pad is still
                    // interactive) and strike.
                    this.game.cueball.setSpin(0, this.plan.spinY || 0);
                    this.game.cueball.hitDir(this.plan.dir, this.plan.impulse);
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
