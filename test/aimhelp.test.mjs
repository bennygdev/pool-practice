import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRules, paceNote, setsUp, potFloor, tradeOff } from '../js/game/AimHelp.js';
import { EightBallRules, NineBallRules } from '../js/match/Rules.js';

test('the pool A key plans by the rules in a match and in practice 9-ball, freely in practice 8-ball', () => {
    const eight = new EightBallRules(), nine = new NineBallRules();
    assert.equal(planRules({ rules: eight, matchPlay: true }), eight);
    assert.equal(planRules({ rules: nine, matchPlay: true }), nine);
    assert.equal(planRules({ rules: nine, matchPlay: false }), nine);
    // A practice rack of 8-ball has no groups: every ball is fair game.
    assert.equal(planRules({ rules: eight, matchPlay: false }), null);
    assert.equal(planRules({ rules: null, matchPlay: false }), null);
});

test('the log names the next ball and its pocket, then up to two more of the planned order', () => {
    const shot = (id, name) => ({ ball: { id }, pocket: { name } });
    const best = { plan: [{ shot: shot(5, 'corner pocket'), rest: { x: 0, z: 0 } }, { shot: shot(3, 'side pocket') }],
                   order: [2, 5, 3, 8, 1] };
    assert.equal(setsUp(best), '. Sets up the 5 into the corner pocket, then the 3, then the 8');
    assert.equal(setsUp({ plan: [{ shot: shot(8, 'side pocket') }], order: [7, 8] }),
                 '. Sets up the 8 into the side pocket');
    // The game ball: nothing after it.
    assert.equal(setsUp({ plan: [], order: [8] }), '');
});

test('a pace that only works on the number is flagged', () => {
    // PositionSearch scores a run that misses, scratches or leaves nothing -0.3.
    assert.equal(paceNote({ soft: 1.2, hard: 0.9 }), '');
    assert.equal(paceNote({ soft: -0.3, hard: -0.3 }), '. The pace must be right: hit the tick');
    assert.equal(paceNote({ soft: 1, hard: -0.3 }), '. No harder than the tick');
    assert.equal(paceNote({ soft: -0.3, hard: 1 }), '. No softer than the tick');
    // An unsearched stroke has no runs either side.
    assert.equal(paceNote({}), '');
});

test('an easy pot may give up some of its chance for position, any other pot only a few points', () => {
    const close = (a, b) => Math.abs(a - b) < 1e-12;
    // Easy (85% and up): down to 10 points less, never under 80%.
    assert.ok(close(potFloor(0.97), 0.87));
    assert.ok(close(potFloor(0.88), 0.80));
    assert.ok(close(potFloor(0.85), 0.80));
    // Anything harder: 3 points.
    assert.ok(close(potFloor(0.84), 0.81));
    assert.ok(close(potFloor(0.5), 0.47));
    assert.equal(potFloor(0.02), 0);
});

test('the log says what the stroke gives up of the plain pot to get on the next ball', () => {
    const best = { plan: [{ shot: { ball: { id: 4 } } }] };
    assert.equal(tradeOff(0.88, 0.95, best), '. Pots 88% (plain pot 95%) to get on the 4');
    assert.equal(tradeOff(0.88, 0.95, { plan: [] }), '. Pots 88% (plain pot 95%)');
    // Under a point, or no lower, says nothing.
    assert.equal(tradeOff(0.945, 0.95, best), '');
    assert.equal(tradeOff(0.96, 0.95, best), '');
});
