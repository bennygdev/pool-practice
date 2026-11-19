import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, BREAK_SCALE, RAIL_X, RAIL_Z, onTableChange } from '../physics/tuning.js';
import { ballCollision } from '../physics/Cloth.js';
import { cueAt, strengthFor, spinVector, rest as clothRest } from '../physics/ClothPath.js';
import { playableStroke, strokeComfort } from '../physics/CueReach.js';
import { leaveValue, potChance, shotValue } from './ShotOdds.js';
import { comesBack, respotPoint } from './SnookerCoach.js';

let D;
onTableChange(() => { D = Ball.RADIUS * 2; });
const STILL = { x: 0, y: 0, z: 0 };
// Snooker safeties: how far beside the object ball's centre the cue ball's
// line passes, in ball widths (0 full ball, 0.85 a thin edge), either side,
// and the paces tried (share of a full stroke) on the long table. Both are
// estimates that cover a club player's safeties, not measured.
const SNOOKER_SAFETY_LINES = [0, -0.5, 0.5, -0.7, 0.7, -0.85, 0.85];
const SNOOKER_SAFETY_PACES = [0.2, 0.3, 0.42, 0.55];

/**
 * The shot brain shared by the AI and the coach, always at full strength: it
 * generates and ranks pots (via AimAssist), safeties, sprays and breaks, and
 * predicts roughly where the balls stop (snooker escapes are EscapeSearch's).
 * The AI adds its level's errors; CoachAdvice picks a plan and explains it.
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
        const next = this.nextAfter(shot, targets, nextBalls);

        const assist = this.assist;
        const cue = this.game.cueball;
        const tips = style === 'safe' ? [0, -0.5, -1] : [-1, -0.5, 0, 0.5, 1];
        const mults = style === 'analytic' ? [1, 1.4, 1.9] : [1];
        let best = { ...none, score: -Infinity };
        for (const { y, strength, pi, rest, pocketed } of this.positionStrokes(shot, tips, mults)){
            const { x: rx, z: rz } = rest;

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
                const ballAt = shot.ball.mesh.position.clone();
                cue.mesh.position.set(rx, Ball.RADIUS, rz);
                // It will be in the pocket; a snooker colour that comes back
                // (the next ball on is a red, or the yellow after the last
                // red) is on its spot instead.
                if (this.game.onSnooker && comesBack(this.game, shot.ball, next.some(b => b.id <= shot.ball.id))){
                    const at = respotPoint(this.game, shot.ball, { x: rx, z: rz });
                    shot.ball.mesh.position.set(at.x, Ball.RADIUS, at.z);
                } else shot.ball.fallen = true;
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
                shot.ball.mesh.position.copy(ballAt);
                cue.mesh.position.copy(saved);
            }
            if (score > best.score){
                best = { x: 0, y, power: strength / MAX_IMPULSE, rest: { x: rx, z: rz }, next: reply, leave, score };
            }
        }
        return best.score === -Infinity ? none : best;
    }

    /** The centre-line strokes for a pot: each tip height in `tips` the
        stick can reach from here (a rail or ball behind lifts the tip and
        the cue), at `mults` times the stroke that gives the pot its contact
        pace, and where each leaves the cue ball (the game's own impact, then
        its slide, roll and cushions on an empty table). Returns
        [{ y, elev, strength, pi (which of `mults`), rest, pocketed }]. */
    positionStrokes(shot, tips, mults){
        const q = shot.cuePath[0], g = shot.cuePath[1];
        const dCue = Math.hypot(g.x - q.x, g.z - q.z);
        if (dCue < 1e-3 || !shot.vContact) return [];
        const dir = { x: (g.x - q.x) / dCue, z: (g.z - q.z) / dCue };
        const C = { x: shot.ball.mesh.position.x, z: shot.ball.mesh.position.z };
        const mouths = Table.mouths(this.game.mode);
        const strokes = [];
        const heights = [];
        for (const tip of tips){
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
                const { x, z, pocketed } = clothRest(g, hit.v1, hit.w1, mouths);
                strokes.push({ y, elev, strength, pi, rest: { x, z }, pocketed });
            });
        }
        return strokes;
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
        reach first count, unless `requireClear` is off (the last resort).
        With `throughLegal` (snooker, where every red is on at once) a
        legal ball in the way is a legal first hit too, and the spray is
        aimed at whichever legal ball the line meets first. */
    planSpray(targets, requireClear = true, throughLegal = false){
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
            return !assist.sweepBlocked(Q, { x: dx / d, z: dz / d }, d - D, throughLegal ? [cue, ...targets] : [cue, b]);
        });
        if (!live.length) return null;
        let ball = live[(Math.random() * live.length) | 0];
        const dx = ball.mesh.position.x - Q.x;
        const dz = ball.mesh.position.z - Q.z;
        const d = Math.hypot(dx, dz) || 1;
        const dir = { x: dx / d, z: dz / d };
        if (throughLegal && requireClear){
            const first = cue.sweepFirst(dir.x, dir.z);
            if (first && targets.includes(first.ball)) ball = first.ball;
            if (first) return {
                kind: 'spray', ball, clear: true, dir, impulse: MAX_IMPULSE, errMult: 1,
                cuePath: [Q, { x: Q.x + dir.x * first.t, z: Q.z + dir.z * first.t }],
            };
        }
        return {
            kind: 'spray', ball, clear: requireClear, dir,
            impulse: MAX_IMPULSE, errMult: 1,
            cuePath: [Q, { x: ball.mesh.position.x - dir.x * D,
                           z: ball.mesh.position.z - dir.z * D }],
        };
    }

    /** Positional safeties, best first: try full straight hits on each
        reachable legal ball at a few paces, roughly predict where the cue and
        object ball come to rest, and rank by how weak the best shot they leave
        the opponent is (judged by the same findBest the opponent would use).
        The easy and medium AI play these; the coach, the A key and the hard
        and pro AI play SafetySearch's, played out in the shadow physics. */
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

    /** Snooker safeties, roughly best first: full and thin centre-ball hits
        (SNOOKER_SAFETY_LINES ball widths beside each reachable ball on, at
        SNOOKER_SAFETY_PACES of a full stroke), both balls run out on the
        cloth (other balls ignored), the opponent's balls being
        `opponents`. Ranked by a quick look: the cue ball far from the
        nearest ball they are on (a long pot is a hard one) and the object
        ball, if it is one of theirs, on a cushion. Each carries `thin` (the
        line's offset, ball widths) and `side` (the side of the object ball
        the cue ball meets, seen from the cue ball). The coach then weighs
        the best by the pot they leave (CoachAdvice). */
    snookerSafeties(targets, opponents){
        const assist = this.assist;
        const cue = this.game.cueball;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const mouths = Table.mouths(this.game.mode);
        const out = [];
        for (const ball of targets){
            if (ball.fallen) continue;
            const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
            const wx = C.x - Q.x, wz = C.z - Q.z, d = Math.hypot(wx, wz);
            if (d < D + 0.01) continue;
            for (const off of SNOOKER_SAFETY_LINES){
                // The cue ball's line turned so it passes `off` ball widths
                // beside C; it meets the ball `reach` along.
                const a = Math.asin(Math.max(-1, Math.min(1, off * D / d)));
                const c = Math.cos(a), s = Math.sin(a);
                const u = { x: (wx * c - wz * s) / d, z: (wx * s + wz * c) / d };
                const reach = d * c - Math.sqrt(Math.max(0, D * D - d * d * s * s));
                if (assist.sweepBlocked(Q, u, reach, [cue, ball])) continue;
                const G = { x: Q.x + u.x * reach, z: Q.z + u.z * reach };
                // Seen from the cue ball, the object ball's centre right of
                // the line means the cue ball meets its left side.
                const side = u.x * (C.z - Q.z) - u.z * (C.x - Q.x) > 0 ? 'left' : 'right';
                for (const pace of SNOOKER_SAFETY_PACES){
                    const at = cueAt(pace * MAX_IMPULSE, { x: 0, y: 0 }, reach);
                    if (!at || at.v < 0.2) continue;
                    const hit = ballCollision(G, { x: u.x * at.v, y: 0, z: u.z * at.v },
                                              spinVector(u.x, u.z, at.wR), C, STILL, STILL);
                    if (!hit) continue;
                    const ob = clothRest(C, hit.v2, hit.w2, mouths);
                    const cu = clothRest(G, hit.v1, hit.w1, mouths);
                    if (ob.pocketed || cu.pocketed) continue;
                    const cueRest = { x: cu.x, z: cu.z }, objRest = { x: ob.x, z: ob.z };
                    let far = Infinity;
                    for (const b of opponents){
                        if (b.fallen) continue;
                        const p = b === ball ? objRest : b.mesh.position;
                        far = Math.min(far, Math.hypot(p.x - cueRest.x, p.z - cueRest.z));
                    }
                    // An object ball of theirs left on a cushion (within
                    // 5 cm) is worth 0.3 m more distance: both estimates.
                    const onCushion = Math.min(RAIL_X - Math.abs(ob.x), RAIL_Z - Math.abs(ob.z)) < 0.05;
                    out.push({
                        kind: 'safety', ball, dir: u, impulse: pace * MAX_IMPULSE, errMult: 1,
                        railOk: ob.rails > 0 || cu.rails > 0, thin: off, side, cueRest, objRest,
                        cuePath: [Q, G], objectPath: [C, objRest],
                        score: Math.min(far, 3) + (opponents.includes(ball) && onCushion ? 0.3 : 0),
                    });
                }
            }
        }
        out.sort((a, b) => b.score - a.score);
        return out;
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

    /** Ball in hand: sample legal spots and keep the one with the best shot
        (BallInHandSearch, all at once). */
    bestBallInHandSpot(targets, samples, nextFor = null, style = 'none', brain = null){
        return this.ballInHandSearch(targets, samples, nextFor, style, brain).run();
    }

    /** The ball-in-hand search, to be worked through a piece at a time
        (BallInHandSearch.step). */
    ballInHandSearch(targets, samples, nextFor = null, style = 'none', brain = null){
        return new BallInHandSearch(this, targets, samples, nextFor, style, brain);
    }
}

// Work a ball-in-hand search does in one step (ms), as the AI's other
// searches do in a frame.
const STEP_MS = 10;

/**
 * Ball in hand on a pool table: `samples` random legal spots for the cue
 * ball, each scored by its best pot, the best kept. Levels that play
 * position (`style` analytic or sim) also weigh the leave on the next ball
 * for the dozen best; with `brain` ({ self, judge }, see AIPlayer) by pot
 * chances. It runs a piece at a time, so the AI can spread it over the
 * frames it takes to step up to the table: each step() works for about
 * STEP_MS and is true while there is more to do, the cue ball's mesh back
 * where it was after every step. The answer is `best` ({ spot, score,
 * shot, ... } or null) and `spot`.
 */
class BallInHandSearch {
    constructor(advisor, targets, samples, nextFor, style, brain){
        this.advisor = advisor;
        this.targets = targets;
        this.samples = samples;
        this.nextFor = nextFor;
        this.style = style;
        this.brain = brain;
        this.tried = 0;       // spots sampled so far
        // The bank lines worked out so far (AimAssist.fixedBalls), kept from
        // step to step. Safe while the search lasts: only the cue ball moves
        // in it, nothing else moves while the AI steps up to the table, and
        // a banked ball found moved is worked out afresh anyway.
        this.memo = new Map();
        this.cands = [];
        this.top = null;      // the dozen best, once every spot is sampled
        this.played = 0;      // of those, played for position so far
        this.topBest = null;
        this.best = null;
        this.done = false;
        // The longest piece of each kind so far (ms): a spot sampled, a spot
        // played for position.
        this.longest = { sample: 0, play: 0 };
    }

    /** The spot to place the cue ball on, or null. */
    get spot(){
        return this.best ? this.best.spot : null;
    }

    /** Work for about `budget` ms; true while there is more to do. A piece
        starts only while the longest of its kind so far still fits in the
        budget, so a step seldom runs past it (the first piece always
        runs). */
    step(budget = STEP_MS){
        if (this.done) return false;
        const t0 = performance.now();
        const longest = this.longest;
        let first = true, at = t0, kind = null;
        const more = k => {
            const now = performance.now();
            if (kind === k) longest[k] = Math.max(longest[k], now - at);
            at = now;
            kind = k;
            if (first){
                first = false;
                return now - t0 < budget;
            }
            return now - t0 + longest[k] < budget;
        };
        const assist = this.advisor.assist;
        const cue = this.advisor.game.cueball;
        const saved = cue.mesh.position.clone();
        try {
            if (!this.top){
                // Only the cue ball moves, so each bank is worked out once.
                assist.fixedBalls(() => {
                    while (this.tried < this.samples && more('sample')){
                        this.tried++;
                        this.sample();
                    }
                }, this.memo);
                if (this.tried < this.samples) return true;
                this.cands.sort((a, b) => b.score - a.score);
                this.best = this.cands[0] || null;
                const style = this.style;
                this.top = this.best && this.nextFor && (style === 'analytic' || style === 'sim')
                    ? this.cands.slice(0, 12) : [];
                // The spots played for position take far longer each than a
                // sample: they start in a step of their own.
                if (this.top.length) return true;
            }
            while (this.played < this.top.length){
                if (!more('play')) return true;
                this.playForPosition(this.top[this.played++]);
            }
            if (this.topBest) this.best = this.topBest;
            this.done = true;
            return false;
        } finally {
            cue.mesh.position.copy(saved);
        }
    }

    /** All that is left, now. Returns `best`. */
    run(){
        while (this.step(Infinity));
        return this.best;
    }

    /** One random legal spot (40 tries), scored by its best pot. */
    sample(){
        const game = this.advisor.game, cue = game.cueball;
        let spot = null;
        for (let t = 0; t < 40 && !spot; t++){
            const x = (Math.random() * 2 - 1) * RAIL_X;
            const z = (Math.random() * 2 - 1) * RAIL_Z;
            const clear = game.balls.every(b =>
                b === cue || b.fallen ||
                Math.hypot(b.mesh.position.x - x, b.mesh.position.z - z) > D + 0.002);
            if (clear) spot = { x, z };
        }
        if (!spot) return;
        cue.mesh.position.set(spot.x, Ball.RADIUS, spot.z);
        const s = this.advisor.assist.findBest(this.targets);
        this.cands.push({ spot, score: s ? s.score : -1, shot: s });
    }

    /** One of the dozen best spots, played for position on the next ball. */
    playForPosition(c){
        if (!c.shot) return;
        const advisor = this.advisor, brain = this.brain;
        advisor.game.cueball.mesh.position.set(c.spot.x, Ball.RADIUS, c.spot.z);
        const pos = advisor.choosePosition(c.shot, this.targets, 'analytic', this.nextFor(c.shot.ball),
                                           brain && brain.judge);
        const total = brain
            ? shotValue(potChance(c.shot, brain.self, { pace: pos.power, y: pos.y, mode: advisor.game.mode }).p, pos.leave)
            : c.score + 0.5 * (pos.next ? pos.next.score : 0);
        if (!this.topBest || total > this.topBest.total) this.topBest = { ...c, total, position: pos };
    }
}

export { ShotAdvisor };
