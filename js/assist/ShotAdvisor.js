import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, BREAK_SCALE, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { ballCollision } from '../physics/Cloth.js';
import { cueAt, strengthFor, spinVector, rest as clothRest, bankOut, rollSpeedFor } from '../physics/ClothPath.js';
import { playableStroke, strokeComfort } from '../physics/CueReach.js';
import { leaveValue, potChance, shotValue } from './ShotOdds.js';
import { solveBank } from './BankShots.js';

const D = Ball.RADIUS * 2;
const STILL = { x: 0, y: 0, z: 0 };

/**
 * The shot brain shared by the AI and the coach, always at full strength: it
 * generates and ranks pots (via AimAssist), safeties, kicks, sprays and
 * breaks, and predicts roughly where the balls stop. The AI adds its
 * level's errors; CoachAdvice picks a plan and explains it.
 *
 * Rest predictions are closed form (ClothPath: the table's own slide, roll
 * and cushion model, other balls ignored), good enough to rank leaves.
 * PositionSearch runs the real physics when exactness matters.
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

    /** Pick the tip height and pace for a pot. For each tip, the stroke
        that still gives the pot its contact pace (an off-centre hit leaves
        slower, draw wears off on the way), the cue ball's slide and spin to
        the contact, the game's own impact (Cloth.ballCollision), then its
        slide, roll and cushions to rest (ClothPath.rest). 'safe' avoids
        following into a pocket, 'analytic' also scores the shot left on the
        next ball (less when it leaves the cue ball awkward to cue) and tries
        firmer paces. Only tips the AI's stick can reach from here are tried,
        on the elevation it will need. Side english is left to the shadow
        search. Returns { x, y, power, rest, next, leave }.

        `nextBalls` is what the shooter is on after the pot; without it, any
        other target and then the 8. With a `judge` (an error profile, see
        ShotOdds.leaveValue) a leave is worth the pot chances it offers
        instead of the best pot's score. */
    choosePosition(shot, targets, style, nextBalls = null, judge = null){
        if (style === 'full') style = 'analytic'; // what CoachAdvice asks for
        const none = { x: 0, y: 0, power: shot.power, rest: null, next: null };
        if (style === 'none') return none;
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
        const heights = [];
        for (const tip of tips){
            // A rail or ball behind lifts the tip and the cue.
            const { y, elev } = playableStroke(this.game, q, dir, 0, tip);
            if (heights.includes(y)) continue;
            heights.push(y);
            const spin = { x: 0, y, elev };
            const base = strengthFor(shot.vContact, spin, dCue);
            if (base > MAX_IMPULSE) continue;    // this tip can't make the pace
            const tried = [];
            mults.forEach((m, pi) => {
                const strength = Math.min(MAX_IMPULSE, base * m);
                if (tried.includes(strength)) return;
                tried.push(strength);
                const at = cueAt(strength, spin, dCue);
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
                let reply = null, leave = 0;
                if (style === 'analytic' && next.length){
                    const saved = cue.mesh.position.clone();
                    const wasFallen = shot.ball.fallen;
                    cue.mesh.position.set(rx, Ball.RADIUS, rz);
                    shot.ball.fallen = true; // it will be in the pocket
                    if (judge){
                        const left = leaveValue(this.game, next, { x: rx, z: rz }, judge);
                        reply = left.best && left.best.shot;
                        leave = left.value;
                        score += 3 * leave;
                    } else {
                        reply = assist.findBest(next);
                        const comfort = reply ? strokeComfort(this.game, { x: rx, z: rz }, reply.aimDir) : 1;
                        if (reply) score += 3 * reply.score * comfort;
                    }
                    shot.ball.fallen = wasFallen;
                    cue.mesh.position.copy(saved);
                }
                if (score > best.score){
                    best = { x: 0, y, power: strength / MAX_IMPULSE, rest: { x: rx, z: rz }, next: reply, leave, score };
                }
            });
        }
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
                const { kick, impulse } = this.solveKick(Q, C, cushion);
                if (!kick) continue;
                const { H, u, out, tC, leg } = kick;

                // On the rail rather than in a pocket mouth.
                if (tC <= 0.05 || leg < D) continue;
                if (cushion.axis === 'z' &&
                    (Math.abs(H.x) > Table.LENGTH / 2 - 0.1 || Math.abs(H.x) < 0.12)) continue;
                if (cushion.axis === 'x' && Math.abs(H.z) > Table.WIDTH / 2 - 0.1) continue;

                if (assist.sweepBlocked(Q, u, tC, [cue, ball])) continue;
                if (assist.sweepBlocked(kick.from, out, leg - D, [cue, ball])) continue;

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

    /** A kick off `cushion` from Q through C: the cue ball leaves centre-ball
        (sliding), may still slide into the rubber, and curves off it, so line
        and stroke are solved together. Paced to arrive at ~0.5 m/s. Returns
        { kick, impulse }, kick null if there's no line. */
    solveKick(Q, C, cushion){
        const assist = this.assist;
        const n = cushion.n;
        let kick = null, impulse = 0.5 * MAX_IMPULSE;
        for (let pass = 0; pass < 3; pass++){
            const at = cueAt(impulse, { x: 0, y: 0 }, 0);
            kick = solveBank(Q, C, cushion, at.v, at.wR);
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
                const leave = this.safetyLeave(C, ux, uz, d, impulse, mouths);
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

    /** Where a full centre-ball safety hit on the ball at C from `d` away
        along (ux, uz) with `impulse` leaves both balls, run out with the
        cloth and cushions: object ball at (ex, ez), cue at (rx, rz), and
        whether either reaches a cushion. Null when it scratches, pots the
        ball, or arrives without real pace. */
    safetyLeave(C, ux, uz, d, impulse, mouths){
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
        leave on the next ball for the dozen best; with `brain`
        ({ self, judge }, see AIPlayer) by pot chances. */
    bestBallInHandSpot(targets, samples, nextFor = null, style = 'none', brain = null){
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
                const pos = this.choosePosition(c.shot, targets, 'analytic', nextFor(c.shot.ball),
                                                brain && brain.judge);
                const total = brain
                    ? shotValue(potChance(c.shot, brain.self, { pace: pos.power, y: pos.y, mode: this.game.mode }).p, pos.leave)
                    : c.score + 0.5 * (pos.next ? pos.next.score : 0);
                if (!top || total > top.total) top = { ...c, total, position: pos };
            }
            if (top) best = top;
        }

        cue.mesh.position.copy(saved);
        return best;
    }
}

export { ShotAdvisor };
