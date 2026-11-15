import { BALL_E, BALL_MU_A, BALL_MU_B, BALL_MU_C, BALL_CONTACT_TIME, BALL_RADIUS, BALL_MASS,
         CUSHION_MU, onTableChange } from './tuning.js';
import { cushionE, noseImpulse, SIN_T, COS_T } from './Cushion.js';

/**
 * Balls packed together (a rack, a frozen cluster) are played through in
 * microsteps with compliant contacts instead of one rigid solve. Each
 * contact is a Hertz spring, stiff enough that a ball-ball impact lasts
 * BALL_CONTACT_TIME (measured 250-300 µs), with viscoelastic damping
 * (Tsuji: η·δ^¼·δ̇, restitution the same at any speed, and no memory of how
 * a contact began, so frozen balls behave) set to BALL_E, and ball-ball
 * friction on Alciatore's curve. The force runs through the pack at a
 * finite speed, the way a real break spreads. A cushion a ball meets
 * meanwhile is the same kind of spring, set to give Cushion.js's bounce.
 */

const MICRO = 2e-6;            // s per microstep
const SLIP0 = 0.005;           // m/s: friction ramps in below this slip

// Ball radius and mass, the reduced mass of two balls, the moment of
// inertia, the Hertz stiffness (N/m^1.5) for the contact time at a 2 m/s
// impact, t = 2.943 (m*² / (k² v))^(1/5) with m* = M/2, and the damping for
// BALL_E (≈0.037 for 0.95). Worked out for the balls in play.
let R, M, MS, I, K, ETA;
onTableChange(() => {
    R = BALL_RADIUS;
    M = BALL_MASS;
    MS = M / 2;
    I = 0.4 * M * R * R;
    K = 2.943 ** 2.5 * MS / Math.sqrt(BALL_CONTACT_TIME ** 5 * 2);
    let lo = 0, hi = 1;
    for (let i = 0; i < 30; i++){
        const mid = (lo + hi) / 2;
        if (restitution(mid) > BALL_E) lo = mid; else hi = mid;
    }
    ETA = (lo + hi) / 2 * Math.sqrt(MS * K);
});

/** Restitution of one head-on impact for damping factor `alpha`. */
function restitution(alpha){
    const eta = alpha * Math.sqrt(MS * K);
    let d = 0, dv = 1;
    const h = BALL_CONTACT_TIME / 4000;
    for (let s = 0; s < 40000; s++){
        const f = Math.max(0, K * d * Math.sqrt(d) + eta * Math.sqrt(Math.sqrt(d)) * dv);
        dv -= f / MS * h;
        d += dv * h;
        if (d < 0) break;
    }
    return -dv;
}

// Restitution depends on the damping factor alone (not on mass, stiffness or
// speed), so one table of it serves the cushions too.
const ALPHA_STEP = 0.01;
const E_OF_ALPHA = Array.from({ length: 101 }, (_, k) => restitution(k * ALPHA_STEP));

/** Damping for a cushion contact that begins at `closing` m/s. Cushion.js
    rebounds along the line from the nose (above the centre) to the centre
    with cushionE; across the bed that leaves (1 + e)·cos² − 1 of the
    approach speed, and the table takes the rest. */
function cushionDamping(closing){
    const e = (1 + cushionE(Math.max(0, closing) * COS_T)) * COS_T * COS_T - 1;
    let k = 1;
    while (k < E_OF_ALPHA.length - 1 && E_OF_ALPHA[k] > e) k++;
    const e0 = E_OF_ALPHA[k - 1], e1 = E_OF_ALPHA[k];
    const alpha = (k - 1 + Math.min(1, (e0 - e) / (e0 - e1))) * ALPHA_STEP;
    return alpha * Math.sqrt(M * K);
}

/** How a ball arriving at a cushion rubs it, as Cushion.js's single
    impulse: its direction (table frame, y up), its size per unit of push
    along the line to the centre, and the whole of it (N·s), to be spent in
    step with the push; `held` gathers its part straight off the cushion
    until the ball leaves. Null if it doesn't rub. */
function impactRub(v, w, n){
    const f = noseImpulse(v, w, n);
    if (!f) return null;
    const size = Math.hypot(f.fx, f.fy);
    if (size < 1e-9) return null;
    const PX = -f.fx * SIN_T, PY = f.fy, PZ = f.fx * COS_T;
    return {
        x: (PX * f.Xx + PY * f.Yx) / size, y: PZ / size, z: (PX * f.Xz + PY * f.Yz) / size,
        share: size / f.pn, left: M * size, held: 0,
    };
}

/** Advance `balls` ([{ p:{x,z}, v:{x,z}, w:{x,y,z} }], mutated) by `dt`
    seconds of contact dynamics on the table plane. Cloth friction is left
    to the caller (it is tiny over a few milliseconds). Returns the contacts
    that began during the step, in order: [{ i, j, t, speed }] (indices into
    `balls`, time into the step, closing speed), for the referee and sound.
    `slack` (Map by i * 64 + j, metres, mutated): overlap a pair starts with
    that no impact squeezed in (the engine let the balls sink together). The
    spring only pushes on squeeze beyond it, so an overlap never fires the
    balls apart, and it shrinks as the pair parts.
    `cushions` ([{ i, nose, give, eta, rub }], mutated): a cushion ball i may
    meet, as its outline (nose(p) → { dist, n }, Pockets.noseContact), the
    overlap it starts with that no impact squeezed in (as `slack`), and the
    damping and rub of a contact already under way (null: set when it
    begins), and whether it has pushed yet. A cushion contact that starts
    pushing (a ball arriving, or one frozen there being pressed in) comes
    back as { i, cushion: index, t, speed }. */
export function burst(balls, dt, slack = new Map(), cushions = []){
    const n = balls.length;
    const steps = Math.max(1, Math.ceil(dt / MICRO));
    const h = dt / steps;
    const fx = new Float64Array(n), fz = new Float64Array(n);
    const tx = new Float64Array(n), ty = new Float64Array(n), tz = new Float64Array(n);
    const D2 = 4 * R * R;
    const touching = new Set(), began = [];
    for (let i = 0; i < n; i++){
        for (let j = i + 1; j < n; j++){
            const dx = balls[j].p.x - balls[i].p.x, dz = balls[j].p.z - balls[i].p.z;
            if (dx * dx + dz * dz < D2) touching.add(i * 64 + j);
        }
    }
    // A ball within FROZEN of a cushion is on it, and has to leave by more
    // before pushing on it again counts as a new hit.
    const FROZEN = 1e-4;
    for (const c of cushions){
        c.touching = c.nose(balls[c.i].p).dist < R + FROZEN;
        c.pushed = !!c.pushed && c.touching;
    }

    for (let s = 0; s < steps; s++){
        fx.fill(0); fz.fill(0); tx.fill(0); ty.fill(0); tz.fill(0);
        for (let i = 0; i < n; i++){
            const a = balls[i];
            for (let j = i + 1; j < n; j++){
                const b = balls[j];
                const dx = b.p.x - a.p.x, dz = b.p.z - a.p.z;
                const d2 = dx * dx + dz * dz;
                const key = i * 64 + j;
                if (d2 >= D2){ touching.delete(key); slack.delete(key); continue; }
                const d = Math.sqrt(d2);
                const nx = dx / d, nz = dz / d;
                let delta = 2 * R - d;
                const closing = (a.v.x - b.v.x) * nx + (a.v.z - b.v.z) * nz;
                if (!touching.has(key)){
                    touching.add(key);
                    began.push({ i, j, t: s * h, speed: Math.max(0, closing) });
                }
                const give = slack.size ? slack.get(key) : undefined;
                if (give !== undefined){
                    if (give >= delta){ slack.set(key, delta); continue; }
                    delta -= give;
                }
                const fn = K * delta * Math.sqrt(delta) + ETA * Math.sqrt(Math.sqrt(delta)) * closing;
                if (fn <= 0) continue;
                // Slip of a's surface over b's at the contact: (va + wa × Rn) − (vb + wb × −Rn).
                const ox = a.w.x + b.w.x, oy = a.w.y + b.w.y, oz = a.w.z + b.w.z;
                let sx = a.v.x - b.v.x + R * (oy * nz);
                let sy = R * (oz * nx - ox * nz);
                let sz = a.v.z - b.v.z + R * (-oy * nx);
                // Only the tangential part rubs.
                const sn = sx * nx + sz * nz;
                sx -= sn * nx; sz -= sn * nz;
                const sm = Math.hypot(sx, sy, sz);
                // Normal force pushes a back along -n, b along +n.
                fx[i] -= fn * nx; fz[i] -= fn * nz;
                fx[j] += fn * nx; fz[j] += fn * nz;
                if (sm > 1e-9){
                    const mu = BALL_MU_A + BALL_MU_B * Math.exp(-BALL_MU_C * sm);
                    const ft = mu * fn / Math.max(sm, SLIP0);
                    const Fx = -ft * sx, Fy = -ft * sy, Fz = -ft * sz;   // friction on a
                    fx[i] += Fx; fz[i] += Fz;
                    fx[j] -= Fx; fz[j] -= Fz;
                    // Torque R n × F on a; on b, (−R n) × (−F) is the same.
                    const qx = R * (-nz * Fy), qy = R * (nz * Fx - nx * Fz), qz = R * (nx * Fy);
                    tx[i] += qx; ty[i] += qy; tz[i] += qz;
                    tx[j] += qx; ty[j] += qy; tz[j] += qz;
                }
            }
        }
        cushions.forEach((c, k) => {
            const b = balls[c.i];
            const q = c.nose(b.p);
            let delta = R - q.dist;
            if (delta <= 0){
                if (delta < -FROZEN) c.touching = c.pushed = false;
                c.give = 0;
                if (c.rub && c.rub.held){
                    b.v.x += c.rub.held / M * q.n.x; b.v.z += c.rub.held / M * q.n.z;
                    c.rub.held = 0;
                }
                return;
            }
            const nx = q.n.x, nz = q.n.z;              // out of the cushion
            const closing = -(b.v.x * nx + b.v.z * nz);
            if (!c.touching){
                c.touching = true;
                c.eta = null;
            }
            if (c.eta === null){
                c.eta = cushionDamping(closing);
                // An impact rubs as Cushion.js's impulse does; a ball only
                // pressed or eased on rubs as it slips (below).
                c.rub = closing >= 0.02 ? impactRub(b.v, b.w, q.n) : null;
            }
            if (c.give > 0){
                if (c.give >= delta){ c.give = delta; return; }
                delta -= c.give;
            }
            // Across the bed; along the line from the nose it is fn / COS_T.
            const fn = K * delta * Math.sqrt(delta) + c.eta * Math.sqrt(Math.sqrt(delta)) * closing;
            if (fn <= 0) return;
            if (!c.pushed){
                c.pushed = true;
                began.push({ i: c.i, cushion: k, t: s * h, speed: Math.max(0, closing) });
            }
            fx[c.i] += fn * nx; fz[c.i] += fn * nz;
            // Friction at the nose, r from the centre to the touch point.
            const rx = -nx * R * COS_T, ry = R * SIN_T, rz = -nz * R * COS_T;
            let Fx, Fy, Fz;
            const rub = c.rub;
            if (rub && rub.left > 0){
                const take = Math.min(rub.share * fn / COS_T * h, rub.left);
                rub.left -= take;
                Fx = rub.x * take / h; Fy = rub.y * take / h; Fz = rub.z * take / h;
                // Its push straight off (or into) the cushion waits for the
                // ball to leave: in Cushion.js it adds to the rebound, where
                // here the spring would soak part of it up.
                const out = Fx * nx + Fz * nz;
                rub.held += out * h;
                fx[c.i] -= out * nx; fz[c.i] -= out * nz;
            } else {
                // The ball surface's slip at the nose, less its part along
                // the line to the centre.
                const w = b.w;
                let sx = b.v.x + w.y * rz - w.z * ry;
                let sy = w.z * rx - w.x * rz;
                let sz = b.v.z + w.x * ry - w.y * rx;
                const ux = nx * COS_T, uy = -SIN_T, uz = nz * COS_T;
                const su = sx * ux + sy * uy + sz * uz;
                sx -= su * ux; sy -= su * uy; sz -= su * uz;
                const sm = Math.hypot(sx, sy, sz);
                if (sm < 1e-9) return;
                // Coulomb, but never more than would stop the slip this
                // microstep (a ball rubbing a cushion slips 3.5/m per unit of
                // impulse).
                const ft = Math.min(CUSHION_MU * fn / COS_T, M * sm / (3.5 * h)) / sm;
                Fx = -ft * sx; Fy = -ft * sy; Fz = -ft * sz;
            }
            // The bed takes the vertical push; the spin takes all of it.
            fx[c.i] += Fx; fz[c.i] += Fz;
            tx[c.i] += ry * Fz - rz * Fy;
            ty[c.i] += rz * Fx - rx * Fz;
            tz[c.i] += rx * Fy - ry * Fx;
        });
        for (let i = 0; i < n; i++){
            const b = balls[i];
            b.v.x += fx[i] / M * h; b.v.z += fz[i] / M * h;
            b.w.x += tx[i] / I * h; b.w.y += ty[i] / I * h; b.w.z += tz[i] / I * h;
            b.p.x += b.v.x * h; b.p.z += b.v.z * h;
        }
    }
    return began;
}
