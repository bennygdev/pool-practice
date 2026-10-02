import { Ball } from './Ball.js';
import { Table } from './Table.js';
import { RAIL_X, RAIL_Z } from './AimAssist.js';
import { MAX_IMPULSE, BREAK_SCALE } from './StrengthBar.js';

const D = Ball.RADIUS * 2;

// Pace model shared with AimAssist / WhiteBall: A = v² eaten per metre of roll,
// a full hit passes ~SLIDE_KEEP of the contact speed to the object ball, the
// strike itself settles to ~SETTLE of launch speed, and once the cloth grips,
// the cue's tangent-line velocity off a hit rolls on at SLIDE_GRIP and its spin
// converts to cue speed at ROLL_GAIN. TIP_K is ωR/v per unit of tip offset
// (2.5 × the 0.7 max offset), SLIP_DECEL erodes that toward natural roll over
// the approach, SPIN_CAP bounds the converted speed, RAIL_KEEP is the fraction
// of speed a ball keeps off a cushion.
const A = 0.65, SLIDE_KEEP = 0.69, SETTLE = 0.6;
const ROLL_GAIN = 2 / 7, SLIDE_GRIP = 5 / 7, TIP_K = 2.5 * 0.7, SLIP_DECEL = 5.0, SPIN_CAP = 1.2;
const RAIL_KEEP = 0.65;

// Where the coach draws the line between "shoot it" and "sit on your hands".
// Pot scores run ~0.02 (long, thin, or a bank) to ~0.7 (short and straight):
//   POT_SOLID  — above this it's a shot you should simply be making.
//   POT_RISKY  — below this it's a gamble worth trading for a safety.
//   POSITION_OK — a middling pot is still worth taking if it leaves you on
//     another ball this well.
//   SAFETY_WORTH — a "safety" scoring below this hands the table over anyway,
//     so you may as well back yourself and shoot.
// Deliberately NOT the AI's own minPotScore: pro is tuned to back itself on
// anything (see PROFILES in AIPlayer), which is bravado, not good advice.
const POT_SOLID = 0.12, POT_RISKY = 0.045;
const POSITION_OK = 0.08, SAFETY_WORTH = -0.15;

/** One cushion bounce, then clamp — good enough for judging a leave. */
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

/** Where a ball rolling from p at (vx, vz) comes to rest on an otherwise
    empty table: the cloth's own roll-out law, off up to four cushions that
    each keep RAIL_KEEP of the speed the ball reaches them with. The other
    balls are ignored. Against the real cue ball after a pot, this lands
    about twice as close as a v²/A run with a lossless bounce. */
function rollRest(p, vx, vz){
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
        v = speedForRun(run - t) * RAIL_KEEP;
        if (tx < tz) dx = -dx; else dz = -dz;
    }
    return { x: Math.max(-RAIL_X, Math.min(RAIL_X, x)), z: Math.max(-RAIL_Z, Math.min(RAIL_Z, z)) };
}

/**
 * The shot brain, shared by the AI opponent and the player's coach.
 *
 * Everything here is played at full strength: it generates and ranks the
 * candidate shots — pots (via AimAssist), positional safeties, one-cushion
 * kicks, sprays and breaks — and predicts roughly where the balls come to
 * rest. It has no notion of difficulty. AIPlayer wraps it with a profile
 * that picks worse candidates and executes them with error; the coach wraps
 * it with plain-English reasoning and asks for the best of everything.
 *
 * The rest predictions (`reflect1D` off one cushion, no ball-ball collisions
 * after the first, no side english) are good enough to RANK leaves — which is
 * all the AI ever used them for — but they are an estimate, not a simulation.
 * The coach words them as approximate and draws them as zones for that reason.
 */
class ShotAdvisor {
    constructor(game){
        this.game = game;
    }

    get assist(){
        return this.game.gameState.aimAssist;
    }

    /* ---------- Candidate generation (used by both the AI and the coach) ---------- */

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

    /** Pick the tip contact and pace for a pot: predict where each option
        leaves the cue ball — the same slide/grab model the cue ball itself
        runs — and keep the one that avoids following it into a pocket
        ('safe') and, at 'analytic', leaves the best shot on the next ball,
        trying a few firmer strokes as well as the pot's own pace. Returns
        the tip offset (x is always 0 here — side english is the shadow
        search's job), the power as a fraction of a full stroke, the
        predicted cue-ball rest and the shot that would then be on.

        `nextBalls` is what the shooter is on once `shot.ball` drops. Callers
        that know the rules pass it (9-ball: the next lowest); without it the
        8-ball reading applies: any other target, then the 8. */
    choosePosition(shot, targets, style, nextBalls = null){
        const none = { x: 0, y: 0, power: shot.power, rest: null, next: null };
        if (style === 'none') return none;
        if (style === 'full') style = 'analytic'; // the coach's old name for it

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

        // What's left to shoot at after this ball drops — position play aims
        // at that. Callers that know the rules pass it in (9-ball: the next
        // lowest); otherwise fall back to the 8-ball reading: any other
        // target, then the 8 once the group is down.
        let next;
        if (nextBalls){
            next = nextBalls.filter(b => !b.fallen);
        } else {
            next = targets.filter(b => b !== shot.ball && !b.fallen);
            if (!next.length && shot.ball.id !== 8){
                const eight = this.game.balls.find(b => b.id === 8 && !b.fallen);
                if (eight) next = [eight];
            }
        }

        const tips = style === 'safe' ? [0, -0.35, -0.7] : [-0.7, -0.35, 0, 0.35, 0.7];
        // 'safe' plays the pot's own pace; 'analytic' also tries firmer
        // strokes for shape, each capped at a full stroke.
        const powers = [];
        for (const m of (style === 'analytic' ? [1, 1.4, 1.9] : [1])){
            const p = Math.min(1, shot.power * m);
            if (!powers.includes(p)) powers.push(p);
        }

        const cue = this.game.cueball;
        let best = { ...none, score: -Infinity };
        powers.forEach((power, pi) => {
            const v0 = (power * MAX_IMPULSE / Ball.MASS) * SETTLE;
            const vcSq = v0 * v0 - A * dCue;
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
                const { x: rx, z: rz } = rollRest(g, ax, az);

                // Prefer the natural stroke and the softer pace on ties.
                let score = -0.05 * Math.abs(y) - 0.03 * pi;
                // Never follow (or screw) the cue toward a pocket mouth.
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

        // The ball to drive through: the one the rules say must be struck
        // first, if it is in the pack (9-ball's 1), else the one nearest the
        // cue — the apex off a fresh rack — so the full blow lands in the pack.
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

    /** Spray and pray: pick a legal ball and hit it as hard as possible —
        wherever everything ends up is where it ends up. Only balls the cue
        can actually reach first count; with `requireClear` off (the last
        resort once kicks have failed too) it blasts through blockers. */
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
            if (d < D + 0.01) return true; // frozen to the cue — trivially first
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

    /** One-cushion kick: mirror each legal ball across each cushion line and
        aim the cue at the image, so it banks off the rail into the ball. Both
        legs must be clear; the shortest route wins (least roll = least error).
        Paced to arrive with modest speed, not to smash. The bigger errMult is
        the kick's own difficulty — the base aim error already scales with the
        AI level, so hard/pro find the ball far more often than easy/medium. */
    planKick(targets){
        const assist = this.assist;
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
                    best = {
                        kind: 'kick', ball, cushion: H,
                        dir: { x: ux, z: uz }, impulse, errMult: 1.6, score,
                        cuePath: [Q, H, C],
                    };
                }
            }
        }
        return best;
    }

    /** Positional safeties, best first: try full straight hits on each
        reachable legal ball at a few paces, roughly predict where the cue and
        object ball come to rest, and rank by how weak the best shot they leave
        the opponent is (judged by the same findBest the opponent would use). */
    safetyCandidates(targets, opponents){
        const assist = this.assist;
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
                // Does either ball reach a cushion? 9-ball's rail rule makes a
                // safety that leaves both balls short a foul.
                const railOk = Math.abs(C.x + ux * dOb) > RAIL_X || Math.abs(C.z + uz * dOb) > RAIL_Z
                            || Math.abs(C.x - ux * D + ux * dCue) > RAIL_X
                            || Math.abs(C.z - uz * D + uz * dCue) > RAIL_Z;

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

    /** Ball in hand: sample legal cue-ball spots, keep the one offering the
        best shot on a legal target. More samples = better placement sense.
        Levels that play position (`style` analytic or sim) also weigh the
        leave on the next ball for the dozen best pots: the spot that makes
        the pot AND leaves the run-out beats the spot that merely makes the pot. */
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
     * The full recommendation for whoever is at the table, at maximum
     * strength — no difficulty degradation, ever.
     *
     * `ctx` is { targets, opponents, matchPlay, tableOpen, ballInHand }:
     * `targets` are the shooter's legal balls and `opponents` the other
     * side's, so every candidate here already respects the foul rules the
     * match enforces (right ball first, cue ball reaches it unobstructed).
     * Without an opponent (free practice) defence is meaningless, so
     * `matchPlay: false` means "always take the best shot going".
     */
    advise(ctx){
        const { targets, opponents = [], matchPlay = false, tableOpen = false,
                nextFor = null, rules = null } = ctx;

        if (!targets.length){
            return { kind: 'none', headline: 'Nothing legal to shoot at.', detail: '' };
        }

        // An untouched rack: there is nothing to think about.
        if (tableOpen){
            // One legal ball only (9-ball's 1): the break has to go through it.
            const brk = this.planBreak(targets.length === 1 ? targets[0] : null);
            if (brk) return this.describeBreak(brk);
        }

        const pots = this.potCandidates(targets);
        const pot = pots[0] || null;
        const position = pot
            ? this.choosePosition(pot, targets, 'full', nextFor ? nextFor(pot.ball) : null)
            : null;
        const potNext = position && position.next ? position.next.score : 0;

        // Safeties cost a findBest per candidate, so only work them out when
        // there is actually someone to play them against and a reason to.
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

        // No pot at all. A safety needs a straight line to a legal ball, so if
        // one exists it always beats going round the houses off a cushion.
        // (In free practice there is no safety to play — straight to the kick.)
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

    /** Name a pocket the way a player would. The table's own frame: the foot
        end (+x) is where the rack sits, the head end (-x) is where you break
        from, and left/right are as seen looking up the table from the head. */
    pocketLabel(pocket){
        const end = pocket.x > 0 ? 'foot' : 'head';
        const side = pocket.z > 0 ? 'right' : 'left';
        return pocket.corner ? `${end}-${side} corner` : `${side} middle pocket`;
    }

    /** Which way the object ball is being cut, from the shooter's own point of
        view looking down the aim line — so it reads the same wherever the
        camera happens to be. Cutting it left means striking its right side. */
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

    describeBreak(brk){
        return {
            kind: 'break', shot: brk,
            confidence: 'good',
            headline: 'Break: hit the pack full, at full power.',
            detail: `Drive straight through the ${brk.ball.id} at the front of the rack with ` +
                    'centre ball and everything you have. Spread is all that matters here.',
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

export { ShotAdvisor, MAX_IMPULSE, reflect1D,
         A, SLIDE_KEEP, SETTLE, ROLL_GAIN, TIP_K, SLIP_DECEL, SPIN_CAP, RAIL_KEEP };
