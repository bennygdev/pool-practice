import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABLES } from '../js/physics/tuning.js';
import { tableLayout } from '../js/physics/Pockets.js';
import { TEMPLATES, SNOOKER_TEMPLATES, templatesFor } from '../js/ui/PracticeTemplates.js';
import { bankMargins } from '../js/assist/BankShots.js';
import { snookerPocketName, railSizes } from '../js/assist/AimAssist.js';
import { REDS, COLOURS, SPOTS, inD } from '../js/match/SnookerSpec.js';

// The snooker drills (PracticeTemplates), and the snooker sizes in the aim
// assist and banks next to the pool ones they must leave alone.

const { length: L, width: W, ballRadius: R } = TABLES.snooker12;
const holes = tableLayout('snooker12', L, W).pockets.map(p => p.hole);
const mm = v => Math.round(v * 10000) / 10;

for (const t of SNOOKER_TEMPLATES) {
    test(`drill "${t.name}": a sound layout on the snooker table`, () => {
        assert.equal(t.table, 'snooker12');
        assert.ok(t.desc && t.goal.startsWith('Goal: '));
        const all = [{ id: 0, ...t.cue }, ...t.balls];
        // Each ball once, only snooker ids.
        assert.equal(new Set(all.map(b => b.id)).size, all.length);
        for (const b of t.balls) assert.ok(REDS.includes(b.id) || COLOURS.includes(b.id), `id ${b.id}`);
        for (const b of all) {
            // On the bed, inside the cushions.
            assert.ok(Math.abs(b.x) <= L / 2 - R && Math.abs(b.z) <= W / 2 - R, `${b.id} off the bed`);
            // Clear of the pocket mouths: two balls' widths from each pocket's aim point.
            for (const h of holes) assert.ok(Math.hypot(b.x - h.x, b.z - h.z) > 4 * R, `${b.id} in a pocket mouth`);
        }
        // No two balls overlap (the rack's reds just touch).
        for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
            const d = Math.hypot(all[i].x - all[j].x, all[i].z - all[j].z);
            assert.ok(d >= 2 * R - 1e-9, `${all[i].id} and ${all[j].id} overlap`);
        }
        // A colour in a drill sits on its own spot.
        for (const b of t.balls.filter(b => COLOURS.includes(b.id))) {
            assert.ok(Math.hypot(b.x - SPOTS[b.id].x, b.z - SPOTS[b.id].z) < 1e-9, `colour ${b.id} off its spot`);
        }
    });
}

test('the drills that start from the D put the cue ball in it', () => {
    for (const id of ['snooker-long-reds', 'snooker-long-blue', 'snooker-break-off']) {
        const t = SNOOKER_TEMPLATES.find(d => d.id === id);
        assert.ok(inD(t.cue.x, t.cue.z), id);
    }
});

test('the break-off starts with the cue ball in hand, as a frame does', () => {
    assert.equal(SNOOKER_TEMPLATES.find(d => d.id === 'snooker-break-off').inHand, true);
});

test('the line-up and the break-off have all 15 reds and the six colours', () => {
    for (const id of ['snooker-line-up', 'snooker-break-off']) {
        const ids = SNOOKER_TEMPLATES.find(d => d.id === id).balls.map(b => b.id).sort((a, b) => a - b);
        assert.deepEqual(ids, [...REDS, ...COLOURS]);
    }
});

test('each table offers its own list, pool unchanged', () => {
    assert.equal(templatesFor('snooker'), TEMPLATES);
    assert.equal(templatesFor('billiards'), TEMPLATES);
    assert.equal(templatesFor('snooker12'), SNOOKER_TEMPLATES);
    assert.deepEqual(TEMPLATES.map(t => t.id), ['center-line', 'angle-line', 'cut-fan', 'long-pot',
                                                'around-table', 'rail-cuts', 'bank-shots', 'safety']);
    assert.ok(TEMPLATES.every(t => !t.table));
});

test('snooker pockets are named as players say them', () => {
    const name = (sx, sz) => snookerPocketName({ sx, sz, corner: sx !== 0 });
    assert.equal(name(-1, -1), 'bottom left pocket');
    assert.equal(name(-1, 1), 'bottom right pocket');
    assert.equal(name(1, -1), 'top left pocket');
    assert.equal(name(1, 1), 'top right pocket');
    assert.equal(name(0, -1), 'left middle pocket');
    assert.equal(name(0, 1), 'right middle pocket');
});

test('bank margins: pool exactly 0.1 and 0.12 m, snooker from its pockets', () => {
    assert.deepEqual(bankMargins('snooker'), { end: 0.1, middle: 0.12 });
    assert.deepEqual(bankMargins('billiards'), { end: 0.1, middle: 0.12 });
    const s = bankMargins('snooker12');
    assert.equal(mm(s.end), 96.8);
    assert.equal(mm(s.middle), 132.2);
});

test('rail-pot sizes: pool unchanged, snooker scaled', () => {
    const pool = { minRun: 0.12, middle: 0.12, tol: 0.045, tolShort: 0.03 };
    assert.deepEqual(railSizes('snooker'), pool);
    assert.deepEqual(railSizes('billiards'), pool);
    const s = railSizes('snooker12');
    assert.equal(mm(s.minRun), 110.2);
    assert.equal(mm(s.middle), 132.2);
    assert.equal(mm(s.tol), 41.3);
    assert.equal(mm(s.tolShort), 27.6);
});
