import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABLES } from '../js/physics/tuning.js';
import { SnookerRules } from '../js/match/SnookerRules.js';
import { BAULK_X, D_RADIUS, COLOURS, SPOTS, inD } from '../js/match/SnookerSpec.js';
import {
    firstOnPath, nomineeFor, firstImpact, ballsOn, offTableIds, clampToD, SET_OFF_STEPS,
} from '../js/match/SnookerStroke.js';

const { length: L, width: W, ballRadius: R } = TABLES.snooker12;
const D = 2 * R;
const ALL = [1, 2, 3, ...COLOURS];
const tableOf = on => ALL.map(id => ({ id, onTable: on.includes(id) }));

test('the aim nominates the ball the path meets first, not the one nearest in angle', () => {
    // The reviewer's case: a thin cut on the brown, the blue further on and
    // nearer the aim's angle.
    const cue = { x: -0.8, z: 0.2 };
    const balls = [{ id: 18, x: 0, z: 0.2 }, { id: 19, x: 0.8, z: 0.28 }];
    const a = Math.asin(0.8 * D / 0.8);
    const hit = firstOnPath(cue, { x: Math.cos(a), z: Math.sin(a) }, balls, R);
    assert.equal(hit.id, 18);
    assert.ok(hit.t < 0.8);
    // Just wider than a full ball width off: it misses the brown.
    const b = Math.asin(1.01 * D / 0.8);
    assert.equal(firstOnPath(cue, { x: Math.cos(b), z: Math.sin(b) }, balls.slice(0, 1), R), null);
    // Balls behind the cue ball never count.
    assert.equal(firstOnPath(cue, { x: -1, z: 0 }, balls, R), null);
});

test('what aiming at a ball nominates', () => {
    const colour = { phase: 'colour', ids: COLOURS, freeBall: false };
    assert.equal(nomineeFor(19, colour), 19);
    assert.equal(nomineeFor(3, colour), 3);        // a red after a red: passed on, the rules call it (7)
    assert.equal(nomineeFor(null, colour), null);
    const red = { phase: 'red', ids: [1, 2, 3], freeBall: false };
    assert.equal(nomineeFor(19, red), null);       // no colour named on a red
    const free = { phase: 'red', ids: [1, 2, 3], freeBall: true };
    assert.equal(nomineeFor(19, free), 19);        // the free ball
    assert.equal(nomineeFor(2, free), null);       // a red is on anyway
    const seq = { phase: 'colours', ids: [17], freeBall: true };
    assert.equal(nomineeFor(17, seq), null);
    assert.equal(nomineeFor(20, seq), 20);
});

test('a red nominated after a red is the 7-point foul', () => {
    const rules = new SnookerRules();
    rules.startFrame('player');
    rules.load({ inHand: false, phase: 'colour', redsLeft: 3 });
    const positions = { 0: { x: -0.5, z: 0 }, 1: { x: 0.3, z: 0.3 }, 2: { x: 0.5, z: -0.3 }, 3: { x: 0.2, z: 0 } };
    for (const id of COLOURS) positions[id] = { ...SPOTS[id] };
    const snap = rules.beforeShot('player', tableOf([1, 2, 3, ...COLOURS]), positions);
    const v = rules.judge({ shooter: 'player', snapshot: snap, table: tableOf([1, 2, 3, ...COLOURS]), positions,
                            potted: [], scratch: false, firstContact: 3, firstContacts: [3], nominated: 3 });
    assert.equal(v.penalty, 7);
    assert.match(v.foul, /red straight after a red/);
});

test('first impact: every ball of it, a touching ball played away from left out', () => {
    const still = () => false, moved = () => true;
    // Two reds met in the same substep.
    assert.deepEqual(firstImpact([{ id: 5, step: 40 }, { id: 6, step: 40 }, { id: 7, step: 90 }], [], still).firstContacts, [5, 6]);
    // Resting against red 3, played away into red 4.
    let r = firstImpact([{ id: 3, step: 0 }, { id: 4, step: 200 }], [3], still);
    assert.deepEqual(r.firstContacts, [4]);
    assert.deepEqual(r.pushed, []);
    // Played into it: a push.
    r = firstImpact([{ id: 3, step: 1 }], [3], moved);
    assert.deepEqual(r.firstContacts, [3]);
    assert.deepEqual(r.pushed, [3]);
    // Played away, then back off a cushion onto it: a real hit, kept.
    r = firstImpact([{ id: 3, step: 0 }, { id: 3, step: 400 }], [3], still);
    assert.deepEqual(r.firstContacts, [3]);
    assert.deepEqual(r.rehit, [3]);
    assert.deepEqual(firstImpact([], [3], still).firstContacts, []);
    assert.equal(SET_OFF_STEPS, 3);
});

test('the rules keep a touching ball the cue ball came back to hit', () => {
    const rules = new SnookerRules();
    rules.startFrame('player');
    rules.load({ inHand: false, redsLeft: 2 });
    const before = { 0: { x: 0, z: 0 }, 1: { x: D + 0.00005, z: 0 }, 2: { x: 1, z: 0.5 } };
    for (const id of COLOURS) before[id] = { ...SPOTS[id] };
    const after = { ...before, 0: { x: -0.4, z: 0.3 } };
    const table = tableOf([1, 2, ...COLOURS]);
    const judge = extra => {
        rules.load({ striker: 'player', phase: 'red', inHand: false, redsLeft: 2, missSeq: null });
        const snap = rules.beforeShot('player', table, before);
        return rules.judge({ shooter: 'player', snapshot: snap, table, positions: after, potted: [], scratch: false,
                             firstContact: 1, firstContacts: [1], touching: [1], touchingMoved: [], ...extra });
    };
    // Without touchingHit the hit is taken for the cue ball setting off: no
    // contact, but a touching ball on excuses it (rule 8(c)).
    assert.equal(judge({}).foul, null);
    // With it, a fair hit on a red.
    const v = judge({ touchingHit: [1] });
    assert.equal(v.foul, null);
    // Coming back onto a touching colour while on a red is a foul now seen.
    rules.load({ striker: 'player', phase: 'red', inHand: false, redsLeft: 2, missSeq: null });
    const pos2 = { ...before, 1: { x: 1, z: -0.5 }, 19: { x: D + 0.00005, z: 0 } };
    const snap2 = rules.beforeShot('player', table, pos2);
    const v2 = rules.judge({ shooter: 'player', snapshot: snap2, table, positions: { ...pos2, 0: { x: -0.4, z: 0.3 } },
                             potted: [], scratch: false, firstContact: 19, firstContacts: [19], touching: [19],
                             touchingMoved: [], touchingHit: [19] });
    assert.match(v2.foul, /wrong ball first \(the blue/);
});

test('balls on for the good-attempt test', () => {
    const snap = (phase, extra = {}) => ({ phase, onTable: [1, 2, ...COLOURS], cleared: 2, freeBall: false, ...extra });
    assert.deepEqual(ballsOn(snap('red'), null), [1, 2]);
    assert.deepEqual(ballsOn(snap('colour'), 19), [19]);
    assert.deepEqual(ballsOn(snap('colour'), 2), COLOURS);     // a red nominated: still the colours
    assert.deepEqual(ballsOn(snap('colour'), null), COLOURS);
    assert.deepEqual(ballsOn(snap('colours'), null), [COLOURS[2]]);
    assert.deepEqual(ballsOn(snap('red', { freeBall: true }), 20), [20]);
});

test('balls forced off the table', () => {
    const p = { 1: { x: 0, z: 0 }, 2: { x: L / 2 + 3 * R, z: 0 }, 3: { x: 0, z: -(W / 2 + 2.5 * R) }, 4: { x: L / 2 - R, z: W / 2 - R } };
    assert.deepEqual(offTableIds(p, L, W, R), [2, 3]);
});

test('the cue ball in hand is kept in the D', () => {
    const d = { x: BAULK_X, z: 0, r: D_RADIUS };
    for (const [x, z] of [[-0.5, 0], [-1.6, 0.6], [-1.3, -0.1], [-1.0, 0.3], [BAULK_X - 0.4, -0.5]]){
        const c = clampToD(x, z, d);
        assert.ok(inD(c.x, c.z, 1e-9), `${x}, ${z} -> ${c.x}, ${c.z}`);
    }
    // Inside it stays put; outside it lands on the edge.
    assert.deepEqual(clampToD(-1.3, -0.1, d), { x: -1.3, z: -0.1 });
    const e = clampToD(-1.6, 0.6, d);
    assert.ok(Math.abs(Math.hypot(e.x - BAULK_X, e.z) - D_RADIUS) < 1e-12);
    assert.deepEqual(clampToD(-0.5, 0.1, d), { x: BAULK_X, z: 0.1 });
});
