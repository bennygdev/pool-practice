import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aimToward, fitTable } from '../js/game/OverheadFit.js';

// The pool table's outside, rails included: 2.54 x 1.27 m of cloth and the
// body's 0.1593 m all round.
const POOL = { length: 2.54 + 2 * 0.1593, width: 1.27 + 2 * 0.1593 };
const SNOOKER = { length: 3.569 + 2 * 0.1593, width: 1.778 + 2 * 0.1593 };

/** The table's box on screen for a fitTable result. */
function tableBox(f, table){
    const tw = f.portrait ? table.width : table.length;
    const th = f.portrait ? table.length : table.width;
    return { left: f.cx - tw * f.scale / 2, right: f.cx + tw * f.scale / 2,
             top: f.cy - th * f.scale / 2, bottom: f.cy + th * f.scale / 2 };
}
const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

test('the aim points from the cue ball at the pointer, the way the shot runs (-sin a, -cos a)', () => {
    const cue = { x: 0.2, z: -0.1 };
    for (const p of [{ x: 1, z: -0.1 }, { x: 0.2, z: 0.5 }, { x: -0.9, z: -0.6 }, { x: 0.3, z: 0.31 }]){
        const a = aimToward(cue, p);
        const len = Math.hypot(p.x - cue.x, p.z - cue.z);
        assert.ok(Math.abs(-Math.sin(a) - (p.x - cue.x) / len) < 1e-12);
        assert.ok(Math.abs(-Math.cos(a) - (p.z - cue.z) / len) < 1e-12);
    }
    // Straight up the table (+x) is the break's aim, -90 degrees.
    assert.equal(aimToward({ x: 0, z: 0 }, { x: 1, z: 0 }), -Math.PI / 2);
    // Further out along the same line, the same aim.
    const near = aimToward(cue, { x: 0.5, z: 0.1 }), far = aimToward(cue, { x: 1.4, z: 0.7 });
    assert.ok(Math.abs(near - far) < 1e-12);
});

test('a press on the cue ball itself leaves the aim alone', () => {
    const cue = { x: 0, z: 0 }, R = 0.028575;
    assert.equal(aimToward(cue, { x: 0.01, z: 0.02 }, R), null);
    assert.equal(aimToward(cue, { x: 0, z: 0 }), null);
    assert.notEqual(aimToward(cue, { x: 0.03, z: 0 }, R), null);
});

test('with nothing in the way the table fills the screen, long side across on a landscape screen', () => {
    const f = fitTable({ width: 1600, height: 900 }, POOL);
    assert.equal(f.portrait, false);
    assert.equal(f.clear, true);
    assert.equal(f.scale, Math.min(1584 / POOL.length, 884 / POOL.width));
    assert.equal(f.cx, 800);
    assert.equal(f.cy, 450);
    const box = tableBox(f, POOL);
    assert.ok(box.left >= 8 - 1e-9 && box.right <= 1592 + 1e-9 && box.top >= 8 - 1e-9 && box.bottom <= 892 + 1e-9);
});

test('on an upright screen the table turns, the long side up and down', () => {
    const f = fitTable({ width: 390, height: 844 }, POOL);
    assert.equal(f.portrait, true);
    assert.equal(f.scale, Math.min(374 / POOL.width, 828 / POOL.length));
    const box = tableBox(f, POOL);
    assert.ok(box.bottom - box.top > box.right - box.left);
});

test('the camera frustum puts the table centre and edges where the fit says', () => {
    const f = fitTable({ width: 1600, height: 900 }, SNOOKER, [{ left: 0, top: 0, right: 142, bottom: 900 }]);
    const { left, right, top, bottom } = f.frustum;
    // Camera space: x across, y up, the table centre at 0.
    const px = x => (x - left) / (right - left) * 1600;
    const py = y => (top - y) / (top - bottom) * 900;
    assert.ok(Math.abs(px(0) - f.cx) < 1e-9 && Math.abs(py(0) - f.cy) < 1e-9);
    const box = tableBox(f, SNOOKER);
    assert.ok(Math.abs(px(SNOOKER.length / 2) - box.right) < 1e-9);
    assert.ok(Math.abs(py(SNOOKER.width / 2) - box.top) < 1e-9);
    // Pixels per metre the same both ways: no stretching.
    assert.ok(Math.abs(1600 / (right - left) - 900 / (top - bottom)) < 1e-9);
});

test('on a desktop the table keeps clear of the sidebar, the help button, the spin pad and the log', () => {
    const hud = [
        { left: 0, top: 0, right: 142, bottom: 900 },      // the sidebar's column
        { left: 1469, top: 10, right: 1590, bottom: 40 },  // help
        { left: 1446, top: 678, right: 1586, bottom: 816 },// spin pad
        { left: 15, top: 821, right: 615, bottom: 890 },   // log
    ];
    const f = fitTable({ width: 1600, height: 900 }, POOL, hud);
    assert.equal(f.clear, true);
    const box = tableBox(f, POOL);
    for (const o of hud) assert.ok(!overlap(box, o), JSON.stringify(o));
    // Right of the sidebar, left of the spin pad, above the log.
    assert.ok(Math.abs(f.scale - (1446 - 8 - 150) / POOL.length) < 1e-9);
    // Bigger than any fit that gives up a side: the full-screen one only.
    assert.ok(f.scale < fitTable({ width: 1600, height: 900 }, POOL).scale);
});

test('a match banner across the top is kept clear too, and the biggest fit is found', () => {
    const hud = [{ left: 0, top: 0, right: 142, bottom: 900 }, { left: 573, top: 8, right: 1027, bottom: 78 }];
    const f = fitTable({ width: 1600, height: 900 }, POOL, hud);
    const box = tableBox(f, POOL);
    for (const o of hud) assert.ok(!overlap(box, o));
    // Width-bound from the sidebar to the edge: the banner costs nothing.
    assert.ok(Math.abs(f.scale - (1592 - 150) / POOL.length) < 1e-9);
});

test('when keeping clear would shrink the table under half its full-screen size, it fills the screen', () => {
    const hud = [{ left: 0, top: 0, right: 300, bottom: 844 }];   // a sidebar most of the way across
    const f = fitTable({ width: 390, height: 844 }, POOL, hud);
    assert.equal(f.clear, false);
    assert.equal(f.scale, fitTable({ width: 390, height: 844 }, POOL).scale);
    // A narrower one is kept clear of.
    const g = fitTable({ width: 390, height: 844 }, POOL, [{ left: 0, top: 0, right: 118, bottom: 844 }]);
    assert.equal(g.clear, true);
    assert.ok(tableBox(g, POOL).left >= 126 - 1e-9);
});
