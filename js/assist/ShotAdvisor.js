import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { railRebound } from '../physics/Cushion.js';
import { MAX_IMPULSE, BREAK_SCALE, SETTLE, ROLL_LOSS, SLIDE_KEEP, ROLL_GAIN, SLIDE_GRIP,
         TIP_K, SLIP_DECEL, SPIN_CAP, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { isCloth } from '../physics/mode.js';
import { ballCollision } from '../physics/Cloth.js';
import { cueAt, strengthFor, spinVector, rest as clothRest, bankOut, rollSpeedFor } from '../physics/ClothPath.js';

const D = Ball.RADIUS * 2;
const STILL = { x: 0, y: 0, z: 0 };

// Coach thresholds. Pot scores run ~0.02 (long, thin or a bank) to ~0.7
// (short and straight):
//   POT_SOLID     above this, just shoot it.
//   POT_RISKY     below this, a safety is usually better.
//   POSITION_OK   a middling pot is worth it if it leaves this good a shot.
//   SAFETY_WORTH  a safety scoring below this gives the table away anyway.
// Separate from the AI's minPotScore: pro backs itself on anything, which is
// not good advice.
const POT_SOLID = 0.12, POT_RISKY = 0.045;
const POSITION_OK = 0.08, SAFETY_WORTH = -0.15;

/** One cushion bounce, then clamp: good enough for judging a leave. */
function reflect1D(p, lim){
    if (p > lim) p = 2 * lim - p;
    else if (p < -lim) p = -2 * lim - p;
    return Math.max(-lim, Math.min(lim, p));
}

/** The speed whose roll-out is `s` metres (inverts Ball.rollDistance). */
function speedForRun(s){
    if (s <= 0) return 0;
    let lo = 0, hi = 20;
    for (let i = 0; i < 40; i++){
        const mid = (lo + hi) / 2;
        if (Ball.rollDistance(mid) < s) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
}

/** Whether a ball centre arriving at (x, z) on a rail line is in a pocket
    mouth rather than against a cushion (`short`: the short rail line). */
function inMouth(x, z, short, mouths){
    if (short) return Math.abs(z) > mouths.short;
    const ax = Math.abs(x);
    return ax < mouths.side || ax > mouths.corner;
}

/** Whether a ball running straight from p along unit `dir` for `run` metres
    reaches a rail line in a pocket mouth. */
function runsIntoPocket(p, dir, run, mouths){
    const tx = dir.x > 0 ? (RAIL_X - p.x) / dir.x : dir.x < 0 ? (-RAIL_X - p.x) / dir.x : Infinity;
    const tz = dir.z > 0 ? (RAIL_Z - p.z) / dir.z : dir.z < 0 ? (-RAIL_Z - p.z) / dir.z : Infinity;
    const t = Math.max(0, Math.min(tx, tz));
    return run > t && inMouth(p.x + dir.x * t, p.z + dir.z * t, tx < tz, mouths);
}

/** Where a ball rolling from p at (vx, vz) comes to rest on an otherwise
    empty table: the cloth's own roll-out law, off up to four cushions
    bounced by the same model as the table. The other balls are ignored.
    With `mouths`, a path that reaches a rail line in a pocket mouth stops
    there with `pocketed` set. */
function rollRest(p, vx, vz, mouths = null){
    let x = p.x, z = p.z, v = Math.hypot(vx, vz);
    if (v < 1e-6) return { x, z };
    let dx = vx / v, dz = vz / v;
    for (let leg = 0; leg < 5; leg++){
        const run = Ball.rollDistance(v);
        const tx = dx > 0 ? (RAIL_X - x) / dx : dx < 0 ? (-RAIL_X - x) / dx : Infinity;
        const tz = dz > 0 ? (RAIL_Z - z) / dz : dz < 0 ? (-RAIL_Z - z) / dz : Infinity;
        const t = Math.max(0, Math.min(tx, tz));
        if (run <= t) return { x: x + dx * run, z: z + dz * run };
        x += dx * t; z += dz * t;
        if (mouths && inMouth(x, z, tx < tz, mouths)) return { x, z, pocketed: true };
        const n = tx < tz ? { x: -Math.sign(dx), z: 0 } : { x: 0, z: -Math.sign(dz) };
        const out = railRebound({ x: dx, z: dz }, speedForRun(run - t), n);
        if (!out) return { x, z };
        v = out.speed; dx = out.dir.x; dz = out.dir.z;
    }
    return { x: Math.max(-RAIL_X, Math.min(RAIL_X, x)), z: Math.max(-RAIL_Z, Math.min(RAIL_Z, z)) };
}

/**
 * The shot brain shared by the AI and the coach, always at full strength: it
 * generates and ranks pots (via AimAssist), safeties, kicks, sprays and
 * breaks, and predicts roughly where the balls stop. AIPlayer adds the
 * difficulty; the coach adds the explanation.
 *
 * Rest predictions are analytic (`rollRest` for position, a one-cushion
 * `reflect1D` for safeties), good enough to rank leaves. PositionSearch runs
 * the real physics when exactness matters.
 */
class ShotAdvisor {
    constructor(game){
        this.game = game;
    }

    get assist(){
        return this.game.gameState.aimAssist;
    }

    /* ---------- Candidate generation ---------- */

    /** The best shot on each target ball, best first. findBest already falls
        back to rail shots and one-cushion banks, so this is the full pot menu. */
    potCandidates(targets){
        const shots = [];
        for (const ball of targets){
            const s = this.assist.findBest([ball]);
            if (s) shots.push(s);
        }
        shots.sort((a, b) => b.score - a.score);
        return shots;
    }

    /** Pick the tip height and pace for a pot. Each option's leave is
        predicted with the cue ball's own slide/grab model; 'safe' avoids
        following into a pocket, 'analytic' also scores the shot left on the
        next ball and tries firmer paces. Side english is left to the shadow
        search. Returns { x, y, power, rest, next }.

        `nextBalls` is what the shooter is on after the pot; without it, any
        other target and then the 8. */
    choosePosition(shot, targets, style, nextBalls = null){
        const none = { x: 0, y: 0, power: shot.power, rest: null, next: null };
        if (style === 'none') return none;
        if (style === 'full') style = 'analytic'; // what advise() asks for
        if (isCloth()) return this.choosePositionCloth(shot, targets, style, nextBalls);

        const assist = this.assist;
        const q = shot.cuePath[0], g = shot.cuePath[1];
        const dCue = Math.hypot(g.x - q.x, g.z - q.z);
        if (dCue < 1e-3) return none;
        const dir = { x: (g.x - q.x) / dCue, z: (g.z - q.z) / dCue };
        // What the impact leaves the cue per unit of contact speed: the object
        // ball takes (1+e)/2 of the closing speed along the line of centres,
        // the rest carries on down the tangent line and grips at SLIDE_GRIP.
        const bp = shot.ball.mesh.position;
        const nLen = Math.hypot(bp.x - g.x, bp.z - g.z) || 1;
        const nx = (bp.x - g.x) / nLen, nz = (bp.z - g.z) / nLen;
        const cosT = Math.max(0, dir.x * nx + dir.z * nz);
        const rest = this.game.world.defaultContactMaterial.restitution;
        const j = 0.5 * (1 + rest) * cosT;
        const stun = { x: SLIDE_GRIP * (dir.x - j * nx), z: SLIDE_GRIP * (dir.z - j * nz) };

        const next = this.nextAfter(shot, targets, nextBalls);

        const tips = style === 'safe' ? [0, -0.35, -0.7] : [-0.7, -0.35, 0, 0.35, 0.7];
        // 'safe' plays the pot's own pace; 'analytic' also tries firmer
        // strokes for shape, each capped at a full stroke.
        const powers = [];
        for (const m of (style === 'analytic' ? [1, 1.4, 1.9] : [1])){
            const p = Math.min(1, shot.power * m);
            if (!powers.includes(p)) powers.push(p);
        }

        const cue = this.game.cueball;
        const mouths = Table.mouths(this.game.mode);
        let best = { ...none, score: -Infinity };
        powers.forEach((power, pi) => {
            const v0 = (power * MAX_IMPULSE / Ball.MASS) * SETTLE;
            const vcSq = v0 * v0 - ROLL_LOSS * dCue;
            if (vcSq <= 0.04) return;
            const vc = Math.sqrt(vcSq);
            for (const y of tips){
                // Tip offset sets ωR/v; the cloth erodes it toward natural roll
                // over the approach, the impact rubs a little off, then the
                // grab converts what survives.
                const k0 = TIP_K * y;
                const erode = SLIP_DECEL * dCue / Math.max(0.2, v0 * vc);
                const k = k0 < 1 ? Math.min(1, k0 + erode) : Math.max(1, k0 - erode);
                const spinTerm = Math.max(-SPIN_CAP,
                    Math.min(SPIN_CAP, ROLL_GAIN * Ball.impactSpin(k, vc, cosT, rest) * vc));
                // Cue velocity after the grab: the tangent line, bent forward
                // (follow) or back (draw) along the shot line by the spin.
                const ax = vc * stun.x + spinTerm * dir.x;
                const az = vc * stun.z + spinTerm * dir.z;
                const { x: rx, z: rz, pocketed } = rollRest(g, ax, az, mouths);

                // Prefer the natural stroke and the softer pace on ties.
                let score = -0.05 * Math.abs(y) - 0.03 * pi;
                // Never send the cue into a pocket on the way, or let it
                // finish by a pocket mouth.
                if (pocketed) score -= 5;
                for (const p of assist.pockets){
                    if (Math.hypot(rx - p.x, rz - p.z) < 0.16) score -= 5;
                }
                let reply = null;
                if (style === 'analytic' && next.length){
                    const saved = cue.mesh.position.clone();
                    const wasFallen = shot.ball.fallen;
                    cue.mesh.position.set(rx, Ball.RADIUS, rz);
                    shot.ball.fallen = true; // it will be in the pocket
                    reply = assist.findBest(next);
                    shot.ball.fallen = wasFallen;
                    cue.mesh.position.copy(saved);
                    if (reply) score += 3 * reply.score;
                }
                if (score > best.score){
                    best = { x: 0, y, power, rest: { x: rx, z: rz }, next: reply, score };
                }
            }
        });
        return best.score === -Infinity ? none : best;
    }

    /** What's left to shoot at after `shot`'s ball drops: `nextBalls` if
        given, else the other targets, then the 8. */
    nextAfter(shot, targets, nextBalls){
        if (nextBalls) return nextBalls.filter(b => !b.fallen);
        let next = targets.filter(b => b !== shot.ball && !b.fallen);
        if (!next.length && shot.ball.id !== 8){
            const eight = this.game.balls.find(b => b.id === 8 && !b.fallen);
            if (eight) next = [eight];
        }
        return next;
    }

    /** choosePosition for the new physics: for each tip, the stroke that
        still gives the pot its contact pace (an off-centre hit leaves
        slower, draw wears off on the way), the cue ball's slide and spin to
        the contact, the game's own impact (Cloth.ballCollision), then its
        slide, roll and cushions to rest (ClothPath.rest). */
    choosePositionCloth(shot, targets, style, nextBalls){
        const none = { x: 0, y: 0, power: shot.power, rest: null, next: null };
        const q = shot.cuePath[0], g = shot.cuePath[1];
        const dCue = Math.hypot(g.x - q.x, g.z - q.z);
        if (dCue < 1e-3 || !shot.vContact) return none;
        const dir = { x: (g.x - q.x) / dCue, z: (g.z - q.z) / dCue };
        const C = { x: shot.ball.mesh.position.x, z: shot.ball.mesh.position.z };
        const next = this.nextAfter(shot, targets, nextBalls);

        const assist = this.assist;
        const cue = this.game.cueball;
        const mouths = Table.mouths(this.game.mode);
        const tips = style === 'safe' ? [0, -0.5, -1] : [-1, -0.5, 0, 0.5, 1];
        const mults = style === 'analytic' ? [1, 1.4, 1.9] : [1];
        let best = { ...none, score: -Infinity };
        for (const y of tips){
            const base = strengthFor(shot.vContact, { x: 0, y }, dCue);
            if (base > MAX_IMPULSE) continue;    // this tip can't make the pace
            const tried = [];
            mults.forEach((m, pi) => {
                const strength = Math.min(MAX_IMPULSE, base * m);
                if (tried.includes(strength)) return;
                tried.push(strength);
                const at = cueAt(strength, { x: 0, y }, dCue);
                if (!at || at.v < 0.05) return;
                const hit = ballCollision(g, { x: dir.x * at.v, y: 0, z: dir.z * at.v },
                                          spinVector(dir.x, dir.z, at.wR), C, STILL, STILL);
                if (!hit) return;
                const { x: rx, z: rz, pocketed } = clothRest(g, hit.v1, hit.w1, mouths);

                // Prefer the natural stroke and the softer pace on ties.
                let score = -0.05 * Math.abs(y) - 0.03 * pi;
                // Never send the cue into a pocket on the way, or let it
                // finish by a pocket mouth.
                if (pocketed) score -= 5;
                for (const p of assist.pockets){
                    if (Math.hypot(rx - p.x, rz - p.z) < 0.16) score -= 5;
                }
                let reply = null;
                if (style === 'analytic' && next.length){
                    const saved = cue.mesh.position.clone();
                    const wasFallen = shot.ball.fallen;
                    cue.mesh.position.set(rx, Ball.RADIUS, rz);
                    shot.ball.fallen = true; // it will be in the pocket
                    reply = assist.findBest(next);
                    shot.ball.fallen = wasFallen;
                    cue.mesh.position.copy(saved);
                    if (reply) score += 3 * reply.score;
                }
                if (score > best.score){
                    best = { x: 0, y, power: strength / MAX_IMPULSE, rest: { x: rx, z: rz }, next: reply, score };
                }
            });
        }
        return best.score === -Infinity ? none : best;
    }

    /** A still-clustered rack (a break, or a barely-touched one after a foul):
        the proper play at every level is to smash it open at full power. */
    planBreak(mustHit = null){
        const balls = this.game.balls.filter(b => b.id !== 0 && !b.fallen);
        if (balls.length < 8) return null;

        let cx = 0, cz = 0;
        for (const b of balls){ cx += b.mesh.position.x; cz += b.mesh.position.z; }
        cx /= balls.length; cz /= balls.length;

        const packed = balls.filter(b =>
            Math.hypot(b.mesh.position.x - cx, b.mesh.position.z - cz) < 0.3);
        if (packed.length < 8) return null;

        // Drive through the ball that must be hit first (9-ball's 1), else
        // the one nearest the cue (the apex of a fresh rack).
        const cue = this.game.cueball.mesh.position;
        let apex = null, bestD = Infinity;
        if (mustHit && packed.includes(mustHit)){
            apex = mustHit;
            bestD = Math.hypot(apex.mesh.position.x - cue.x, apex.mesh.position.z - cue.z);
        } else {
            for (const b of packed){
                const d = Math.hypot(b.mesh.position.x - cue.x, b.mesh.position.z - cue.z);
                if (d < bestD){ bestD = d; apex = b; }
            }
        }

        const dir = {
            x: (apex.mesh.position.x - cue.x) / bestD,
            z: (apex.mesh.position.z - cue.z) / bestD,
        };
        return {
            kind: 'break', ball: apex, dir,
            // A break gets the same extra power the player's bar unlocks.
            impulse: MAX_IMPULSE * BREAK_SCALE,
            maxImpulse: MAX_IMPULSE * BREAK_SCALE,
            errMult: 1,
            cuePath: [{ x: cue.x, z: cue.z },
                      { x: apex.mesh.position.x - dir.x * D,
                        z: apex.mesh.position.z - dir.z * D }],
        };
    }

    /** Spray: hit a legal ball as hard as possible. Only balls the cue can
        reach first count, unless `requireClear` is off (the last resort). */
    planSpray(targets, requireClear = true){
        const assist = this.assist;
        const cue = this.game.cueball;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const live = targets.filter(b => {
            if (b.fallen) return false;
            if (!requireClear) return true;
            const dx = b.mesh.position.x - Q.x;
            const dz = b.mesh.position.z - Q.z;
            const d = Math.hypot(dx, dz);
            if (d < D + 0.01) return true; // frozen to the cue ball
            return !assist.sweepBlocked(Q, { x: dx / d, z: dz / d }, d - D, [cue, b]);
        });
        if (!live.length) return null;
        const ball = live[(Math.random() * live.length) | 0];
        const dx = ball.mesh.position.x - Q.x;
        const dz = ball.mesh.position.z - Q.z;
        const d = Math.hypot(dx, dz) || 1;
        const dir = { x: dx / d, z: dz / d };
        return {
            kind: 'spray', ball, clear: requireClear, dir,
            impulse: MAX_IMPULSE, errMult: 1,
            cuePath: [Q, { x: ball.mesh.position.x - dir.x * D,
                           z: ball.mesh.position.z - dir.z * D }],
        };
    }

    /** One-cushion kick: off each cushion, the hit point whose rebound (by
        the cushion model) runs the rolling cue ball through a legal ball's
        centre. Both legs must be clear; the shortest route wins. Paced to
        arrive softly; the larger errMult is the kick's own difficulty. */
    planKick(targets){
        const assist = this.assist;
        const cue = this.game.cueball;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };

        let best = null;
        for (const ball of targets){
            if (ball.fallen) continue;
            const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
            for (const cushion of assist.cushions){
                // The arrival pace nudges the rebound, so solve and re-pace twice.
                // Pace backwards: arrive at ~0.5 m/s, through the rubber's share
                // and the cloth's ROLL_LOSS·d over each leg.
                let kick = null, vRail = 1, impulse = 0;
                if (isCloth()){
                    ({ kick, impulse } = this.solveKickCloth(Q, C, cushion));
                } else {
                    for (let pass = 0; pass < 2; pass++){
                        kick = assist.solveBank(Q, C, cushion, vRail);
                        if (!kick) break;
                        const vAfter = Math.sqrt(0.25 + ROLL_LOSS * Math.max(0, kick.leg - D));
                        vRail = vAfter / kick.keep;
                        const v0 = Math.sqrt(vRail * vRail + ROLL_LOSS * kick.tC);
                        impulse = Math.min(MAX_IMPULSE, v0 * Ball.MASS / SETTLE);
                    }
                }
                if (!kick) continue;
                const { H, u, out, tC, leg } = kick;

                // On the rail rather than in a pocket mouth.
                if (tC <= 0.05 || leg < D) continue;
                if (cushion.axis === 'z' &&
                    (Math.abs(H.x) > Table.LENGTH / 2 - 0.1 || Math.abs(H.x) < 0.12)) continue;
                if (cushion.axis === 'x' && Math.abs(H.z) > Table.WIDTH / 2 - 0.1) continue;

                if (assist.sweepBlocked(Q, u, tC, [cue, ball])) continue;
                if (assist.sweepBlocked(kick.from || H, out, leg - D, [cue, ball])) continue;

                const score = 1 / (1 + tC + leg);
                if (!best || score > best.score){
                    best = {
                        kind: 'kick', ball, cushion: H,
                        dir: u, impulse, errMult: 1.6, score,
                        cuePath: [Q, H, C],
                    };
                }
            }
        }
        return best;
    }

    /** New physics kick off `cushion` from Q through C: the cue ball leaves
        centre-ball (sliding), may still slide into the rubber, and curves
        off it, so line and stroke are solved together. Paced to arrive at
        ~0.5 m/s. Returns { kick, impulse }, kick null if there's no line. */
    solveKickCloth(Q, C, cushion){
        const assist = this.assist;
        const n = cushion.n;
        let kick = null, impulse = 0.5 * MAX_IMPULSE;
        for (let pass = 0; pass < 3; pass++){
            const at = cueAt(impulse, { x: 0, y: 0 }, 0);
            kick = assist.solveBankCloth(Q, C, cushion, at.v, at.wR);
            if (!kick) return { kick: null, impulse };
            const need = Math.hypot(0.5, rollSpeedFor(Math.max(0, kick.leg - D)));
            let lo = 0.02, hi = MAX_IMPULSE;
            for (let i = 0; i < 30; i++){
                const mid = (lo + hi) / 2;
                const s = cueAt(mid, { x: 0, y: 0 }, 0);
                const reb = bankOut(kick.u, s.v, s.wR, kick.tC, n);
                if (!reb || reb.speed < need) lo = mid; else hi = mid;
            }
            impulse = hi;
        }
        return { kick, impulse };
    }

    /** Positional safeties, best first: try full straight hits on each
        reachable legal ball at a few paces, roughly predict where the cue and
        object ball come to rest, and rank by how weak the best shot they leave
        the opponent is (judged by the same findBest the opponent would use). */
    safetyCandidates(targets, opponents){
        const assist = this.assist;
        const cue = this.game.cueball;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };

        const mouths = Table.mouths(this.game.mode);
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
                const leave = isCloth() ? this.safetyLeaveCloth(C, ux, uz, d, impulse, mouths)
                                        : this.safetyLeave(C, ux, uz, d, impulse, mouths);
                if (!leave) continue;
                const { ex, ez, rx, rz, railOk } = leave;

                // Score the leave with the opponent's own shot search.
                const savedCue = cue.mesh.position.clone();
                const savedBall = ball.mesh.position.clone();
                cue.mesh.position.set(rx, Ball.RADIUS, rz);
                ball.mesh.position.set(ex, Ball.RADIUS, ez);
                const reply = assist.findBest(opponents);
                cue.mesh.position.copy(savedCue);
                ball.mesh.position.copy(savedBall);

                candidates.push({
                    kind: 'safety', ball,
                    dir: { x: ux, z: uz },
                    impulse,
                    errMult: 1,
                    railOk,
                    cueRest: { x: rx, z: rz },
                    objRest: { x: ex, z: ez },
                    reply,
                    cuePath: [Q, { x: C.x - ux * D, z: C.z - uz * D }],
                    objectPath: [C, { x: ex, z: ez }],
                    score: reply ? -reply.score : 1,
                });
            }
        }
        candidates.sort((a, b) => b.score - a.score);
        return candidates;
    }

    /** Where a full straight safety hit with `impulse` leaves both balls:
        object ball at (ex, ez), cue at (rx, rz), and whether either reaches
        a cushion. Null when it arrives without real pace or follows into a
        pocket. */
    safetyLeave(C, ux, uz, d, impulse, mouths){
        // Launch speed settles, cloth eats v² over the approach.
        const v0 = (impulse / Ball.MASS) * SETTLE;
        const vcSq = v0 * v0 - ROLL_LOSS * (d - D);
        if (vcSq < 0.09) return null; // must arrive with real pace
        const vc = Math.sqrt(vcSq);

        // Full hit: the object ball takes most of it and rolls out;
        // the cue follows through a short distance behind it.
        const vOb = SLIDE_KEEP * vc;
        const dOb = vOb * vOb / ROLL_LOSS;
        const ex = reflect1D(C.x + ux * dOb, RAIL_X);
        const ez = reflect1D(C.z + uz * dOb, RAIL_Z);
        const dCue = (ROLL_GAIN * vc) * (ROLL_GAIN * vc) / ROLL_LOSS;
        // A follow-through into a pocket is a scratch, not a safety.
        if (runsIntoPocket({ x: C.x - ux * D, z: C.z - uz * D }, { x: ux, z: uz }, dCue, mouths)) return null;
        const rx = reflect1D(C.x - ux * D + ux * dCue, RAIL_X);
        const rz = reflect1D(C.z - uz * D + uz * dCue, RAIL_Z);
        // Does either ball reach a cushion? 9-ball's rail rule makes a
        // safety that leaves both balls short a foul.
        const railOk = Math.abs(C.x + ux * dOb) > RAIL_X || Math.abs(C.z + uz * dOb) > RAIL_Z
                    || Math.abs(C.x - ux * D + ux * dCue) > RAIL_X
                    || Math.abs(C.z - uz * D + uz * dCue) > RAIL_Z;
        return { ex, ez, rx, rz, railOk };
    }

    /** New physics safety leave: a full centre-ball hit on the ball at C from
        `d` away along (ux, uz) with `impulse`, both balls run out with the
        cloth and cushions. Null when it scratches, pots the ball, or
        arrives without real pace. */
    safetyLeaveCloth(C, ux, uz, d, impulse, mouths){
        const at = cueAt(impulse, { x: 0, y: 0 }, d - D);
        if (!at || at.v < 0.3) return null;
        const G = { x: C.x - ux * D, z: C.z - uz * D };
        const hit = ballCollision(G, { x: ux * at.v, y: 0, z: uz * at.v },
                                  spinVector(ux, uz, at.wR), C, STILL, STILL);
        if (!hit) return null;
        const ob = clothRest(C, hit.v2, hit.w2, mouths);
        const cu = clothRest(G, hit.v1, hit.w1, mouths);
        if (ob.pocketed || cu.pocketed) return null;
        return { ex: ob.x, ez: ob.z, rx: cu.x, rz: cu.z, railOk: ob.rails > 0 || cu.rails > 0 };
    }

    /** Ball in hand: sample legal spots and keep the one with the best shot.
        Levels that play position (`style` analytic or sim) also weigh the
        leave on the next ball for the dozen best. */
    bestBallInHandSpot(targets, samples, nextFor = null, style = 'none'){
        const assist = this.assist;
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

        const cands = [];
        for (let i = 0; i < samples; i++){
            const spot = legalSpot();
            if (!spot) continue;
            cue.mesh.position.set(spot.x, Ball.RADIUS, spot.z);
            const s = assist.findBest(targets);
            cands.push({ spot, score: s ? s.score : -1, shot: s });
        }
        cands.sort((a, b) => b.score - a.score);
        let best = cands[0] || null;

        if (best && nextFor && (style === 'analytic' || style === 'sim')){
            let top = null;
            for (const c of cands.slice(0, 12)){
                if (!c.shot) continue;
                cue.mesh.position.set(c.spot.x, Ball.RADIUS, c.spot.z);
                const pos = this.choosePosition(c.shot, targets, 'analytic', nextFor(c.shot.ball));
                const total = c.score + 0.5 * (pos.next ? pos.next.score : 0);
                if (!top || total > top.total) top = { ...c, total, position: pos };
            }
            if (top) best = top;
        }

        cue.mesh.position.copy(saved);
        return best;
    }

    /* ---------- The coach: pick a plan and explain it ---------- */

    /**
     * The full recommendation for whoever is at the table. `ctx` is
     * { targets, opponents, matchPlay, tableOpen, nextFor, rules }, with the
     * legal balls for each side. With `matchPlay` false (free practice) it
     * always takes the best shot.
     */
    advise(ctx){
        const { targets, opponents = [], matchPlay = false, tableOpen = false,
                nextFor = null, rules = null } = ctx;

        if (!targets.length){
            return { kind: 'none', headline: 'Nothing legal to shoot at.', detail: '' };
        }

        if (tableOpen){
            // One legal ball only (9-ball's 1): the break has to go through it.
            const brk = this.planBreak(targets.length === 1 ? targets[0] : null);
            if (brk) return this.describeBreak(brk, rules);
        }

        const pots = this.potCandidates(targets);
        const pot = pots[0] || null;
        const position = pot
            ? this.choosePosition(pot, targets, 'full', nextFor ? nextFor(pot.ball) : null)
            : null;
        const potNext = position && position.next ? position.next.score : 0;

        // Safeties are costly, so only work them out when they could matter.
        const wantSafety = matchPlay &&
            (!pot || pot.score < POT_SOLID);
        let safeties = wantSafety ? this.safetyCandidates(targets, opponents) : [];
        // 9-ball: a safety that leaves both balls short of a cushion is a foul.
        if (rules && rules.requiresRailAfterContact) safeties = safeties.filter(s => s.railOk);
        const safety = safeties[0] || null;

        if (pot){
            const shoot =
                   pot.score >= POT_SOLID                            // simply makeable
                || !matchPlay                                        // no one to defend against
                || !safety                                           // nothing better on offer
                || (pot.score >= POT_RISKY && potNext >= POSITION_OK) // risky, but it leaves you in line
                || safety.score < SAFETY_WORTH;                       // the "safety" gifts the table anyway
            if (shoot) return this.describePot(pot, position, potNext, safety, matchPlay);
            return this.describeSafety(safety, pot);
        }

        // No pot: a safety beats a kick whenever there is one.
        if (safety) return this.describeSafety(safety, null);

        const kick = this.planKick(targets);
        if (kick) return this.describeKick(kick);

        const spray = this.planSpray(targets);
        if (spray) return this.describeSpray(spray, false);

        const desperate = this.planSpray(targets, false);
        if (desperate) return this.describeSpray(desperate, true);

        return { kind: 'none', headline: 'No legal shot found.',
                 detail: 'Nothing reachable — hit the safest ball you can and accept the foul.' };
    }

    /* ---------- Plain-English description ---------- */

    /** Name a pocket the way a player would: foot end (+x, the rack) or head
        end, left/right looking up the table from the head. */
    pocketLabel(pocket){
        const end = pocket.x > 0 ? 'foot' : 'head';
        const side = pocket.z > 0 ? 'right' : 'left';
        return pocket.corner ? `${end}-${side} corner` : `${side} middle pocket`;
    }

    /** Which way the object ball is being cut, seen down the aim line. */

    cutSide(shot){
        const a = shot.aimDir;
        const C = shot.objectPath[0], P = shot.objectPath[1];
        const ux = P.x - C.x, uz = P.z - C.z;
        const len = Math.hypot(ux, uz) || 1;
        // Positive = the object ball departs right of the cue ball's line.
        const cross = a.x * (uz / len) - a.z * (ux / len);
        return cross > 0 ? 'right' : 'left';
    }

    /** Roughly where on the table a point is, in words. */
    zoneLabel(p){
        const end = p.x > Table.LENGTH / 4 ? 'the foot end'
                  : p.x < -Table.LENGTH / 4 ? 'the head end'
                  : 'mid-table';
        if (Math.abs(p.z) > RAIL_Z - 0.13){
            return `${end}, tight to the ${p.z > 0 ? 'right' : 'left'} rail`;
        }
        if (Math.abs(p.z) < 0.12) return `${end}, up the middle`;
        return `${end}, ${p.z > 0 ? 'right' : 'left'} of centre`;
    }

    /** Follow / stop / draw, as the spin pad would read it. */
    spinLabel(y){
        if (y > 0.2) return y > 0.5 ? 'plenty of follow' : 'a touch of follow';
        if (y < -0.2) return y < -0.5 ? 'plenty of draw' : 'a touch of draw';
        return 'centre ball';
    }

    /** The whole tip position in words: height as spinLabel has it, plus
        the side, from the shooter's point of view (+x is right). */
    tipLabel(x, y){
        const height = this.spinLabel(y);
        const ax = Math.abs(x);
        if (ax < 0.2) return height;
        const side = `${ax > 0.5 ? 'plenty of' : 'a touch of'} ${x > 0 ? 'right' : 'left'} english`;
        return height === 'centre ball' ? side : `${height} with ${side}`;
    }

    power(impulse){
        return Math.round((impulse / MAX_IMPULSE) * 100);
    }

    describePot(shot, position, potNext, safety, matchPlay){
        const pocket = this.pocketLabel(shot.pocket);
        const side = this.cutSide(shot);
        const cut = shot.cutDeg;
        // The pace the position search settled on, not the bare pot pace.
        const pct = Math.round((position ? position.power : shot.power) * 100);

        let headline;
        if (shot.bank) headline = `Bank the ${shot.ball.id} into the ${pocket}.`;
        else if (shot.rail) headline = `Run the ${shot.ball.id} down the rail into the ${pocket}.`;
        else headline = `Pot the ${shot.ball.id} in the ${pocket}.`;

        const lines = [];
        if (cut <= 4){
            lines.push(`Dead straight — ~${pct}% power.`);
        } else {
            lines.push(`Cut it ${cut}° to the ${side} — strike the ${side === 'right' ? 'left' : 'right'} ` +
                       `side of the ball — at ~${pct}% power.`);
        }
        if (shot.bank){
            lines.push('It goes off the cushion first, so aim at the mirrored pocket, not the pocket.');
        }
        if (shot.rail){
            lines.push('Hugging the cushion: aim it along the rail into the jaw, not at the hole.');
        }

        if (position){
            const spin = this.spinLabel(position.y);
            if (position.next){
                lines.push(`Use ${spin} — that should leave the cue ball around ` +
                           `${this.zoneLabel(position.rest)}, on the ${position.next.ball.id}.`);
            } else if (position.rest){
                lines.push(`Use ${spin} — the cue ball should finish around ${this.zoneLabel(position.rest)}.`);
            }
        }

        if (matchPlay && shot.score < POT_SOLID){
            lines.push(safety
                ? 'Not a gimme, but it beats what a safety would leave you.'
                : 'Not a gimme, but there is no safety worth playing instead.');
        }

        return {
            kind: 'pot', shot, position,
            confidence: shot.score >= POT_SOLID ? 'good'
                      : shot.score >= POT_RISKY ? 'fair' : 'risky',
            headline,
            detail: lines.join(' '),
            aimDir: shot.aimDir,
            spinY: position ? position.y : 0,
            power: position ? position.power : shot.power,
            cuePath: shot.cuePath,
            objectPath: shot.objectPath,
            ghost: shot.cuePath[1],
            cueRest: position ? position.rest : null,
        };
    }

    describeSafety(safety, pot){
        const lines = [];
        lines.push(`Play the ${safety.ball.id} at ~${this.power(safety.impulse)}% power — a full, ` +
                   'straight hit, no pot attempt.');
        lines.push(`The cue ball should settle around ${this.zoneLabel(safety.cueRest)} ` +
                   `and the ${safety.ball.id} around ${this.zoneLabel(safety.objRest)}.`);
        if (safety.reply){
            lines.push(`Best they'd have left is the ${safety.reply.ball.id} into the ` +
                       `${this.pocketLabel(safety.reply.pocket)} — a ${safety.reply.cutDeg}° cut, so not free.`);
        } else {
            lines.push('That leaves them nothing on — they have to kick or foul.');
        }
        if (pot){
            lines.push(`You could take the ${pot.ball.id} instead, but at ${pot.cutDeg}° ` +
                       'it is a gamble that hands over the table when it misses.');
        }

        return {
            kind: 'safety', shot: safety,
            confidence: safety.reply ? 'fair' : 'good',
            headline: pot ? 'Play safe — the pot is not worth the risk.'
                          : 'No pot on. Play safe.',
            detail: lines.join(' '),
            aimDir: safety.dir,
            spinY: 0,
            power: safety.impulse / MAX_IMPULSE,
            cuePath: safety.cuePath,
            objectPath: safety.objectPath,
            ghost: safety.cuePath[1],
            cueRest: safety.cueRest,
            objRest: safety.objRest,
        };
    }

    describeKick(kick){
        return {
            kind: 'kick', shot: kick,
            confidence: 'risky',
            headline: `Snookered — kick off the cushion onto the ${kick.ball.id}.`,
            detail: `Every straight line to a legal ball is blocked. Bank the cue ball off the ` +
                    `cushion at ~${this.power(kick.impulse)}% power to reach the ${kick.ball.id}: ` +
                    'aim at the mirror image of the ball behind the rail. Making contact is the ' +
                    'whole job here — miss it and it is a foul with ball in hand against you.',
            aimDir: kick.dir,
            spinY: 0,
            power: kick.impulse / MAX_IMPULSE,
            cuePath: kick.cuePath,
            objectPath: null,
            ghost: null,
            cueRest: null,
        };
    }

    describeSpray(spray, desperate){
        return {
            kind: 'spray', shot: spray,
            confidence: 'risky',
            headline: desperate
                ? `Nothing legal is reachable — accept the foul on the ${spray.ball.id}.`
                : `No pot and no safety — hit the ${spray.ball.id} firmly.`,
            detail: desperate
                ? 'There is no clear line and no kick onto a legal ball, so this is damage ' +
                  'limitation: hit through at full power and hope the spread helps you.'
                : 'Nothing constructive is on. Hit it hard enough to scatter the pack and ' +
                  'give yourself something next visit.',
            aimDir: spray.dir,
            spinY: 0,
            power: spray.impulse / MAX_IMPULSE,
            cuePath: spray.cuePath,
            objectPath: null,
            ghost: spray.cuePath[1],
            cueRest: null,
        };
    }

    describeBreak(brk, rules = null){
        const nine = rules ? rules.id === '9ball' : false;
        return {
            kind: 'break', shot: brk,
            confidence: 'good',
            headline: 'Break: hit the pack full, at full power.',
            detail: !isCloth()
                ? `Drive straight through the ${brk.ball.id} at the front of the rack with ` +
                  'centre ball and everything you have. Spread is all that matters here.'
                : nine
                ? 'Put the cue ball on the head string about a hand\'s width off a long rail, then drive ' +
                  `square into the ${brk.ball.id} at the front with centre ball and everything you have. ` +
                  'On a tight rack the push runs through the pack and sends the far wing ball at its corner.'
                : 'Put the cue ball on the head string a few centimetres off centre and drive square into ' +
                  `the ${brk.ball.id} at the front with centre ball and everything you have. The second-row ` +
                  'balls fly back toward the side pockets and the corner balls run round the table.',
            aimDir: brk.dir,
            spinY: 0,
            power: 1,
            cuePath: brk.cuePath,
            objectPath: null,
            ghost: brk.cuePath[1],
            cueRest: null,
        };
    }
}

export { ShotAdvisor };
