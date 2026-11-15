import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABLES } from '../js/physics/tuning.js';
import {
    BAULK_X, D_RADIUS, REDS, COLOURS, YELLOW, GREEN, BROWN, BLUE, PINK, BLACK,
    SPOTS, inD, snookerRack, ballName, valueOf, isRed, isColour,
} from '../js/match/SnookerSpec.js';

const { length: L, width: W, ballRadius: R } = TABLES.snooker12;
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test('snooker table sizes follow the WPBSA rules', () => {
    near(L, 3.569);
    near(W, 1.778);
    near(2 * R, 0.0525);
});

test('markings sit where the rulebook puts them', () => {
    near(BAULK_X - -L / 2, 0.737);
    near(D_RADIUS, 0.292);
    near(SPOTS[BROWN].x, BAULK_X); near(SPOTS[BROWN].z, 0);
    near(SPOTS[YELLOW].z, D_RADIUS);
    near(SPOTS[GREEN].z, -D_RADIUS);
    near(SPOTS[BLUE].x, 0);
    near(SPOTS[PINK].x, (0 + L / 2) / 2);
    near(L / 2 - SPOTS[BLACK].x, 0.324);
});

test('ball set: 15 reds and six colours with their values', () => {
    assert.equal(REDS.length, 15);
    assert.deepEqual(COLOURS.map(valueOf), [2, 3, 4, 5, 6, 7]);
    assert.deepEqual(COLOURS.map(ballName), ['yellow', 'green', 'brown', 'blue', 'pink', 'black']);
    assert.ok(REDS.every(id => isRed(id) && !isColour(id) && valueOf(id) === 1));
    assert.equal(ballName(0), 'cue ball');
    assert.equal(new Set([...REDS, ...COLOURS]).size, 21);
});

test('the D: on or inside its lines, baulk side only', () => {
    assert.ok(inD(BAULK_X, 0));
    assert.ok(inD(BAULK_X, D_RADIUS));                 // the yellow spot
    assert.ok(inD(BAULK_X - D_RADIUS, 0));             // back of the D
    assert.ok(!inD(BAULK_X + 0.001, 0));               // past the baulk line
    assert.ok(!inD(BAULK_X - 0.25, 0.25));             // outside the curve
    assert.ok(!inD(BAULK_X, D_RADIUS + 0.001));
});

test('the rack: reds packed behind the pink, colours on their spots', () => {
    const { spots, ids } = snookerRack();
    assert.equal(spots.length, 21);
    assert.deepEqual(ids, [...REDS, ...COLOURS]);
    // Apex red on the centre line, just clear of the pink.
    const apex = spots[0];
    near(apex.z, 0);
    const gap = apex.x - SPOTS[PINK].x - 2 * R;
    assert.ok(gap > 0 && gap < 0.0001, `apex gap ${gap}`);
    // No two balls overlap, all are on the cloth, reds stay short of the black.
    for (let i = 0; i < spots.length; i++){
        const p = spots[i];
        assert.ok(Math.abs(p.x) < L / 2 - R && Math.abs(p.z) < W / 2 - R);
        for (let j = i + 1; j < spots.length; j++){
            const q = spots[j];
            assert.ok(Math.hypot(p.x - q.x, p.z - q.z) >= 2 * R, `balls ${ids[i]} and ${ids[j]} overlap`);
        }
    }
    const lastRed = Math.max(...spots.slice(0, 15).map(p => p.x));
    assert.ok(lastRed + 2 * R < SPOTS[BLACK].x);
    // Colours sit exactly on their spots.
    COLOURS.forEach((id, k) => assert.deepEqual(spots[15 + k], SPOTS[id]));
});
