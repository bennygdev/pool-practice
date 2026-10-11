import { CUSHION_E0, CUSHION_E1, CUSHION_E_SPEED, CUSHION_MU, CUSHION_NOSE } from './tuning.js';

const R = 0.05715 / 2;
const SIN_T = CUSHION_NOSE - 1;            // nose height above the centre, over R
const COS_T = Math.sqrt(1 - SIN_T * SIN_T);

/** Cushion restitution at a normal approach speed `c` (m/s): a slow ball
    sinks into the rubber and dies more, rising toward CUSHION_E1 at pace. */
export function cushionE(c){
    return CUSHION_E1 - (CUSHION_E1 - CUSHION_E0) * Math.exp(-c / CUSHION_E_SPEED);
}

/**
 * One ball-cushion impact, solved as a single impulse at the cushion nose
 * (Han 2005): restitution along the line from the nose to the ball centre,
 * Coulomb friction across it, then the cloth grip that follows (the ball
 * slides until it rolls, ending at 5/7 of its slip). The bounce depends only
 * on the incoming state, never on how deep the engine let the ball sink in.
 *
 * v, w: velocity and angular velocity ({x,y,z}, y up). n: horizontal unit
 * normal of the cushion face, pointing back into the table. Returns the
 * outgoing { v, w } with the ball rolling, or null if it isn't approaching.
 * With `grip` false the ball leaves as the impact left it, for the new
 * physics' cloth model to slide it out.
 */
export function cushionBounce(v, w, n, grip = true){
    // Cushion frame: X into the cushion, Z up, Y = Z × X along the rail.
    const Xx = -n.x, Xz = -n.z;
    const Yx = Xz, Yz = -Xx;

    const vx = v.x * Xx + v.z * Xz;
    if (vx <= 0) return null;
    const vy = v.x * Yx + v.z * Yz;
    const wx = w.x * Xx + w.z * Xz;
    const wy = w.x * Yx + w.z * Yz;
    const wz = w.y;

    // Slip of the ball's surface over the nose, and the normal approach speed.
    const sx = vx * SIN_T + R * wy;
    const sy = -vy - R * wz * COS_T + R * wx * SIN_T;
    const c = vx * COS_T;

    // Impulses per unit mass.
    const pn = (1 + cushionE(c)) * c;
    const slip = Math.hypot(sx, sy);
    const stick = (2 / 7) * slip <= CUSHION_MU * pn;
    const fx = stick ? (2 / 7) * sx : (slip > 0 ? CUSHION_MU * pn * sx / slip : 0);
    const fy = stick ? (2 / 7) * sy : (slip > 0 ? CUSHION_MU * pn * sy / slip : 0);
    const PX = -fx * SIN_T - pn * COS_T;
    const PY = fy;
    const PZ = fx * COS_T - pn * SIN_T;

    // The table takes the vertical part; the spin takes the off-centre part.
    const k = 5 / (2 * R);
    const dwx = -k * PY * SIN_T;
    const dwy = k * (PX * SIN_T - PZ * COS_T);
    const dwz = k * PY * COS_T;

    const ov = { x: v.x + PX * Xx + PY * Yx, z: v.z + PX * Xz + PY * Yz };
    const ow = {
        x: w.x + dwx * Xx + dwy * Yx,
        y: w.y + dwz,
        z: w.z + dwx * Xz + dwy * Yz,
    };
    if (!grip) return { v: { x: ov.x, y: 0, z: ov.z }, w: ow };

    // Cloth grip: the contact under the ball slides until it rolls.
    const ux = ov.x + R * ow.z, uz = ov.z - R * ow.x;
    const fvx = ov.x - (2 / 7) * ux, fvz = ov.z - (2 / 7) * uz;
    return {
        v: { x: fvx, y: 0, z: fvz },
        w: { x: fvz / R, y: ow.y, z: -fvx / R },
    };
}

/** Where a ball rolling along unit `u` at `speed` goes off a cushion with
    inward normal `n`: { dir, speed }, or null if it isn't approaching. The
    aim assist and coach plan banks, kicks and leaves with this, so their
    lines match the table. */
export function railRebound(u, speed, n){
    const v = { x: u.x * speed, y: 0, z: u.z * speed };
    const out = cushionBounce(v, { x: v.z / R, y: 0, z: -v.x / R }, n);
    if (!out) return null;
    const s = Math.hypot(out.v.x, out.v.z);
    return { dir: { x: out.v.x / s, z: out.v.z / s }, speed: s };
}
