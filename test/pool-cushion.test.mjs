import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../js/physics/tuning.js';
import { cushionBounce } from '../js/physics/Cushion.js';

// The cushion bounce on the pool tables (Han 2005's single impulse with a
// grip floor on the up-and-down rub) against Dr. Dave and Bob Jewett's
// measured rebound angles for a slow rolling cue ball (TP B.11, degrees off
// the rail: in, then once the ball rolls cleanly again), and the snooker
// table's bounce, which has no floor.

const D = Math.PI / 180;
const TP_B11 = [[10, 3.5], [20, 8.4], [30, 16.9], [40, 25.2], [50, 35.7], [60, 48.7], [70, 64.1], [80, 75.5]];

/** A ball at `V` meeting a cushion on the +x side `al` degrees off it, with
    `top` times natural roll and `side` (ωR/V) of spin about the vertical. */
function incoming(V, al, top = 1, side = 0){
    const R = T.BALL_RADIUS, a = al * D;
    const v = { x: V * Math.sin(a), y: 0, z: V * Math.cos(a) };
    return { v, w: { x: top * v.z / R, y: side * V / R, z: -top * v.x / R } };
}
/** Degrees off the cushion once the cloth has slid the ball into a roll. */
function settled(o){
    const R = T.BALL_RADIUS;
    const ux = o.v.x + R * o.w.z, uz = o.v.z - R * o.w.x;
    return Math.atan2(-(o.v.x - ux * 2 / 7), o.v.z - uz * 2 / 7) / D;
}

/** Han 2005 as a plain point contact (one Coulomb limit for the whole rub),
    written out on its own: the bounce the snooker table must keep. */
function plainHan(v, w, n){
    const R = T.BALL_RADIUS, s = T.CUSHION_NOSE - 1, c0 = Math.sqrt(1 - s * s);
    const Xx = -n.x, Xz = -n.z, Yx = Xz, Yz = -Xx;
    const vx = v.x * Xx + v.z * Xz;
    if (vx <= 0) return null;
    const vy = v.x * Yx + v.z * Yz, wx = w.x * Xx + w.z * Xz, wy = w.x * Yx + w.z * Yz, wz = w.y;
    const sx = vx * s + R * wy, sy = -vy - R * wz * c0 + R * wx * s, c = vx * c0;
    const pn = (1 + (T.CUSHION_E1 - (T.CUSHION_E1 - T.CUSHION_E0) * Math.exp(-c / T.CUSHION_E_SPEED))) * c;
    const slip = Math.hypot(sx, sy), stick = (2 / 7) * slip <= T.CUSHION_MU * pn;
    const fx = stick ? (2 / 7) * sx : (slip > 0 ? T.CUSHION_MU * pn * sx / slip : 0);
    const fy = stick ? (2 / 7) * sy : (slip > 0 ? T.CUSHION_MU * pn * sy / slip : 0);
    const PX = -fx * s - pn * c0, PY = fy, PZ = fx * c0 - pn * s, k = 5 / (2 * R);
    const dwx = -k * PY * s, dwy = k * (PX * s - PZ * c0), dwz = k * PY * c0;
    return {
        v: { x: v.x + PX * Xx + PY * Yx, y: 0, z: v.z + PX * Xz + PY * Yz },
        w: { x: w.x + dwx * Xx + dwy * Yx, y: w.y + dwz, z: w.z + dwx * Xz + dwy * Yz },
    };
}

const CASES = [];
for (const V of [0.05, 0.5, 2, 5, 9]) for (const al of [2, 10, 30, 60, 89])
    for (const top of [-1, 0, 1, 2]) for (const side of [-1.5, 0, 1.5]) CASES.push([V, al, top, side]);

test('the snooker table keeps the plain point-contact bounce', () => {
    T.useTable('snooker12');
    assert.equal(T.CUSHION_GRIP_FLOOR, 0);
    for (const c of CASES){
        const { v, w } = incoming(...c);
        assert.deepEqual(cushionBounce(v, w, { x: -1, z: 0 }), plainHan(v, w, { x: -1, z: 0 }), `snooker12 ${c}`);
    }
});

test('the pool tables grip the up-and-down rub harder, and only that', () => {
    T.useTable('billiards');
    assert.equal(T.CUSHION_GRIP_FLOOR, 0.7);
    let changed = 0;
    for (const c of CASES){
        const { v, w } = incoming(...c);
        const got = cushionBounce(v, w, { x: -1, z: 0 }), plain = plainHan(v, w, { x: -1, z: 0 });
        // Spin about the vertical and the speed along the rail come from the
        // rub along the rail alone, which the floor leaves as it is.
        assert.equal(got.v.z, plain.v.z, `billiards ${c}`);
        assert.equal(got.w.y, plain.w.y, `billiards ${c}`);
        if (got.w.z !== plain.w.z) changed++;
    }
    assert.ok(changed > 0);
});

test('no cushion bounce gives a ball energy', () => {
    for (const mode of ['billiards', 'snooker12']){
        T.useTable(mode);
        const R = T.BALL_RADIUS;
        const energy = o => 0.5 * (o.v.x ** 2 + o.v.z ** 2) + 0.2 * R * R * (o.w.x ** 2 + o.w.y ** 2 + o.w.z ** 2);
        for (const c of CASES){
            const { v, w } = incoming(...c);
            const o = cushionBounce(v, w, { x: -1, z: 0 });
            assert.ok(energy(o) <= energy({ v, w }) * (1 + 1e-9), `${mode} ${c}`);
        }
    }
});

test('a slow rolling ball leaves the pool cushion within 2° of TP B.11', () => {
    T.useTable('billiards');
    for (const [al, measured] of TP_B11){
        const { v, w } = incoming(0.75, al);
        const got = settled(cushionBounce(v, w, { x: -1, z: 0 }));
        assert.ok(Math.abs(got - measured) <= 2, `${al}°: ${got.toFixed(2)}° against ${measured}°`);
    }
});
