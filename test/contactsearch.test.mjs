import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ContactSearch } from '../js/assist/ContactSearch.js';

/** A search with no table behind it, on `legal` (ball ids). */
function search(legal){
    const s = Object.create(ContactSearch.prototype);
    s.legal = new Set(legal);
    s.onEight = legal.length === 1 && legal[0] === 8;
    return s;
}
const sim = (o) => ({ potted: [], scratch: false, firstContact: null, ...o });

test('on the 8: down cleanly wins, down with the cue ball loses, a scratch alone is a foul', () => {
    const s = search([8]);
    const win = s.judge(sim({ potted: [8], firstContact: 8 }));
    const lose = s.judge(sim({ potted: [8], scratch: true, firstContact: 8 }));
    const foul = s.judge(sim({ scratch: true, firstContact: 8 }));
    assert.ok(win > foul && foul > lose);
});

test('on a group: the 8 down at all loses, the wrong ball first or no contact fouls', () => {
    const s = search([1, 2, 3]);
    const lose = s.judge(sim({ potted: [8, 2], firstContact: 2 }));
    const wrong = s.judge(sim({ firstContact: 9 }));
    const none = s.judge(sim({}));
    assert.ok(wrong > lose && none > lose);
    assert.equal(wrong, none);
});

test('the answer is the finalist whose off-pace and off-line runs hold up best', () => {
    const s = search([8]);
    const dir = { x: 1, z: 0 };
    // All three win on the line; the first loses when played a tenth hard,
    // the third was never checked off its line.
    s.results = [
        { ball: { id: 8 }, dir, impulse: 0.3, y: -0.6, elev: 0, score: 10, offRuns: [10, -10, 10, 10] },
        { ball: { id: 8 }, dir, impulse: 0.6, y: -0.3, elev: 0, score: 10, offRuns: [10, 10, 10, 10] },
        { ball: { id: 8 }, dir, impulse: 0.9, y: 0, elev: 0, score: 10 },
    ];
    s.finish();
    assert.equal(s.best.y, -0.3);
    assert.equal(s.best.score, 10);
});
