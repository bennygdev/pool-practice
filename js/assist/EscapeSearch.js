import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, onTableChange } from '../physics/tuning.js';
import { strike, ballCollision } from '../physics/Cloth.js';
import { traceToBall, rest } from '../physics/ClothPath.js';
import { playableStroke } from '../physics/CueReach.js';
import { withResult, SearchSims } from '../physics/ShadowSim.js';
import { LEAVE_JUDGE, cueSigma, leaveValue } from './ShotOdds.js';
import { isRed } from '../match/SnookerSpec.js';

let D;
onTableChange(() => { D = Ball.RADIUS * 2; });
const STILL = { x: 0, y: 0, z: 0 };

// The sweep: every aim round the cue ball at this step (radians), at each
// power (share of full), through up to MAX_RAILS cushions (fewer if asked).
const SWEEP_STEP = 0.25 * Math.PI / 180;
const POWERS = [0.25, 0.4, 0.55, 0.75];
const MAX_RAILS = 3;
// Aims traced in one piece of the sweep's work (a few ms on a busy table),
// so a step can stop between pieces and the frame never waits on a whole
// power.
const SWEEP_PIECE = 120;
// Snookered: the full-ball line is blocked, or less than this share of the
// ball can be hit straight. A blocker this close to a line still blocks it.
const VISIBLE_MIN = 0.5;
const GRAZE = 0.004;
// How far along its first stretch a route is checked against the jaws: a
// cue ball in a pocket mouth is clear of them within a few centimetres.
const JAW_LOOK = 0.25;
// A route's hit chance: this many strokes with a club player's error (the
// medium AI's), at fixed offsets so the same table gets the same answer. A
// solid player's error passes nearly every route, so it can't tell the
// forgiving ones from the tight ones.
const KICK_JUDGE = { aimErrDeg: 0.35, powerErr: 0.08 };
const TRIALS = 32;
// The best few routes are played through the real physics: on the line, and
// OFF σ either side of it in aim and in pace.
const FINALISTS = 4;
const OFF = 1.5;
// Snooker: routes this close to the surest hit count as sure enough to
// choose between by what they leave (an estimate, not measured).
const SNOOKER_HIT_SLACK = 0.1;

/** Fixed standard-normal pairs (Halton points through Box-Muller). */
const NORMALS = (() => {
    const halton = (i, b) => {
        let f = 1, r = 0;
        for (; i > 0; i = Math.floor(i / b)){ f /= b; r += f * (i % b); }
        return r;
    };
    const out = [];
    for (let i = 1; i <= TRIALS; i++){
        const m = Math.sqrt(-2 * Math.log(halton(i, 2)));
        const a = 2 * Math.PI * halton(i, 3);
        out.push([m * Math.cos(a), m * Math.sin(a)]);
    }
    return out;
})();

/** Snooker: may `potted` drop on a stroke whose first contact was
    `first`? After a red, only reds; after a colour, only that colour; after
    a nominated free ball (not among `freeOn`, the real ball on), it and the
    ball on. */
export function snookerPotsLegal(first, potted, freeOn = null){
    if (freeOn && !freeOn.includes(first)) return potted.every(id => id === first || freeOn.includes(id));
    const red = isRed(first);
    return potted.every(id => red ? isRed(id) : id === first);
}

/** Only a game with a ball you must hit can snooker you: a match, or
    practice 9-ball or snooker (in free practice any ball will do). */
export function canBeSnookered(matchPlay, rules){
    return matchPlay || !!(rules && (rules.id === '9ball' || rules.id === 'snooker'));
}

/** Is `ball` snookered from where the cue ball sits: its full-ball line
    blocked, or less than VISIBLE_MIN of it open to a straight hit? Other
    balls block a line, and so does a pocket's jaw with the cue ball in its
    mouth (corner-hooked). */
export function isSnookered(game, ball){
    return hidden(game, ball, true);
}

/** Is `ball` hidden by a pocket's jaw alone, the cue ball in that pocket's
    mouth (other balls aside), as isSnookered judges it? */
export function jawHides(game, ball){
    return hidden(game, ball, false);
}

function hidden(game, ball, byBalls){
    const cue = game.cueball;
    const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
    const wx = ball.mesh.position.x - Q.x, wz = ball.mesh.position.z - Q.z;
    const d = Math.hypot(wx, wz);
    if (d <= D + 1e-6) return false; // touching it
    const blockers = byBalls ? game.balls.filter(b => b !== cue && b !== ball && !b.fallen && b.onTable) : [];
    const reach = D + GRAZE;
    const open = a => {
        const dx = Math.cos(a), dz = Math.sin(a);
        const proj = wx * dx + wz * dz;
        const toBall = proj - Math.sqrt(Math.max(0, D * D - (wx * wx + wz * wz - proj * proj)));
        for (const b of blockers){
            const bx = b.mesh.position.x - Q.x, bz = b.mesh.position.z - Q.z;
            const bp = bx * dx + bz * dz;
            if (bp <= 0) continue;
            const perpSq = bx * bx + bz * bz - bp * bp;
            if (perpSq < reach * reach && bp - Math.sqrt(reach * reach - perpSq) < toBall) return false;
        }
        return !Table.jawInTheWay(game.mode, Q, { x: dx, z: dz }, toBall);
    };
    const centre = Math.atan2(wz, wx);
    if (!open(centre)) return true;
    // Lines spread evenly across the ball's width.
    const N = 41;
    let seen = 0;
    for (let i = 0; i < N; i++){
        if (open(centre + Math.asin((-1 + 2 * (i + 0.5) / N) * D / d))) seen++;
    }
    return seen / N < VISIBLE_MIN;
}

/**
 * Snooker escape: the way out to a ball the cue ball can't hit straight.
 *
 *   1. Sweep: every aim round the cue ball at each of a few powers, the cue
 *      ball traced off up to three cushions (ClothPath.traceToBall, the
 *      table's own slide, roll and cushion model) to the first ball it
 *      meets. Runs of aims that reach a wanted ball first, off the same
 *      cushions count, are the routes, their edges found by bisection.
 *   2. Each route's chance: its middle line played TRIALS times with a
 *      club player's aim and pace error, a hit counting only if it is
 *      legal: no scratch, and in 9-ball a cushion after contact (the
 *      contact itself by Cloth.ballCollision, both balls rolled out).
 *   3. The best few routes are played through the real physics, on the
 *      line and a little off it in aim and pace. A legal escape in a match
 *      is worth less by the pot chance it leaves the opponent.
 *
 * Each step() works for a few milliseconds (pieces of the sweep and the
 * chances, then the simulations, SearchSims), so the game keeps rendering.
 */
class EscapeSearch {
    /** `balls`: the balls to reach (the A key's one, or every legal ball).
        `legal`: every ball a legal first contact may be (the shooter's
        targets). `rules` for the cushion-after-contact rule and the 8;
        `opponents` (match play) to judge what a legal escape leaves them.
        `userElev` as for PositionSearch; `maxRails` the most cushions a
        route may use. */
    constructor(game, balls, { legal = balls, rules = null, opponents = [], userElev = null,
                               maxRails = MAX_RAILS } = {}){
        this.game = game;
        this.balls = balls;
        this.maxRails = maxRails;
        this.legalIds = legal.map(b => b.id);
        this.railRule = !!(rules && rules.requiresRailAfterContact);
        this.eightBall = !!(rules && rules.id === '8ball');
        this.snooker = game.onSnooker;
        // Snooker with a free ball (rule 12): the real ball on, which may
        // drop along with the free ball.
        this.freeOn = this.snooker && rules && rules.id === 'snooker' && rules.freeBall ? rules.ballOn().ids : null;
        this.opponents = opponents;
        this.userElev = userElev;
        const q = game.cueball.mesh.position;
        this.cueFrom = { x: q.x, z: q.z };
        this.others = game.balls
            .filter(b => b !== game.cueball && !b.fallen && b.onTable)
            .map(b => ({ x: b.mesh.position.x, z: b.mesh.position.z, ball: b }));
        this.mouths = Table.mouths(game.mode);
        this.strokes = new Map();
        // Steps 1 and 2 below, a piece at a time.
        this.analysis = this.analyse();
        this.windows = [];
        this.routes = [];
        this.queue = [];
        this.done = false;
        this.best = null;
        this.sims = new SearchSims(game);
    }

    /** One frame's work: the sweep and the chances, then the simulations
        (SearchSims). True while there is more to do. */
    step(){
        if (this.done) return false;
        return this.sims.step(() => this.nextWork());
    }

    /** The next piece of work: a piece of the sweep or the chances, one
        simulation, or the answer. False once the search is over. */
    nextWork(){
        if (this.analysis){
            if (!this.analysis.next().done) return true;
            this.analysis = null;
        }
        const c = this.queue.shift();
        if (!c) return this.finish();
        this.simulate(c);
        return true;
    }

    /** The stroke the cue plays along `theta` (centre ball, lifted where a
        rail or ball behind demands it). */
    stroke(theta){
        let st = this.strokes.get(theta);
        if (!st){
            const dir = { x: Math.cos(theta), z: Math.sin(theta) };
            st = { dir, ...playableStroke(this.game, this.cueFrom, dir, 0, 0, this.userElev) };
            this.strokes.set(theta, st);
        }
        return st;
    }

    /** Trace the cue ball sent along `theta` at `power` to the first ball.
        The trace's cushions are straight lines, so from a pocket mouth its
        first stretch (straight: a centre-ball stroke) must also clear the
        jaws; one that meets a jaw ends there ('jaw'). */
    trace(theta, power){
        const st = this.stroke(theta);
        const s = strike(st.dir, power * MAX_IMPULSE, st.x, st.y, st.elev);
        const tr = traceToBall(this.cueFrom, s.v, s.w, this.others, this.mouths, this.maxRails);
        const P = tr.cushions.length ? tr.cushions[0] : tr.at, from = this.cueFrom;
        const first = Math.min(JAW_LOOK, Math.hypot(P.x - from.x, P.z - from.z));
        if (Table.jawInTheWay(this.game.mode, from, st.dir, first)) return { ...tr, end: 'jaw', hit: null };
        return tr;
    }

    /** Which route the trace along `theta` takes: the wanted ball it reaches
        first and off how many cushions, as one number, or -1. */
    route(theta, power){
        const tr = this.trace(theta, power);
        if (tr.end !== 'ball' || !this.balls.includes(tr.hit.ball)) return -1;
        return tr.hit.ball.id * 10 + tr.rails;
    }

    /** Steps 1 and 2 (a generator, a piece of work per yield): the sweep at
        every power, then each window's chance. */
    *analyse(){
        for (const power of POWERS) yield* this.sweep(power);
        yield* this.rank();
    }

    /** Every aim at `power`; runs that take the same route become windows,
        their edges refined by bisection. A generator: it yields after every
        SWEEP_PIECE aims and after each window. */
    *sweep(power){
        const n = Math.round(2 * Math.PI / SWEEP_STEP);
        const keys = new Array(n);
        for (let i = 0; i < n; i++){
            keys[i] = this.route(i * SWEEP_STEP, power);
            if ((i + 1) % SWEEP_PIECE === 0) yield;
        }
        // Start the scan where no route runs, so none wraps past zero.
        const start = keys.findIndex(r => r < 0);
        if (start < 0) return; // every aim reaches one; not a snooker
        const edge = (inside, outside, key) => {
            for (let k = 0; k < 8; k++){
                const mid = (inside + outside) / 2;
                if (this.route(mid, power) === key) inside = mid; else outside = mid;
            }
            return inside;
        };
        for (let k = 1; k <= n; k++){
            const i = (start + k) % n, key = keys[i];
            if (key < 0 || keys[(i - 1 + n) % n] === key) continue;
            let j = k;
            while (j + 1 < n && keys[(start + j + 1) % n] === key) j++;
            const lo = edge((start + k) * SWEEP_STEP, (start + k - 1) * SWEEP_STEP, key);
            const hi = edge((start + j) * SWEEP_STEP, (start + j + 1) * SWEEP_STEP, key);
            const ball = this.balls.find(b => b.id === Math.floor(key / 10));
            this.windows.push({ power, ball, rails: key % 10, lo, hi, theta: (lo + hi) / 2 });
            k = j;
            yield;
        }
    }

    /** The analytic outcome of `theta` at `power`: whether it is a legal hit,
        with the trace and both balls' rests. */
    predict(theta, power){
        const tr = this.trace(theta, power);
        if (tr.end !== 'ball' || !this.legalIds.includes(tr.hit.ball.id)) return { tr, legal: false };
        const C = { x: tr.hit.x, z: tr.hit.z };
        const hit = ballCollision(tr.at, tr.v, tr.w, C, STILL, STILL);
        if (!hit) return { tr, legal: false };
        const cue = rest(tr.at, hit.v1, hit.w1, this.mouths);
        const ob = rest(C, hit.v2, hit.w2, this.mouths);
        const legal = !cue.pocketed &&
            (!this.railRule || ob.pocketed || cue.rails > 0 || ob.rails > 0);
        return { tr, legal, cueRest: cue, objRest: ob };
    }

    /** Each window's chance by the analytic model; the best few distinct
        routes go on to the real physics. A generator: it yields after each
        window. */
    *rank(){
        for (const w of this.windows){
            const sigma = cueSigma(KICK_JUDGE, w.power);
            let legal = 0;
            for (const [ea, ep] of NORMALS){
                if (this.predict(w.theta + ea * sigma, w.power * (1 + ep * KICK_JUDGE.powerErr)).legal) legal++;
            }
            w.chance = legal / TRIALS;
            w.sigma = sigma;
            yield;
        }
        // Best first; on a tie, fewer cushions, then softer.
        const order = [...this.windows].sort((a, b) =>
            b.chance - a.chance || a.rails - b.rails || a.power - b.power);
        for (const w of order){
            if (w.chance <= 0 || this.routes.length >= FINALISTS) break;
            // The same route at another power is no new choice.
            if (this.routes.some(r => r.ball === w.ball && r.rails === w.rails &&
                                      w.lo <= r.hi && w.hi >= r.lo)) continue;
            this.routes.push({ ...w, runs: [] });
        }
        const pace = OFF * KICK_JUDGE.powerErr;
        for (const r of this.routes){
            const off = OFF * r.sigma;
            this.queue.push({ route: r, theta: r.theta, power: r.power, centre: true });
            this.queue.push({ route: r, theta: r.theta - off, power: r.power });
            this.queue.push({ route: r, theta: r.theta + off, power: r.power });
            this.queue.push({ route: r, theta: r.theta, power: r.power * (1 - pace) });
            this.queue.push({ route: r, theta: r.theta, power: Math.min(1, r.power * (1 + pace)) });
        }
    }

    /** Is simulateShot result `r` a legal shot for the shooter? */
    legalResult(r){
        if (r.scratch || !this.legalIds.includes(r.firstContact)) return false;
        // Snooker: only balls on may drop, reds after a red, the colour hit
        // after a colour (rule 11: potting a ball not on is a foul); after a
        // nominated free ball, it and the ball on (rule 12(d), (e)).
        if (this.snooker) return snookerPotsLegal(r.firstContact, r.potted, this.freeOn);
        // The 8 down before it is the shooter's ball loses the game.
        if (this.eightBall && !this.legalIds.includes(8) && r.potted.includes(8)) return false;
        return !this.railRule || r.railAfter || r.potted.length > 0;
    }

    /** One real-physics run of a route (its result read by `ran`). */
    simulate(c){
        const st = this.stroke(c.theta);
        this.sims.play({ dir: st.dir, impulse: c.power * MAX_IMPULSE, spin: { x: st.x, y: st.y }, elev: st.elev },
                       {}, r => this.ran(c, r));
    }

    /** Route run `c`'s result `r`: legal or not; the run on the line also
        says what it leaves. */
    ran(c, r){
        const legal = this.legalResult(r);
        const route = c.route;
        route.runs.push(c.centre ? 2 * legal : +legal);
        if (!c.centre) return;
        route.sim = r;
        route.legal = legal;
        // A legal pot keeps the table; otherwise it is the opponent's shot.
        route.keepTurn = legal && r.potted.some(id => !this.eightBall || this.legalIds.includes(id));
        route.oppP = 0;
        if (legal && !route.keepTurn && this.opponents.length){
            const left = withResult(this.game, r, () =>
                leaveValue(this.game, this.opponents, r.cueRest, LEAVE_JUDGE));
            route.oppP = left.best ? left.best.p : 0;
        }
    }

    /** Of the routes whose line is legal in the real physics, the best
        chance less what it leaves the opponent. The chance is half the
        analytic one, half the real runs (the one on the line counted
        twice). On the snooker table a miss is a foul and a miss (the balls
        can be put back for another try), so hitting the ball on comes
        first: of the routes within SNOOKER_HIT_SLACK of the surest, the one
        that leaves the opponent least. */
    finish(){
        this.done = true;
        let top = null;
        for (const r of this.routes){
            if (!r.legal) continue;
            const real = r.runs.reduce((a, b) => a + b, 0) / (r.runs.length + 1);
            r.hitChance = 0.5 * r.chance + 0.5 * real;
            r.value = r.hitChance * (1 - r.oppP);
            if (!top || r.value > top.value) top = r;
        }
        if (top && this.snooker){
            const surest = Math.max(...this.routes.filter(r => r.legal).map(r => r.hitChance));
            top = this.routes.filter(r => r.legal && r.hitChance >= surest - SNOOKER_HIT_SLACK)
                .reduce((a, b) => b.oppP < a.oppP || (b.oppP === a.oppP && b.hitChance > a.hitChance) ? b : a);
        }
        if (!top) return false;
        const st = this.stroke(top.theta);
        const tr = this.trace(top.theta, top.power);
        this.best = {
            ball: top.ball,
            dir: st.dir, x: st.x, y: st.y, elev: st.elev,
            power: top.power,
            rails: top.rails,
            cushions: tr.cushions,
            chance: top.hitChance,
            cuePath: tr.path,
            contact: tr.at,
            cueRest: top.sim.cueRest,
            objRest: top.sim.objRest.get(top.ball.id) || null,
        };
        return false;
    }
}

export { EscapeSearch };
