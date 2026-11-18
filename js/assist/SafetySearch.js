import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { MAX_IMPULSE } from '../physics/tuning.js';
import { ballCollision } from '../physics/Cloth.js';
import { cueAt, spinVector, rest as clothRest, traceToBall } from '../physics/ClothPath.js';
import { playableStroke } from '../physics/CueReach.js';
import { withResult, SearchSims } from '../physics/ShadowSim.js';
import { LEAVE_JUDGE, leaveValue, safetyLeft, cueSigma } from './ShotOdds.js';
import { isSnookered } from './EscapeSearch.js';

const STILL = { x: 0, y: 0, z: 0 };

// The strokes tried on each legal ball the cue ball can reach. LINES: how
// far beside the ball's centre the cue ball's line passes, in ball widths,
// either side (0 is a full hit; 0.3, 0.55 and 0.8 cut it about 17, 33 and
// 53 degrees). PACES: a share of a full stroke, from a touch to about half
// power. Tips (spin-pad units): centre ball, a stun (worked out for each
// stroke: just enough draw that the cue ball meets the ball sliding, with
// no spin), DRAW and FOLLOW. All estimates of what a club player tries,
// as SnookerStrategy's safety lines are.
const LINES = [0, -0.3, 0.3, -0.55, 0.55, -0.8, 0.8];
const PACES = [0.12, 0.18, 0.25, 0.33, 0.42, 0.53];
const DRAW = -0.6, FOLLOW = 0.5;
// Two tips whose cue balls meet the ball with spin ratios (spin times the
// radius over speed: 1 rolling, 0 sliding) this close play alike.
const SAME_SPIN = 0.1;
// A stroke must bring the cue ball to the contact at this speed (m/s) or
// more: a slower one is so near stopping that the cloth's slightest
// difference from the cloth model leaves it short.
const MIN_CONTACT = 0.25;
// A line is only tried when the shooter's aim keeps it on the ball: this
// many standard deviations of their line at the contact (ShotOdds.cueSigma)
// must fit in the part of the ball the line has to spare.
const CONTACT_SIGMAS = 2;
// Two strokes whose cue balls stop within DUP_CUE (m) of each other and
// whose object balls within DUP_OBJ leave the same table: only the first
// (the plainer: centre ball and softer come first) is judged.
const DUP_CUE = 0.03, DUP_OBJ = 0.05;
// A stroke whose cue or object ball runs into another ball on the way
// (ClothPath.traceToBall) can't be read from the cloth alone: it counts for
// this much more pot chance in the quick ranking, so a clean leave of about
// the same worth is played out first. An estimate.
const KISS_COST = 0.1;
// How many of the quick ranking are played out in the shadow physics (all
// other balls in place, so a kiss counts), at most PER_LINE from the same
// ball and line so the list is not one stroke at six paces. The best
// FINALISTS of those are re-run a tenth softer and harder (as
// PositionSearch checks its finalists) and a standard deviation of the
// shooter's line either way.
const SIMS = 10;
const PER_LINE = 2;
const FINALISTS = 3;
const PACE_ERR = 0.1;
// What an outcome costs, in the opponent's pot chance: a foul hands them
// ball in hand (counted as a sure pot), the 8 down early loses the game.
// A stroke that pots a ball the shooter may pot keeps the turn and is
// judged like any other (no credit for luck).
const FOUL_P = 1, LOSE_P = 2;
// Ties between leaves: each metre (up to 3) from the cue ball to the
// opponent's nearest ball is worth DISTANCE_BONUS of pot chance (a long
// shot is a hard one), leaving them snookered SNOOKER_BONUS, and each
// spin-pad unit of draw or follow costs PLAIN_TIP (the plain stroke wins a
// tie). Estimates, as the coach's snooker safeties weigh them.
const DISTANCE_BONUS = 0.01, SNOOKER_BONUS = 0.05, PLAIN_TIP = 0.01;
// A ball counts as moved by the safety when it ends this far (m) from where
// it was.
const MOVED = 0.03;
// How long one step() works (ms). A piece of work started near the end can
// run a few milliseconds over (one ball and line's strokes, or a played-out
// stroke's judgement), so this leaves room under a 15 ms frame.
const STEP_MS = 10;

/**
 * Pool safeties played out for real. The strokes: full and thin lines on
 * each legal ball the cue ball can reach straight, centre ball, stun, draw
 * and follow, at a touch to half power, each one the shooter's stick can
 * play from here (CueReach.playableStroke). Each is first run out on the
 * cloth (ClothPath: the object ball and the cue ball, other balls ignored)
 * and ranked by what it leaves the opponent: their best pot chance for
 * `judge` (ShotOdds.safetyLeft). The best SIMS are then played through the
 * shadow physics with every ball in place and judged by the game's rules:
 * a scratch, no contact, the wrong ball first, 9-ball's cushion after
 * contact, and in 8-ball the 8 down early. A legal one is worth the
 * opponent's best pot chance from where everything stopped. The best few
 * are re-run a little off pace and line, and the answer, the best on
 * average, is played once more at the game's own step until every ball is
 * at rest, so the rings drawn for it are where the table puts the balls.
 *
 * Each step() does a few milliseconds of work (SearchSims), so the game
 * keeps drawing. `best` is the answer ({ kind: 'safety', ball, dir, impulse,
 * spinX, spinY, elev, thin, side, cueRest, objRest, left, ... }) or null;
 * `ranked` the checked strokes, best first.
 */
class SafetySearch {
    /** `targets`: the legal balls; `opponents`: the balls the opponent is
        on; `rules`: the game's (null: no fouls but a scratch or a miss).
        Options: `judge` (the error profile the opponent's pots are judged
        with), `self` and `errMult` (the shooter's own error, for which
        lines they can be sure to hit and how far off line the finalists
        are re-run), `userElev` (the stick's raise; null: no stick, any
        tip), `sims` (strokes played out, SIMS by default). */
    constructor(game, targets, opponents, rules = null, opts = {}){
        this.game = game;
        this.targets = targets.filter(b => b.onTable && !b.fallen);
        this.opponents = opponents.filter(b => b.onTable && !b.fallen);
        this.rules = rules;
        this.judge = opts.judge || LEAVE_JUDGE;
        this.self = opts.self || this.judge;
        this.errMult = opts.errMult || 1;
        this.userElev = opts.userElev === undefined ? 0 : opts.userElev;
        this.sims = opts.sims || SIMS;
        this.legal = new Set(this.targets.map(b => b.id));
        this.onEight = this.targets.length === 1 && this.targets[0].id === 8;
        const q = game.cueball.mesh.position;
        this.cueFrom = { x: q.x, z: q.z };
        this.start = new Map(game.balls.filter(b => b.onTable && !b.fallen)
            .map(b => [b.id, { x: b.mesh.position.x, z: b.mesh.position.z }]));
        // The work, a piece at a time: each ball and line's strokes, then
        // each stroke's quick judgement, then the simulations.
        this.queue = [];
        for (const ball of this.targets){
            for (const off of LINES) this.queue.push({ lines: ball, off });
        }
        this.cands = [];
        this.seen = new Set();
        this.results = [];
        this.phase = 'strokes';
        this.sim = new SearchSims(game);
        this.done = false;
        this.best = null;
        this.ranked = [];
        // Thinking time: wall-clock ms from the first step to the answer,
        // and the steps it took.
        this.t0 = null;
        this.ms = 0;
        this.steps = 0;
    }

    /** One frame's work. Returns true while there is more to do. */
    step(){
        if (this.done) return false;
        if (this.t0 === null) this.t0 = performance.now();
        this.steps++;
        const more = this.sim.step(() => this.nextWork(), STEP_MS);
        if (!more) this.ms = performance.now() - this.t0;
        return more;
    }

    /** The next piece of work, or the answer. False once over. */
    nextWork(){
        const w = this.queue.shift();
        if (w){
            if (w.lines) this.strokesOn(w.lines, w.off);
            else if (w.quick) this.quickJudge(w.quick);
            else this.play(w);
            return true;
        }
        if (this.phase === 'strokes'){
            this.phase = 'quick';
            for (const c of this.cands) this.queue.push({ quick: c });
            return true;
        }
        if (this.phase === 'quick'){
            this.phase = 'sims';
            for (const c of this.chooseSims()) this.queue.push({ c, nominal: true });
            if (this.queue.length) return true;
        }
        if (this.phase === 'sims'){
            this.phase = 'robust';
            for (const f of this.finalists()){
                f.off = [];
                const sigma = Math.max(1e-4, cueSigma(this.self, f.c.power, 0, this.errMult));
                for (const { k, a } of [{ k: 1 - PACE_ERR, a: 0 }, { k: 1 + PACE_ERR, a: 0 },
                                        { k: 1, a: sigma }, { k: 1, a: -sigma }]){
                    this.queue.push({ c: f.c, of: f, k, a });
                }
            }
            if (this.queue.length) return true;
        }
        if (this.phase === 'robust'){
            this.phase = 'exact';
            this.ranked = this.results.filter(r => r.off && r.off.length === 4)
                .sort((a, b) => this.worth(a) - this.worth(b));
            if (this.ranked.length){
                this.queue.push({ c: this.ranked[0].c, exact: this.ranked[0] });
                return true;
            }
        }
        return this.finish();
    }

    /* ---------- The strokes, on the cloth ---------- */

    /** Every stroke along line `off` on `ball`, run out on the cloth, kept
        unless the cue ball or the ball drops, the cue can't reach the
        contact, or (9-ball) neither ball reaches a cushion. */
    strokesOn(ball, off){
        const game = this.game, assist = game.gameState.aimAssist, cue = game.cueball;
        const D = 2 * Ball.RADIUS, Q = this.cueFrom;
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
        const wx = C.x - Q.x, wz = C.z - Q.z, d = Math.hypot(wx, wz);
        if (d < D + 0.01) return;     // frozen to the cue ball
        // The line turned so it passes `off` ball widths beside C; it meets
        // the ball `reach` along.
        const a = Math.asin(Math.max(-1, Math.min(1, off * D / d)));
        const ca = Math.cos(a), sa = Math.sin(a);
        const dir = { x: (wx * ca - wz * sa) / d, z: (wx * sa + wz * ca) / d };
        const reach = d * ca - Math.sqrt(Math.max(0, D * D - d * d * sa * sa));
        if (assist.sweepBlocked(Q, dir, reach, [cue, ball])) return;
        const G = { x: Q.x + dir.x * reach, z: Q.z + dir.z * reach };
        // Seen from the cue ball, the ball's centre right of the line means
        // the cue ball meets its left side.
        const side = off === 0 ? null : dir.x * wz - dir.z * wx > 0 ? 'left' : 'right';
        const mouths = Table.mouths(game.mode);
        const rail = !!(this.rules && this.rules.requiresRailAfterContact);
        for (const pace of PACES){
            // The line must stay on the ball through the shooter's error.
            const slack = (1 - Math.abs(off)) * D;
            if (slack < CONTACT_SIGMAS * cueSigma(this.self, pace, 0, this.errMult) * reach) continue;
            const strength = pace * MAX_IMPULSE;
            const heights = [];
            let plain = null;
            for (const [tip, want] of [[0, 'centre'], [this.stunTip(strength, reach), 'stun'],
                                       [DRAW, 'draw'], [FOLLOW, 'follow']]){
                if (tip === null) continue;
                const st = playableStroke(game, Q, dir, 0, tip, this.userElev);
                if (heights.some(y => Math.abs(y - st.y) < 0.05)) continue;
                heights.push(st.y);
                const at = cueAt(strength, { x: 0, y: st.y, elev: st.elev }, reach);
                if (!at || at.v < MIN_CONTACT) continue;
                // A tip that meets the ball spinning as centre ball does is
                // only a slower or faster centre-ball stroke (on this cloth,
                // full draw at a quarter power has worn off into a roll
                // within 30 cm, by ClothPath.cueAt).
                const k = at.wR / at.v;
                if (plain === null) plain = k;
                else if (Math.abs(k - plain) < SAME_SPIN) continue;
                const hit = ballCollision(G, { x: dir.x * at.v, y: 0, z: dir.z * at.v },
                                          spinVector(dir.x, dir.z, at.wR), C, STILL, STILL);
                if (!hit) continue;
                const cu = clothRest(G, hit.v1, hit.w1, mouths);
                const ob = clothRest(C, hit.v2, hit.w2, mouths);
                if (cu.pocketed || ob.pocketed) continue;
                const railOk = cu.rails > 0 || ob.rails > 0;
                if (rail && !railOk) continue;
                this.cands.push({
                    ball, off, side, dir, power: pace, y: st.y, elev: st.elev, tip: want, spin: k,
                    G, C, after: { cue: hit, cu, ob }, railOk,
                    cueRest: { x: cu.x, z: cu.z }, objRest: { x: ob.x, z: ob.z },
                });
            }
        }
    }

    /** The draw (spin-pad height, below 0) that brings the cue ball the
        `reach` to the contact sliding with no spin at stroke `strength`:
        a stun. Null when centre ball already arrives sliding, or even full
        draw is rolling by then. */
    stunTip(strength, reach){
        const spinAt = y => {
            const at = cueAt(strength, { x: 0, y }, reach);
            return at ? at.wR / Math.max(1e-6, at.v) : null;
        };
        const top = spinAt(0), bottom = spinAt(-1);
        if (top === null || bottom === null || top < 0.15 || bottom > 0) return null;
        let lo = -1, hi = 0;
        for (let i = 0; i < 20; i++){
            const mid = (lo + hi) / 2;
            if (spinAt(mid) > 0) hi = mid; else lo = mid;
        }
        return (lo + hi) / 2;
    }

    /** Stroke `c`'s quick judgement: the opponent's best pot chance with
        the two balls where the cloth leaves them, more when a ball would
        run into another on the way, with the tie-breaks of cost(). A leave
        already judged is skipped. */
    quickJudge(c){
        const key = `${c.ball.id}|${Math.round(c.cueRest.x / DUP_CUE)}|${Math.round(c.cueRest.z / DUP_CUE)}|` +
                    `${Math.round(c.objRest.x / DUP_OBJ)}|${Math.round(c.objRest.z / DUP_OBJ)}`;
        if (this.seen.has(key)) return;
        this.seen.add(key);
        const game = this.game, mouths = Table.mouths(game.mode);
        const others = game.balls
            .filter(b => b !== game.cueball && b !== c.ball && b.onTable && !b.fallen)
            .map(b => ({ x: b.mesh.position.x, z: b.mesh.position.z, ball: b }));
        const { cue: hit } = c.after;
        const kiss = traceToBall(c.G, hit.v1, hit.w1, others, mouths, 6).end === 'ball'
                  || traceToBall(c.C, hit.v2, hit.w2, others, mouths, 6).end === 'ball';
        let far = 3;
        for (const b of this.opponents){
            const p = b === c.ball ? c.objRest : b.mesh.position;
            far = Math.min(far, Math.hypot(p.x - c.cueRest.x, p.z - c.cueRest.z));
        }
        c.quick = safetyLeft(game, c, this.opponents, this.judge).p + (kiss ? KISS_COST : 0)
                + PLAIN_TIP * Math.abs(c.y) - DISTANCE_BONUS * far;
        c.kiss = kiss;
    }

    /** The strokes to play out: the quick ranking's best, at most PER_LINE
        from any one ball and line. */
    chooseSims(){
        const judged = this.cands.filter(c => typeof c.quick === 'number').sort((a, b) => a.quick - b.quick);
        const out = [], per = new Map();
        for (const c of judged){
            if (out.length >= this.sims) break;
            const k = `${c.ball.id}|${c.off}`;
            if ((per.get(k) || 0) >= PER_LINE) continue;
            per.set(k, (per.get(k) || 0) + 1);
            out.push(c);
        }
        return out;
    }

    /* ---------- Played out ---------- */

    /** Play stroke `w.c` (a tenth off pace by `w.k`, turned `w.a` off its
        line, or at the game's own step when `w.exact`) and judge it. */
    play(w){
        const c = w.c;
        let dir = c.dir;
        if (w.a){
            const ca = Math.cos(w.a), sa = Math.sin(w.a);
            dir = { x: dir.x * ca - dir.z * sa, z: dir.x * sa + dir.z * ca };
        }
        const impulse = Math.min(MAX_IMPULSE, c.power * (w.k || 1) * MAX_IMPULSE);
        this.sim.play({ dir, impulse, spin: { x: 0, y: c.y }, elev: c.elev },
                      w.exact ? { coarse: false, toRest: true } : {}, r => {
            const out = this.judgeRun(r, c);
            if (w.nominal) this.results.push({ c, ...out });
            else if (w.of) w.of.off.push(this.cost(out));
            else if (w.exact) this.exactRun(w.exact, out);
        });
    }

    /** What run `r` of stroke `c` does: its kind by the rules ('pass' gives
        the table away legally, 'stay' keeps it, 'win', 'foul' or 'lose'),
        and for a legal one the opponent's best pot from where everything
        stopped ({ p, shot }), whether they are snookered, how far the cue
        ball is from their nearest ball, and which other balls it moved. */
    judgeRun(r, c){
        const kind = this.kind(r);
        const out = { kind, r, p: kind === 'win' ? 0 : null, shot: null, snookered: false, far: 0 };
        if (kind !== 'pass' && kind !== 'stay') return out;
        const game = this.game;
        let theirs = this.opponents.filter(b => !r.potted.includes(b.id));
        if (!theirs.length){
            const eight = game.balls.find(b => b.id === 8 && b.onTable && !b.fallen && !r.potted.includes(8));
            if (eight) theirs = [eight];
        }
        withResult(game, r, () => {
            const left = leaveValue(game, theirs, r.cueRest, this.judge);
            out.p = left.best ? left.best.p : 0;
            out.shot = left.best ? left.best.shot : null;
            out.snookered = theirs.length > 0 && theirs.every(b => isSnookered(game, b));
            let far = Infinity;
            for (const b of theirs){
                far = Math.min(far, Math.hypot(b.mesh.position.x - r.cueRest.x, b.mesh.position.z - r.cueRest.z));
            }
            out.far = Math.min(3, far);
        });
        out.moved = [];
        for (const [id, p] of this.start){
            if (id === 0 || id === c.ball.id) continue;
            const e = r.objRest.get(id);
            if (r.potted.includes(id) || (e && Math.hypot(e.x - p.x, e.z - p.z) > MOVED)) out.moved.push(id);
        }
        return out;
    }

    /** The rules' word on run `r` (mirroring Rules.judge for 8-ball and
        9-ball). */
    kind(r){
        const id = this.rules ? this.rules.id : null;
        const legalFirst = r.firstContact !== null && this.legal.has(r.firstContact);
        if (id !== '9ball' && r.potted.includes(8)) return this.onEight && !r.scratch ? 'win' : 'lose';
        if (r.scratch || !legalFirst) return 'foul';
        if (this.rules && this.rules.requiresRailAfterContact && !r.potted.length && !r.railAfter) return 'foul';
        if (id === '9ball' && r.potted.includes(9)) return 'win';
        const stays = id === '9ball' ? r.potted.length > 0 : r.potted.some(p => this.legal.has(p));
        return stays ? 'stay' : 'pass';
    }

    /** A judged run's cost (lower is better), in the opponent's pot chance:
        see FOUL_P, LOSE_P and the tie-breaks. */
    cost(out, c = null){
        if (out.kind === 'lose') return LOSE_P;
        if (out.kind === 'foul') return FOUL_P;
        let v = out.p - DISTANCE_BONUS * out.far - (out.snookered ? SNOOKER_BONUS : 0);
        if (c) v += PLAIN_TIP * Math.abs(c.y);
        return v;
    }

    /** The played-out strokes the finalists come from: the legal ones,
        cheapest first. */
    finalists(){
        return this.results.filter(x => x.kind !== 'foul' && x.kind !== 'lose')
            .sort((a, b) => this.cost(a, a.c) - this.cost(b, b.c)).slice(0, FINALISTS);
    }

    /** A finalist's worth: half its own run, an eighth each of the runs a
        tenth soft and hard and off line either way. */
    worth(x){
        return 0.5 * this.cost(x, x.c) + 0.125 * x.off.reduce((s, v) => s + v, 0);
    }

    /** The answer's run at the game's own step is in: it is what the rings
        show. Should it foul there, the next finalist is tried. */
    exactRun(f, out){
        if (out.kind === 'foul' || out.kind === 'lose'){
            const i = this.ranked.indexOf(f);
            this.ranked.splice(i, 1);
            if (this.ranked.length) this.queue.push({ c: this.ranked[0].c, exact: this.ranked[0] });
            return;
        }
        f.exact = out;
    }

    /** The answer: the best finalist, as the coach and the AI play it. */
    finish(){
        this.done = true;
        const f = this.ranked[0];
        if (!f || !f.exact){
            this.best = null;
            return false;
        }
        const c = f.c, run = f.exact, r = run.r;
        const objRest = r.objRest.get(c.ball.id) || null;
        const cueRest = r.cueRest;
        this.best = {
            kind: 'safety', ball: c.ball, dir: c.dir, impulse: c.power * MAX_IMPULSE, power: c.power,
            spinX: 0, spinY: c.y, elev: c.elev, errMult: 1, thin: c.off, side: c.side, tip: c.tip,
            spin: c.spin, railOk: r.railAfter || c.railOk, kiss: c.kiss,
            cueRest: { x: cueRest.x, z: cueRest.z },
            objRest: objRest ? { x: objRest.x, z: objRest.z } : { x: c.C.x, z: c.C.z },
            potted: r.potted.slice(), moved: run.moved || [], outcome: run.kind,
            left: { p: run.p, shot: run.shot }, snookered: run.snookered,
            worth: this.worth(f), off: f.off.slice(),
            cuePath: [{ ...this.cueFrom }, { x: c.G.x, z: c.G.z }],
            objectPath: [{ x: c.C.x, z: c.C.z }, objRest ? { x: objRest.x, z: objRest.z } : { x: c.C.x, z: c.C.z }],
        };
        return false;
    }

    /** The checked strokes as plans, best first (the AI's pool to pick
        from), each with the opponent's pot chance its own run leaves
        (`oppP`). */
    plans(){
        return this.ranked.map(f => {
            const c = f.c, r = (f.exact || f).r;
            const objRest = r.objRest.get(c.ball.id) || c.C;
            const plan = f === this.ranked[0] && this.best ? this.best : {
                kind: 'safety', ball: c.ball, dir: c.dir, impulse: c.power * MAX_IMPULSE, power: c.power,
                spinX: 0, spinY: c.y, elev: c.elev, errMult: 1, thin: c.off, side: c.side, tip: c.tip,
                cueRest: { x: r.cueRest.x, z: r.cueRest.z }, objRest: { x: objRest.x, z: objRest.z },
                left: { p: f.p, shot: f.shot },
                cuePath: [{ ...this.cueFrom }, { x: c.G.x, z: c.G.z }],
                objectPath: [{ x: c.C.x, z: c.C.z }, { x: objRest.x, z: objRest.z }],
            };
            return { plan, oppP: plan.left.p };
        });
    }
}

export { SafetySearch };
