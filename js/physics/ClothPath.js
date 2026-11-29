import { CLOTH_MU_S, CLOTH_MU_R, CLOTH_SPIN_DECEL, BALL_E, BALL_RADIUS, GRAVITY, MAX_IMPULSE, RAIL_X, RAIL_Z,
         onTableChange } from './tuning.js';
import { strike } from './Cloth.js';
import { cushionBounce } from './Cushion.js';

/**
 * Predictions: where one ball goes on the cloth, in closed form, by the same
 * slide / roll / spin model as Cloth.clothStep and the same cushion bounce.
 * The aim assist, coach and AI plan with these.
 */

let R, AS, AR;   // ball radius, sliding and rolling deceleration
onTableChange(() => {
    R = BALL_RADIUS;
    AS = CLOTH_MU_S * GRAVITY;
    AR = CLOTH_MU_R * GRAVITY;
});

/** Straight-line travel: speed `v` and spin `wR` (ωR about the axis square
    to the travel, + = topspin) after `d` metres. Null if the ball stops (or
    draws back) first. */
export function along(v, wR, d){
    const u = v - wR;
    if (Math.abs(u) > 1e-6){
        const s = Math.sign(u);
        const T = Math.abs(u) / (3.5 * AS);
        const vEnd = v - s * AS * T;
        const xT = v * T - 0.5 * s * AS * T * T;
        // A draw shot can stop and come back while still sliding: it either
        // passes d on the way out or never gets there.
        const reverses = s > 0 && vEnd < 0;
        if (reverses && d > v * v / (2 * AS)) return null;
        if (reverses || d <= xT){
            const disc = v * v - 2 * s * AS * d;
            if (disc < 0) return null;
            const t = (v - Math.sqrt(disc)) / (s * AS);
            return { v: v - s * AS * t, wR: wR + s * 2.5 * AS * t };
        }
        d -= xT;
        v = vEnd;
    }
    const sq = v * v - 2 * AR * d;
    if (v <= 0 || sq < 0) return null;
    const vr = Math.sqrt(sq);
    return { v: vr, wR: vr };
}

/** How far a ball sliding straight with no spin (an object ball just struck)
    runs before it stops: 12v²/49μs·g to grip, then the roll at 5/7 v. */
export function stunRun(v){
    return v * v * (12 / (49 * AS) + 25 / (98 * AR));
}

/** The stun speed whose run is `d` (inverts stunRun). */
export function stunSpeedFor(d){
    return d > 0 ? Math.sqrt(d / (12 / (49 * AS) + 25 / (98 * AR))) : 0;
}

/** The rolling speed that carries a ball `d` metres. */
export function rollSpeedFor(d){
    return d > 0 ? Math.sqrt(2 * AR * d) : 0;
}

/** Speed and topspin (ωR) of the cue ball at `d` metres for a stroke of
    `strength` N·s with the pad at `spin` (and `spin.elev`, the cue's
    elevation, if raised). Null if it doesn't get there. */
export function cueAt(strength, spin, d){
    const s = strike({ x: 1, z: 0 }, strength, spin.x, spin.y, spin.elev || 0);
    const v0 = Math.hypot(s.v.x, s.v.z);
    // Roll axis for travel along +x is -z: topspin ωR = -ω.z·R.
    return along(v0, -s.w.z * R, d);
}

/** The stroke (N·s) that brings the cue ball to `d` metres at `v`, with the
    pad at `spin`; the strongest allowed if even that falls short. */
export function strengthFor(v, spin, d, max = 2 * MAX_IMPULSE){
    let lo = 0, hi = max;
    for (let i = 0; i < 40; i++){
        const mid = (lo + hi) / 2;
        const at = cueAt(mid, spin, d);
        if (!at || at.v < v) lo = mid; else hi = mid;
    }
    return hi;
}

/** Object-ball speed straight after a hit by a cue ball arriving at `vc`
    through a cut of cosine `cut` (the restitution share of the line of
    centres component). */
export function objectSpeed(vc, cut){
    return 0.5 * (1 + BALL_E) * vc * cut;
}

/** The cue speed at contact that sends the object ball `vOb` through a cut
    of cosine `cut`. */
export function contactFor(vOb, cut){
    return vOb / (0.5 * (1 + BALL_E) * Math.max(0.2, cut));
}

/** 3D spin of a ball travelling along unit (dx, dz) with topspin `wR` and
    side spin `wy` (rad/s about the vertical). */
export function spinVector(dx, dz, wR, wy = 0){
    return { x: dz * wR / R, y: wy, z: -dx * wR / R };
}

/** Whether a ball centre arriving at (x, z) on a rail line is in a pocket
    mouth (`short`: the short rail line). */
function inMouth(x, z, short, mouths){
    if (short) return Math.abs(z) > mouths.short;
    const ax = Math.abs(x);
    return ax < mouths.side || ax > mouths.corner;
}

/** Earliest t in (0, T] at which x0 + v·t + ½a·t² reaches ±lim heading
    out, into that cushion. From the bed that is every time it gets there;
    a ball starting in a pocket mouth, past a line, crosses it back onto
    the bed freely. */
function railTime(x0, v, a, lim, T){
    let best = Infinity;
    for (const L of [lim, -lim]){
        const c = x0 - L;
        const out = t => t > 1e-9 && t <= T && (v + a * t) * L > 0;
        if (Math.abs(a) < 1e-12){
            if (Math.abs(v) > 1e-12){ const t = -c / v; if (out(t)) best = Math.min(best, t); }
            continue;
        }
        const disc = v * v - 2 * a * c;
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        for (const t of [(-v - sq) / a, (-v + sq) / a]){
            if (out(t)) best = Math.min(best, t);
        }
    }
    return best;
}

/** Where one ball comes to rest on an otherwise empty table, from position
    `p` with velocity `v` and spin `w` ({x, y, z}, y up): sliding (the path
    bends) until it rolls, cushions bounced by Cushion.js with the ball
    sliding off them. With `mouths`, a ball reaching a rail line in a pocket
    mouth stops there with `pocketed` set. Returns { x, z, pocketed, rails }. */
export function rest(p, v, w, mouths = null, maxRails = 6){
    let x = p.x, z = p.z;
    let vx = v.x, vz = v.z, wx = w.x, wy = w.y, wz = w.z;
    let rails = 0;
    const decaySpin = (t) => {
        const drop = CLOTH_SPIN_DECEL * t;
        wy = Math.abs(wy) <= drop ? 0 : wy - Math.sign(wy) * drop;
    };
    const bounce = (alongX) => {
        if (mouths && inMouth(x, z, alongX, mouths)) return false;
        const n = alongX ? { x: -Math.sign(x), z: 0 } : { x: 0, z: -Math.sign(z) };
        // Keep the centre on the line, so the next search starts inside.
        if (alongX) x = Math.sign(x) * RAIL_X; else z = Math.sign(z) * RAIL_Z;
        const out = cushionBounce({ x: vx, y: 0, z: vz }, { x: wx, y: wy, z: wz }, n);
        rails++;
        if (!out) return true;
        vx = out.v.x; vz = out.v.z; wx = out.w.x; wy = out.w.y; wz = out.w.z;
        return true;
    };

    for (let leg = 0; leg < 4 * maxRails + 4; leg++){
        const ux = vx + R * wz, uz = vz - R * wx;
        const u = Math.hypot(ux, uz);
        if (u > 1e-6){
            // Sliding: constant deceleration against the slip until it rolls.
            const ex = ux / u, ez = uz / u;
            const ax = -AS * ex, az = -AS * ez;
            const T = u / (3.5 * AS);
            const tx = railTime(x, vx, ax, RAIL_X, T), tz = railTime(z, vz, az, RAIL_Z, T);
            const t = Math.min(T, tx, tz);
            x += vx * t + 0.5 * ax * t * t;
            z += vz * t + 0.5 * az * t * t;
            vx += ax * t; vz += az * t;
            const k = 2.5 * AS * t / R;
            wx += k * ez; wz -= k * ex;
            decaySpin(t);
            if (t === T && tx > T && tz > T){
                wx = vz / R; wz = -vx / R;    // rolling now
                continue;
            }
            if (rails >= maxRails) break;
            if (!bounce(tx <= tz)) return { x, z, pocketed: true, rails };
            continue;
        }
        // Rolling: straight, constant resistance.
        const s = Math.hypot(vx, vz);
        if (s < 1e-5) return { x, z, pocketed: false, rails };
        const dx = vx / s, dz = vz / s;
        const run = s * s / (2 * AR);
        const ttx = dx > 0 ? (RAIL_X - x) / dx : dx < 0 ? (-RAIL_X - x) / dx : Infinity;
        const ttz = dz > 0 ? (RAIL_Z - z) / dz : dz < 0 ? (-RAIL_Z - z) / dz : Infinity;
        const t = Math.max(0, Math.min(ttx, ttz));
        if (run <= t){
            decaySpin(s / AR);
            return { x: x + dx * run, z: z + dz * run, pocketed: false, rails };
        }
        const s2 = Math.sqrt(s * s - 2 * AR * t);
        decaySpin((s - s2) / AR);
        x += dx * t; z += dz * t;
        vx = dx * s2; vz = dz * s2;
        wx = vz / R; wz = -vx / R;
        if (rails >= maxRails) break;
        if (!bounce(ttx < ttz)) return { x, z, pocketed: true, rails };
    }
    return { x: Math.max(-RAIL_X, Math.min(RAIL_X, x)), z: Math.max(-RAIL_Z, Math.min(RAIL_Z, z)),
             pocketed: false, rails };
}

// A sliding leg is followed in steps this long (s), so each chord stays
// within a tenth of a millimetre of the curve.
const TRACE_STEP = 0.02;

/** The first of `others` ({ x, z }) that a ball centre moving from P0 to P1
    comes within a diameter of: { other, s }, s along the chord, or null. A
    ball already touching counts only when moving into it. */
function firstContact(P0, P1, others){
    let dx = P1.x - P0.x, dz = P1.z - P0.z;
    const L = Math.hypot(dx, dz);
    if (L < 1e-12) return null;
    dx /= L; dz /= L;
    const DD = 4 * R * R;
    let best = null;
    for (const o of others){
        const wx = o.x - P0.x, wz = o.z - P0.z;
        const proj = wx * dx + wz * dz;
        if (proj <= 0) continue;
        const perpSq = wx * wx + wz * wz - proj * proj;
        if (perpSq >= DD) continue;
        const s = Math.max(0, proj - Math.sqrt(DD - perpSq));
        if (s <= L && (!best || s < best.s)) best = { other: o, s };
    }
    return best;
}

/** Follow one ball from `p` with velocity `v` and spin `w`, as rest() does
    (slide, roll, cushions), until its centre comes within a diameter of one
    of `others` ({ x, z }, still). Stops in a pocket mouth (with `mouths`),
    before a cushion past `maxRails`, or where it stops. Returns { hit (the
    one it meets, or null), end ('ball', 'pocket', 'rails' or 'stop'), at
    (its centre there), v and w (its velocity and spin there), rails,
    cushions (where it met each), path (points along the way, ending at
    `at`) }. */
export function traceToBall(p, v, w, others, mouths = null, maxRails = 3){
    let x = p.x, z = p.z;
    let vx = v.x, vz = v.z, wx = w.x, wy = w.y, wz = w.z;
    let rails = 0;
    const path = [{ x, z }], cushions = [];
    const decaySpin = (t) => {
        const drop = CLOTH_SPIN_DECEL * t;
        wy = Math.abs(wy) <= drop ? 0 : wy - Math.sign(wy) * drop;
    };
    const bounce = (alongX) => {
        if (mouths && inMouth(x, z, alongX, mouths)) return false;
        const n = alongX ? { x: -Math.sign(x), z: 0 } : { x: 0, z: -Math.sign(z) };
        if (alongX) x = Math.sign(x) * RAIL_X; else z = Math.sign(z) * RAIL_Z;
        cushions.push({ x, z });
        const out = cushionBounce({ x: vx, y: 0, z: vz }, { x: wx, y: wy, z: wz }, n);
        rails++;
        if (!out) return true;
        vx = out.v.x; vz = out.v.z; wx = out.w.x; wy = out.w.y; wz = out.w.z;
        return true;
    };
    const done = (end, hit = null) => {
        const last = path[path.length - 1];
        if (Math.hypot(last.x - x, last.z - z) > 1e-9) path.push({ x, z });
        return { hit, end, at: { x, z }, v: { x: vx, y: 0, z: vz }, w: { x: wx, y: wy, z: wz },
                 rails, cushions, path };
    };

    for (let leg = 0; leg < 4 * maxRails + 4; leg++){
        const ux = vx + R * wz, uz = vz - R * wx;
        const u = Math.hypot(ux, uz);
        if (u > 1e-6){
            const ex = ux / u, ez = uz / u;
            const ax = -AS * ex, az = -AS * ez;
            const T = u / (3.5 * AS);
            const tx = railTime(x, vx, ax, RAIL_X, T), tz = railTime(z, vz, az, RAIL_Z, T);
            const t = Math.min(T, tx, tz);
            // Along the curve chord by chord, looking for a ball.
            const n = Math.max(1, Math.ceil(t / TRACE_STEP));
            let t0 = 0, P0 = { x, z };
            for (let i = 1; i <= n; i++){
                const t1 = t * i / n;
                const P1 = { x: x + vx * t1 + 0.5 * ax * t1 * t1, z: z + vz * t1 + 0.5 * az * t1 * t1 };
                const c = firstContact(P0, P1, others);
                if (c){
                    const f = c.s / Math.hypot(P1.x - P0.x, P1.z - P0.z);
                    const tc = t0 + (t1 - t0) * f;
                    x = P0.x + (P1.x - P0.x) * f;
                    z = P0.z + (P1.z - P0.z) * f;
                    vx += ax * tc; vz += az * tc;
                    const k = 2.5 * AS * tc / R;
                    wx += k * ez; wz -= k * ex;
                    decaySpin(tc);
                    return done('ball', c.other);
                }
                if (i < n) path.push(P1);
                t0 = t1; P0 = P1;
            }
            x += vx * t + 0.5 * ax * t * t;
            z += vz * t + 0.5 * az * t * t;
            path.push({ x, z });
            vx += ax * t; vz += az * t;
            const k = 2.5 * AS * t / R;
            wx += k * ez; wz -= k * ex;
            decaySpin(t);
            if (t === T && tx > T && tz > T){
                wx = vz / R; wz = -vx / R;    // rolling now
                continue;
            }
            if (rails >= maxRails) return done('rails');
            if (!bounce(tx <= tz)) return done('pocket');
            continue;
        }
        // Rolling: a straight line, so the contact is exact.
        const s = Math.hypot(vx, vz);
        if (s < 1e-5) return done('stop');
        const dx = vx / s, dz = vz / s;
        const run = s * s / (2 * AR);
        const ttx = dx > 0 ? (RAIL_X - x) / dx : dx < 0 ? (-RAIL_X - x) / dx : Infinity;
        const ttz = dz > 0 ? (RAIL_Z - z) / dz : dz < 0 ? (-RAIL_Z - z) / dz : Infinity;
        const t = Math.max(0, Math.min(ttx, ttz));
        const reach = Math.min(run, t);
        const c = firstContact({ x, z }, { x: x + dx * reach, z: z + dz * reach }, others);
        if (c){
            const s2 = Math.sqrt(Math.max(0, s * s - 2 * AR * c.s));
            decaySpin((s - s2) / AR);
            x += dx * c.s; z += dz * c.s;
            vx = dx * s2; vz = dz * s2;
            wx = vz / R; wz = -vx / R;
            return done('ball', c.other);
        }
        if (run <= t){
            decaySpin(s / AR);
            x += dx * run; z += dz * run;
            vx = 0; vz = 0; wx = 0; wz = 0;
            return done('stop');
        }
        const s2 = Math.sqrt(s * s - 2 * AR * t);
        decaySpin((s - s2) / AR);
        x += dx * t; z += dz * t;
        path.push({ x, z });
        vx = dx * s2; vz = dz * s2;
        wx = vz / R; wz = -vx / R;
        if (rails >= maxRails) return done('rails');
        if (!bounce(ttx < ttz)) return done('pocket');
    }
    return done('stop');
}

/** A bank or kick: a ball leaving along unit `u` at `v` with topspin `wR`
    meets the cushion (inward normal `n`) after `tC` metres, comes off
    sliding, and grips into a straight roll. Returns the roll's direction and
    speed, `offset` (how far the curve moves the rolling line off the hit
    point, so the line is H + offset + s·dir) and `slide` (the curve's own
    displacement), or null if it doesn't reach or isn't approaching. */
export function bankOut(u, v, wR, tC, n){
    const at = along(v, wR, tC);
    if (!at) return null;
    const vIn = { x: u.x * at.v, y: 0, z: u.z * at.v };
    const out = cushionBounce(vIn, spinVector(u.x, u.z, at.wR), n);
    if (!out) return null;
    const ux = out.v.x + R * out.w.z, uz = out.v.z - R * out.w.x;
    const us = Math.hypot(ux, uz);
    const T = us / (3.5 * AS);
    const ex = us > 1e-9 ? ux / us : 0, ez = us > 1e-9 ? uz / us : 0;
    const fx = out.v.x - AS * T * ex, fz = out.v.z - AS * T * ez;
    const speed = Math.hypot(fx, fz);
    if (speed < 1e-6) return null;
    const half = 0.5 * AS * T * T;
    return {
        dir: { x: fx / speed, z: fz / speed }, speed,
        offset: { x: half * ex, z: half * ez },
        slide: { x: out.v.x * T - half * ex, z: out.v.z * T - half * ez },
        arrive: at.v,
    };
}
