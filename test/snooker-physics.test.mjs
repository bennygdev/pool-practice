import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../js/physics/tuning.js';
import { clothStep, strike, squirtAngle } from '../js/physics/Cloth.js';
import { along } from '../js/physics/ClothPath.js';
import { cushionBounce, cushionE, COS_T } from '../js/physics/Cushion.js';
import { burst } from '../js/physics/Cluster.js';

// The snooker table's physics numbers against the measurements they come
// from (Mathavan, Jackson & Parkin 2009 and 2010, on a Riley match table).

const between = (x, lo, hi, what) => assert.ok(x >= lo && x <= hi, `${what}: ${x} not in ${lo}..${hi}`);
const D = Math.PI / 180;

/** A ball rolling at `V` into a cushion on the +x side, `al` degrees off the
    cushion (90 = straight in): its speed straight after over V, and its
    direction (degrees off the cushion) and speed over V once the cloth has
    slid it back into a roll. */
function bounce(V, al){
    const R = T.BALL_RADIUS, a = al * D;
    const v = { x: V * Math.sin(a), y: 0, z: V * Math.cos(a) };
    const w = { x: v.z / R, y: 0, z: -v.x / R };
    const o = cushionBounce(v, w, { x: -1, z: 0 });
    const ux = o.v.x + R * o.w.z, uz = o.v.z - R * o.w.x;
    const fx = o.v.x - ux * 2 / 7, fz = o.v.z - uz * 2 / 7;
    return { out: Math.hypot(o.v.x, o.v.z) / V, slid: Math.hypot(fx, fz) / V,
             angle: Math.atan2(-fx, fz) / D };
}

test('a rolling ball slows at the measured 0.124-0.126 m/s² on snooker cloth', () => {
    T.useTable('snooker12');
    const v = { x: 1, y: 0, z: 0 }, w = { x: 0, y: 0, z: -1 / T.BALL_RADIUS };
    for (let i = 0; i < 480; i++) clothStep(v, w, 1 / 240);
    between((1 - v.x) / 2, 0.124, 0.126, 'stepped');
    const at = along(1, 1, 1);
    between((1 - at.v * at.v) / 2, 0.124, 0.126, 'closed form');
    between(T.CLOTH_MU_S, 0.178, 0.245, 'sliding friction');
});

test('spin about the vertical wears off at pool\'s rate scaled to the smaller ball', () => {
    T.useTable('snooker12');
    const v = { x: 0, y: 0, z: 0 }, w = { x: 0, y: 10, z: 0 };
    clothStep(v, w, 0.5);
    const rate = (10 - w.y) / 0.5;
    assert.ok(Math.abs(rate - 10.9 * 0.05715 / 0.0525) < 1e-9, `${rate}`);
});

test('a rolling ball straight into a snooker cushion comes back as measured', () => {
    T.useTable('snooker12');
    // Mathavan 2009: about 0.91 of the speed at low pace, their fit above.
    const measured = V => V < 0.6 ? 0.91 : (-0.0877 * V * V + 1.131 * V - 0.0953) / V;
    for (const V of [0.3, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]){
        const b = bounce(V, 90);
        assert.ok(Math.abs(b.out - measured(V)) <= 0.05, `at ${V} m/s: ${b.out} vs ${measured(V)}`);
        // Once slid back into a roll: about 0.63 of the speed (Mathavan 2009).
        between(b.slid, 0.58, 0.68, `after the slide at ${V} m/s`);
    }
    // Slower balls keep more (the rubber gives at pace).
    assert.ok(bounce(0.5, 90).out > bounce(3.5, 90).out);
});

test('snooker banks come off within 3° of Mathavan 2010\'s cushion model', () => {
    T.useTable('snooker12');
    // Their model (restitution 0.98, cushion friction 0.14, table 0.212),
    // rolling at 1 m/s: direction once rolling again. These figures are not
    // printed in the paper: they come from a port of pooltool's
    // mathavan_2010 model run with our 36 mm nose and 142 g ball (the paper
    // uses a 7R/5 = 36.75 mm nose and 0.1406 kg).
    for (const [al, theirs] of [[30, 22.1], [45, 39.2], [60, 58.5], [75, 74.3]]){
        const b = bounce(1, al);
        assert.ok(Math.abs(b.angle - theirs) <= 3, `${al}° in: ${b.angle} vs ${theirs}`);
    }
});

test('a snooker cushion never gives back more energy than it takes', () => {
    T.useTable('snooker12');
    const R = T.BALL_RADIUS;
    const ke = (v, w) => 0.5 * (v.x * v.x + v.z * v.z) + 0.2 * R * R * (w.x * w.x + w.y * w.y + w.z * w.z);
    for (const V of [0.02, 0.3, 1, 3.5, 8])
    for (const al of [2, 25, 45, 70, 90])
    for (const k of [-3, -1, 0, 1, 3])
    for (const s of [-3, 0, 3]){
        const a = al * D, wT = k * V / R;
        const v = { x: V * Math.sin(a), y: 0, z: V * Math.cos(a) };
        const w = { x: wT * Math.cos(a), y: s * V / R, z: -wT * Math.sin(a) };
        const o = cushionBounce(v, w, { x: -1, z: 0 });
        assert.ok(ke(o.v, o.w) <= ke(v, w) * (1 + 1e-12), `V ${V} at ${al}°, top ${k}, side ${s}`);
    }
});

test('100% is the same stroke on both tables: 5.6 m/s with a snooker ball, no break boost', () => {
    T.useTable('billiards');
    const pool = { stroke: T.MAX_IMPULSE * T.STROKE_K, ball: strike({ x: 1, z: 0 }, T.MAX_IMPULSE, 0, 0).v.x };
    T.useTable('snooker12');
    assert.ok(Math.abs(T.MAX_IMPULSE * T.STROKE_K - pool.stroke) < 1e-12);
    between(strike({ x: 1, z: 0 }, T.MAX_IMPULSE, 0, 0).v.x, 5.5, 5.7, 'snooker 100%');
    between(pool.ball, 5.4, 5.55, 'pool 100%');
    assert.equal(T.BREAK_SCALE, 1);
});

test('the cue tip is the same on both tables: tip efficiency follows the mass ratio', () => {
    // Tip-ball restitution² from TP A.30's efficiency: (η (1 + r) - 1) / r.
    const e2 = t => (t.tipEta * (1 + t.cueMassRatio) - 1) / t.cueMassRatio;
    assert.ok(Math.abs(e2(T.TABLES.snooker12) - e2(T.TABLES.billiards)) < 1e-12);
    assert.equal(T.TABLES.billiards.tipEta, 0.87);
    between(0.142 / T.TABLES.snooker12.cueMassRatio / 0.02835, 16, 19, 'snooker cue weight (oz)');
    // Squirt stays at 2.5° for half a tip of side.
    T.useTable('snooker12');
    between(squirtAngle(0.5) / D, 2.45, 2.55, 'squirt');
});

test('snooker balls stay in contact as Hertz scales the pool balls\' time', () => {
    const p = T.TABLES.billiards, s = T.TABLES.snooker12;
    const hertz = p.contactTime * ((s.ballMass / p.ballMass) ** 2 * (p.ballRadius / s.ballRadius)) ** 0.2;
    assert.ok(Math.abs(s.contactTime - hertz) < 1e-6, `${s.contactTime} vs ${hertz}`);
});

test('a snooker ball meeting a cushion inside a cluster burst never gains energy', () => {
    T.useTable('snooker12');
    const R = T.BALL_RADIUS, M = T.BALL_MASS, I = 0.4 * M * R * R;
    // Cluster damps a cushion contact to (1 + e)·cos²θ − 1 across the bed: it
    // must stay inside its table of restitutions, from 1 (no damping) down
    // to 0.33 (its strongest damping), at any pace.
    for (let c = 0; c <= 20; c += 0.01){
        const e = (1 + cushionE(c * COS_T)) * COS_T * COS_T - 1;
        between(e, 0.34, 0.999, `cushion damping at ${c} m/s`);
    }
    // A ball resting against a cushion (on the +x side) is struck by another,
    // straight on and at an angle, with top and side spin.
    const XW = 0.5;
    const nose = p => ({ dist: XW - p.x, n: { x: -1, z: 0 } });
    const KE = bs => bs.reduce((s, b) => s + 0.5 * M * (b.v.x ** 2 + b.v.z ** 2)
                                          + 0.5 * I * (b.w.x ** 2 + b.w.y ** 2 + b.w.z ** 2), 0);
    for (const V of [0.05, 0.5, 2, 3.5])
    for (const deg of [-30, 0, 25])
    for (const [top, side] of [[1, 0], [-1, 0.8], [0.3, -0.8]]){
        const a = deg * D, ux = Math.cos(a), uz = Math.sin(a);
        const frozen = { p: { x: XW - R - 1e-8, z: 0 }, v: { x: 0, z: 0 }, w: { x: 0, y: 0, z: 0 } };
        const vx = V * ux, vz = V * uz;
        const cue = { p: { x: frozen.p.x - (2 * R + 2e-4) * ux, z: -(2 * R + 2e-4) * uz },
                      v: { x: vx, z: vz }, w: { x: top * vz / R, y: side * V / R, z: -top * vx / R } };
        const balls = [frozen, cue];
        const cushions = balls.map((_, i) => ({ i, nose, give: 0, eta: null, rub: null, pushed: false }));
        const slack = new Map(), e0 = KE(balls);
        let hit = false;
        for (let s = 0; s < 120; s++){
            if (burst(balls, 1 / 960, slack, cushions).some(b => b.cushion !== undefined)) hit = true;
            assert.ok(KE(balls) <= e0 * (1 + 1e-9), `V ${V} at ${deg}°, top ${top}, side ${side}, step ${s}`);
        }
        assert.ok(hit, `V ${V} at ${deg}°: the frozen ball met the cushion`);
    }
});

test('switching back to pool restores every pool number exactly', () => {
    T.useTable('snooker12');
    T.useTable('billiards');
    assert.equal(T.MAX_IMPULSE, 1.5);
    assert.equal(T.BREAK_SCALE, 1.5);
    assert.equal(T.TIP_ETA, 0.87);
    assert.equal(T.CUE_MASS_RATIO, 6 / 19);
    assert.equal(T.BALL_CONTACT_TIME, 2.7e-4);
    assert.deepEqual([T.CUSHION_E0, T.CUSHION_E1, T.CUSHION_E_SPEED, T.CUSHION_MU, T.CUSHION_GRIP_FLOOR],
                     [0.70, 0.89, 0.6, 0.2, 0.7]);
    assert.deepEqual([T.CLOTH_MU_S, T.CLOTH_MU_R, T.CLOTH_SPIN_DECEL], [0.2, 0.01, 10.9]);
    // Pool's straight-in rebound at 1 m/s, as tuned.
    assert.ok(Math.abs(bounce(1, 90).out - 0.8131) < 1e-3, `${bounce(1, 90).out}`);
});
