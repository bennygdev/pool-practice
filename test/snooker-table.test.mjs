import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABLES, BODY_OUT } from '../js/physics/tuning.js';
import { tableLayout } from '../js/physics/Pockets.js';
import { pocketBag } from '../js/scene/TableModel.js';

// The 12 ft snooker table's pockets (Pockets.js POCKET_SPECS.snooker12) and
// its nets (TableModel.js), pinned to the sizes they were measured at.

const { length: L, width: W } = TABLES.snooker12;
const layout = tableLayout('snooker12', L, W);
const mm = v => Math.round(v * 10000) / 10;
const gap = (a, b) => mm(Math.hypot(a.x - b.x, a.z - b.z));
const corner = layout.pockets.find(p => p.kind === 'corner');
const middle = layout.pockets.find(p => p.kind === 'side');

test('corner pockets: 85 mm across the jaw points, 83.3 mm at the fall', () => {
    const [a, b] = corner.jaws;
    assert.equal(gap(a.J, b.J), 85.0);
    assert.equal(gap(a.fall, b.fall), 83.3);
});

test('middle pockets: 103.6 mm across the jaw points, 88.0 mm at the fall', () => {
    const [a, b] = middle.jaws;
    assert.equal(gap(a.J, b.J), 103.6);
    assert.equal(gap(a.fall, b.fall), 88.0);
});

test('snooker nets are the deep net (about ten balls), Heyball keeps its own', () => {
    const deep = pocketBag('snooker12'), heyball = pocketBag('snooker');
    assert.notEqual(deep, heyball);
    const floor = bag => bag[bag.length - 1][1];
    assert.ok(floor(deep) < floor(heyball) - 0.05, `${floor(deep)} vs ${floor(heyball)}`);
});

test('every hole and its net stay inside the table body', () => {
    // The net hangs round the hole's centre, out to its widest share of the
    // hole's radius; the body reaches BODY_OUT past the cushion noses.
    const widest = Math.max(...pocketBag('snooker12').map(([s]) => s));
    for (const p of layout.pockets){
        for (const share of [1, widest]){
            const r = p.holeRadius * share;
            const outX = Math.abs(p.holeCentre.x) + r - L / 2;
            const outZ = Math.abs(p.holeCentre.z) + r - W / 2;
            assert.ok(outX <= BODY_OUT && outZ <= BODY_OUT,
                `${p.kind} at share ${share}: ${mm(outX)} / ${mm(outZ)} mm past the noses, body ${mm(BODY_OUT)}`);
        }
    }
});
