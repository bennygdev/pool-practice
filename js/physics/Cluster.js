import { BALL_E, BALL_MU_A, BALL_MU_B, BALL_MU_C, BALL_CONTACT_TIME } from './tuning.js';

/**
 * New physics (physics.mode 'cloth'): balls packed together (a rack, a
 * frozen cluster) are played through in microsteps with compliant contacts
 * instead of one rigid solve. Each contact is a Hertz spring, stiff enough
 * that a ball-ball impact lasts BALL_CONTACT_TIME (measured 250-300 µs),
 * with viscoelastic damping (Tsuji: η·δ^¼·δ̇, restitution the same at any
 * speed, and no memory of how a contact began, so frozen balls behave) set
 * to BALL_E, and ball-ball friction on Alciatore's curve. The force runs
 * through the pack at a finite speed, the way a real break spreads.
 */

const R = 0.05715 / 2;
const M = 0.17;
const MS = M / 2;              // reduced mass of two balls
const I = 0.4 * M * R * R;
const MICRO = 2e-6;            // s per microstep
const SLIP0 = 0.005;           // m/s: friction ramps in below this slip
// Hertz stiffness (N/m^1.5) for the contact time at a 2 m/s impact:
// t = 2.943 (m*² / (k² v))^(1/5), m* = M/2.
const K = 2.943 ** 2.5 * MS / Math.sqrt(BALL_CONTACT_TIME ** 5 * 2);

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

// Damping for BALL_E (≈0.037 for 0.95), found once.
const ETA = (() => {
    let lo = 0, hi = 1;
    for (let i = 0; i < 30; i++){
        const mid = (lo + hi) / 2;
        if (restitution(mid) > BALL_E) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2 * Math.sqrt(MS * K);
})();

/** Advance `balls` ([{ p:{x,z}, v:{x,z}, w:{x,y,z} }], mutated) by `dt`
    seconds of contact dynamics on the table plane. Cloth friction is left
    to the caller (it is tiny over a few milliseconds). Returns the contacts
    that began during the step, in order: [{ i, j, t, speed }] (indices into
    `balls`, time into the step, closing speed), for the referee and sound. */
export function burst(balls, dt){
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

    for (let s = 0; s < steps; s++){
        fx.fill(0); fz.fill(0); tx.fill(0); ty.fill(0); tz.fill(0);
        for (let i = 0; i < n; i++){
            const a = balls[i];
            for (let j = i + 1; j < n; j++){
                const b = balls[j];
                const dx = b.p.x - a.p.x, dz = b.p.z - a.p.z;
                const d2 = dx * dx + dz * dz;
                const key = i * 64 + j;
                if (d2 >= D2){ touching.delete(key); continue; }
                const d = Math.sqrt(d2);
                const nx = dx / d, nz = dz / d;
                const delta = 2 * R - d;
                const closing = (a.v.x - b.v.x) * nx + (a.v.z - b.v.z) * nz;
                if (!touching.has(key)){
                    touching.add(key);
                    began.push({ i, j, t: s * h, speed: Math.max(0, closing) });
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
        for (let i = 0; i < n; i++){
            const b = balls[i];
            b.v.x += fx[i] / M * h; b.v.z += fz[i] / M * h;
            b.w.x += tx[i] / I * h; b.w.y += ty[i] / I * h; b.w.z += tz[i] / I * h;
            b.p.x += b.v.x * h; b.p.z += b.v.z * h;
        }
    }
    return began;
}
