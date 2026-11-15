import {
    CLOTH_MU_S, CLOTH_MU_R, CLOTH_SPIN_DECEL, BALL_E, BALL_MU_A, BALL_MU_B, BALL_MU_C,
    MAX_TIP, TIP_ETA, CUE_MASS_RATIO, END_MASS_RATIO, STROKE_K, STROKE_GAIN, STROKE_SOFT, STROKE_SOFT_P,
    MAX_IMPULSE, BALL_RADIUS, GRAVITY, onTableChange,
} from './tuning.js';

/**
 * The ball on the cloth, the cue strike and ball-on-ball impacts, as plain
 * functions on {x, y, z} vectors (y up). Equations from Dr. Dave Alciatore's
 * technical proofs and the pooltool simulator (Leckie & Greenspan's slide /
 * roll / spin model).
 */

let R;
onTableChange(() => { R = BALL_RADIUS; });

/** One substep of cloth friction on a ball touching the bed, exact for any
    dt: the contact point slides against the cloth at μs·g (path bends, spin
    builds or wears off) until it rolls, then rolling resistance takes over.
    Spin about the vertical wears off on its own. Mutates v and w. */
export function clothStep(v, w, dt){
    const spinDrop = CLOTH_SPIN_DECEL * dt;
    w.y = Math.abs(w.y) <= spinDrop ? 0 : w.y - Math.sign(w.y) * spinDrop;

    // Slip of the contact point: v + ω × (0, -R, 0).
    const ux = v.x + R * w.z, uz = v.z - R * w.x;
    const u = Math.hypot(ux, uz);
    let t = dt;
    if (u > 1e-6){
        const a = CLOTH_MU_S * GRAVITY;
        const slide = u / (3.5 * a);      // the slip shrinks at 7/2·μs·g
        const ts = Math.min(t, slide);
        const ex = ux / u, ez = uz / u;
        v.x -= a * ts * ex;
        v.z -= a * ts * ez;
        const k = 2.5 * a * ts / R;
        w.x += k * ez;
        w.z -= k * ex;
        if (ts < slide) return;
        t -= ts;
    }

    // Rolling: constant resistance, spin locked to the speed.
    const s = Math.hypot(v.x, v.z);
    if (s > 0){
        const f = Math.max(0, s - CLOTH_MU_R * GRAVITY * t) / s;
        v.x *= f;
        v.z *= f;
    }
    w.x = v.z / R;
    w.z = -v.x / R;
}

/** Squirt angle (rad) for a side offset `a` (fraction of R, + = right):
    the shaft's end mass pushes the ball off the cue line, away from the
    side struck (TP A.31). Positive turns the ball to the left. */
export function squirtAngle(a){
    const c2 = 1 - a * a;
    return Math.atan2(2.5 * a * Math.sqrt(Math.max(0, c2)), 1 + END_MASS_RATIO + 2.5 * c2);
}

/** The cue strike (TP A.30, pooltool's 3D point strike). `dir` is the
    horizontal unit aim, `strength` the shot impulse (N·s, sets the stick
    speed), (spinX, spinY) the spin pad (-1..1; the pad's edge is the miscue
    limit), `elev` the cue elevation (rad). An off-centre hit leaves slower
    for the same stroke; spin is 5/2·offset of natural roll. The downward
    part of an elevated stroke goes into the slate; the tilted spin axis is
    kept, so the cloth swerves the ball. Returns { v, w }. */
export function strike(dir, strength, spinX, spinY, elev = 0){
    const dx = dir.x, dz = dir.z;
    const rx = -dz, rz = dx;                       // right of the aim
    const a = spinX * MAX_TIP, b = spinY * MAX_TIP;
    const c = Math.sqrt(Math.max(0, 1 - a * a - b * b));
    const cs = Math.cos(elev), sn = Math.sin(elev);
    // Cue axis (into the ball, tilted down) and the cue's own "up".
    const ux = cs * dx, uy = -sn, uz = cs * dz;
    const px = sn * dx, py = cs, pz = sn * dz;
    // Contact point over R, then its lever about the centre: q × u.
    const qx = a * rx + b * px - c * ux, qy = b * py - c * uy, qz = a * rz + b * pz - c * uz;
    const lx = qy * uz - qz * uy, ly = qz * ux - qx * uz, lz = qx * uy - qy * ux;

    const p = strength / MAX_IMPULSE;
    const vs = p * (STROKE_GAIN + STROKE_SOFT * Math.exp(-p / STROKE_SOFT_P)) * MAX_IMPULSE * STROKE_K;
    const A = 1 + CUE_MASS_RATIO + 2.5 * (lx * lx + ly * ly + lz * lz);
    const speed = vs * (1 + Math.sqrt(Math.max(0, 1 - A * (1 - TIP_ETA) / CUE_MASS_RATIO))) / A;

    const k = 2.5 * speed / R;
    const al = squirtAngle(a), ca = Math.cos(al), sa = Math.sin(al);
    const h = speed * cs;
    return {
        v: { x: h * (dx * ca - rx * sa), y: 0, z: h * (dz * ca - rz * sa) },
        w: { x: k * lx, y: k * ly, z: k * lz },
    };
}

/** Collision throw in degrees for a rolling cue ball meeting a still object
    ball at `cutDeg` and `speed` (TP A.14): the rub along the contact turns
    the object ball toward the cue's motion, more on slow, thin cuts. */
export function throwDeg(cutDeg, speed){
    if (cutDeg <= 0) return 0;
    const p = cutDeg * Math.PI / 180;
    const mu = BALL_MU_A + BALL_MU_B * Math.exp(-BALL_MU_C * Math.max(speed, 0));
    return Math.atan(Math.min(mu, 1 / (7 * Math.cos(p))) * Math.sin(p)) * 180 / Math.PI;
}

/** Ball-on-ball impact of two equal balls (pooltool's frictional inelastic
    model, after Alciatore TP A.5, A.6, A.14): restitution along the line of
    centres, then friction at the contact, sliding at μ(slip) or gripping if
    the slip would reverse. This is what throws the object ball and rubs spin
    off both. Returns { v1, w1, v2, w2 }, or null if they aren't closing. */
export function ballCollision(p1, v1, w1, p2, v2, w2){
    let nx = p2.x - p1.x, nz = p2.z - p1.z;
    const d = Math.hypot(nx, nz);
    if (d < 1e-9) return null;
    nx /= d; nz /= d;

    const vn1 = v1.x * nx + v1.z * nz, vn2 = v2.x * nx + v2.z * nz;
    const closing = vn1 - vn2;
    if (closing <= 0) return null;
    const jn = 0.5 * (1 + BALL_E) * closing;       // normal impulse per unit mass

    // Tangential velocities (3D, the line of centres is horizontal).
    const t1 = { x: v1.x - vn1 * nx, y: v1.y, z: v1.z - vn1 * nz };
    const t2 = { x: v2.x - vn2 * nx, y: v2.y, z: v2.z - vn2 * nz };
    const wn1 = w1.x * nx + w1.z * nz, wn2 = w2.x * nx + w2.z * nz;
    const s1 = { x: w1.x - wn1 * nx, y: w1.y, z: w1.z - wn1 * nz };
    const s2 = { x: w2.x - wn2 * nx, y: w2.y, z: w2.z - wn2 * nz };

    // Slip at the contact: t1 - t2 + R (ω1 + ω2) × n.
    const slip = (a, b, oa, ob) => {
        const ox = oa.x + ob.x, oy = oa.y + ob.y, oz = oa.z + ob.z;
        return { x: a.x - b.x + R * (oy * nz), y: a.y - b.y + R * (oz * nx - ox * nz), z: a.z - b.z + R * (-oy * nx) };
    };
    // Apply a tangential impulse dv (per unit mass) on ball 1, -dv on ball 2.
    const apply = (dv) => {
        // Both balls turn the same way: Δω = 5/(2R) · n × dv.
        const k = 2.5 / R;
        const dw = { x: k * (-dv.y * nz), y: k * (nz * dv.x - nx * dv.z), z: k * (nx * dv.y) };
        return {
            t1: { x: t1.x + dv.x, y: t1.y + dv.y, z: t1.z + dv.z },
            t2: { x: t2.x - dv.x, y: t2.y - dv.y, z: t2.z - dv.z },
            s1: { x: s1.x + dw.x, y: s1.y + dw.y, z: s1.z + dw.z },
            s2: { x: s2.x + dw.x, y: s2.y + dw.y, z: s2.z + dw.z },
        };
    };

    const s0 = slip(t1, t2, s1, s2);
    const sm = Math.hypot(s0.x, s0.y, s0.z);
    let out = { t1, t2, s1, s2 };
    if (sm > 1e-9){
        const mu = BALL_MU_A + BALL_MU_B * Math.exp(-BALL_MU_C * sm);
        const f = -mu * jn / sm;
        out = apply({ x: f * s0.x, y: f * s0.y, z: f * s0.z });
        const s1n = slip(out.t1, out.t2, out.s1, out.s2);
        if (s1n.x * s0.x + s1n.y * s0.y + s1n.z * s0.z <= 0){
            // The rub would reverse the slip: the surfaces grip instead.
            out = apply({ x: -s0.x / 7, y: -s0.y / 7, z: -s0.z / 7 });
        }
    }

    // Back to full vectors; the bed takes any vertical push.
    const vn1f = vn1 - jn, vn2f = vn2 + jn;
    return {
        v1: { x: out.t1.x + vn1f * nx, y: 0, z: out.t1.z + vn1f * nz },
        w1: { x: out.s1.x + wn1 * nx, y: out.s1.y, z: out.s1.z + wn1 * nz },
        v2: { x: out.t2.x + vn2f * nx, y: 0, z: out.t2.z + vn2f * nz },
        w2: { x: out.s2.x + wn2 * nx, y: out.s2.y, z: out.s2.z + wn2 * nz },
    };
}
