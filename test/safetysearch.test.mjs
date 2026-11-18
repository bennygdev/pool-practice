import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SafetySearch } from '../js/assist/SafetySearch.js';
import { safetyAdvice } from '../js/assist/CoachAdvice.js';
import { EightBallRules, NineBallRules } from '../js/match/Rules.js';
import { cueAt } from '../js/physics/ClothPath.js';
import { MAX_IMPULSE } from '../js/physics/tuning.js';

/** A search with no table behind it: `legal` ball ids under `rules`. */
function search(legal, rules = new EightBallRules()){
    const s = Object.create(SafetySearch.prototype);
    s.rules = rules;
    s.legal = new Set(legal);
    s.onEight = legal.length === 1 && legal[0] === 8;
    s.sims = 10;
    return s;
}
const run = (o) => ({ potted: [], scratch: false, firstContact: null, railAfter: false, ...o });

test('8-ball: the 8 down early loses, a scratch, a miss or the wrong ball first fouls, an own ball keeps the table', () => {
    const s = search([1, 2, 3]);
    assert.equal(s.kind(run({ firstContact: 2, potted: [8] })), 'lose');
    assert.equal(s.kind(run({ firstContact: 2, scratch: true })), 'foul');
    assert.equal(s.kind(run({})), 'foul');
    assert.equal(s.kind(run({ firstContact: 11 })), 'foul');
    assert.equal(s.kind(run({ firstContact: 1, potted: [3] })), 'stay');
    assert.equal(s.kind(run({ firstContact: 1, potted: [12] })), 'pass');
    assert.equal(s.kind(run({ firstContact: 1 })), 'pass');
});

test('8-ball on the 8: down cleanly wins, down with the cue ball loses', () => {
    const s = search([8]);
    assert.equal(s.kind(run({ firstContact: 8, potted: [8] })), 'win');
    assert.equal(s.kind(run({ firstContact: 8, potted: [8], scratch: true })), 'lose');
    assert.equal(s.kind(run({ firstContact: 8 })), 'pass');
});

test('9-ball: no ball to a cushion after the contact fouls, the 9 down legally wins, any pot keeps the table', () => {
    const s = search([3], new NineBallRules());
    assert.equal(s.kind(run({ firstContact: 3 })), 'foul');
    assert.equal(s.kind(run({ firstContact: 3, railAfter: true })), 'pass');
    assert.equal(s.kind(run({ firstContact: 3, potted: [9] })), 'win');
    assert.equal(s.kind(run({ firstContact: 3, potted: [5] })), 'stay');
    assert.equal(s.kind(run({ firstContact: 5, railAfter: true })), 'foul');
});

test('a foul costs more than any leave, the 8 down more again; far and snookered win a tie', () => {
    const s = search([1]);
    const leave = { kind: 'pass', p: 0.9, far: 0, snookered: false };
    assert.ok(s.cost({ kind: 'foul' }) > s.cost(leave));
    assert.ok(s.cost({ kind: 'lose' }) > s.cost({ kind: 'foul' }));
    const near = { kind: 'pass', p: 0, far: 0.2, snookered: false };
    assert.ok(s.cost({ ...near, far: 2 }) < s.cost(near));
    assert.ok(s.cost({ ...near, snookered: true }) < s.cost(near));
    // The plainer stroke wins a tie.
    assert.ok(s.cost(near, { y: 0 }) < s.cost(near, { y: -0.6 }));
});

test('the strokes played out are the quick ranking\'s best, at most two from one ball and line', () => {
    const s = search([1, 2]);
    const b1 = { id: 1 }, b2 = { id: 2 };
    s.cands = [
        { ball: b1, off: 0, quick: 0.1 }, { ball: b1, off: 0, quick: 0.05 }, { ball: b1, off: 0, quick: 0.02 },
        { ball: b1, off: 0.3, quick: 0.3 }, { ball: b2, off: 0, quick: 0.2 }, { ball: b2, off: 0.8 },
    ];
    const chosen = s.chooseSims();
    assert.deepEqual(chosen.map(c => c.quick), [0.02, 0.05, 0.2, 0.3]);
});

test('the answer is the finalist whose off-pace and off-line runs hold up best', () => {
    const s = search([1]);
    const c = (y) => ({ ball: { id: 1 }, off: 0, dir: { x: 1, z: 0 }, power: 0.25, y, elev: 0, C: { x: 0, z: 0 },
                        G: { x: -0.05, z: 0 } });
    const r = { potted: [], railAfter: false, cueRest: { x: 1, z: 0 }, objRest: new Map([[1, { x: 0.5, z: 0.2 }]]) };
    const leave = { kind: 'pass', p: 0, far: 0, snookered: false, shot: null, r, moved: [] };
    s.cueFrom = { x: -1, z: 0 };
    // Both leave nothing on their line; the first fouls a tenth hard.
    s.ranked = [{ c: c(0), ...leave, off: [0, 1, 0, 0] }, { c: c(-0.3), ...leave, off: [0, 0, 0, 0] }]
        .sort((a, b) => s.worth(a) - s.worth(b));
    for (const f of s.ranked) f.exact = { ...leave };
    s.finish();
    assert.equal(s.best.spinY, -0.3);
    assert.deepEqual(s.best.cueRest, { x: 1, z: 0 });
    assert.deepEqual(s.best.objRest, { x: 0.5, z: 0.2 });
});

test('a stun tip brings the cue ball to the contact sliding, with no spin', () => {
    const s = search([1]);
    const strength = 0.4 * MAX_IMPULSE, reach = 0.3;
    const y = s.stunTip(strength, reach);
    assert.ok(y < 0 && y > -1);
    const at = cueAt(strength, { x: 0, y }, reach);
    assert.ok(Math.abs(at.wR / at.v) < 0.01);
    // Soft and far: even full draw has worn off into a roll by the contact.
    assert.equal(s.stunTip(0.25 * MAX_IMPULSE, 1.2), null);
});

test('the safety in words: the contact, the tip and the power, where both balls end', () => {
    const advisor = { game: { onSnooker: false } };
    const best = {
        kind: 'safety', ball: { id: 3 }, dir: { x: 1, z: 0 }, impulse: 0.3 * MAX_IMPULSE, spinX: 0, spinY: -0.3,
        spin: 0.02, thin: 0.8, side: 'left', cueRest: { x: -0.9, z: 0.55 }, objRest: { x: 0.9, z: 0 },
        left: { p: 0, shot: null }, moved: [], cuePath: [{ x: 0, z: 0 }, { x: 0.5, z: 0 }],
        objectPath: [{ x: 0.5, z: 0 }, { x: 0.9, z: 0 }],
    };
    const a = safetyAdvice(advisor, { best });
    assert.match(a.line, /^Safety: thin the 3 on its left side \(just the edge\), stun it \(a touch of draw, so the cue ball meets it sliding\), ~30% power\./);
    assert.match(a.line, /The cue ball ends the head end, tight to the right rail, the 3 the foot end, up the middle/);
    assert.match(a.detail, /yellow ring/);
    assert.match(a.detail, /leaves square to the 3's path/);
    assert.equal(a.spinY, -0.3);
    assert.equal(safetyAdvice(advisor, { best: null }), null);
});
