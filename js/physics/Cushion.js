import { CUSHION_E0, CUSHION_E1, CUSHION_E_SPEED, CUSHION_MU, CUSHION_GRIP_FLOOR, CUSHION_NOSE, BALL_RADIUS,
         onTableChange } from './tuning.js';

let R;
export let SIN_T, COS_T;   // nose height above the centre over R, and its cosine
onTableChange(() => {
    R = BALL_RADIUS;
    SIN_T = CUSHION_NOSE - 1;
    COS_T = Math.sqrt(1 - SIN_T * SIN_T);
});

/** Cushion restitution at a normal approach speed `c` (m/s): CUSHION_E0 for
    a ball creeping in, toward CUSHION_E1 at pace (the table's own curve, see
    tuning.js). */
export function cushionE(c){
    return CUSHION_E1 - (CUSHION_E1 - CUSHION_E0) * Math.exp(-c / CUSHION_E_SPEED);
}

/**
 * One ball-cushion impact, solved as a single impulse at the cushion nose
 * (Han 2005): restitution along the line from the nose to the ball centre,
 * Coulomb friction across it (on the pool tables with a firmer grip on the
 * up-and-down rub, see noseImpulse). The ball leaves as the impact left it,
 * and the cloth model slides it out. The bounce depends only on the incoming
 * state, never on how deep the engine let the ball sink in.
 *
 * v, w: velocity and angular velocity ({x,y,z}, y up). n: horizontal unit
 * normal of the cushion face, pointing back into the table. Returns the
 * outgoing { v, w }, or null if it isn't approaching.
 */
export function cushionBounce(v, w, n){
    const imp = noseImpulse(v, w, n);
    if (!imp) return null;
    const { Xx, Xz, Yx, Yz, pn, fx, fy } = imp;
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
    return { v: { x: ov.x, y: 0, z: ov.z }, w: ow };
}

/** The impact's impulses per unit mass, in the cushion frame (X into the
    cushion, Z up, Y = Z × X along the rail; returned as Xx, Xz, Yx, Yz):
    pn along the line from the nose to the centre, and the friction across
    it, fx in the vertical plane and fy along the rail. Null if the ball
    isn't approaching. Cluster.js rubs a cushion this way inside a burst. */
export function noseImpulse(v, w, n){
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

    const pn = (1 + cushionE(c)) * c;
    const slip = Math.hypot(sx, sy);
    const stick = (2 / 7) * slip <= CUSHION_MU * pn;
    let fx = stick ? (2 / 7) * sx : (slip > 0 ? CUSHION_MU * pn * sx / slip : 0);
    const fy = stick ? (2 / 7) * sy : (slip > 0 ? CUSHION_MU * pn * sy / slip : 0);
    // A single point shares one grip between the rub along the rail and the
    // up-and-down one, so a ball rolling in at a shallow angle (fast along
    // the rail) keeps most of its roll toward the rail and the cloth pulls
    // it back in. Real rubber grips over a strip and takes that roll off, so
    // on the pool tables the up-and-down rub gets at least the grip floor's
    // share of the full grip (a fitted estimate, see tuning.js), never more
    // than stops its slip.
    if (CUSHION_GRIP_FLOOR && !stick && slip > 0){
        fx = Math.sign(sx) * Math.min((2 / 7) * Math.abs(sx),
                                      CUSHION_MU * pn * Math.max(Math.abs(sx) / slip, CUSHION_GRIP_FLOOR));
    }
    return { Xx, Xz, Yx, Yz, pn, fx, fy };
}
