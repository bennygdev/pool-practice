import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, MAX_TIP, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { squirtAngle, strike, ballCollision } from '../physics/Cloth.js';
import { traceToBall } from '../physics/ClothPath.js';
import { simulateShot, ShotRun } from '../physics/ShadowSim.js';
import { COLOURS, YELLOW, BLUE, PINK, BLACK, SPOTS, BAULK_X, inD, isRed, isColour, valueOf }
    from '../match/SnookerSpec.js';
import { respotColours, isSnookered as snookeredOn, effectiveSnookeringBalls } from '../match/SnookerRules.js';
import { leaveValue } from './ShotOdds.js';

/**
 * What the coach, the A key and the AI's planning need on the snooker table
 * and nowhere else: what a pot is worth in points, which colours come back
 * on their spots during a plan, the break-off, the snooker's own words for
 * places on the table, and whether a leave snookers the opponent.
 *
 * Words used (more in SnookerRules.js): ball on, the ball you may hit
 * first; baulk, the end of the table behind the baulk line, where the D
 * is; in hand, the cue ball placed anywhere in the D; break-off, the
 * frame's first stroke; snookered, no ball on can be hit at both edges in a
 * straight line.
 */

/* ---------- What a plan is worth ---------- */

// A snooker plan counts points, scaled to balls so the pool search's costs
// (a fussy stroke, a cue ball left by a pocket) keep their weight: a red
// and the black, the break-builder's pair, average 4 points a ball (an
// estimate for the scale, not measured).
export const POINTS_PER_BALL = 4;
// The last ball a plan looks at is only judged by the chance of potting it.
// It is worth its own points plus what it leads on to: a colour after a red
// (4 points, about the middle of the six colours' 2 to 7), a red after a
// colour while reds remain (1). Both are estimates, not measured.
const AFTER_RED = 4;
const AFTER_COLOUR = 1;
// The pool leave's weights for the best, second and third option (Smith's
// PickPocket, as in ShotOdds.leaveValue).
const OPTION_WEIGHTS = [1, 0.33, 0.15];
// A leave on many reds is judged on the ones nearest the cue ball: the far
// ones are long pots, seldom among the best three, and each costs as much
// to judge as a near one. Six is an estimate that keeps a plan to a few
// seconds, not measured.
const LEAVE_BALLS = 6;

/** Potting `id` is worth its points, in balls (POINTS_PER_BALL). A free
    ball (rule 12(a)(ii), 12(c)) is worth the ball on's points instead:
    pass the real ball on's ids as `freeOn` and a ball not among them counts
    as one of them (a red's 1, or the colour on's value). */
export function potWorth(id, freeOn = null){
    if (freeOn && freeOn.length && !freeOn.includes(id)) return valueOf(freeOn[0]) / POINTS_PER_BALL;
    return valueOf(id) / POINTS_PER_BALL;
}

/** What the table offers from cue-ball spot `cue` on `balls`, as
    ShotOdds.leaveValue has it but by points: each ball's best pot chance
    (judged with `judge`) times what potting it leads to (its points and the
    ball after it, AFTER_RED / AFTER_COLOUR), over the LEAVE_BALLS nearest
    the cue ball. The cue ball's mesh is at `cue` and planned balls are off
    the table. Returns { value, best }. */
export function snookerLeave(game, balls, cue, judge){
    const redsUp = game.balls.some(b => isRed(b.id) && b.onTable && !b.fallen);
    const near = balls.filter(b => !b.fallen)
        .map(b => ({ b, d: Math.hypot(b.mesh.position.x - cue.x, b.mesh.position.z - cue.z) }))
        .sort((a, b) => a.d - b.d).slice(0, LEAVE_BALLS).map(o => o.b);
    const options = [];
    for (const ball of near){
        const one = leaveValue(game, [ball], cue, judge);
        if (!one.best) continue;
        const after = isRed(ball.id) ? AFTER_RED : redsUp ? AFTER_COLOUR : 0;
        options.push({ best: one.best, worth: one.best.p * (valueOf(ball.id) + after) / POINTS_PER_BALL });
    }
    options.sort((a, b) => b.worth - a.worth);
    let value = 0;
    options.slice(0, OPTION_WEIGHTS.length).forEach((o, i) => { value += OPTION_WEIGHTS[i] * o.worth; });
    return { value, best: options.length ? options[0].best : null };
}

/** With a free ball (rule 12), the real ball on's ids, else null: from
    the coach's `ctx.snookerState` ({ freeBall, onIds }), or the snooker
    rules in `ctx.rules` for the striker (the AI's context). */
export function freeBallOn(ctx){
    const s = ctx.snookerState, rules = ctx.rules;
    if (s) return s.freeBall && s.onIds && s.onIds.length ? s.onIds : null;
    if (!rules || rules.id !== 'snooker' || !rules.freeBall) return null;
    const ids = rules.ballOn().ids;
    return ids.length ? ids : null;
}

/* ---------- Colours back on their spots ---------- */

/** Does `ball` go back on its spot once potted? Reds never do. A colour
    does while reds are on the table, as the colour after a red
    (`afterRed`: the colour after the last red comes back too), or as a
    free ball; only the lowest colour, potted in the colours' order, stays
    down (rules 5 and 12). */
export function comesBack(game, ball, afterRed){
    if (!isColour(ball.id)) return false;
    if (afterRed) return true;
    const up = game.balls.filter(b => b.onTable && !b.fallen && b !== ball);
    if (up.some(b => isRed(b.id))) return true;
    return up.some(b => isColour(b.id) && b.id < ball.id);
}

/** Where colour `ball` goes back with the cue ball at `cue` ({x, z}): its
    own spot, or the highest one free (SnookerRules.respotColours, rule 7). */
export function respotPoint(game, ball, cue){
    const at = new Map([[0, { x: cue.x, z: cue.z }]]);
    for (const b of game.balls){
        if (b === ball || b.id === 0 || b.fallen || !b.onTable) continue;
        at.set(b.id, { x: b.mesh.position.x, z: b.mesh.position.z });
    }
    return respotColours([ball.id], at, { radius: Ball.RADIUS })[0];
}

/** What is on after potting `ball` in a planned run, `prev` the ball potted
    just before it in the plan: after a red any colour; after a colour that
    comes back the reds, or the yellow once they are gone; after a colour
    taken in order the next one up. Planned balls are already off the table
    (or back on their spots). */
export function snookerNext(game, ball, prev){
    const up = game.balls.filter(b => b.id > 0 && b.onTable && !b.fallen && b !== ball);
    if (isRed(ball.id)) return up.filter(b => isColour(b.id));
    if (comesBack(game, ball, !!prev && isRed(prev.id))){
        const reds = up.filter(b => isRed(b.id));
        // With the reds gone the colours start at the yellow, the ball just
        // taken among them when it was the yellow (it comes back).
        return reds.length ? reds : game.balls.filter(b => b.id === YELLOW && b.onTable && !b.fallen);
    }
    const next = COLOURS.find(id => id > ball.id && up.some(b => b.id === id));
    return up.filter(b => b.id === next);
}

/* ---------- Snookers ---------- */

/** Would the opponent be snookered on `onIds` (the rules' test, def. 17)
    with the balls where `moved` ({ id: {x, z} }, cue ball 0 included) puts
    them and the rest where they are? */
export function leavesSnookered(game, onIds, moved){
    if (!onIds.length) return false;
    const at = { ...game.positions(), ...moved };
    return snookeredOn(at, onIds, { radius: Ball.RADIUS });
}

/** The ball a snooker on `onIds` is laid behind (the effective snookering
    ball, def. 17(b)) with the balls moved as for leavesSnookered, or null
    when different balls hide different balls on. */
export function snookeringBall(game, onIds, moved){
    const ids = effectiveSnookeringBalls({ ...game.positions(), ...moved }, onIds, { radius: Ball.RADIUS });
    return ids.length ? game.balls.find(b => b.id === ids[0]) : null;
}

/* ---------- The break-off ---------- */

// The standard break-off (doc section 7, prosnookerblog): the cue ball in
// the D between the brown and the yellow, the end red of the back row on
// that side clipped thinly on its outside with a touch of side toward that
// cushion, so the cue ball runs off the top cushion and the side cushion
// and back down to baulk while the reds stay packed. `z` is how far from
// the centre line the cue ball goes (the yellow spot is 0.292 m out),
// `behind` how far behind the baulk line, `thin` how far past the red's
// centre the cue ball's line passes in ball widths (1 would miss it),
// `power` of a full stroke (about 2.9 m/s), `side` the tip's side. Picked
// by trial in this game's physics (scratch labs over the place, thinness,
// pace and side, then the best five played 16 times each with an
// experienced player's error and 10 times with a top player's), not from a
// source. Played exactly it stops by the baulk cushion; with an
// experienced player's error 13 of 20 finish in baulk (3 miss the red),
// with a top player's 11 of 12.
const BREAK_OFF = { z: 0.2, behind: 0.03, thin: 0.88, power: 0.55, side: 0.3 };

/** Is this the break-off: the snooker table, all fifteen reds still packed
    in their triangle, and the cue ball in hand (`inHand`)? A cue ball
    already placed in the D counts too while every colour is still on its
    spot (a full rack laid out, as the break-off drill does). */
export function isBreakOff(game, inHand){
    if (!game.onSnooker) return false;
    if (!inHand){
        const cue = game.cueball, p = cue.mesh.position;
        if (!cue.onTable || cue.fallen || !inD(p.x, p.z, 1e-6)) return false;
        // On its spot to a millimetre: a colour that has been played is off it.
        const onSpot = id => game.balls.some(b => b.id === id && b.onTable && !b.fallen
            && Math.hypot(b.mesh.position.x - SPOTS[id].x, b.mesh.position.z - SPOTS[id].z) < 1e-3);
        if (!COLOURS.every(onSpot)) return false;
    }
    const reds = game.balls.filter(b => isRed(b.id) && b.onTable && !b.fallen);
    if (reds.length < 15) return false;
    let cx = 0, cz = 0;
    for (const b of reds){ cx += b.mesh.position.x; cz += b.mesh.position.z; }
    cx /= reds.length; cz /= reds.length;
    // The triangle's corners sit about 4.6 radii from its middle.
    return reds.every(b => Math.hypot(b.mesh.position.x - cx, b.mesh.position.z - cz) < 5.5 * Ball.RADIUS);
}

// The last break-off played through the physics: the layout it was for and
// where the cue ball finished. The physics has no randomness, so the same
// layout gives the same answer.
let breakOffMemo = { key: null, result: null };

/** The balls' layout and the side of the D, as a key for breakOffMemo. */
function layoutKey(game, sign){
    const parts = [game.mode, sign];
    for (const b of game.balls){
        if (b.id > 0 && b.onTable && !b.fallen) parts.push(b.id, b.mesh.position.x.toFixed(6), b.mesh.position.z.toFixed(6));
    }
    return parts.join(' ');
}

/** The break-off from the side of the D the cue ball is on (the yellow
    side if it is on the centre line): where to place the cue ball, the red
    to clip, the stick's line (allowing for the side's squirt), tip, power,
    the cue ball's route on an empty table, and where the game's own physics
    leaves it from that spot (`rest`, `legal`). That run takes a good part
    of a second on the full table, so it is remembered for the layout; with
    `simulate` false and nothing remembered, `rest` and `legal` are null
    (BreakOffCheck plays it out later). */
export function breakOffPlan(game, { simulate = true } = {}){
    const plan = breakOffStroke(game);
    const known = breakOffMemo.key === plan.key ? breakOffMemo.result : null;
    const result = known || (simulate ? playBreakOff(game, plan) : null);
    return { ...plan, rest: result ? result.rest : null, legal: result ? result.legal : null };
}

// The break-off's physics run takes a good part of a second on the full
// table, so the coach plays it a slice of about this many ms a frame.
const SLICE_MS = 20;

/** Stepped work for the coach (the break-off's physics run, a slice a
    frame), as the other searches are: step() until done, then `best` is
    the full breakOffPlan. The slices give exactly the one-go run's answer
    (ShadowSim.ShotRun). */
export class BreakOffCheck {
    constructor(game){
        this.game = game;
        this.done = false;
        this.best = null;
        this.plan = null;
        this.run = null;
    }

    step(){
        if (this.done) return false;
        const game = this.game;
        if (!this.plan){
            this.plan = breakOffStroke(game);
            if (breakOffMemo.key === this.plan.key) return this.finish(breakOffMemo.result);
            this.run = new ShotRun(game, breakOffShot(this.plan), { coarse: false });
        }
        const over = withCueAt(game, this.plan.spot, () => this.run.advance(SLICE_MS));
        if (over) this.finish(remember(this.plan, this.run.result));
        return !this.done;
    }

    finish(result){
        this.best = { ...this.plan, rest: result.rest, legal: result.legal };
        this.done = true;
        return false;
    }
}

/** The stroke simulateShot plays for the break-off `plan`. */
function breakOffShot(plan){
    return { dir: plan.dir, impulse: plan.power * MAX_IMPULSE, spin: { x: plan.x, y: 0 }, elev: 0 };
}

/** Run `fn` with the cue ball on `spot`, then put it back. */
function withCueAt(game, spot, fn){
    const cue = game.cueball, R = Ball.RADIUS;
    const body = cue.rigidBody.position, saved = body.clone();
    const mesh = cue.mesh.position.clone();
    body.set(spot.x, R, spot.z);
    cue.mesh.position.set(spot.x, R, spot.z);
    try { return fn(); }
    finally {
        body.copy(saved);
        cue.mesh.position.copy(mesh);
    }
}

/** Where the break-off `plan`'s run (`sim`) left the cue ball and whether
    it was legal, remembered for the layout. */
function remember(plan, sim){
    const result = { rest: sim.cueRest, legal: !sim.scratch && isRed(sim.firstContact) && sim.potted.every(isRed) };
    breakOffMemo = { key: plan.key, result };
    return result;
}

/** Play the break-off `plan` through the game's own physics from its spot
    in one go, with the cue ball put there for the run and back after it,
    and remember where it finished. */
function playBreakOff(game, plan){
    const sim = withCueAt(game, plan.spot, () => simulateShot(game, breakOffShot(plan), { coarse: false }));
    return remember(plan, sim);
}

/** The break-off stroke itself, no physics run (see breakOffPlan). */
function breakOffStroke(game){
    const cue = game.cueball;
    const R = Ball.RADIUS;
    const sign = cue.mesh.position.z < 0 ? -1 : 1;
    const reds = game.balls.filter(b => isRed(b.id) && b.onTable && !b.fallen);
    const backX = Math.max(...reds.map(b => b.mesh.position.x));
    const ball = reds.filter(b => b.mesh.position.x > backX - R)
        .reduce((a, b) => b.mesh.position.z * sign > a.mesh.position.z * sign ? b : a);
    const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
    const spot = { x: BAULK_X - BREAK_OFF.behind, z: sign * BREAK_OFF.z };

    // The cue ball's own line passes `thin` ball widths outside the red.
    const h = 2 * R * BREAK_OFF.thin;
    let ux = C.x - spot.x, uz = C.z + sign * h - spot.z;
    const len = Math.hypot(ux, uz);
    ux /= len; uz /= len;
    const along = (C.x - spot.x) * ux + (C.z - spot.z) * uz;
    const t = along - Math.sqrt(4 * R * R - h * h);
    const contact = { x: spot.x + ux * t, z: spot.z + uz * t };
    // Side pushes the cue ball off the stick's line (squirt): aim that much
    // the other way.
    const x = sign * BREAK_OFF.side;
    const a = squirtAngle(x * MAX_TIP), c = Math.cos(a), s = Math.sin(a);
    const dir = { x: ux * c - uz * s, z: uz * c + ux * s };
    const impulse = BREAK_OFF.power * MAX_IMPULSE;
    const st = strike(dir, impulse, x, 0, 0);

    // The route drawn: the cue ball's line to the red (as it runs, along
    // its own line), then its run off the cushions on an empty table
    // (ClothPath).
    const mouths = Table.mouths(game.mode);
    const still = { x: 0, y: 0, z: 0 };
    const toRed = traceToBall(spot, st.v, st.w, [C], mouths, 0);
    let route = [spot, contact];
    if (toRed.end === 'ball'){
        const hit = ballCollision(toRed.at, toRed.v, toRed.w, C, still, still);
        if (hit) route = [spot, ...traceToBall(toRed.at, hit.v1, hit.w1, [], mouths, 5).path];
    }
    return {
        kind: 'breakoff', ball, spot, contact, dir, x, y: 0, power: BREAK_OFF.power, thin: BREAK_OFF.thin,
        sign, speed: Math.hypot(st.v.x, st.v.z), route, key: layoutKey(game, sign),
    };
}

/* ---------- Words ---------- */

/** Roughly where a point is on the snooker table: in baulk, or level with
    a spot up the table, and across it. */
export function snookerZone(p){
    let where;
    const blue = SPOTS[BLUE].x, pink = SPOTS[PINK].x, black = SPOTS[BLACK].x;
    if (p.x < BAULK_X) where = p.x < -RAIL_X + 0.13 ? 'in baulk, by the baulk cushion' : 'in baulk';
    else if (p.x < blue - 0.25) where = 'between baulk and the blue';
    else if (p.x <= blue + 0.25) where = 'level with the blue';
    else if (p.x < pink - 0.2) where = 'between the blue and the pink';
    else if (p.x <= pink + 0.2) where = 'level with the pink';
    else if (p.x < black - 0.15) where = 'between the pink and the black';
    else if (p.x <= black + 0.15) where = 'level with the black';
    else where = p.x > RAIL_X - 0.13 ? 'by the top cushion' : 'behind the black';
    if (Math.abs(p.z) > RAIL_Z - 0.13) return `${where}, tight to the ${p.z > 0 ? 'right' : 'left'} cushion`;
    if (Math.abs(p.z) < 0.15) return `${where}, near the middle`;
    return `${where}, ${p.z > 0 ? 'right' : 'left'} of centre`;
}

/** A cushion a ball meets at `p` (on its rail line): the top or baulk
    cushion, or the left or right side cushion seen from the baulk end. */
export function snookerCushion(p){
    if (Math.abs(p.x) === RAIL_X) return p.x > 0 ? 'top cushion' : 'baulk cushion';
    return p.z > 0 ? 'right side cushion' : 'left side cushion';
}

/** A colour's points in words: "7 points". */
export function pointsWord(id){
    const v = valueOf(id);
    return `${v} point${v === 1 ? '' : 's'}`;
}

/** How thin a contact is, in the words players use, from how far past the
    object ball's centre the cue ball's line passes (ball widths). */
export function thicknessWords(off){
    const f = Math.abs(off);
    if (f < 0.15) return 'full ball';
    if (f < 0.4) return 'three-quarter ball';
    if (f < 0.6) return 'half ball';
    if (f < 0.8) return 'quarter ball';
    return 'a thin edge';
}

