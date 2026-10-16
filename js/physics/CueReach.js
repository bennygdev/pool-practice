import { Ball } from './Ball.js';
import { Table } from './Table.js';
import { overOpening } from './Pockets.js';
import { MAX_TIP, WALL_X, WALL_Z, RAIL_HEIGHT, BODY_OUT, TABLE_LENGTH, TABLE_WIDTH } from './tuning.js';

const DEG = Math.PI / 180;

// Stick dimensions (metres), close to a real 57" two-piece cue.
export const STICK_LEN = 1.45;
export const TIP_R = 0.0065;
export const BUTT_R = 0.0145;
export const MAX_PULL = 0.34;   // full-power backswing

// Clearance scan for the minimum cue elevation. The stick is a straight rod
// from the contact point backwards, so anything under that line (a ball
// sitting behind the cue ball, or the wooden rail when shooting away from a
// cushion) forces the butt up.
// Ball-centre lines past which the stick is over the rail (WALL_X / WALL_Z
// plus a margin), and the body's outer edge, past which it is over nothing.
const CUSHION_X = WALL_X + 0.0175;
const CUSHION_Z = WALL_Z + 0.0175;
const EDGE_X = TABLE_LENGTH / 2 + BODY_OUT;
const EDGE_Z = TABLE_WIDTH / 2 + BODY_OUT;
const REACH = STICK_LEN + MAX_PULL;  // the whole stick, at the end of its backswing
const GAP_STEP = 0.005;     // stepping through a pocket's opening
// Lift applied automatically per obstruction type. Needing more blocks the
// low contact points instead, until the player raises the elevation slider.
// With the rail close behind, the bridge hand sits on it and the cue lies
// almost flat (hitting high), so the rail lift ramps from RAIL_BRIDGE_CAP up
// to RAIL_ELEV_CAP between RAIL_NEAR and RAIL_FAR behind the ball.
const RAIL_BRIDGE_CAP = 5 * DEG;
const RAIL_ELEV_CAP = 15 * DEG;
const RAIL_NEAR = 0.10;
const RAIL_FAR = 0.30;
const BALL_ELEV_CAP = 30 * DEG;
export const MAX_ELEV = 72 * DEG;

/** Stick radius at distance s behind the tip (it tapers tip → butt). */
function stickRadiusAt(s) {
    return TIP_R + (BUTT_R - TIP_R) * Math.min(1, s / STICK_LEN);
}

/** Automatic lift allowed over a rail first crossed s behind the ball. */
function railCap(s) {
    const t = Math.min(1, Math.max(0, (s - RAIL_NEAR) / (RAIL_FAR - RAIL_NEAR)));
    return RAIL_BRIDGE_CAP + (RAIL_ELEV_CAP - RAIL_BRIDGE_CAP) * t;
}

/** Everything under the stick line behind the cue ball, as height-at-
    distance constraints: the stick from a contact height cy at angle ε
    clears constraint {s, H} iff cy + s·tan(ε) ≥ H. */
export function gatherStickConstraints(game, bx, bz, ball) {
    const constraints = [];

    // The first point where the stick line is over a rail: the nearest
    // crossing needs the steepest angle. Over a pocket's mouth or hole there
    // is nothing under the stick, so it goes on to the rail behind the hole,
    // or off the edge of the table.
    const tx = bx > 0 ? (CUSHION_X - ball.x) / bx : bx < 0 ? (-CUSHION_X - ball.x) / bx : Infinity;
    const tz = bz > 0 ? (CUSHION_Z - ball.z) / bz : bz < 0 ? (-CUSHION_Z - ball.z) / bz : Infinity;
    const pockets = Table.layout(game.mode).pockets;
    for (let s = Math.max(0.04, Math.min(tx, tz)); s <= REACH; s += GAP_STEP) {
        const p = { x: ball.x + bx * s, z: ball.z + bz * s };
        if (Math.abs(p.x) > EDGE_X || Math.abs(p.z) > EDGE_Z) break;
        if (pockets.some(k => overOpening(k, p))) continue;
        constraints.push({
            s, H: RAIL_HEIGHT + stickRadiusAt(s),
            cap: railCap(s), type: 'over the rail'
        });
        break;
    }

    // Balls under or beside the stick line behind the cue ball. The stick
    // (radius r there) passing `perp` from a ball's centre must keep R + r
    // from it, so its axis must clear R + √((R + r)² − perp²) over the ball,
    // and a little less over the ball's near shoulder.
    for (const b of game.balls) {
        if (b === game.cueball || b.fallen) continue;
        const wx = b.mesh.position.x - ball.x;
        const wz = b.mesh.position.z - ball.z;
        const proj = wx * bx + wz * bz;
        if (proj < 0.02 || proj > REACH) continue;
        const perp = Math.hypot(wx - bx * proj, wz - bz * proj);
        const reach = Ball.RADIUS + stickRadiusAt(proj);
        if (perp >= reach) continue;
        const rise = Math.sqrt(reach * reach - perp * perp);
        constraints.push({
            s: proj, H: Ball.RADIUS + rise,
            cap: BALL_ELEV_CAP, type: 'ball behind'
        });
        constraints.push({
            s: Math.max(0.02, proj - 0.6 * rise),
            H: Ball.RADIUS + 0.8 * rise,
            cap: BALL_ELEV_CAP, type: 'ball behind'
        });
    }

    return constraints;
}

/** The lowest strikeable tip placement, as a spin-pad y in -1..1, for a cue
    that can be raised to `userElev` (auto mode lifts to each obstruction's own
    cap by itself). -1 means the whole ball is reachable. Shared with the AI's
    stick so both sides are held to the same restriction. */
export function reachableYMin(constraints, userElev = 0) {
    if (!constraints.length) return -1;
    let contactMin = -Infinity;
    for (const c of constraints) {
        const avail = Math.max(userElev, c.cap);
        const cy = c.H - c.s * Math.tan(avail);
        if (cy > contactMin) contactMin = cy;
    }
    return Math.max(-1, Math.min(0.9, (contactMin / Ball.RADIUS - 1) / MAX_TIP));
}

/** Elevation needed to clear every constraint from a tip contacting at height
    `cy` above the ball centre, and which obstruction forced it. */
export function elevationFor(constraints, cy) {
    const tipY = Ball.RADIUS + cy;
    let elev = 0, blockedBy = '';
    for (const c of constraints) {
        const n = Math.atan((c.H - tipY) / c.s);
        if (n > elev) { elev = n; blockedBy = c.type; }
    }
    return { elev: Math.min(MAX_ELEV, Math.max(0, elev)), blockedBy };
}

/** The stroke a cue actually plays along `dir` from the cue ball at `ball`,
    asked for tip (x, y): the tip lifted out of the blocked zone and kept
    inside the pad's circle (as SpinControl places the mark), and the lift the
    stick needs from that contact. `userElev` is the slider's elevation; null
    means no stick (any tip, a level cue). Planners use it so the stroke they
    simulate is the stroke that gets played. Returns { x, y, yMin, elev }. */
export function playableStroke(game, ball, dir, x, y, userElev = 0) {
    const constraints = userElev === null ? [] : gatherStickConstraints(game, -dir.x, -dir.z, ball);
    const yMin = userElev === null ? -1 : reachableYMin(constraints, userElev);
    const sy = Math.max(yMin, y);
    const maxX = Math.sqrt(Math.max(0, 1 - sy * sy));
    const sx = Math.max(-maxX, Math.min(maxX, x));
    const need = elevationFor(constraints, sy * MAX_TIP * Ball.RADIUS).elev;
    const elev = userElev === null ? 0 : Math.min(MAX_ELEV, Math.max(userElev, need));
    return { x: sx, y: sy, yMin, elev };
}

// What an awkward cue ball costs the shot played from it (strokeComfort).
const BLOCKED_COST = 0.25;   // only the crown reachable: no draw, little position
const LIFT_COST = 0.15;      // jacked up 30°: harder to stroke straight
const LIFT_FREE = 5 * DEG;   // a bridge on the rail costs nothing

/** How comfortably a centre-ball stroke along `dir` can be played from the
    cue ball at `ball`, as a factor on that shot's worth: 1 on open cloth,
    ~0.7 frozen to a rail or jacked up over a ball behind. Leaves are scored
    with it, so position play keeps the cue ball off the cushions and out
    from behind balls when it can. */
export function strokeComfort(game, ball, dir) {
    const s = playableStroke(game, ball, dir, 0, 0, 0);
    const blocked = (s.yMin + 1) / 1.9;
    const lift = Math.min(1, Math.max(0, (s.elev - LIFT_FREE) / (30 * DEG - LIFT_FREE)));
    return 1 - BLOCKED_COST * blocked - LIFT_COST * lift;
}
