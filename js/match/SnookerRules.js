import { TABLES } from '../physics/tuning.js';
import {
    REDS, COLOURS, YELLOW, PINK, BLACK, SPOTS, BAULK_X, D_RADIUS,
    inD, snookerRack, valueOf, ballName, isRed, isColour,
} from './SnookerSpec.js';

/**
 * Snooker refereed by the WPBSA Official Rules (2022): Section 2
 * definitions and Section 3 the game. A frame between 'player' and 'ai',
 * plus a simple solo practice mode. Pure logic: no THREE, cannon or DOM and
 * no Math.random, so it runs under `node --test`.
 *
 * Words used below (rulebook definitions in brackets):
 * - Ball on (def. 11): a ball the striker may legally hit first. A red at
 *   the start of every turn while reds remain; after a red goes in, a colour
 *   the striker nominates (names); once the reds are gone and the colour
 *   after the last red is played, the colours in order yellow to black.
 * - Break (def. 8): the points one player scores in one visit.
 * - In hand (def. 9): the cue ball is placed by hand on or inside the D
 *   (the half circle on the baulk line) for the next stroke: at the start
 *   of a frame and after the cue ball went in a pocket or off the table.
 * - Snookered (def. 17): no ball on can be hit at both extreme edges in a
 *   straight line without another ball in the way. Cushions never snooker.
 * - Free ball (rule 12): after a foul that leaves the next player
 *   snookered, they may nominate any other ball and treat it as the ball on.
 * - Foul and a miss (rule 14): the striker failed to hit a ball on first;
 *   the opponent may then have every ball put back and the stroke replayed.
 * - Touching ball (rule 8): the cue ball at rest against a ball. It must be
 *   played away without moving that ball.
 * - Re-spotted black (rule 4): scores level when the frame ends on the
 *   black; the black goes back on its spot and the first pot or foul wins.
 *
 * ---------------------------------------------------------------------
 * HOW THE MATCH CODE USES IT
 *
 * `positions` everywhere is an id -> {x, z} map (a plain object or a Map)
 * of the balls on the table, cue ball 0 included when it is in play, in the
 * table frame of SnookerSpec.js. `table` is the { id, onTable } list from
 * Rules.tableView.
 *
 * MUST DO, or the rules go wrong:
 * - Pass positions to beforeShot and judge (ev.positions). Without them
 *   the touching ball, in-hand placement, the free ball and putting the
 *   balls back after a miss cannot be judged ('replace' is not offered).
 * - Leave out of ev.firstContacts a touching ball the cue ball was played
 *   away from (the physics may report it as hit at the strike).
 * - Move the re-spotted colours to v.respotAt, not to the pool foot spot.
 * - Read the verdict in this order: end, reSpottedBlack, foul, keepTurn.
 *   A re-spotted black can come with foul set (a foul that levels the
 *   scores on the last black) and keepTurn true for the offender, if they
 *   drew the lot to go first.
 * - Draw the re-spotted black's lot: pass ev.lot, or an `rng` seeded per
 *   match to the constructor. The built-in default is a fixed seed, so its
 *   first draw is always the same ('ai').
 *
 * 1. `reset()` at the start of a match, then `startFrame(breaker)` at each
 *    frame's break-off. The lag decides the first breaker; after that the
 *    break alternates (rule 3(b)): `nextBreaker()`.
 * 2. While aiming: `nominate(id)` with the colour (or free ball) the
 *    striker aims at (Ben's choice: the colour aimed at is the nominated
 *    colour), so the HUD can show it. judge also takes it as ev.nominated.
 *    It stays until the stroke is judged.
 * 3. As the stroke is played: `snapshot = beforeShot(who, table, positions)`
 *    with the balls as they stand (cue ball already placed when in hand).
 *    A foul choice still open is answered by who plays (the non-offender
 *    playing on, or the offender playing again).
 * 4. When every ball is at rest: `v = judge(ev)` (fields below). Then:
 *    - move each colour in `v.respotAt` ({ id, x, z }, in spotting order);
 *    - `v.end` set: the frame is over ({ winner: 'shooter' | 'opponent',
 *      detail, scores }).
 *    - else `v.reSpottedBlack` set ({ first }): the black is in respotAt,
 *      `first` plays next from in hand.
 *    - else `v.foul` set: `v.chooser` (the non-offender) picks one of
 *      `v.options` and the match code calls `afterFoul(choice)`, which
 *      returns { striker, replace, inHand, freeBall, ballOn, warned, log }.
 *      When `replace` is a positions map, put every ball back there.
 *    - else `v.keepTurn`: the striker plays on (the break goes on), or the
 *      other side comes to the table (`v.next` either way).
 *    `v.inHand` says whether the next stroke is played from the D.
 *    `v.mayClaim`: the striker leads by more than 7 with only the black
 *    left and may end the frame with `claim()` instead of playing on.
 * 5. `hud(who, table)` for the scoreboard; `targets` / `nextTargets` for
 *    the aim assist, coach and AI, as with the pool rules.
 * 6. AI helpers: `pointsLeft(table)`, `snookersRequired(who, table)`,
 *    `mayConcede(table)`, `concede(who)`, `mayClaim(who)`, `claim(who)`,
 *    `penaltyValue(concerned)`, and the geometry exports `isSnookered`,
 *    `effectiveSnookeringBalls`, `directPaths`, `touchingBalls`,
 *    `respotColours`.
 *
 * judge(ev) reads (the pool fields first, as MatchManager passes them):
 * - shooter: 'player' | 'ai', the striker.
 * - snapshot: what beforeShot returned for this stroke (needed: without
 *   it the table before the stroke and every geometry rule are unknown).
 * - potted: object ball ids that went in a pocket during the stroke.
 * - scratch: true when the cue ball went in a pocket (in-off).
 * - firstContact: id of the first ball the cue ball hit, or null.
 * - table: the { id, onTable } list after the stroke, before re-spotting.
 * - wasBreak: the opening stroke (informational; no special rule).
 * - firstContacts (snooker): every ball hit at the very first impact,
 *   normally one id; two when the cue ball met two at once (rule 6).
 *   Defaults to [firstContact]. Leave out a touching ball the cue ball was
 *   played away from: report the first ball hit after leaving it.
 * - positions (snooker): the balls at rest after the stroke, potted and
 *   forced-off balls left out (they are ignored if present).
 * - nominated (snooker): the ball the striker aimed at or declared. Needed
 *   when a colour is on after a red (which colour) and when a free ball was
 *   awarded (the free ball, or a ball on to decline it). Falls back to the
 *   last nominate(id). A red here while a colour is on means the striker
 *   played at a red after a red (7 points, rule 11(d)(iii)). When missing,
 *   the colour hit first is taken as nominated.
 * - touching (snooker): ids the cue ball was touching before the stroke.
 *   Defaults to the snapshot's own test (centres within 2R + 0.1 mm).
 * - touchingMoved (snooker): ids of touching balls the stroke moved (a push
 *   stroke). Defaults to a touching ball that was reported as the first
 *   contact and moved (positions) or went in.
 * - touchingHit (snooker): touching balls the cue ball left and then came
 *   back to hit (off a cushion, say): real contacts, kept in firstContacts.
 * - offTable (snooker): ids forced off the table (0 = the cue ball).
 * - jumped (snooker): the cue ball made a jump shot as def. 20 has it.
 * - impossible (snooker): no way at all to hit the ball on (rule
 *   14(a)(ii)), e.g. the escape search found nothing; no miss.
 * - goodAttempt (snooker): the match code judges that a snookered striker
 *   tried their best to hit the ball on (rule 14(a): "to the best of their
 *   ability"), e.g. the cue ball came within about a ball's width of a ball
 *   on, or the stroke followed the escape search's best line; no miss.
 *   It does not excuse a failure with a clear straight path to a ball on
 *   (14(c) leaves the referee no choice there).
 * - lot (snooker): 'player' | 'ai' plays first in a re-spotted black. When
 *   missing the constructor's rng draws it.
 *
 * The verdict keeps the pool fields { foul, end, keepTurn, respot, log }
 * (foul: the worst foul's reason, or null; respot: ids in spotting order)
 * and adds:
 * - points: scored by the striker this stroke; penalty: given to the
 *   opponent (0 without a foul); fouls: every foul found, { reason, value }.
 * - respotAt: [{ id, x, z }] where each colour goes back.
 * - miss: a foul and a miss was called; missCount: misses in a row from the
 *   same position; warning: choosing 'replace' now brings the referee's
 *   warning (a further failure from there loses the frame).
 * - freeBall: the non-offender is snookered and gets a free ball if they
 *   play on; options: the non-offender's choices, 'play' (play on from
 *   where the balls are), 'playAgain' (the offender plays again from there)
 *   and, after a miss with positions known, 'replace' (every ball put
 *   back, the offender plays again from the original position); chooser:
 *   who picks.
 * - next: who plays next (provisional after a foul: the chooser);
 *   inHand: the next stroke is from the D; ballOn: { ids, label } for next.
 * - scores: both scores; break: the striker's break so far.
 * - reSpottedBlack: null or { first }.
 * - mayClaim: the striker may claim the frame (only the black left, more
 *   than 7 ahead, def. 1(b)).
 * - touching: balls on, or that could be on, that the cue ball now rests
 *   against (call TOUCHING BALL, rule 8(a), (e)); touchingAll: every ball
 *   it rests against.
 *
 * Where the rulebook leaves it to the referee, this code reads it so:
 * - Foul and a miss: called on every failure to hit a ball on first unless
 *   someone needed snookers before or after the stroke, ev.impossible, or
 *   (snookered only) ev.goodAttempt (see callMiss).
 * - Full-ball contact for the three-miss rule (14(d)): the centre line
 *   clear for a colour, the whole diameter clear of colours for a red.
 * - 'replace' restores the whole position before the stroke, free ball and
 *   in hand included (a stroke from in hand is replayed from in hand).
 * - The lot decides who plays first in a re-spotted black (the rulebook
 *   gives the lot's winner the choice; pass ev.lot to let them choose).
 * - Black alone and more than 7 between the scores: the frame goes at once
 *   to a leader who is not at the table (def. 1(c)); a leader at the table
 *   may claim it (def. 1(b)) or play on.
 * - Snookers required counts 4 a snooker, or the colour on's value in the
 *   colours.
 *
 * Rules a video game cannot break, so left out: feet off the floor
 * (11(a)(iii)), non-standard cue (11(a)(xi)), striking the cue ball twice
 * (11(a)(ii)), touching a ball with the body or cue (11(b)(vi)), striking
 * while balls move or before the spotting is done (11(a)(i), 11(b)(i),
 * 11(b)(ii)), a ball off the table used or anything used to measure
 * (11(d)(i), 11(d)(ii), 11(g)), another ball as the cue ball (11(d)(iv)),
 * fouls out of turn, in the consultation period or before a stroke (3(k),
 * 10(i), 11(e), 11(f), 14(e)), ball on the edge of a pocket (rule 9),
 * four-handed and six-reds variations, stalemate (rule 17), unsporting
 * conduct and time wasting (Section 4). Not modelled: the push stroke's
 * fine-edge exception for almost touching balls (def. 19(b)).
 */

const { length: L, ballRadius: BALL_R } = TABLES.snooker12;

// A spot is occupied when a ball placed on it would come within this of
// touching another (def. 18). Strict, so the apex red of a fresh rack,
// 0.01 mm clear of the pink, leaves the pink spot free (rule 2(a)(i)).
const SPOT_TOL = 1e-6;
// The cue ball counts as touching a ball within 0.1 mm: too thin a gap to
// see, the width the physics treats as a ball on a cushion (Cluster.js).
// The same width decides a touching ball (rule 8), that a touching ball on
// leaves the cue ball not snookered, and that a path which only grazes a
// ball, or leaves one it rests against, is not obstructed (def. 17).
const TOUCH_TOL = 1e-4;
// A colour spotted along a line (rule 7(g), 7(h)) is left this far clear of
// the nearest ball, so it never counts as touching (rule 7(i)).
const SPOT_GAP = 2e-4;
// A ball moved during a stroke if it ends up more than 0.1 mm away.
const MOVE_TOL = 1e-4;
// Balls nearer the cue ball than this to each other are equidistant
// (def. 17(b)(ii)).
const EQUAL_TOL = 1e-6;
// Straight lines sampled from the thinnest contact on one side to the
// other, for the miss rule's "clear path" and "full ball" (rule 14).
const RAYS = 64;
// Every foul costs at least 4 points (rule 11).
const MIN_PENALTY = 4;
// Spot order by value, highest first (rule 7(e)).
const SPOT_ORDER = [...COLOURS].reverse();
// 2 + 3 + 4 + 5 + 6 + 7.
const COLOUR_TOTAL = COLOURS.reduce((s, id) => s + valueOf(id), 0);

const other = who => who === 'player' ? 'ai' : 'player';
const nameOf = who => who === 'player' ? 'You' : 'The AI';
const toWhom = who => who === 'player' ? 'you' : 'the AI';
const verb = (who, word) => who === 'player' ? word : `${word}s`;
const unique = ids => [...new Set(ids)];
const pts = n => `${n} point${n === 1 ? '' : 's'}`;

/** A tiny seeded generator (mulberry32), the default for drawing lots. */
function seeded(seed){
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/* ---------- Positions ---------- */

/** id -> {x, z} as a Map with number keys, from a plain object or a Map. */
function toMap(positions){
    if (!positions) return null;
    const entries = positions instanceof Map ? [...positions] : Object.entries(positions);
    return new Map(entries.map(([k, p]) => [Number(k), { x: p.x, z: p.z }]));
}

function toObject(map){
    if (!map) return null;
    const out = {};
    for (const [id, p] of map) out[id] = { x: p.x, z: p.z };
    return out;
}

function onTableSet(table){
    return new Set((table || []).filter(b => b.onTable).map(b => b.id));
}

/* ---------- Geometry ---------- */

/** Does ball `b` stand in the way of the cue ball's centre running
    straight from `cue` to `end`? Only a ball ahead of the cue ball can
    (one behind or beside it, even one it rests against, is left behind as
    it moves off), and only if its centre comes nearer than 2R to the path,
    less TOUCH_TOL so a ball the path just grazes does not count. */
function blocks(b, cue, end, r){
    const abx = end.x - cue.x, abz = end.z - cue.z;
    const len2 = abx * abx + abz * abz;
    if (len2 === 0) return false;
    const t = ((b.x - cue.x) * abx + (b.z - cue.z) * abz) / len2;
    if (t <= 1e-12) return false;
    const u = Math.min(1, t);
    return Math.hypot(cue.x + u * abx - b.x, cue.z + u * abz - b.z) < 2 * r - TOUCH_TOL;
}

/** Is the straight run from `cue` to `end` free of every ball in
    `blockers`? */
function pathClear(cue, end, blockers, r){
    for (const b of blockers) if (blocks(b, cue, end, r)) return false;
    return true;
}

/** Where the cue ball's centre is at the thinnest contact on each side of
    `obj` (the two tangents from the cue ball's centre to the circle of
    radius 2R round the object ball), or null when the two touch (the
    touchingBalls test). */
function edgeContacts(cue, obj, r){
    const dx = obj.x - cue.x, dz = obj.z - cue.z;
    const d = Math.hypot(dx, dz), c = 2 * r;
    if (d <= c + TOUCH_TOL) return null;
    const a = Math.asin(c / d), t = Math.sqrt(d * d - c * c);
    const ux = dx / d, uz = dz / d;
    const at = s => {
        const cs = Math.cos(s), sn = Math.sin(s);
        return { x: cue.x + t * (ux * cs - uz * sn), z: cue.z + t * (ux * sn + uz * cs) };
    };
    return [at(a), at(-a)];
}

/** Both extreme edges of `obj` free of `blockers` (def. 17)? A touching
    ball counts as free: nothing stands between them. */
function bothEdgesClear(cue, obj, blockers, r){
    const e = edgeContacts(cue, obj, r);
    if (!e) return true;
    return pathClear(cue, e[0], blockers, r) && pathClear(cue, e[1], blockers, r);
}

/** Straight lines from the cue ball to every part of `obj`, thinnest on
    one side through full ball to thinnest on the other (n even, so one is
    the full-ball line): is any free of `blockers`, are they all, and is
    the full-ball one? */
function contactRays(cue, obj, blockers, r, n = RAYS){
    const dx = obj.x - cue.x, dz = obj.z - cue.z;
    const d = Math.hypot(dx, dz), c = 2 * r;
    if (d <= c + TOUCH_TOL) return { any: true, all: true, centre: true };
    const ux = dx / d, uz = dz / d, a = Math.asin(c / d);
    let clear = 0, centre = false;
    for (let k = 0; k <= n; k++){
        const psi = -a + 2 * a * k / n;
        const cs = Math.cos(psi), sn = Math.sin(psi);
        // Along this line the cue ball first meets the object ball here.
        const s = d * cs - Math.sqrt(Math.max(0, c * c - d * d * sn * sn));
        const end = { x: cue.x + s * (ux * cs - uz * sn), z: cue.z + s * (ux * sn + uz * cs) };
        if (pathClear(cue, end, blockers, r)){
            clear++;
            if (2 * k === n) centre = true;
        }
    }
    return { any: clear > 0, all: clear === n + 1, centre };
}

/** The balls on, and every other object ball (the possible obstructions). */
function splitBalls(map, onIds){
    const onSet = new Set(onIds);
    const on = [], blockers = [];
    for (const [id, p] of map){
        if (id <= 0) continue;
        (onSet.has(id) ? on : blockers).push({ id, x: p.x, z: p.z });
    }
    return { on, blockers };
}

const dSampleCache = new Map();

/** Cue ball spots covering the D: rings `step` apart, the outer one on
    the curve, each ring's ends on the baulk line. */
function dSamples(step){
    if (dSampleCache.has(step)) return dSampleCache.get(step);
    const out = [];
    const n = Math.max(1, Math.ceil(D_RADIUS / step));
    for (let k = 0; k <= n; k++){
        const rad = D_RADIUS * k / n;
        const m = k === 0 ? 0 : Math.max(2, Math.ceil(Math.PI * rad / step));
        for (let j = 0; j <= m; j++){
            const th = Math.PI / 2 + (m ? Math.PI * j / m : 0);
            out.push({ x: Math.min(BAULK_X, BAULK_X + rad * Math.cos(th)), z: rad * Math.sin(th) });
        }
    }
    dSampleCache.set(step, out);
    return out;
}

/**
 * Is the cue ball snookered on `onIds` (def. 17)? No ball on can be hit at
 * both extreme edges in a straight line without a ball not on in the way;
 * balls on never obstruct, cushions never snooker. With `inHand` (or no
 * cue ball in `positions`), snookered only if so from every spot in the D
 * the cue ball fits (def. 17(a)), sampled every `step` (default R/2). A
 * cue ball touching a ball on is not snookered.
 */
export function isSnookered(positions, onIds, { radius = BALL_R, inHand = false, step = null } = {}){
    const map = toMap(positions) || new Map();
    const { on, blockers } = splitBalls(map, onIds);
    if (!on.length) return false;
    const cue = map.get(0);
    if (!inHand && cue) return !on.some(o => bothEdgesClear(cue, o, blockers, radius));
    const balls = [...on, ...blockers];
    for (const p of dSamples(step || radius / 2)){
        if (balls.some(b => Math.hypot(b.x - p.x, b.z - p.z) < 2 * radius)) continue;
        if (on.some(o => bothEdgesClear(p, o, blockers, radius))) return false;
    }
    return true;
}

/**
 * The effective snookering ball(s) (def. 17(b), (c)) for a cue ball in
 * play: for each ball on, the obstructing ball nearest the cue ball (all
 * of them when equidistant); when different balls on are blocked by
 * different balls, there is none. [] when the cue ball is not snookered.
 */
export function effectiveSnookeringBalls(positions, onIds, { radius = BALL_R } = {}){
    const map = toMap(positions) || new Map();
    const cue = map.get(0);
    const { on, blockers } = splitBalls(map, onIds);
    if (!cue || !on.length) return [];
    const dist = b => Math.hypot(b.x - cue.x, b.z - cue.z);
    let common = null;
    for (const o of on){
        const e = edgeContacts(cue, o, radius);
        if (!e) return [];
        const hit = blockers.filter(b => blocks(b, cue, e[0], radius) || blocks(b, cue, e[1], radius));
        if (!hit.length) return [];
        const near = Math.min(...hit.map(dist));
        const nearest = hit.filter(b => dist(b) - near <= EQUAL_TOL).map(b => b.id);
        common = common === null ? nearest : common.filter(id => nearest.includes(id));
        if (!common.length) return [];
    }
    return common.sort((a, b) => a - b);
}

/**
 * Straight paths from the cue ball to the balls on, for the miss rule:
 * `clear` when some part of some ball on can be hit directly (rule 14(c));
 * `full` when one can be hit full ball, its centre line clear (rule
 * 14(d)'s "central, full ball, contact"), or for a red its whole diameter
 * clear of colours (14(d): "in the case of Reds ... a full diameter").
 * Sampled at RAYS + 1 lines per ball.
 */
export function directPaths(positions, onIds, { radius = BALL_R } = {}){
    const map = toMap(positions) || new Map();
    const cue = map.get(0);
    const { on, blockers } = splitBalls(map, onIds);
    if (!cue || !on.length) return { clear: false, full: false };
    let clear = false, full = false;
    for (const o of on){
        const rays = contactRays(cue, o, blockers, radius);
        clear = clear || rays.any;
        full = full || (isRed(o.id) ? rays.all : rays.centre);
        if (full) break;
    }
    return { clear, full };
}

/** Object balls the cue ball is touching (centres within 2R + `tol`). */
export function touchingBalls(positions, { radius = BALL_R, tol = TOUCH_TOL } = {}){
    const map = toMap(positions) || new Map();
    const cue = map.get(0);
    if (!cue) return [];
    const out = [];
    for (const [id, p] of map){
        if (id > 0 && Math.hypot(p.x - cue.x, p.z - cue.z) <= 2 * radius + tol) out.push(id);
    }
    return out.sort((a, b) => a - b);
}

/** The t in [lo, hi] nearest 0 where a ball at origin + t·dir (dir a unit
    vector) is at least `clear` from every ball's centre, or null. Each
    ball rules out an open stretch of the line; the answer is 0 or the end
    of one of those stretches. */
function nearestFree(origin, dir, lo, hi, balls, clear){
    const cuts = [];
    for (const b of balls){
        const wx = origin.x - b.x, wz = origin.z - b.z;
        const half = wx * dir.x + wz * dir.z;
        const disc = half * half - (wx * wx + wz * wz - clear * clear);
        if (disc <= 0) continue;
        const s = Math.sqrt(disc);
        cuts.push([-half - s, -half + s]);
    }
    const ok = t => t >= lo - 1e-12 && t <= hi + 1e-12
        && !cuts.some(([a, b]) => t > a + 1e-12 && t < b - 1e-12);
    let best = null;
    for (const t of [0, ...cuts.flat()]){
        if (ok(t) && (best === null || Math.abs(t) < Math.abs(best))) best = t;
    }
    return best;
}

/** Rule 7(g), 7(h): every spot taken. As near the colour's own spot as it
    goes between the spot and the top cushion; for pink and black, failing
    that, as near as it goes on the centre line. Other colours get the
    same fallback along their own line (the rules never need it: 22 balls
    cannot fill a line the length of the table). */
function lineSpot(id, balls, radius){
    const own = SPOTS[id];
    const dir = { x: 1, z: 0 };
    const top = L / 2 - radius - own.x;
    const clear = 2 * radius + SPOT_GAP;
    let t = nearestFree(own, dir, 0, top, balls, clear);
    if (t === null){
        const bottom = (-L / 2 + radius) - own.x;
        t = nearestFree(own, dir, bottom, top, balls, clear);
    }
    return { x: own.x + (t === null ? 0 : t), z: own.z };
}

/**
 * Where potted colours go back (rule 7): each on its own spot when free;
 * colours whose own spot is occupied, highest value first (7(f)), on the
 * highest value spot free (7(e)), else by 7(g)/(h). `positions` are the
 * balls staying on the table (the cue ball only if in play). Returns
 * [{ id, x, z }] in spotting order; reds are never spotted.
 */
export function respotColours(ids, positions, { radius = BALL_R } = {}){
    const map = toMap(positions) || new Map();
    const todo = unique(ids).filter(isColour).sort((a, b) => valueOf(b) - valueOf(a));
    const balls = [];
    for (const [id, p] of map) if (id >= 0 && !todo.includes(id)) balls.push({ x: p.x, z: p.z });
    const occupied = p => balls.some(b => Math.hypot(b.x - p.x, b.z - p.z) < 2 * radius + SPOT_TOL);
    const out = [];
    const put = (id, p) => {
        out.push({ id, x: p.x, z: p.z });
        balls.push({ x: p.x, z: p.z });
    };
    const waiting = [];
    for (const id of todo){
        if (occupied(SPOTS[id])) waiting.push(id);
        else put(id, SPOTS[id]);
    }
    for (const id of waiting){
        const free = SPOT_ORDER.find(s => !occupied(SPOTS[s]));
        put(id, free !== undefined ? SPOTS[free] : lineSpot(id, balls, radius));
    }
    return out;
}

/** Points still to play for: 8 for each red (red and black), the colour
    due after a red, then the colours still up in the sequence. */
function pointsLeftFor(reds, phase, cleared){
    if (phase === 'colours') return COLOURS.slice(cleared).reduce((s, id) => s + valueOf(id), 0);
    return 8 * reds + COLOUR_TOTAL + (phase === 'colour' ? valueOf(BLACK) : 0);
}

function verdict(){
    return {
        foul: null, end: null, keepTurn: false, respot: [], log: [],
        points: 0, penalty: 0, fouls: [], respotAt: [],
        miss: false, missCount: 0, warning: false,
        freeBall: false, options: [], chooser: null,
        next: null, inHand: false, ballOn: null,
        scores: null, break: 0, reSpottedBlack: null, mayClaim: false,
        touching: [], touchingAll: [],
    };
}

/**
 * The referee. State (read it, change it only through the methods):
 * - striker: who is at the table; phase: 'red' (a red is on), 'colour'
 *   (a colour of the striker's choice, after a red) or 'colours' (the
 *   colours in order); cleared: colours already potted for good (0-6), so
 *   the colour on is COLOURS[cleared];
 * - scores, breakPts (the striker's current break), highBreak (per side,
 *   for the match);
 * - freeBall, inHand, nominated, reSpottedBlack;
 * - missSeq: the foul-and-a-miss run, { offender, count, fullBall, warned };
 * - pending: a foul waiting for the non-offender's choice; over: the end.
 */
export class SnookerRules {
    /** `radius`: ball radius (the snooker table's by default). `rng`: a
        function giving [0, 1) for drawing lots. Pass one seeded per match
        (or ev.lot): the default has a fixed seed, so it always draws the
        same. No Math.random. */
    constructor({ radius = BALL_R, rng = null } = {}){
        this.id = 'snooker';
        this.name = 'Snooker';
        this.ids = [...REDS, ...COLOURS];
        this.breakInKitchen = false;
        this.requiresRailAfterContact = false;
        this.radius = radius;
        this.rng = rng || seeded(1);
        this.reset();
    }

    /** A new match: scores, high breaks, the frame and practice state. */
    reset(){
        this.highBreak = { player: 0, ai: 0 };
        this.breaker = null;
        this.startFrame(null);
        this.practiceReset();
    }

    /** A new frame: 0-0, reds on, `breaker` to play from in hand. */
    startFrame(breaker = null){
        this.breaker = breaker;
        this.striker = breaker;
        this.scores = { player: 0, ai: 0 };
        this.phase = 'red';
        this.cleared = 0;
        this.up = new Set(this.ids);
        this.breakPts = 0;
        this.freeBall = false;
        this.inHand = true;
        this.nominated = null;
        this.reSpottedBlack = false;
        this.missSeq = null;
        this.fromOriginal = false;
        this.pending = null;
        this.over = null;
    }

    /** Who breaks off the next frame: the break alternates (rule 3(b)). */
    nextBreaker(){
        return this.breaker ? other(this.breaker) : 'player';
    }

    /** The frame's starting layout (rule 2). Extra arguments the pool
        racks take are ignored. */
    layout(radius = this.radius){
        return snookerRack(radius);
    }

    /** Reds on the table, as last seen (beforeShot's table, judge's after
        the stroke). Setting it (load) keeps the highest numbered reds. */
    get redsLeft(){
        return REDS.filter(id => this.up.has(id)).length;
    }

    set redsLeft(n){
        for (const id of REDS) this.up.delete(id);
        for (const id of REDS.slice(REDS.length - n)) this.up.add(id);
    }

    /** A copy of the turn state, for saving or a what-if. */
    state(){
        return {
            striker: this.striker, phase: this.phase, cleared: this.cleared,
            up: [...this.up].sort((a, b) => a - b),
            redsLeft: this.redsLeft, scores: { ...this.scores }, breakPts: this.breakPts,
            highBreak: { ...this.highBreak }, freeBall: this.freeBall, inHand: this.inHand,
            nominated: this.nominated, reSpottedBlack: this.reSpottedBlack,
            missSeq: this.missSeq && { ...this.missSeq }, fromOriginal: this.fromOriginal,
            breaker: this.breaker, over: this.over,
        };
    }

    /** Set any part of the turn state (a saved state(), a practice setup or
        a test position). Clears a pending foul choice. `up` (object balls on
        the table) wins over `redsLeft`. */
    load(s){
        for (const k of ['striker', 'phase', 'cleared', 'breakPts', 'freeBall',
                         'inHand', 'nominated', 'reSpottedBlack', 'fromOriginal', 'breaker', 'over']){
            if (s[k] !== undefined) this[k] = s[k];
        }
        if (s.up) this.up = new Set(s.up);
        else if (s.redsLeft !== undefined) this.redsLeft = s.redsLeft;
        if (s.scores) this.scores = { ...this.scores, ...s.scores };
        if (s.highBreak) this.highBreak = { ...this.highBreak, ...s.highBreak };
        if (s.missSeq !== undefined) this.missSeq = s.missSeq && { ...s.missSeq };
        this.pending = null;
    }

    /** The ball the striker is aiming at (a colour after a red, or a free
        ball), shown by the HUD and used by judge when ev.nominated is
        missing. Kept until the stroke is judged, also when beforeShot
        answers an open foul choice. null clears it. */
    nominate(id){
        this.nominated = id === undefined ? null : id;
    }

    /* ---------- Ball on ---------- */

    /** Where a new turn starts: a red while reds remain, else the colours. */
    startPhase(reds){
        return reds > 0 ? 'red' : 'colours';
    }

    /** What `who` is on: { phase, ids, label, freeBall }. The striker's
        current ball on; for the other side, what their next turn starts
        on. `label` is 'red', 'colour' or the colour's name. */
    ballOn(who = this.striker, table = null){
        const on = table ? onTableSet(table) : this.up;
        const has = id => on.has(id);
        const reds = REDS.filter(has);
        const striking = who === this.striker;
        let phase = striking ? this.phase : this.startPhase(reds.length);
        if (phase === 'red' && !reds.length) phase = 'colours';
        const freeBall = striking && this.freeBall;
        if (phase === 'red') return { phase, ids: reds, label: 'red', freeBall };
        if (phase === 'colour') return { phase, ids: COLOURS.filter(has), label: 'colour', freeBall: false };
        const k = COLOURS[this.cleared];
        return { phase, ids: k !== undefined && has(k) ? [k] : [], label: k !== undefined ? ballName(k) : 'none', freeBall };
    }

    /** Balls `who` may hit first. With a free ball, any object ball (the
        one aimed at is nominated). */
    targets(who, table){
        const on = this.ballOn(who, table);
        if (!on.freeBall) return on.ids;
        const up = onTableSet(table);
        return this.ids.filter(id => up.has(id));
    }

    /** What `who` is on after potting `potId` legally this turn. */
    nextTargets(who, table, potId){
        const on = this.ballOn(who, table);
        const up = onTableSet(table);
        if (on.phase === 'red') return COLOURS.filter(id => up.has(id));
        if (on.phase === 'colour'){
            const reds = REDS.filter(id => up.has(id));
            return reds.length ? reds : [YELLOW];
        }
        const k = COLOURS[this.cleared];
        if (potId !== k) return [k];            // a free ball goes back; still on k
        return k === BLACK ? [] : [COLOURS[this.cleared + 1]];
    }

    /** No smash-the-pack break in snooker. */
    tableOpen(){ return false; }

    /** Penalty for a foul by the striker now (rule 11): at least 4, the
        value of the ball on, or of the ball concerned if higher. */
    penaltyValue(concerned = 0, nominated = this.nominated){
        let on = 1;
        if (this.phase === 'colour') on = isColour(nominated) ? valueOf(nominated) : 7;
        else if (this.phase === 'colours') on = valueOf(COLOURS[this.cleared]);
        return Math.max(MIN_PENALTY, on, valueOf(concerned));
    }

    /* ---------- Points ---------- */

    /** Points still on the table: 8 per red left (red and black), the
        colour due after a red if one is, and the colours still up. */
    pointsLeft(table = null){
        const reds = table ? REDS.filter(id => onTableSet(table).has(id)).length : this.redsLeft;
        let phase = this.phase;
        if (phase === 'red' && !reds) phase = 'colours';
        return pointsLeftFor(reds, phase, this.cleared);
    }

    /** How many snookers `who` needs: 0 unless behind by more than the
        points left; else enough fouls of 4 (or the value of the colour on
        in the colours) to close the gap. */
    snookersRequired(who, table = null){
        const behind = this.scores[other(who)] - this.scores[who];
        const left = this.pointsLeft(table);
        if (behind <= left) return 0;
        const reds = table ? REDS.filter(id => onTableSet(table).has(id)).length : this.redsLeft;
        const each = reds > 0 || this.phase !== 'colours'
            ? MIN_PENALTY : Math.max(MIN_PENALTY, valueOf(COLOURS[this.cleared]));
        return Math.ceil((behind - left) / each);
    }

    /** A frame may only be conceded once someone needs snookers (Section 4
        rule 2(b)). */
    mayConcede(table = null){
        return this.snookersRequired('player', table) > 0 || this.snookersRequired('ai', table) > 0;
    }

    /** `who` concedes the frame (def. 1(a)). */
    concede(who){
        this.pending = null;
        this.over = { winner: other(who), detail: `${nameOf(who)} conceded the frame.`, scores: { ...this.scores } };
        return this.over;
    }

    /* ---------- The stroke ---------- */

    /** A new turn for `who`. */
    newTurn(who, reds){
        this.striker = who;
        this.phase = this.startPhase(reds);
        this.breakPts = 0;
        this.freeBall = false;
        this.nominated = null;
    }

    /** How things stand as the stroke is played, for judge. An unanswered
        foul choice is taken from who plays: the non-offender playing on, or
        the offender playing again; a nomination made while aiming stays. */
    beforeShot(who, table, positions = null){
        if (this.pending) this.afterFoul(who === this.pending.offender ? 'playAgain' : 'play');
        if (table && table.length) this.up = onTableSet(table);
        const reds = this.redsLeft;
        if (who !== this.striker) this.newTurn(who, reds);
        if (this.phase === 'red' && !reds) this.phase = 'colours';
        const map = toMap(positions);
        return {
            striker: who,
            phase: this.phase, cleared: this.cleared, reds,
            onTable: [...this.up].sort((a, b) => a - b),
            freeBall: this.freeBall, inHand: this.inHand,
            reSpottedBlack: this.reSpottedBlack, fromOriginal: this.fromOriginal,
            nominated: this.nominated,
            scores: { ...this.scores }, breakPts: this.breakPts,
            pointsLeft: pointsLeftFor(reds, this.phase, this.cleared),
            positions: toObject(map),
            touching: map ? touchingBalls(map, { radius: this.radius }) : [],
        };
    }

    /** What counts as on for this stroke, with the nomination worked out:
        ids (balls on), legal(contacts) (a fair first impact), free (the
        nominated free ball or null), value (of the ball on, for
        penalties), hitOk (balls whose first hit is no miss), pottable
        (balls that may legally drop), unnominated (a colour was due and
        none was nominated: any foul is 7), touchingExempt (played away
        from a touching ball on and hit nothing: no foul, rule 8(c)). */
    resolveOn(snap, s){
        const on = this.onFor(snap, s.nominated, s.contacts, s.touching);
        on.touchingExempt = !s.contacts.length
            && s.touching.some(id => !s.pushed.includes(id) && (on.ids.has(id) || id === on.free));
        return on;
    }

    /** resolveOn's work, all but the touching-ball exemption. */
    onFor(snap, nominated, contacts, touching){
        const up = new Set(snap.onTable);
        const has = id => !snap.onTable.length || up.has(id);
        const nom = nominated === undefined ? null : nominated;
        if (snap.phase === 'red'){
            const reds = REDS.filter(has);
            let free = null;
            if (snap.freeBall){
                if (isColour(nom) && has(nom)) free = nom;
                else if (nom === null) free = contacts.find(isColour) ?? null;
            }
            const ids = new Set(reds);
            const legal = c => free !== null
                ? c.includes(free) && c.every(id => id === free || ids.has(id))
                : c.length > 0 && c.every(id => ids.has(id));
            return { ids, free, value: 1, legal,
                     hitOk: free !== null ? new Set([free]) : ids,
                     pottable: new Set(free !== null ? [...reds, free] : reds) };
        }
        if (snap.phase === 'colour'){
            const colours = COLOURS.filter(has);
            let c = isColour(nom) && has(nom) ? nom : null;
            if (c === null && nom === null){
                if (contacts.length === 1 && isColour(contacts[0])) c = contacts[0];
                else if (!contacts.length){
                    // Played away from a touching colour: deemed declared on it
                    // (rule 8(a) asks the striker to declare; take the cheapest).
                    const t = touching.filter(isColour).sort((a, b) => valueOf(a) - valueOf(b));
                    if (t.length) c = t[0];
                }
            }
            if (c === null){
                return { ids: new Set(), free: null, value: 7, unnominated: true, playedRed: isRed(nom),
                         legal: () => false, hitOk: new Set(colours), pottable: new Set() };
            }
            return { ids: new Set([c]), free: null, value: valueOf(c), colour: c,
                     legal: cs => cs.length === 1 && cs[0] === c,
                     hitOk: new Set(colours), pottable: new Set([c]) };
        }
        const k = COLOURS[snap.cleared];
        let free = null;
        if (snap.freeBall){
            if (isColour(nom) && nom !== k && has(nom)) free = nom;
            else if (nom === null) free = contacts.find(id => isColour(id) && id !== k) ?? null;
        }
        const legal = c => free !== null
            ? c.includes(free) && c.every(id => id === free || id === k)
            : c.length === 1 && c[0] === k;
        return { ids: new Set([k]), free, value: valueOf(k), colour: k, legal,
                 hitOk: new Set([free !== null ? free : k]),
                 pottable: new Set(free !== null ? [k, free] : [k]) };
    }

    /** The plain facts of a finished stroke: what went in or off, what is
        still up, the balls the cue ball touched before it and which of
        those it pushed, and the first contacts that count. */
    readStroke(ev, snap){
        const before = toMap(snap.positions);
        const after = toMap(ev.positions);
        const onBefore = snap.onTable.length ? new Set(snap.onTable) : new Set(this.ids);
        const potted = unique(ev.potted || []).filter(id => id > 0);
        const offTable = unique(ev.offTable || []);
        const objOff = offTable.filter(id => id > 0);
        const inOff = !!ev.scratch || (ev.potted || []).includes(0);
        const cueGone = inOff || offTable.includes(0);
        const gone = new Set([...potted, ...objOff]);
        const onAfter = ev.table && ev.table.length
            ? new Set(ev.table.filter(b => b.onTable && b.id > 0 && !gone.has(b.id)).map(b => b.id))
            : new Set([...onBefore].filter(id => !gone.has(id)));

        // A touching ball the stroke moved is a push; one it left alone does
        // not count as hit.
        const touching = ev.touching ? unique(ev.touching) : snap.touching;
        const raw = Array.isArray(ev.firstContacts) ? unique(ev.firstContacts)
            : (ev.firstContact !== null && ev.firstContact !== undefined ? [ev.firstContact] : []);
        const movedOrGone = id => {
            if (gone.has(id)) return true;
            const a = before && before.get(id), b = after && after.get(id);
            if (!a || !b) return true;    // no positions: trust the reported contact
            return Math.hypot(a.x - b.x, a.z - b.z) > MOVE_TOL;
        };
        const pushed = ev.touchingMoved ? unique(ev.touchingMoved)
            : touching.filter(id => raw.includes(id) && movedOrGone(id));
        const rehit = unique(ev.touchingHit || []);
        const contacts = raw.filter(id => id > 0 && (!touching.includes(id) || pushed.includes(id) || rehit.includes(id)));
        const nominated = ev.nominated !== undefined && ev.nominated !== null ? ev.nominated : snap.nominated;
        return { before, after, onBefore, onAfter, potted, objOff, inOff, cueGone,
                 touching, pushed, contacts, nominated,
                 redsAfter: REDS.filter(id => onAfter.has(id)).length };
    }

    /** Every foul in the stroke as { reason, value } (rule 11: at least 4,
        the ball on's value or the ball concerned's, whichever is higher;
        the highest counts, rule 10(g)), and the points of a legal stroke. */
    referee(ev, snap, s, on){
        const fouls = [];
        const val = id => id === on.free ? on.value : valueOf(id);
        // With no colour nominated the ball on is worth 7 (11(d)(vi)).
        const foul = (reason, concerned = 0) =>
            fouls.push({ reason, value: Math.max(MIN_PENALTY, on.value, concerned) });
        const { contacts } = s;

        if (snap.inHand && s.before && s.before.has(0)){
            const c = s.before.get(0);
            if (!inD(c.x, c.z, 1e-6)) foul('the cue ball was played from outside the D');       // 11(a)(v)
        }
        if (ev.jumped) foul('a jump shot');                                                       // 11(a)(x)
        if (!contacts.length){
            if (!on.touchingExempt){                                                              // 11(a)(vi), 8(c)
                foul(on.unnominated ? 'the cue ball hit nothing, with no colour nominated' : 'the cue ball hit nothing');
            }
        } else if (!on.legal(contacts)){
            if (on.unnominated){                                                                  // 11(d)(iii), (vi)
                foul(on.playedRed || contacts.some(isRed) ? 'played at a red straight after a red'
                                                          : 'no colour nominated');
            } else if (contacts.length > 1){                                                      // rule 6, 11(c)
                foul(`two balls hit at once (${contacts.map(ballName).join(' and ')})`,
                     Math.max(...contacts.map(val)));
            } else {                                                                              // 11(b)(iv)
                const want = on.free !== null ? `the free ball ${ballName(on.free)}`
                    : snap.phase === 'red' ? 'a red' : `the ${ballName(on.colour)}`;
                foul(`wrong ball first (the ${ballName(contacts[0])}, ${want} was on)`, val(contacts[0]));
            }
        }
        for (const id of s.potted){
            if (!on.pottable.has(id)) foul(`the ${ballName(id)} went in but was not on`, val(id));   // 11(b)(iii)
        }
        if (s.cueGone) foul(s.inOff ? 'in-off (the cue ball went in a pocket)'
                                    : 'the cue ball left the table');                             // 11(a)(vii), (b)(x)
        for (const id of s.objOff) foul(`the ${ballName(id)} was forced off the table`, val(id)); // 11(b)(x)
        for (const id of s.pushed) foul(`push stroke (the touching ${ballName(id)} moved)`, val(id)); // 8(b), 11(b)(v)
        if (fouls.length) return { fouls, points: 0 };

        // Points (rules 3(g), 3(h), 12(c)-(e)): each red, plus a free ball
        // taken as a red; the nominated colour; in the colours, the colour on
        // for it or for a free ball (both down: scored once).
        let points = 0;
        if (snap.phase === 'red'){
            points = s.potted.filter(isRed).length + (on.free !== null && s.potted.includes(on.free) ? 1 : 0);
        } else if (snap.phase === 'colour'){
            points = s.potted.includes(on.colour) ? valueOf(on.colour) : 0;
        } else if (s.potted.includes(on.colour) || (on.free !== null && s.potted.includes(on.free))){
            points = valueOf(on.colour);
        }

        // Free ball snooker (rule 12(b)(ii), 11(a)(viii)): a non-scoring free
        // ball stroke must not leave the free ball snookering the next player
        // on all reds or the ball on, unless only pink and black are left.
        if (!points && on.free !== null && s.after && s.after.has(0)){
            const pinkBlack = s.onBefore.size === 2 && s.onBefore.has(PINK) && s.onBefore.has(BLACK);
            const nextOn = s.redsAfter ? REDS.filter(id => s.onAfter.has(id)) : [COLOURS[snap.cleared]];
            const stay = new Map([...s.after].filter(([id]) => id === 0 || s.onAfter.has(id)));
            if (!pinkBlack && effectiveSnookeringBalls(stay, nextOn, { radius: this.radius }).includes(on.free)){
                foul(`snookered the next player behind the free ball ${ballName(on.free)}`);
            }
        }
        return { fouls, points };
    }

    /**
     * Foul and a miss (rule 14), and the miss run kept in missSeq. Returns
     * { miss, count, award } (award: the frame goes to the opponent).
     *
     * A failure to hit a ball on first is judged in this order:
     * - hitting it was impossible (14(a)(ii), ev.impossible): no miss;
     * - a second or later failure from the original position after a miss
     *   with full-ball contact available (14(d)(i)): a miss, whatever the
     *   score;
     * - a player needed snookers before or after the stroke (14(a)(i),
     *   taken as never intentional): no miss;
     * - a clear straight path to some part of a ball on (14(c)): a miss;
     * - snookered: a miss unless ev.goodAttempt, the match code's judgement
     *   that the striker tried their best (14(a)). Without positions the
     *   path is unknown and judged as snookered.
     * After a miss with full-ball contact available (14(d)), the third
     * failure after the warning loses the frame. Other runs have no limit:
     * a clear path can always be hit, and a fair escape attempt stops a
     * snookered run.
     */
    callMiss(ev, snap, s, on, penalty){
        const shooter = snap.striker;
        const seq = snap.fromOriginal && this.missSeq && this.missSeq.offender === shooter ? this.missSeq : null;
        this.fromOriginal = false;
        const failed = s.contacts.length ? !s.contacts.some(id => on.hitOk.has(id)) : !on.touchingExempt;
        let miss = false, paths = null;
        if (penalty && failed && !ev.impossible){
            paths = s.before && s.before.has(0) ? directPaths(s.before, [...on.hitOk], { radius: this.radius }) : null;
            const after = { ...this.scores };
            after[other(shooter)] += penalty;
            const leftAfter = pointsLeftFor(s.redsAfter, this.startPhase(s.redsAfter), snap.cleared);
            const needBefore = Math.abs(snap.scores.player - snap.scores.ai) > snap.pointsLeft;
            const needAfter = Math.abs(after.player - after.ai) > leftAfter;
            if (seq && seq.fullBall) miss = true;
            else if (needBefore || needAfter) miss = false;
            else miss = (paths && paths.clear) || !ev.goodAttempt;
        }
        if (!miss){
            this.missSeq = null;
            return { miss: false, count: 0, award: false };
        }
        if (seq){
            seq.count++;
            return { miss: true, count: seq.count, award: seq.fullBall && seq.warned };
        }
        const touchOn = s.touching.some(id => on.hitOk.has(id));
        this.missSeq = { offender: shooter, count: 1, fullBall: !!(paths && paths.full) || touchOn, warned: false };
        return { miss: true, count: 1, award: false };
    }

    /** The referee's verdict on a finished stroke (fields at the top). */
    judge(ev){
        const shooter = ev.shooter;
        const opp = other(shooter);
        // Without a snapshot the table before the stroke is unknown: every
        // ball counts as up, and no geometry rule can be judged.
        const snap = ev.snapshot || this.beforeShot(shooter, [], null);
        const r = this.radius;
        const v = verdict();
        const name = nameOf(shooter);

        const s = this.readStroke(ev, snap);
        const { potted, objOff, cueGone, onAfter, redsAfter } = s;
        const on = this.resolveOn(snap, s);
        const { fouls, points } = this.referee(ev, snap, s, on);
        const penalty = fouls.length ? Math.max(...fouls.map(f => f.value)) : 0;
        v.fouls = fouls;
        v.points = points;
        v.penalty = penalty;
        if (fouls.length) v.foul = fouls.find(f => f.value === penalty).reason;
        const call = this.callMiss(ev, snap, s, on, penalty);
        v.miss = call.miss;
        v.missCount = call.count;

        // Score it.
        if (fouls.length){
            this.scores[opp] += penalty;
            v.log.push(`${pts(penalty)} to ${toWhom(opp)}`);
            if (v.miss) v.log.push(v.missCount > 1 ? `Foul and a miss (${v.missCount} in a row)` : 'Foul and a miss');
        } else if (points){
            this.scores[shooter] += points;
            this.breakPts += points;
            if (this.breakPts > this.highBreak[shooter]) this.highBreak[shooter] = this.breakPts;
            const reds = potted.filter(isRed).length;
            const what = [];
            if (reds) what.push(reds === 1 ? 'a red' : `${reds} reds`);
            for (const id of potted.filter(isColour)){
                what.push(id === on.free ? `the ${ballName(id)} as a free ball` : `the ${ballName(id)}`);
            }
            v.log.push(`${name} ${verb(shooter, 'pot')} ${what.join(' and ')}: ${pts(points)}, break ${this.breakPts}`);
        }

        // Colours to spot (rule 7): all that went in or off, except the
        // colour on in the colours sequence when potted legally (3(h)(iii)).
        const spotIds = [...potted, ...objOff].filter(id => isColour(id)
            && (fouls.length || snap.phase !== 'colours' || id !== on.colour));
        const blackOnly = snap.phase === 'colours' && snap.cleared >= COLOURS.length - 1;
        v.scores = { ...this.scores };

        // Third miss after the warning: the frame goes to the opponent
        // (rule 14(d)(ii), def. 1(e)).
        if (call.award){
            return this.endFrame(v, opp, shooter,
                `${name} failed a third time from the same position after the warning: the frame is awarded.`);
        }

        // Only the black left (rule 4): the first pot or foul ends the frame,
        // or brings a re-spotted black when the scores are then level.
        if (blackOnly && (fouls.length || potted.includes(BLACK))){
            if (this.scores.player !== this.scores.ai){
                const winner = this.scores[shooter] > this.scores[opp] ? shooter : opp;
                const how = fouls.length ? `${name} fouled on the last black` : `${name} potted the last black`;
                return this.endFrame(v, winner, shooter, `${how}. ${this.scoreLine()}`);
            }
            return this.startReSpottedBlack(v, shooter, ev.lot);
        }

        // Re-spot, then look at the table as the next player finds it.
        const stay = new Map();
        if (s.after){
            for (const [id, p] of s.after){
                if (id === 0 ? !cueGone : onAfter.has(id)) stay.set(id, p);
            }
        }
        v.respotAt = respotColours(spotIds, stay, { radius: r });
        v.respot = v.respotAt.map(q => q.id);
        for (const q of v.respotAt){
            stay.set(q.id, { x: q.x, z: q.z });
            onAfter.add(q.id);
            v.log.push(`The ${ballName(q.id)} goes back on ${this.spotWord(q)}`);
        }
        this.up = new Set(onAfter);
        const tableAfter = this.ids.map(id => ({ id, onTable: onAfter.has(id) }));
        const finalCleared = !fouls.length && snap.phase === 'colours' && potted.includes(on.colour)
            ? snap.cleared + 1 : snap.cleared;

        if (fouls.length){
            // The non-offender chooses (rules 10(h), 14(b)); a free ball when
            // snookered after the foul (rule 12).
            const nextOn = redsAfter ? REDS.filter(id => onAfter.has(id)) : [COLOURS[snap.cleared]];
            const freeBall = s.after ? isSnookered(stay, nextOn, { radius: r, inHand: cueGone }) : false;
            this.breakPts = 0;
            this.striker = opp;
            this.phase = this.startPhase(redsAfter);
            this.freeBall = freeBall;
            this.inHand = cueGone;
            this.nominated = null;
            // Putting the balls back needs the positions from beforeShot.
            const options = v.miss && snap.positions ? ['play', 'playAgain', 'replace'] : ['play', 'playAgain'];
            this.pending = { offender: shooter, chooser: opp, options, freeBall, inHand: cueGone, snapshot: snap };
            v.freeBall = freeBall;
            v.options = options;
            v.chooser = opp;
            v.warning = !!(this.missSeq && this.missSeq.fullBall && this.missSeq.count >= 2);
            if (freeBall) v.log.push(`Free ball: ${opp === 'player' ? 'you are' : 'the AI is'} snookered`);
            if (cueGone) v.log.push('Cue ball in hand: play from the D');
        } else if (points){
            v.keepTurn = true;
            if (snap.phase === 'red') this.phase = 'colour';
            else if (snap.phase === 'colour') this.phase = this.startPhase(redsAfter);
            else this.cleared = finalCleared;
            this.freeBall = false;
            this.inHand = false;
            this.nominated = null;
        } else {
            this.newTurn(opp, redsAfter);
            this.inHand = false;
        }

        // Only the black left and more than 7 between the scores (def. 1(b),
        // (c)): when the player not at the table leads, the frame is theirs
        // at once; when the striker leads, they may claim it (claim()) or play
        // on for the black, a 147 among others. A striker who then misses
        // hands the table over with the leader not at it: awarded.
        if (!fouls.length && !this.reSpottedBlack && !redsAfter && this.cleared === COLOURS.length - 1){
            const lead = this.scores[this.striker] - this.scores[other(this.striker)];
            if (lead < -valueOf(BLACK)){
                const winner = other(this.striker);
                return this.endFrame(v, winner, shooter,
                    `Only the black is left and ${toWhom(winner)} ${verb(winner, 'lead')} by more than 7. ${this.scoreLine()}`);
            }
            if (lead > valueOf(BLACK)){
                v.mayClaim = true;
                v.log.push(`${nameOf(this.striker)} may claim the frame, or play on for the black`);
            }
        }

        v.next = this.striker;
        v.inHand = this.inHand;
        v.break = this.breakPts;
        v.ballOn = this.ballOnWords(this.striker, tableAfter);
        // TOUCHING BALL is called for balls on or that could be on (rule
        // 8(a), (e)); touchingAll lists every ball the cue ball rests against.
        v.touchingAll = this.inHand ? [] : touchingBalls(stay, { radius: r });
        const could = new Set(this.freeBall ? this.ids : this.ballOn(this.striker, tableAfter).ids);
        v.touching = v.touchingAll.filter(id => could.has(id));
        return v;
    }

    /** The non-offender's answer to a foul: 'play' (play on from where the
        balls are, with any free ball), 'playAgain' (the offender plays
        again from there; the free ball is void, rule 12(f)) or, after a
        miss, 'replace' (every ball back where it was, the offender plays
        again from the original position on the same ball on, rule 14(b)).
        Playing from where the balls lie ends a miss run (14(d)(iii)); the
        second replacement in a full-ball run brings the warning (14(d)(ii)).
        A colour nominated with nominate() before this call stays.
        Returns { striker, replace (positions, set only for 'replace'),
        inHand, freeBall, ballOn, warned, log }. */
    afterFoul(choice, table = null){
        const p = this.pending;
        if (!p) throw new Error('afterFoul: no foul is waiting for a choice');
        if (!p.options.includes(choice)) throw new Error(`afterFoul: '${choice}' is not an option here`);
        this.pending = null;
        const log = [];
        let replace = null;
        if (choice === 'play'){
            this.striker = p.chooser;
            this.freeBall = p.freeBall;
            this.inHand = p.inHand;
            this.missSeq = null;
            this.fromOriginal = false;
            log.push(`${nameOf(p.chooser)} ${verb(p.chooser, 'play')} on${p.freeBall ? ' with a free ball' : ''}`);
        } else if (choice === 'playAgain'){
            this.striker = p.offender;
            this.freeBall = false;
            this.inHand = p.inHand;
            this.missSeq = null;
            this.fromOriginal = false;
            log.push(`${nameOf(p.chooser)} ${verb(p.chooser, 'ask')} ${p.offender === 'player' ? 'you' : 'the AI'} to play again`);
        } else {
            // The same position, ball on, free ball and in-hand as before the
            // stroke, so a stroke from in hand is again from in hand.
            const s = p.snapshot;
            this.striker = p.offender;
            this.phase = s.phase;
            this.cleared = s.cleared;
            if (s.onTable.length) this.up = new Set(s.onTable);
            this.freeBall = s.freeBall;
            this.inHand = s.inHand;
            this.fromOriginal = true;
            replace = s.positions;
            log.push(`${nameOf(p.chooser)} ${verb(p.chooser, 'want')} the balls put back`);
            const seq = this.missSeq;
            if (seq && seq.fullBall && seq.count >= 2 && !seq.warned){
                seq.warned = true;
                log.push(`Warning: another miss from here loses ${p.offender === 'player' ? 'you' : 'the AI'} the frame`);
            }
        }
        this.breakPts = 0;
        return {
            striker: this.striker, replace, inHand: this.inHand, freeBall: this.freeBall,
            ballOn: this.ballOnWords(this.striker, table),
            warned: !!(this.missSeq && this.missSeq.warned), log,
        };
    }

    /** Scores level at the end (rule 4(b)): the black on its spot, lots
        decide who plays first from in hand, first pot or foul wins. */
    startReSpottedBlack(v, shooter, lot){
        const first = lot === 'player' || lot === 'ai' ? lot : (this.rng() < 0.5 ? 'player' : 'ai');
        this.reSpottedBlack = true;
        this.phase = 'colours';
        this.cleared = COLOURS.length - 1;
        this.up = new Set([BLACK]);
        this.striker = first;
        this.breakPts = 0;
        this.freeBall = false;
        this.inHand = true;
        this.nominated = null;
        this.missSeq = null;
        this.pending = null;
        v.respotAt = [{ id: BLACK, x: SPOTS[BLACK].x, z: SPOTS[BLACK].z }];
        v.respot = [BLACK];
        v.reSpottedBlack = { first };
        v.keepTurn = first === shooter;
        v.next = first;
        v.inHand = true;
        v.ballOn = { ids: [BLACK], label: 'black' };
        v.log.push(`Scores level at ${this.scores.player}: re-spotted black. ${nameOf(first)} ${verb(first, 'play')} first, from the D`);
        return v;
    }

    /** May `who` claim the frame (def. 1(b), 5(d))? Only the striker,
        with only the black left and more than 7 ahead. */
    mayClaim(who = this.striker){
        return !this.over && !this.pending && !this.reSpottedBlack && who === this.striker
            && this.redsLeft === 0 && this.cleared === COLOURS.length - 1
            && this.scores[who] - this.scores[other(who)] > valueOf(BLACK);
    }

    /** `who` claims the frame instead of playing the black. Returns the end
        ({ winner, detail, scores }), or null when no claim is open. */
    claim(who = this.striker){
        if (!this.mayClaim(who)) return null;
        this.over = { winner: who, detail: `${nameOf(who)} ${verb(who, 'claim')} the frame with only the black left. ${this.scoreLine()}`,
                      scores: { ...this.scores } };
        return this.over;
    }

    endFrame(v, winner, shooter, detail){
        this.pending = null;
        this.over = { winner, detail, scores: { ...this.scores } };
        v.end = { winner: winner === shooter ? 'shooter' : 'opponent', detail, scores: { ...this.scores } };
        v.next = null;
        return v;
    }

    scoreLine(){
        return `You ${this.scores.player}, the AI ${this.scores.ai}.`;
    }

    spotWord(s){
        for (const id of COLOURS){
            if (Math.abs(SPOTS[id].x - s.x) < 1e-9 && Math.abs(SPOTS[id].z - s.z) < 1e-9){
                return id === s.id ? 'its spot' : `the ${ballName(id)} spot`;
            }
        }
        return 'the table, its spots taken';
    }

    ballOnWords(who, table){
        const on = this.ballOn(who, table);
        return { ids: on.ids, label: on.label };
    }

    /* ---------- HUD ---------- */

    /** What a scoreboard needs for `who`. */
    hud(who, table){
        const on = this.ballOn(who, table);
        const striking = who === this.striker;
        const up = onTableSet(table);
        const seq = this.missSeq && this.missSeq.offender === who ? this.missSeq : null;
        return {
            score: this.scores[who],
            opponentScore: this.scores[other(who)],
            scores: { ...this.scores },
            striker: striking,
            break: striking ? this.breakPts : 0,
            highBreak: this.highBreak[who],
            ballOn: { ids: on.ids, label: on.label },
            nominated: striking ? this.nominated : null,
            pointsLeft: this.pointsLeft(table),
            snookersRequired: this.snookersRequired(who, table),
            freeBall: striking && this.freeBall,
            inHand: striking && this.inHand,
            missWarning: !!(seq && seq.warned),
            misses: seq ? seq.count : 0,
            mayClaim: this.mayClaim(who),
            reSpottedBlack: this.reSpottedBlack,
            potted: this.ids.filter(id => !up.has(id)),
        };
    }

    /* ---------- Solo practice ---------- */

    /** Practice follows the ball-on order with no opponent: a red, then
        any colour (which comes back), then a red again; with the reds gone,
        the lowest colour on the table. A stroke that pots nothing starts
        again on a red. */
    practiceReset(){
        this.practice = { phase: 'red' };
    }

    practicePhase(table){
        const up = onTableSet(table);
        if (this.practice.phase === 'colour') return 'colour';
        return REDS.some(id => up.has(id)) ? 'red' : 'colours';
    }

    practiceTargets(table){
        const up = onTableSet(table);
        const phase = this.practicePhase(table);
        if (phase === 'red') return REDS.filter(id => up.has(id));
        if (phase === 'colour') return COLOURS.filter(id => up.has(id));
        const k = COLOURS.find(id => up.has(id));
        return k === undefined ? [] : [k];
    }

    practiceNextTargets(table, potId){
        const up = onTableSet(table);
        const phase = this.practicePhase(table);
        if (phase === 'red') return COLOURS.filter(id => up.has(id));
        if (phase === 'colour'){
            const reds = REDS.filter(id => up.has(id));
            if (reds.length) return reds;
            const k = COLOURS.find(id => up.has(id) || id === potId);
            return k === undefined ? [] : [k];
        }
        const k = COLOURS.find(id => up.has(id) && id !== potId);
        return k === undefined ? [] : [k];
    }

    /** After a practice stroke: `potted` ids, `table` after it, `positions`
        at rest. Returns the colours to put back ({ respot, respotAt }) and
        what is on next ({ ids, label }). */
    practiceShot({ potted = [], table = null, positions = null } = {}){
        const pots = unique(potted).filter(id => id > 0);
        const up = table ? onTableSet(table) : new Set([...(toMap(positions) || new Map()).keys()].filter(id => id > 0));
        for (const id of pots) up.delete(id);
        const wasColour = this.practice.phase === 'colour';
        const reds = REDS.some(id => up.has(id)) || pots.some(isRed);
        let keep = null;            // the colour on in the sequence stays down
        if (!wasColour && !reds){
            keep = COLOURS.find(id => up.has(id) || pots.includes(id)) ?? null;
            if (!pots.includes(keep)) keep = null;
        }
        const spotIds = pots.filter(id => isColour(id) && id !== keep);
        const map = toMap(positions) || new Map();
        const stay = new Map([...map].filter(([id]) => id === 0 || up.has(id)));
        const respotAt = respotColours(spotIds, stay, { radius: this.radius });
        for (const s of respotAt) up.add(s.id);
        if (!wasColour && pots.some(isRed)) this.practice.phase = 'colour';
        else this.practice.phase = 'red';
        const after = this.ids.map(id => ({ id, onTable: up.has(id) }));
        const ids = this.practiceTargets(after);
        const phase = this.practicePhase(after);
        const label = phase === 'red' ? 'red' : phase === 'colour' ? 'colour' : (ids.length ? ballName(ids[0]) : 'none');
        return { respot: respotAt.map(s => s.id), respotAt, ballOn: { ids, label } };
    }
}
