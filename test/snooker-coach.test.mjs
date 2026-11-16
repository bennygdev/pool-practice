import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useTable } from '../js/physics/tuning.js';
import { REDS, COLOURS, YELLOW, GREEN, BROWN, BLUE, PINK, BLACK, SPOTS, BAULK_X, snookerRack }
    from '../js/match/SnookerSpec.js';
import { comesBack, snookerNext, respotPoint, potWorth, freeBallOn, isBreakOff, POINTS_PER_BALL }
    from '../js/assist/SnookerCoach.js';
import { snookerPotsLegal } from '../js/assist/EscapeSearch.js';
import { ThinkAhead } from '../js/assist/ThinkAhead.js';

useTable('snooker12');

/** A stand-in game: the balls `ids` on the table (colours on their spots,
    reds in a row up the table), the cue ball 0 at `cue`. */
function table(ids, cue = { x: -1.2, z: 0.1 }){
    const balls = [{ id: 0, onTable: true, fallen: false, mesh: { position: { ...cue } } }];
    for (const id of ids){
        const p = SPOTS[id] || { x: 0.4 + 0.06 * id, z: 0.5 };
        balls.push({ id, onTable: true, fallen: false, mesh: { position: { x: p.x, z: p.z } } });
    }
    return { balls, onSnooker: true };
}
const ball = (game, id) => game.balls.find(b => b.id === id);
const ids = list => list.map(b => b.id);

test('a colour comes back while reds remain, after a red, or out of order', () => {
    const withReds = table([1, 2, ...COLOURS]);
    assert.equal(comesBack(withReds, ball(withReds, BLACK), false), true);
    assert.equal(comesBack(withReds, ball(withReds, 1), true), false);       // reds never
    const colours = table(COLOURS);
    assert.equal(comesBack(colours, ball(colours, YELLOW), true), true);     // the colour after the last red
    assert.equal(comesBack(colours, ball(colours, YELLOW), false), false);   // the yellow in order stays down
    assert.equal(comesBack(colours, ball(colours, PINK), false), true);      // a free ball in the colours
});

test('what is on next in a planned run', () => {
    const game = table([1, 2, ...COLOURS]);
    assert.deepEqual(ids(snookerNext(game, ball(game, 1), null)), COLOURS);
    assert.deepEqual(ids(snookerNext(game, ball(game, BLACK), ball(game, 1))), [1, 2]);
    // The last red gone: after its colour the yellow is on, also when that
    // colour was the yellow itself.
    const last = table(COLOURS);
    const red = { id: 3 };
    assert.deepEqual(ids(snookerNext(last, ball(last, GREEN), red)), [YELLOW]);
    assert.deepEqual(ids(snookerNext(last, ball(last, YELLOW), red)), [YELLOW]);
    // In the colours' order: the next one up.
    const order = table([BROWN, BLUE, PINK, BLACK]);
    assert.deepEqual(ids(snookerNext(order, ball(order, BROWN), ball(order, BROWN))), [BLUE]);
    assert.deepEqual(ids(snookerNext(order, ball(order, BLACK), ball(order, PINK))), []);
});

test('a colour goes back on its own spot, or the highest free one', () => {
    const game = table(COLOURS);
    assert.deepEqual(respotPoint(game, ball(game, BLUE), { x: -1.2, z: 0.1 }),
                     { id: BLUE, x: SPOTS[BLUE].x, z: SPOTS[BLUE].z });
    // The cue ball on the blue spot and the black off the table: the blue
    // goes on the black's spot (the highest free one).
    const noBlack = table([YELLOW, GREEN, BROWN, BLUE, PINK]);
    const at = respotPoint(noBlack, ball(noBlack, BLUE), { x: SPOTS[BLUE].x, z: SPOTS[BLUE].z });
    assert.deepEqual([at.x, at.z], [SPOTS[BLACK].x, SPOTS[BLACK].z]);
    // Every spot taken: as near its own spot as it goes (rule 7(h)).
    const full = respotPoint(game, ball(game, BLUE), { x: SPOTS[BLUE].x, z: SPOTS[BLUE].z });
    assert.ok(Math.abs(full.z) < 1e-9 && full.x > SPOTS[BLUE].x);
});

test('a free ball is worth the ball on', () => {
    assert.equal(potWorth(BLACK), 7 / POINTS_PER_BALL);
    assert.equal(potWorth(BLACK, REDS), 1 / POINTS_PER_BALL);       // free ball on reds: a red's 1
    assert.equal(potWorth(PINK, [YELLOW]), 2 / POINTS_PER_BALL);    // on the yellow: the yellow's 2
    assert.equal(potWorth(5, REDS), 1 / POINTS_PER_BALL);           // a real red is a red
    // ThinkAhead values the ball potted now (root) at the ball on.
    const plan = { snooker: true, freeOn: REDS };
    const worth = (id, root) => ThinkAhead.prototype.worth.call(plan, 0.8, { id }, null, root);
    assert.equal(worth(BLACK, true), worth(1, true));
    assert.equal(worth(YELLOW, true), 0.8 / POINTS_PER_BALL);
    assert.equal(worth(BLACK, false), 0.8 * 7 / POINTS_PER_BALL);   // later in the plan: its own points
    assert.deepEqual(freeBallOn({ snookerState: { freeBall: true, onIds: [1, 2] } }), [1, 2]);
    assert.equal(freeBallOn({ snookerState: { freeBall: false, onIds: [1, 2] } }), null);
});

test('the break-off: a full rack with the cue ball in hand, or placed in the D', () => {
    const { spots, ids: rackIds } = snookerRack();
    const rack = (cue, moved = {}) => {
        const balls = [{ id: 0, onTable: true, fallen: false, mesh: { position: { ...cue } } }];
        rackIds.forEach((id, i) => balls.push({ id, onTable: true, fallen: false,
                                                mesh: { position: { ...(moved[id] || spots[i]) } } }));
        return { balls, cueball: balls[0], onSnooker: true };
    };
    const inD = { x: BAULK_X - 0.05, z: 0.12 };
    assert.equal(isBreakOff(rack(inD), true), true);
    assert.equal(isBreakOff(rack(inD), false), true);                       // placed, not in hand
    assert.equal(isBreakOff(rack({ x: BAULK_X + 0.3, z: 0.1 }), false), false); // outside the D
    assert.equal(isBreakOff(rack(inD, { [PINK]: { x: SPOTS[PINK].x - 0.1, z: 0 } }), false), false);
    assert.equal(isBreakOff(rack(inD, { 1: { x: 0, z: 0.5 } }), true), false);  // a red out of the pack
    assert.equal(isBreakOff({ ...rack(inD), onSnooker: false }, true), false);
});

test('which balls may drop in a snooker stroke', () => {
    assert.equal(snookerPotsLegal(1, [1, 4]), true);              // reds after a red
    assert.equal(snookerPotsLegal(1, [1, BLACK]), false);         // a colour with it: foul
    assert.equal(snookerPotsLegal(PINK, [PINK]), true);
    assert.equal(snookerPotsLegal(PINK, [PINK, BLACK]), false);
    // Free ball (the pink nominated, reds on): it and reds may drop (12(d), (e)).
    assert.equal(snookerPotsLegal(PINK, [PINK, 3], REDS), true);
    assert.equal(snookerPotsLegal(PINK, [3], REDS), true);
    assert.equal(snookerPotsLegal(PINK, [PINK, BLACK], REDS), false);
});
