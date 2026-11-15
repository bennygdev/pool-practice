import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABLES } from '../js/physics/tuning.js';
import {
    SnookerRules, isSnookered, effectiveSnookeringBalls, directPaths, touchingBalls, respotColours,
} from '../js/match/SnookerRules.js';
import {
    REDS, COLOURS, YELLOW, GREEN, BROWN, BLUE, PINK, BLACK, SPOTS, BAULK_X, D_RADIUS, snookerRack,
} from '../js/match/SnookerSpec.js';

const { length: L, ballRadius: R } = TABLES.snooker12;
const ALL = [...REDS, ...COLOURS];
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

/** A { id, onTable } table with the `on` balls up. */
const tableOf = on => ALL.map(id => ({ id, onTable: on.includes(id) }));

/** The colours on their spots, plus `extra` balls (id -> { x, z }). */
function spotsWith(extra = {}, colours = COLOURS){
    const p = {};
    for (const id of colours) p[id] = { ...SPOTS[id] };
    return { ...p, ...extra };
}

/** All 21 object balls as racked (rule 2), plus `extra`. */
function rackWith(extra = {}){
    const { spots, ids } = snookerRack(R);
    const p = {};
    ids.forEach((id, k) => { p[id] = { ...spots[k] }; });
    return { ...p, ...extra };
}

const IN_D = { x: BAULK_X - 0.1, z: 0.05 };

/** One stroke through beforeShot and judge. `on`: object balls up before
    it; `before` / `after`: positions (after defaults to before; potted and
    forced-off balls are taken out of it). The rest goes to judge as is. */
function stroke(rules, who, { on, before, after = before, ...ev }){
    const snap = rules.beforeShot(who, tableOf(on), before);
    const gone = new Set([...(ev.potted || []), ...(ev.offTable || [])]);
    let positions = null;
    if (after){
        positions = {};
        for (const [k, p] of Object.entries(after)){
            const id = Number(k);
            if (gone.has(id) || (id === 0 && (ev.scratch || gone.has(0)))) continue;
            positions[id] = p;
        }
    }
    return rules.judge({
        shooter: who, snapshot: snap, table: tableOf(on.filter(id => !gone.has(id))),
        positions, potted: [], scratch: false, firstContact: null, wasBreak: false, ...ev,
    });
}

/** Fresh rules with `who` at the table, in play (not in hand). */
function rulesAt(who = 'player', state = {}){
    const rules = new SnookerRules();
    rules.startFrame(who);
    rules.load({ inHand: false, ...state });
    return rules;
}

/* ---------- The interface ---------- */

test('snooker rules have the shape the match code expects', () => {
    const rules = new SnookerRules();
    assert.equal(rules.id, 'snooker');
    assert.equal(rules.name, 'Snooker');
    assert.deepEqual(rules.ids, ALL);
    assert.equal(rules.ids.length, 21);
    assert.equal(rules.breakInKitchen, false);
    assert.equal(rules.requiresRailAfterContact, false);
    assert.equal(rules.tableOpen('player', true), false);
    const { spots, ids } = rules.layout(R, 99, true);   // pool-style extra arguments are ignored
    assert.equal(spots.length, 21);
    assert.deepEqual(ids, ALL);
    rules.startFrame('ai');
    assert.equal(rules.striker, 'ai');
    assert.equal(rules.nextBreaker(), 'player');
    assert.equal(rules.inHand, true);
});

/* ---------- Ball on and scoring ---------- */

test('a red then a colour: points, the break, the colour back on its spot', () => {
    const rules = new SnookerRules();
    rules.startFrame('player');
    const full = tableOf(ALL);
    assert.deepEqual(rules.targets('player', full), REDS);
    assert.deepEqual(rules.targets('ai', full), REDS);
    assert.deepEqual(rules.nextTargets('player', full, 1), COLOURS);

    const before = rackWith({ 0: IN_D });
    const after1 = { ...before, 0: { x: 0.3, z: 0.2 } };
    let v = stroke(rules, 'player', { on: ALL, before, after: after1, potted: [1], firstContact: 1, wasBreak: true });
    assert.equal(v.foul, null);
    assert.equal(v.points, 1);
    assert.equal(v.keepTurn, true);
    assert.equal(v.next, 'player');
    assert.deepEqual(v.scores, { player: 1, ai: 0 });
    assert.equal(v.break, 1);
    assert.equal(v.ballOn.label, 'colour');
    assert.equal(v.inHand, false);
    const on2 = ALL.filter(id => id !== 1);
    assert.deepEqual(rules.targets('player', tableOf(on2)), COLOURS);
    // The opponent's next turn would start on a red.
    assert.deepEqual(rules.targets('ai', tableOf(on2)), REDS.filter(id => id !== 1));

    const { 1: _gone, ...before2 } = after1;
    v = stroke(rules, 'player', { on: on2, before: before2, potted: [BLUE], firstContact: BLUE, nominated: BLUE });
    assert.equal(v.foul, null);
    assert.equal(v.points, 5);
    assert.equal(v.break, 6);
    assert.deepEqual(v.respot, [BLUE]);
    assert.deepEqual(v.respotAt, [{ id: BLUE, x: SPOTS[BLUE].x, z: SPOTS[BLUE].z }]);
    assert.equal(v.ballOn.label, 'red');
    assert.equal(rules.highBreak.player, 6);
    assert.equal(rules.hud('player', tableOf(on2)).break, 6);
});

test('two reds in one stroke both count; two reds hit at once is fair', () => {
    const rules = rulesAt();
    let v = stroke(rules, 'player', { on: ALL, before: rackWith({ 0: IN_D }), potted: [1, 2], firstContact: 1 });
    assert.equal(v.foul, null);
    assert.equal(v.points, 2);
    assert.equal(v.break, 2);

    const r2 = rulesAt();
    v = stroke(r2, 'player', { on: ALL, before: rackWith({ 0: IN_D }), firstContacts: [3, 4], potted: [4] });
    assert.equal(v.foul, null);
    assert.equal(v.points, 1);
});

test('a stroke that pots nothing ends the turn and the break', () => {
    const rules = rulesAt('player', { breakPts: 12, scores: { player: 12 } });
    const v = stroke(rules, 'player', { on: ALL, before: rackWith({ 0: IN_D }), firstContact: 5 });
    assert.equal(v.foul, null);
    assert.equal(v.keepTurn, false);
    assert.equal(v.next, 'ai');
    assert.equal(rules.striker, 'ai');
    assert.equal(rules.breakPts, 0);
    assert.equal(rules.highBreak.player, 0);   // set only as points are scored
});

test('after the last red and its colour, the colours go in order and stay down', () => {
    const rules = rulesAt();
    const on = [15, ...COLOURS];
    const before = spotsWith({ 0: { x: 0.5, z: 0.3 }, 15: { x: 1.0, z: 0.5 } });
    let v = stroke(rules, 'player', { on, before, potted: [15], firstContact: 15 });
    assert.equal(v.ballOn.label, 'colour');
    assert.deepEqual(rules.targets('player', tableOf(COLOURS)), COLOURS);
    assert.equal(rules.pointsLeft(tableOf(COLOURS)), 34);         // the black after the last red, then 27

    // The colour after the last red is spotted again.
    v = stroke(rules, 'player', { on: COLOURS, before: spotsWith({ 0: { x: 0.5, z: 0.3 } }),
                                   potted: [BLACK], firstContact: BLACK, nominated: BLACK });
    assert.equal(v.points, 7);
    assert.deepEqual(v.respot, [BLACK]);
    assert.deepEqual(v.ballOn, { ids: [YELLOW], label: 'yellow' });
    assert.equal(rules.pointsLeft(tableOf(COLOURS)), 27);

    // Yellow on: potted, it stays off and the green is next.
    v = stroke(rules, 'player', { on: COLOURS, before: spotsWith({ 0: { x: -0.8, z: 0.3 } }),
                                   potted: [YELLOW], firstContact: YELLOW });
    assert.equal(v.points, 2);
    assert.deepEqual(v.respot, []);
    assert.deepEqual(v.ballOn, { ids: [GREEN], label: 'green' });
    const left = COLOURS.filter(id => id !== YELLOW);
    assert.deepEqual(rules.targets('player', tableOf(left)), [GREEN]);
    assert.deepEqual(rules.nextTargets('player', tableOf(left), GREEN), [BROWN]);
    assert.equal(rules.pointsLeft(tableOf(left)), 25);
});

test('missing the colour after the last red puts the next player on the yellow', () => {
    const rules = rulesAt('player', { phase: 'colour', redsLeft: 0 });
    const v = stroke(rules, 'player', { on: COLOURS, before: spotsWith({ 0: { x: 0.5, z: 0.3 } }),
                                         firstContact: BLUE, nominated: BLUE });
    assert.equal(v.foul, null);
    assert.equal(v.next, 'ai');
    assert.deepEqual(v.ballOn, { ids: [YELLOW], label: 'yellow' });
});

/* ---------- Penalty values (rule 11) ---------- */

test('foul values: in-off 4, pink first on a red 6, black potted on a red 7, red after a red 7', () => {
    const before = rackWith({ 0: IN_D });

    let rules = rulesAt();
    let v = stroke(rules, 'player', { on: ALL, before, firstContact: 3, scratch: true });
    assert.equal(v.penalty, 4);
    assert.match(v.foul, /in-off/);
    assert.deepEqual(v.scores, { player: 0, ai: 4 });
    assert.equal(v.inHand, true);
    assert.equal(v.miss, false);
    assert.deepEqual(v.options, ['play', 'playAgain']);
    assert.equal(v.chooser, 'ai');
    assert.equal(v.next, 'ai');

    rules = rulesAt();
    v = stroke(rules, 'player', { on: ALL, before, firstContact: PINK });
    assert.equal(v.penalty, 6);
    assert.match(v.foul, /wrong ball first/);

    rules = rulesAt();
    v = stroke(rules, 'player', { on: ALL, before, firstContact: 1, potted: [BLACK] });
    assert.equal(v.penalty, 7);
    assert.deepEqual(v.respotAt, [{ id: BLACK, x: SPOTS[BLACK].x, z: SPOTS[BLACK].z }]);
    assert.equal(v.miss, false);

    // Red potted, then a red played again with no colour nominated.
    rules = rulesAt();
    stroke(rules, 'player', { on: ALL, before, potted: [1], firstContact: 1 });
    const on = ALL.filter(id => id !== 1);
    v = stroke(rules, 'player', { on, before: rackWith({ 0: IN_D }), firstContact: 2 });
    assert.equal(v.penalty, 7);
    assert.match(v.foul, /red straight after a red/);
    assert.deepEqual(v.scores, { player: 1, ai: 7 });
});

test('foul values when a colour is on after a red', () => {
    const before = rackWith({ 0: { x: -0.5, z: 0.4 } });
    const on = ALL.filter(id => id !== 1);
    const play = ev => stroke(rulesAt('player', { phase: 'colour' }), 'player', { on, before, ...ev });

    // Aimed at a red: 7 (11(d)(iii)).
    assert.equal(play({ nominated: 2, firstContact: 2 }).penalty, 7);
    // The blue nominated, a red hit first: the value of the blue.
    assert.equal(play({ nominated: BLUE, firstContact: 2 }).penalty, 5);
    // The blue nominated, the pink hit first: the pink's 6, and no miss (a colour could be on).
    let v = play({ nominated: BLUE, firstContact: PINK });
    assert.equal(v.penalty, 6);
    assert.equal(v.miss, false);
    // The brown nominated and potted with the black: 7.
    assert.equal(play({ nominated: BROWN, firstContact: BROWN, potted: [BROWN, BLACK] }).penalty, 7);
    // Nothing nominated, the green hit first and potted: taken as the nominated colour.
    v = play({ firstContact: GREEN, potted: [GREEN] });
    assert.equal(v.foul, null);
    assert.equal(v.points, 3);
    // Nothing nominated, nothing hit: 7 (11(d)(vi)).
    assert.equal(play({}).penalty, 7);
    // The yellow nominated, nothing hit: 4.
    assert.equal(play({ nominated: YELLOW }).penalty, 4);
});

test('two balls hit at once other than two reds; playing from outside the D; a jump shot', () => {
    const before = rackWith({ 0: IN_D });
    let v = stroke(rulesAt(), 'player', { on: ALL, before, firstContacts: [1, PINK], potted: [1] });
    assert.equal(v.penalty, 6);
    assert.match(v.foul, /two balls hit at once/);
    assert.equal(v.points, 0);

    const rules = new SnookerRules();
    rules.startFrame('player');                       // in hand for the break-off
    v = stroke(rules, 'player', { on: ALL, before: rackWith({ 0: { x: BAULK_X + 0.05, z: 0 } }), firstContact: 1 });
    assert.equal(v.penalty, 4);
    assert.match(v.foul, /outside the D/);

    v = stroke(rulesAt(), 'player', { on: ALL, before, firstContact: 1, jumped: true });
    assert.equal(v.penalty, 4);
    assert.match(v.foul, /jump/);
});

test('reds that go in on a foul stay down; colours come back; a colour forced off is spotted', () => {
    const before = rackWith({ 0: IN_D });
    let v = stroke(rulesAt(), 'player', { on: ALL, before, firstContact: 1, potted: [1, YELLOW] });
    assert.equal(v.penalty, 4);
    assert.deepEqual(v.respot, [YELLOW]);
    assert.equal(v.ballOn.ids.includes(1), false);

    v = stroke(rulesAt(), 'player', { on: ALL, before, firstContact: 1, offTable: [PINK] });
    assert.equal(v.penalty, 6);
    assert.deepEqual(v.respot, [PINK]);
});

/* ---------- After a foul ---------- */

test('after a foul: play on, or put the offender in again (rule 10)', () => {
    const before = rackWith({ 0: IN_D });
    let rules = rulesAt();
    let v = stroke(rules, 'player', { on: ALL, before, firstContact: 1, scratch: true });
    let a = rules.afterFoul('play');
    assert.equal(a.striker, 'ai');
    assert.equal(a.inHand, true);
    assert.equal(a.replace, null);

    rules = rulesAt();
    v = stroke(rules, 'player', { on: ALL, before, firstContact: 1, scratch: true });
    a = rules.afterFoul('playAgain');
    assert.equal(a.striker, 'player');
    assert.equal(a.inHand, true);
    assert.equal(rules.striker, 'player');
    assert.throws(() => rules.afterFoul('play'));          // already answered
    assert.equal(v.penalty, 4);

    // Without an answer, the next beforeShot takes it from who plays.
    rules = rulesAt();
    stroke(rules, 'player', { on: ALL, before, firstContact: 1, scratch: true });
    assert.throws(() => rules.afterFoul('replace'));       // no miss, no replace
    rules.beforeShot('ai', tableOf(ALL), before);
    assert.equal(rules.striker, 'ai');
    assert.equal(rules.pending, null);
});

/* ---------- Re-spotting (rule 7) ---------- */

test('re-spot: own spot free, own spot taken, several colours highest first', () => {
    // Own spot free.
    assert.deepEqual(respotColours([GREEN], spotsWith({}, COLOURS.filter(id => id !== GREEN))),
                     [{ id: GREEN, ...SPOTS[GREEN] }]);

    // The black's spot taken by a red, the pink off its spot: the black
    // goes on the pink spot, the highest value spot free.
    const pinkAway = spotsWith({ [PINK]: { x: 0.5, z: 0.6 }, 7: { ...SPOTS[BLACK] } },
                               [YELLOW, GREEN, BROWN, BLUE]);
    assert.deepEqual(respotColours([BLACK], pinkAway), [{ id: BLACK, ...SPOTS[PINK] }]);

    // Pink and black both potted, both spots taken by reds, blue and brown
    // spots free: black first to the blue spot, then pink to the brown.
    const both = { [YELLOW]: { ...SPOTS[YELLOW] }, [GREEN]: { ...SPOTS[GREEN] },
                   [BLUE]: { x: 0.3, z: 0.4 }, [BROWN]: { x: -0.6, z: -0.4 },
                   3: { ...SPOTS[BLACK] }, 4: { ...SPOTS[PINK] } };
    assert.deepEqual(respotColours([PINK, BLACK], both),
                     [{ id: BLACK, ...SPOTS[BLUE] }, { id: PINK, ...SPOTS[BROWN] }]);

    // A free own spot wins over a higher free spot: the green goes home
    // though the black is off its spot.
    const blackAway = spotsWith({ [BLACK]: { x: 0.4, z: -0.6 } }, [YELLOW, BROWN, BLUE, PINK]);
    assert.deepEqual(respotColours([GREEN], blackAway), [{ id: GREEN, ...SPOTS[GREEN] }]);

    // Pink and black potted, the black spot taken by a red, the pink spot
    // free, the blue off its spot: the pink goes home first, then the black
    // takes the highest spot left, the blue's.
    const mixed = spotsWith({ [BLUE]: { x: 0.3, z: 0.5 }, 6: { ...SPOTS[BLACK] } }, [YELLOW, GREEN, BROWN]);
    assert.deepEqual(respotColours([BLACK, PINK], mixed),
                     [{ id: PINK, ...SPOTS[PINK] }, { id: BLACK, ...SPOTS[BLUE] }]);

    // Two colours whose own spots are free both go home, even though the
    // higher one is spotted first.
    assert.deepEqual(respotColours([BLUE, PINK], spotsWith({}, [YELLOW, GREEN, BROWN, BLACK])),
                     [{ id: PINK, ...SPOTS[PINK] }, { id: BLUE, ...SPOTS[BLUE] }]);

    // Reds never come back.
    assert.deepEqual(respotColours([1, 2], {}), []);

    // A frozen ball beside a spot (the fresh rack's 0.01 mm) leaves it free.
    const rack = rackWith();
    delete rack[PINK];
    assert.deepEqual(respotColours([PINK], rack), [{ id: PINK, ...SPOTS[PINK] }]);
});

test('re-spot: every spot taken, the colour goes toward the top cushion', () => {
    // All six spots taken (a red on the black spot, the other colours home).
    const p = spotsWith({ 9: { ...SPOTS[BLACK] } }, [YELLOW, GREEN, BROWN, BLUE, PINK]);
    const [b] = respotColours([BLACK], p);
    near(b.z, 0);
    near(b.x, SPOTS[BLACK].x + 2 * R + 2e-4, 1e-9);   // just clear of the red, top side
    assert.ok(b.x < L / 2 - R);

    // The yellow: along its own line toward the top cushion.
    const q = spotsWith({ 9: { ...SPOTS[YELLOW] }, 10: { ...SPOTS[BLACK] } }, [GREEN, BROWN, BLUE, PINK]);
    const [y] = respotColours([YELLOW], q);
    near(y.z, SPOTS[YELLOW].z);
    near(y.x, SPOTS[YELLOW].x + 2 * R + 2e-4, 1e-9);
});

test('re-spot: pink and black with no room above the spot go below it on the centre line (7(h))', () => {
    // Every spot taken, and reds frozen in a line from the black spot to the top cushion.
    const p = spotsWith({}, [YELLOW, GREEN, BROWN, BLUE, PINK]);
    let id = 1;
    for (let x = SPOTS[BLACK].x; x <= L / 2 - R + 1e-9; x += 2 * R + 1e-5) p[id++] = { x, z: 0 };
    const [b] = respotColours([BLACK], p);
    near(b.z, 0);
    near(b.x, SPOTS[BLACK].x - (2 * R + 2e-4), 1e-9);

    // No spotted colour ever touches another ball.
    for (const q of Object.values(p)) assert.ok(Math.hypot(q.x - b.x, q.z - b.z) >= 2 * R + 1e-4);
});

test('judge re-spots around the balls where they lie', () => {
    // The pink potted with a red left on the pink spot and every other
    // colour home: every spot is taken, so the pink goes up the centre
    // line, past the reds, clear of every ball.
    const rules = rulesAt('player', { phase: 'colour' });
    const on = ALL.filter(id => id !== 1);
    const before = { ...rackWith({ 0: { x: 0.4, z: 0.4 } }) };
    const after = { ...before, 2: { ...SPOTS[PINK] } };
    const v = stroke(rules, 'player', { on, before, after, nominated: PINK, firstContact: PINK, potted: [PINK] });
    assert.equal(v.points, 6);
    assert.equal(v.respotAt.length, 1);
    near(v.respotAt[0].z, 0);
    assert.ok(v.respotAt[0].x > SPOTS[PINK].x);
    for (const [k, q] of Object.entries(after)){
        if (Number(k) === PINK) continue;
        assert.ok(Math.hypot(q.x - v.respotAt[0].x, q.z - v.respotAt[0].z) >= 2 * R, `touches ball ${k}`);
    }
});

/* ---------- Snookered (def. 17) ---------- */

test('snookered: both edges, partial obstruction, balls on never obstruct', () => {
    const cue = { x: -0.5, z: 0 }, red = { x: 0.5, z: 0 };
    // Nothing in the way.
    assert.equal(isSnookered({ 0: cue, 1: red }, [1]), false);
    // Straight in the way.
    assert.equal(isSnookered({ 0: cue, 1: red, [BLUE]: { x: 0, z: 0 } }, [1]), true);
    // Covering one edge only: partially obstructed is snookered.
    assert.equal(isSnookered({ 0: cue, 1: red, [BLUE]: { x: 0, z: 0.06 } }, [1]), true);
    // Clear of both edges.
    assert.equal(isSnookered({ 0: cue, 1: red, [BLUE]: { x: 0, z: 0.09 } }, [1]), false);
    // Another red in the way is no snooker: it is on too.
    assert.equal(isSnookered({ 0: cue, 1: red, 2: { x: 0, z: 0 } }, [1, 2]), false);
    // One red hidden, another in full view: not snookered.
    assert.equal(isSnookered({ 0: cue, 1: red, 2: { x: -0.5, z: 0.6 }, [BLUE]: { x: 0, z: 0 } }, [1, 2]), false);
    // A cue ball touching a ball on is not snookered.
    assert.equal(isSnookered({ 0: cue, 1: { x: -0.5 + 2 * R, z: 0 }, [BLUE]: { x: -0.5, z: 0.06 } }, [1]), false);
    // Nothing on: not snookered.
    assert.equal(isSnookered({ 0: cue, [BLUE]: { x: 0, z: 0 } }, []), false);
});

test('snookered in hand: only if from every spot in the D', () => {
    // A red near the baulk cushion, and a wall of balls across between it
    // and the D.
    const red = { x: -L / 2 + R + 0.04, z: 0 };
    const wall = {};
    for (let k = -6; k <= 6; k++) wall[20 + k + 10] = { x: BAULK_X - D_RADIUS - 0.06, z: k * (2 * R + 1e-4) };
    const p = { 1: red, ...wall };
    assert.equal(isSnookered(p, [1], { inHand: true }), true);
    // No cue ball in the positions counts as in hand too.
    assert.equal(isSnookered(p, [1]), true);
    // Open a gap in the middle of the wall: from the back of the D the red is in full view.
    const gap = { ...p };
    for (const k of [-1, 0, 1]) delete gap[20 + k + 10];
    assert.equal(isSnookered(gap, [1], { inHand: true }), false);
    // ...though a cue ball placed off to one side is snookered.
    assert.equal(isSnookered({ ...gap, 0: { x: BAULK_X, z: D_RADIUS } }, [1]), true);
});

test('effective snookering ball: the nearest one in the way (17(b), (c))', () => {
    const cue = { x: -0.5, z: 0 };
    const p = { 0: cue, 1: { x: 0.6, z: 0 }, [BLUE]: { x: 0, z: 0 }, [PINK]: { x: 0.3, z: 0 } };
    assert.deepEqual(effectiveSnookeringBalls(p, [1]), [BLUE]);
    // Two reds, each behind a different colour: no effective snookering ball.
    const q = { 0: cue, 1: { x: 0.6, z: 0 }, 2: { x: -0.5, z: 0.7 },
                [BLUE]: { x: 0, z: 0 }, [GREEN]: { x: -0.5, z: 0.3 } };
    assert.equal(isSnookered(q, [1, 2]), true);
    assert.deepEqual(effectiveSnookeringBalls(q, [1, 2]), []);
    // Not snookered: none.
    assert.deepEqual(effectiveSnookeringBalls({ 0: cue, 1: { x: 0.6, z: 0 } }, [1]), []);
});

test('direct paths: a clear path to part of a ball, or the full ball (rule 14)', () => {
    const cue = { x: -0.5, z: 0 }, red = { x: 0.5, z: 0 };
    assert.deepEqual(directPaths({ 0: cue, 1: red }, [1]), { clear: true, full: true });
    assert.deepEqual(directPaths({ 0: cue, 1: red, [BLUE]: { x: 0, z: 0.06 } }, [1]), { clear: true, full: false });
    assert.deepEqual(directPaths({ 0: cue, 1: red, [BLUE]: { x: 0, z: 0 } }, [1]), { clear: false, full: false });
});

test('touching balls: within 0.1 mm of the cue ball', () => {
    const p = { 0: { x: 0, z: 0 }, 1: { x: 2 * R + 5e-5, z: 0 }, 2: { x: 0, z: 2 * R + 3e-4 }, [BLUE]: { x: -2 * R, z: 0 } };
    assert.deepEqual(touchingBalls(p), [1, BLUE]);
    assert.deepEqual(touchingBalls({ 1: { x: 0, z: 0 } }), []);
});

/* ---------- Free ball (rule 12) ---------- */

/** One red at (0.6, 0) hidden from the cue ball at (-0.5, 0) by the blue on its spot. */
const HIDDEN = spotsWith({ 0: { x: -0.5, z: 0 }, 1: { x: 0.6, z: 0 } });
const HIDDEN_ON = [1, ...COLOURS];

/** The player hits the red but pots the yellow, leaving the AI snookered. */
function foulLeavingSnooker(){
    const rules = rulesAt();
    const before = { ...HIDDEN, 0: { x: -0.9, z: 0.3 } };
    const v = stroke(rules, 'player', { on: HIDDEN_ON, before, after: HIDDEN, firstContact: 1, potted: [YELLOW] });
    return { rules, v };
}

test('free ball: awarded when snookered after a foul, potted as a red and spotted', () => {
    const { rules, v } = foulLeavingSnooker();
    assert.equal(v.penalty, 4);
    assert.equal(v.miss, false);
    assert.deepEqual(v.respot, [YELLOW]);
    assert.equal(v.freeBall, true);
    const a = rules.afterFoul('play');
    assert.equal(a.striker, 'ai');
    assert.equal(a.freeBall, true);
    assert.equal(rules.hud('ai', tableOf(HIDDEN_ON)).freeBall, true);
    assert.deepEqual(rules.targets('ai', tableOf(HIDDEN_ON)), HIDDEN_ON);

    const w = stroke(rules, 'ai', { on: HIDDEN_ON, before: HIDDEN, nominated: GREEN, firstContact: GREEN, potted: [GREEN] });
    assert.equal(w.foul, null);
    assert.equal(w.points, 1);                   // the value of the ball on, a red
    assert.deepEqual(w.respot, [GREEN]);
    assert.equal(w.keepTurn, true);
    assert.equal(w.ballOn.label, 'colour');
    assert.deepEqual(w.scores, { player: 0, ai: 5 });
});

test('free ball: the free ball and a red both count; hit with the red at once is fair', () => {
    let { rules } = foulLeavingSnooker();
    rules.afterFoul('play');
    let w = stroke(rules, 'ai', { on: HIDDEN_ON, before: HIDDEN, nominated: GREEN, firstContacts: [GREEN, 1], potted: [GREEN, 1] });
    assert.equal(w.foul, null);
    assert.equal(w.points, 2);

    // Missing the free ball and hitting the red first is a foul (12(b)(i)).
    ({ rules } = foulLeavingSnooker());
    rules.afterFoul('play');
    w = stroke(rules, 'ai', { on: HIDDEN_ON, before: HIDDEN, nominated: GREEN, firstContact: 1 });
    assert.equal(w.penalty, 4);
});

test('free ball: snookering the next player behind it is a foul (12(b)(ii))', () => {
    const { rules } = foulLeavingSnooker();
    rules.afterFoul('play');
    const after = { ...HIDDEN, 0: { x: -0.2, z: 0 }, [BLUE]: { x: 0.1, z: 0 } };
    const w = stroke(rules, 'ai', { on: HIDDEN_ON, before: HIDDEN, after, nominated: BLUE, firstContact: BLUE });
    assert.equal(w.penalty, 4);
    assert.match(w.foul, /free ball/);
    assert.equal(w.chooser, 'player');

    // The same leave behind a ball that was not the free ball is fine.
    const { rules: r2 } = foulLeavingSnooker();
    r2.afterFoul('play');
    const ok = stroke(r2, 'ai', { on: HIDDEN_ON, before: HIDDEN, after: { ...HIDDEN, 0: { x: -0.2, z: 0 } },
                                  nominated: GREEN, firstContact: GREEN });
    assert.equal(ok.foul, null);
});

test('free ball from in hand: snookered from every spot in the D (12, def. 17(a))', () => {
    // The last red tucked in a baulk corner with the green touching it on
    // the side facing the D: one thin edge is hidden from everywhere in the
    // D, and both edges must be clear (def. 17).
    const red = { x: -L / 2 + R + 1e-4, z: 1.778 / 2 - R - 1e-4 };
    const at = deg => ({ x: red.x + (2 * R + 1e-4) * Math.cos(deg * Math.PI / 180),
                         z: red.z + (2 * R + 1e-4) * Math.sin(deg * Math.PI / 180) });
    const corner = spotsWith({ 1: red, [GREEN]: at(-30) }, [YELLOW, BROWN, BLUE, PINK, BLACK]);
    const on = [1, ...COLOURS];
    let rules = rulesAt();
    let v = stroke(rules, 'player', { on, before: { ...corner, 0: { x: 0.5, z: 0.5 } }, after: corner,
                                      firstContact: 1, scratch: true });
    assert.equal(v.inHand, true);
    assert.equal(v.freeBall, true);
    const a = rules.afterFoul('play');
    assert.equal(a.inHand, true);
    assert.equal(a.freeBall, true);

    // With the green on its spot the red is in view from the D: no free ball.
    const open = spotsWith({ 1: red });
    rules = rulesAt();
    v = stroke(rules, 'player', { on, before: { ...open, 0: { x: 0.5, z: 0.5 } }, after: open,
                                  firstContact: 1, scratch: true });
    assert.equal(v.inHand, true);
    assert.equal(v.freeBall, false);
});

test('free ball is void when the offender is asked to play again (12(f))', () => {
    const { rules } = foulLeavingSnooker();
    const a = rules.afterFoul('playAgain');
    assert.equal(a.striker, 'player');
    assert.equal(a.freeBall, false);
    assert.deepEqual(rules.targets('player', tableOf(HIDDEN_ON)), [1]);
});

test('free ball in the colours: scores the colour on, which stays on (12(c), (e))', () => {
    const on = COLOURS;
    const before = spotsWith({ 0: { x: -0.5, z: 0.5 } });
    let rules = rulesAt('ai', { phase: 'colours', cleared: 0, freeBall: true, redsLeft: 0 });
    let w = stroke(rules, 'ai', { on, before, nominated: GREEN, firstContact: GREEN, potted: [GREEN] });
    assert.equal(w.points, 2);
    assert.deepEqual(w.respot, [GREEN]);
    assert.deepEqual(w.ballOn.ids, [YELLOW]);

    // Free ball and the ball on both down: only the ball on scores, and stays down.
    rules = rulesAt('ai', { phase: 'colours', cleared: 0, freeBall: true, redsLeft: 0 });
    w = stroke(rules, 'ai', { on, before, nominated: GREEN, firstContacts: [GREEN], potted: [GREEN, YELLOW] });
    assert.equal(w.points, 2);
    assert.deepEqual(w.respot, [GREEN]);
    assert.deepEqual(w.ballOn.ids, [GREEN]);
});

/* ---------- Foul and a miss (rule 14) ---------- */

/** One red in full view of the cue ball. */
const OPEN = spotsWith({ 0: { x: -0.8, z: 0 }, 1: { x: 0.2, z: 0.3 } });
const OPEN_ON = [1, ...COLOURS];

test('a miss is called on a failure to hit the ball on, and the balls can be put back', () => {
    const rules = rulesAt();
    const v = stroke(rules, 'player', { on: OPEN_ON, before: OPEN, after: { ...OPEN, 0: { x: 0.6, z: -0.5 } } });
    assert.equal(v.penalty, 4);
    assert.equal(v.miss, true);
    assert.equal(v.missCount, 1);
    assert.deepEqual(v.options, ['play', 'playAgain', 'replace']);
    const a = rules.afterFoul('replace');
    assert.equal(a.striker, 'player');
    assert.deepEqual(a.replace, OPEN);
    assert.equal(a.warned, false);
    assert.deepEqual(rules.targets('player', tableOf(OPEN_ON)), [1]);
});

test('no miss when a player needed snookers before or as a result of the stroke', () => {
    // Before: 60 behind with 35 on the table.
    let rules = rulesAt('player', { scores: { player: 0, ai: 60 } });
    let v = stroke(rules, 'player', { on: OPEN_ON, before: OPEN });
    assert.equal(v.penalty, 4);
    assert.equal(v.miss, false);
    assert.deepEqual(v.options, ['play', 'playAgain']);
    // The leader needs nothing, but the player behind does: still no miss.
    rules = rulesAt('ai', { scores: { player: 0, ai: 60 } });
    v = stroke(rules, 'ai', { on: OPEN_ON, before: OPEN });
    assert.equal(v.miss, false);
    // As a result: 32 behind, 36 after the foul, with 35 left.
    rules = rulesAt('player', { scores: { player: 0, ai: 32 } });
    v = stroke(rules, 'player', { on: OPEN_ON, before: OPEN });
    assert.equal(v.miss, false);
    // 30 behind, 34 after: a miss.
    rules = rulesAt('player', { scores: { player: 0, ai: 30 } });
    v = stroke(rules, 'player', { on: OPEN_ON, before: OPEN });
    assert.equal(v.miss, true);
    // Hitting the ball on is never a miss, foul or not.
    rules = rulesAt();
    v = stroke(rules, 'player', { on: OPEN_ON, before: OPEN, firstContact: 1, scratch: true });
    assert.equal(v.miss, false);
    // Impossible to hit (14(a)(ii)): no miss.
    rules = rulesAt();
    v = stroke(rules, 'player', { on: OPEN_ON, before: OPEN, impossible: true });
    assert.equal(v.miss, false);
});

test('three misses with a full ball in view lose the frame after the warning (14(d))', () => {
    const rules = rulesAt();
    const fail = () => stroke(rules, 'player', { on: OPEN_ON, before: OPEN, after: { ...OPEN, 0: { x: 0.6, z: -0.5 } } });

    let v = fail();
    assert.equal(v.miss, true);
    assert.equal(v.warning, false);
    let a = rules.afterFoul('replace');
    assert.equal(a.warned, false);

    v = fail();
    assert.equal(v.miss, true);
    assert.equal(v.missCount, 2);
    assert.equal(v.warning, true);
    a = rules.afterFoul('replace');
    assert.equal(a.warned, true);
    assert.ok(a.log.some(l => /Warning/.test(l)));
    assert.equal(rules.hud('player', tableOf(OPEN_ON)).missWarning, true);

    v = fail();
    assert.ok(v.end);
    assert.equal(v.end.winner, 'opponent');
    assert.match(v.end.detail, /third/);
    assert.deepEqual(v.scores, { player: 0, ai: 12 });
});

test('the miss run ends when the balls are played from where they lie', () => {
    const rules = rulesAt();
    const fail = () => stroke(rules, 'player', { on: OPEN_ON, before: OPEN });
    fail();
    rules.afterFoul('replace');
    let v = fail();
    assert.equal(v.missCount, 2);
    rules.afterFoul('playAgain');
    v = fail();
    assert.equal(v.miss, true);
    assert.equal(v.missCount, 1);
    assert.equal(v.warning, false);
});

test('snookered: misses are called but never lose the frame', () => {
    const rules = rulesAt();
    const hidden = spotsWith({ 0: { x: -0.3, z: 0 }, 1: { x: 0.5, z: 0 } });
    for (let k = 1; k <= 4; k++){
        const v = stroke(rules, 'player', { on: OPEN_ON, before: hidden, firstContact: BLUE });
        assert.equal(v.miss, true);
        assert.equal(v.end, null);
        assert.equal(v.missCount, k);
        assert.equal(v.warning, false);
        rules.afterFoul('replace');
    }
});

test('a miss on a colour after a red: the balls go back with a colour on again', () => {
    const rules = rulesAt('player', { phase: 'colour' });
    const on = ALL.filter(id => id !== 1);
    const before = rackWith({ 0: { x: -0.5, z: 0.4 } });
    delete before[1];
    const v = stroke(rules, 'player', { on, before, nominated: BLUE, firstContact: 2 });
    assert.equal(v.miss, true);
    assert.equal(v.penalty, 5);
    rules.afterFoul('replace');
    assert.equal(rules.phase, 'colour');
    assert.deepEqual(rules.targets('player', tableOf(on)), COLOURS);
});

/* ---------- Touching ball (rule 8) ---------- */

test('touching ball: play away without moving it, no foul for not hitting it', () => {
    const cue = { x: 0.3, z: 0.4 };
    const before = spotsWith({ 0: cue, 1: { x: cue.x + 2 * R + 5e-5, z: cue.z }, 2: { x: 1.2, z: -0.5 } });
    const on = [1, 2, ...COLOURS];
    const snap = new SnookerRules().beforeShot('player', tableOf(on), before);
    assert.deepEqual(snap.touching, [1]);

    // Played away, hit nothing: no foul, the turn just ends.
    let v = stroke(rulesAt(), 'player', { on, before, after: { ...before, 0: { x: -0.5, z: 0.4 } } });
    assert.equal(v.foul, null);
    assert.equal(v.next, 'ai');
    // Reported as hit at the strike but never moved: still no foul.
    v = stroke(rulesAt(), 'player', { on, before, after: { ...before, 0: { x: -0.5, z: 0.4 } }, firstContact: 1 });
    assert.equal(v.foul, null);
    // Driven into it: a push stroke.
    v = stroke(rulesAt(), 'player', { on, before, after: { ...before, 1: { x: 0.5, z: 0.4 } }, firstContact: 1 });
    assert.equal(v.penalty, 4);
    assert.match(v.foul, /push/);
    // Played away onto the pink: the usual wrong-ball foul.
    v = stroke(rulesAt(), 'player', { on, before, firstContact: PINK });
    assert.equal(v.penalty, 6);
    // After a stroke the verdict says what the cue ball rests against.
    v = stroke(rulesAt(), 'player', { on, before: { ...before, 0: { x: -0.5, z: 0 } }, after: before, firstContact: 2 });
    assert.deepEqual(v.touching, [1]);
});

/* ---------- End of frame (rule 4, def. 1) ---------- */

/** Only the black on its spot. */
const BLACK_ONLY = { 0: { x: 0.5, z: 0.3 }, [BLACK]: { ...SPOTS[BLACK] } };
const blackStage = (who, scores) => rulesAt(who, { phase: 'colours', cleared: 5, redsLeft: 0, scores });

test('with the black alone, the first pot or foul ends the frame', () => {
    let rules = blackStage('player', { player: 50, ai: 45 });
    let v = stroke(rules, 'player', { on: [BLACK], before: BLACK_ONLY, firstContact: BLACK, potted: [BLACK] });
    assert.equal(v.points, 7);
    assert.deepEqual(v.end.winner, 'shooter');
    assert.deepEqual(v.end.scores, { player: 57, ai: 45 });
    assert.deepEqual(rules.over.winner, 'player');

    // A foul gives 7 and the frame to the AI.
    rules = blackStage('player', { player: 50, ai: 45 });
    v = stroke(rules, 'player', { on: [BLACK], before: BLACK_ONLY, firstContact: BLACK, scratch: true });
    assert.equal(v.penalty, 7);
    assert.equal(v.end.winner, 'opponent');

    // A foul by the leader who is still ahead after it: the leader wins.
    rules = blackStage('player', { player: 60, ai: 45 });
    v = stroke(rules, 'player', { on: [BLACK], before: BLACK_ONLY, firstContact: BLACK, scratch: true });
    assert.equal(v.end.winner, 'shooter');

    // A safety on the black: play goes on.
    rules = blackStage('player', { player: 50, ai: 45 });
    v = stroke(rules, 'player', { on: [BLACK], before: BLACK_ONLY, firstContact: BLACK });
    assert.equal(v.end, null);
    assert.equal(v.next, 'ai');
});

test('level on the black: a re-spotted black, lots for who goes first, first pot or foul wins', () => {
    const rules = blackStage('player', { player: 40, ai: 47 });
    let v = stroke(rules, 'player', { on: [BLACK], before: BLACK_ONLY, firstContact: BLACK, potted: [BLACK], lot: 'ai' });
    assert.equal(v.end, null);
    assert.deepEqual(v.reSpottedBlack, { first: 'ai' });
    assert.deepEqual(v.respotAt, [{ id: BLACK, ...SPOTS[BLACK] }]);
    assert.equal(v.next, 'ai');
    assert.equal(v.keepTurn, false);
    assert.equal(v.inHand, true);
    assert.deepEqual(v.scores, { player: 47, ai: 47 });
    assert.equal(rules.hud('ai', tableOf([BLACK])).reSpottedBlack, true);

    // The AI plays from the D; a safety, then the player fouls: the AI wins.
    const fromD = { 0: IN_D, [BLACK]: { ...SPOTS[BLACK] } };
    v = stroke(rules, 'ai', { on: [BLACK], before: fromD, after: BLACK_ONLY, firstContact: BLACK });
    assert.equal(v.end, null);
    v = stroke(rules, 'player', { on: [BLACK], before: BLACK_ONLY, firstContact: null });
    assert.equal(v.end.winner, 'opponent');
    assert.deepEqual(v.end.scores, { player: 47, ai: 54 });

    // The injected generator draws the lot when the match code passes none.
    const lots = new SnookerRules({ rng: () => 0.1 });
    lots.startFrame('player');
    lots.load({ inHand: false, phase: 'colours', cleared: 5, redsLeft: 0, scores: { player: 0, ai: 7 } });
    v = stroke(lots, 'player', { on: [BLACK], before: BLACK_ONLY, firstContact: BLACK, potted: [BLACK] });
    assert.deepEqual(v.reSpottedBlack, { first: 'player' });
    assert.equal(v.keepTurn, true);
});

test('black alone, more than 7 ahead: the striker may claim or play on (def. 1(b), (c))', () => {
    const on = [PINK, BLACK];
    const before = { 0: { x: 0.5, z: 0.3 }, [PINK]: { ...SPOTS[PINK] }, [BLACK]: { ...SPOTS[BLACK] } };
    const blackLeft = { 0: { x: 0.5, z: 0.3 }, [BLACK]: { ...SPOTS[BLACK] } };
    const pinkStage = scores => rulesAt('player', { phase: 'colours', cleared: 4, redsLeft: 0, scores });

    // The leader pots the pink, 20 ahead with 7 left: play goes on, and they may claim.
    let rules = pinkStage({ player: 54, ai: 40 });
    let v = stroke(rules, 'player', { on, before, firstContact: PINK, potted: [PINK] });
    assert.equal(v.end, null);
    assert.equal(v.mayClaim, true);
    assert.equal(v.keepTurn, true);
    assert.equal(rules.hud('player', tableOf([BLACK])).mayClaim, true);
    assert.equal(rules.hud('ai', tableOf([BLACK])).mayClaim, false);
    assert.equal(rules.claim('ai'), null);
    const end = rules.claim('player');
    assert.equal(end.winner, 'player');
    assert.equal(rules.mayClaim('player'), false);

    // Playing on and missing the black: the leader is no longer at the
    // table, so the frame is awarded to them (1(c)).
    rules = pinkStage({ player: 54, ai: 40 });
    stroke(rules, 'player', { on, before, firstContact: PINK, potted: [PINK] });
    v = stroke(rules, 'player', { on: [BLACK], before: blackLeft, firstContact: BLACK });
    assert.equal(v.end.winner, 'shooter');
    assert.deepEqual(v.end.scores, { player: 60, ai: 40 });

    // The player behind pots the pink and is still 9 behind: awarded to the AI at once.
    rules = pinkStage({ player: 30, ai: 45 });
    v = stroke(rules, 'player', { on, before, firstContact: PINK, potted: [PINK] });
    assert.equal(v.end.winner, 'opponent');
    // 7 behind: the black can still tie it, play on with no claim.
    rules = pinkStage({ player: 34, ai: 47 });
    v = stroke(rules, 'player', { on, before, firstContact: PINK, potted: [PINK] });
    assert.equal(v.end, null);
    assert.equal(v.mayClaim, false);
    assert.deepEqual(v.ballOn.ids, [BLACK]);
});

test('a 147: fifteen reds and blacks, then the colours, the last black included', () => {
    const rules = new SnookerRules();
    rules.startFrame('player');
    let on = [...ALL];
    const pot = (id, nominated) => stroke(rules, 'player', { on, before: null, potted: [id], firstContact: id, nominated });
    for (const red of REDS){
        let v = pot(red);
        assert.equal(v.foul, null);
        on = on.filter(id => id !== red);
        v = pot(BLACK, BLACK);
        assert.equal(v.foul, null);
        assert.deepEqual(v.respot, [BLACK]);
    }
    for (const c of COLOURS){
        const v = pot(c);
        assert.equal(v.foul, null);
        if (c === BLACK) assert.equal(v.end.winner, 'shooter');
        else assert.equal(v.end, null);
        if (c === PINK) assert.equal(v.mayClaim, true);
        on = on.filter(id => id !== c);
    }
    assert.equal(rules.scores.player, 147);
    assert.equal(rules.breakPts, 147);
    assert.equal(rules.highBreak.player, 147);
});

test('concede: only once someone needs snookers', () => {
    const rules = rulesAt('player', { scores: { player: 0, ai: 30 } });
    assert.equal(rules.mayConcede(tableOf(OPEN_ON)), false);
    rules.load({ scores: { player: 0, ai: 40 } });
    assert.equal(rules.mayConcede(tableOf(OPEN_ON)), true);
    const end = rules.concede('player');
    assert.equal(end.winner, 'ai');
});

/* ---------- Points left and snookers required ---------- */

test('points left: 8 a red, the colour due after a red, then the colours', () => {
    const rules = rulesAt();
    assert.equal(rules.pointsLeft(tableOf(ALL)), 147);
    rules.load({ phase: 'colour' });
    assert.equal(rules.pointsLeft(tableOf(ALL.filter(id => id !== 1))), 146);
    rules.load({ phase: 'red' });
    assert.equal(rules.pointsLeft(tableOf([1, 2, 3, ...COLOURS])), 51);
    rules.load({ phase: 'colours', cleared: 0 });
    assert.equal(rules.pointsLeft(tableOf(COLOURS)), 27);
    rules.load({ phase: 'colours', cleared: 3 });
    assert.equal(rules.pointsLeft(tableOf([BLUE, PINK, BLACK])), 18);
});

test('snookers required', () => {
    const rules = rulesAt('player', { scores: { player: 10, ai: 60 }, phase: 'colours', cleared: 0, redsLeft: 0 });
    assert.equal(rules.snookersRequired('player', tableOf(COLOURS)), 6);   // 50 behind, 27 left, 4 a snooker
    assert.equal(rules.snookersRequired('ai', tableOf(COLOURS)), 0);
    rules.load({ scores: { player: 30, ai: 50 }, cleared: 4 });
    assert.equal(rules.snookersRequired('player', tableOf([PINK, BLACK])), 2);  // 7 short, 6 a snooker on the pink
    rules.load({ scores: { player: 0, ai: 70 }, phase: 'red', cleared: 0 });
    assert.equal(rules.snookersRequired('player', tableOf([1, 2, 3, 4, 5, ...COLOURS])), 1);
    rules.load({ scores: { player: 0, ai: 67 } });
    assert.equal(rules.snookersRequired('player', tableOf([1, 2, 3, 4, 5, ...COLOURS])), 0);
});

/* ---------- HUD ---------- */

test('hud: scores, break, ball on, points left, free ball and miss warning', () => {
    const rules = rulesAt('player', { scores: { player: 9, ai: 4 }, breakPts: 9, phase: 'colour' });
    rules.nominate(PINK);
    const table = tableOf(ALL.filter(id => id !== 1 && id !== 2));
    const h = rules.hud('player', table);
    assert.equal(h.score, 9);
    assert.equal(h.opponentScore, 4);
    assert.equal(h.striker, true);
    assert.equal(h.break, 9);
    assert.deepEqual(h.ballOn, { ids: COLOURS, label: 'colour' });
    assert.equal(h.nominated, PINK);
    assert.equal(h.pointsLeft, 7 + 13 * 8 + 27);
    assert.equal(h.snookersRequired, 0);
    assert.equal(h.freeBall, false);
    assert.equal(h.missWarning, false);
    assert.deepEqual(h.potted, [1, 2]);
    const o = rules.hud('ai', table);
    assert.equal(o.striker, false);
    assert.equal(o.break, 0);
    assert.equal(o.ballOn.label, 'red');
    assert.equal(o.nominated, null);
});

/* ---------- Practice ---------- */

test('practice: red, any colour (spotted), red again; then the colours in order', () => {
    const rules = new SnookerRules();
    const full = tableOf(ALL);
    assert.deepEqual(rules.practiceTargets(full), REDS);
    assert.deepEqual(rules.practiceNextTargets(full, 1), COLOURS);

    let r = rules.practiceShot({ potted: [1], table: tableOf(ALL.filter(id => id !== 1)), positions: rackWith({ 0: IN_D }) });
    assert.equal(r.ballOn.label, 'colour');
    const on = ALL.filter(id => id !== 1);
    assert.deepEqual(rules.practiceTargets(tableOf(on)), COLOURS);

    const pos = rackWith({ 0: { x: 0.3, z: 0.5 } });
    delete pos[1];
    delete pos[BLUE];
    r = rules.practiceShot({ potted: [BLUE], table: tableOf(on.filter(id => id !== BLUE)), positions: pos });
    assert.deepEqual(r.respotAt, [{ id: BLUE, ...SPOTS[BLUE] }]);
    assert.equal(r.ballOn.label, 'red');

    // No reds: the lowest colour, which stays down.
    const colours = tableOf(COLOURS);
    assert.deepEqual(rules.practiceTargets(colours), [YELLOW]);
    assert.deepEqual(rules.practiceNextTargets(colours, YELLOW), [GREEN]);
    r = rules.practiceShot({ potted: [YELLOW], table: tableOf(COLOURS.filter(id => id !== YELLOW)), positions: spotsWith() });
    assert.deepEqual(r.respot, []);
    assert.deepEqual(r.ballOn, { ids: [GREEN], label: 'green' });
});

/* ---------- More rule cases ---------- */

test('in the colours, another colour hit first is a foul and a miss', () => {
    const rules = rulesAt('player', { phase: 'colours', cleared: 0, redsLeft: 0 });
    const v = stroke(rules, 'player', { on: COLOURS, before: spotsWith({ 0: { x: -0.5, z: 0.5 } }), firstContact: GREEN });
    assert.equal(v.penalty, 4);
    assert.equal(v.miss, true);
    assert.deepEqual(v.options, ['play', 'playAgain', 'replace']);
});

test('free ball snooker in the colours costs the ball on; with only pink and black it is allowed', () => {
    // Blue on, the black as a free ball left between the cue ball and the blue.
    let rules = rulesAt('ai', { phase: 'colours', cleared: 3, redsLeft: 0, freeBall: true });
    const before = { 0: { x: 0.2, z: 0.4 }, [BLUE]: { x: -1.2, z: 0.6 }, [PINK]: { x: 0.9, z: 0.6 }, [BLACK]: { x: 0.5, z: 0.2 } };
    let after = { 0: { x: 0, z: 0 }, [BLUE]: { x: 0.9, z: 0 }, [PINK]: { x: 0.9, z: 0.6 }, [BLACK]: { x: 0.45, z: 0 } };
    let v = stroke(rules, 'ai', { on: [BLUE, PINK, BLACK], before, after, nominated: BLACK, firstContact: BLACK });
    assert.equal(v.penalty, 5);
    assert.match(v.foul, /free ball/);

    // Only pink and black left (12(b)(ii)): the same leave behind the black is fair.
    rules = rulesAt('ai', { phase: 'colours', cleared: 4, redsLeft: 0, freeBall: true });
    const b2 = { 0: { x: 0.2, z: 0.4 }, [PINK]: { x: 0.9, z: 0 }, [BLACK]: { x: 0.5, z: 0.2 } };
    after = { 0: { x: 0, z: 0 }, [PINK]: { x: 0.9, z: 0 }, [BLACK]: { x: 0.45, z: 0 } };
    assert.equal(isSnookered(after, [PINK]), true);
    v = stroke(rules, 'ai', { on: [PINK, BLACK], before: b2, after, nominated: BLACK, firstContact: BLACK });
    assert.equal(v.foul, null);
    assert.equal(v.next, 'player');
});

test('after a full-ball miss, the second failure is a miss even when snookers are now needed (14(d)(i))', () => {
    // 30 behind with 35 left: the first failure is a miss.
    const rules = rulesAt('player', { scores: { player: 0, ai: 30 } });
    let v = stroke(rules, 'player', { on: OPEN_ON, before: OPEN });
    assert.equal(v.miss, true);
    rules.afterFoul('replace');
    // Now 34 behind: snookers needed, yet the second failure is still a miss.
    v = stroke(rules, 'player', { on: OPEN_ON, before: OPEN });
    assert.equal(v.miss, true);
    assert.equal(v.missCount, 2);
    assert.equal(v.warning, true);
});

test('the last red going in on a foul puts the next player on the yellow', () => {
    const on = [15, ...COLOURS];
    const before = spotsWith({ 0: { x: 0.5, z: 0.3 }, 15: { x: 1.0, z: 0.5 } });
    // Potted with the pink: 6 away, the pink back, the yellow on.
    let rules = rulesAt();
    let v = stroke(rules, 'player', { on, before, potted: [15, PINK], firstContact: 15 });
    assert.equal(v.penalty, 6);
    assert.deepEqual(v.respot, [PINK]);
    assert.deepEqual(v.ballOn, { ids: [YELLOW], label: 'yellow' });
    assert.equal(rules.pointsLeft(tableOf(COLOURS)), 27);
    // Potted with an in-off: from the D, on the yellow.
    rules = rulesAt();
    v = stroke(rules, 'player', { on, before, potted: [15], scratch: true, firstContact: 15 });
    assert.equal(v.penalty, 4);
    assert.equal(v.inHand, true);
    assert.deepEqual(v.ballOn, { ids: [YELLOW], label: 'yellow' });
});

test('a foul on the last black that levels the scores brings a re-spotted black', () => {
    const rules = rulesAt('player', { phase: 'colours', cleared: 5, redsLeft: 0, scores: { player: 47, ai: 40 } });
    const v = stroke(rules, 'player', { on: [BLACK], before: BLACK_ONLY, firstContact: BLACK, scratch: true, lot: 'player' });
    assert.equal(v.penalty, 7);
    assert.match(v.foul, /in-off/);
    assert.equal(v.end, null);
    assert.deepEqual(v.reSpottedBlack, { first: 'player' });
    assert.deepEqual(v.scores, { player: 47, ai: 47 });
    assert.equal(v.keepTurn, true);        // the offender drew the lot: check reSpottedBlack before foul
    assert.deepEqual(v.options, []);
    assert.equal(rules.pending, null);
    assert.equal(v.inHand, true);
});

test("'replace' restores a free ball, and in hand for a stroke played from the D", () => {
    // The AI with a free ball nominates the green and hits nothing.
    let rules = rulesAt('ai', { freeBall: true });
    let v = stroke(rules, 'ai', { on: HIDDEN_ON, before: HIDDEN, nominated: GREEN });
    assert.equal(v.miss, true);
    let a = rules.afterFoul('replace');
    assert.equal(a.striker, 'ai');
    assert.equal(a.freeBall, true);
    assert.deepEqual(a.replace, HIDDEN);

    // A break-off from the D that misses everything.
    const fromD = spotsWith({ 0: { x: BAULK_X - 0.1, z: 0 }, 1: { x: 0.2, z: 0.3 } });
    rules = new SnookerRules();
    rules.startFrame('player');
    v = stroke(rules, 'player', { on: OPEN_ON, before: fromD, after: { ...fromD, 0: { x: 0.5, z: 0.5 } } });
    assert.equal(v.miss, true);
    a = rules.afterFoul('replace');
    assert.equal(a.inHand, true);
    assert.deepEqual(a.replace, fromD);
});

test('a free ball nominated while aiming survives the automatic answer to the foul', () => {
    const { rules } = foulLeavingSnooker();
    assert.ok(rules.pending);
    rules.nominate(GREEN);                       // aims at the green before the choice is answered
    const snap = rules.beforeShot('ai', tableOf(HIDDEN_ON), HIDDEN);
    assert.equal(rules.pending, null);
    assert.equal(snap.nominated, GREEN);
    assert.equal(snap.freeBall, true);
    // The red hit first instead of the free ball: a foul (12(b)(i)).
    const v = rules.judge({ shooter: 'ai', snapshot: snap, table: tableOf(HIDDEN_ON), positions: HIDDEN,
                            potted: [], scratch: false, firstContact: 1 });
    assert.equal(v.penalty, 4);
    assert.match(v.foul, /free ball green/);
});

test('balls resting against the cue ball from behind or beside it never snooker it', () => {
    const cue = { x: 0, z: 0 }, red = { x: 1.0, z: 0 };
    for (const gap of [1e-4, 0, -1e-7, -1e-6, -1e-5]){
        const behind = { 0: cue, [BLUE]: { x: -(2 * R + gap), z: 0 }, 1: red };
        assert.equal(isSnookered(behind, [1]), false, `behind, gap ${gap}`);
        assert.deepEqual(directPaths(behind, [1]), { clear: true, full: true });
        const beside = { 0: cue, [BLUE]: { x: 0, z: 2 * R + gap }, 1: red };
        assert.equal(isSnookered(beside, [1]), false, `beside, gap ${gap}`);
    }
    // One sunk into the cue ball's path is still in the way.
    assert.equal(isSnookered({ 0: cue, [BLUE]: { x: 2 * R - 1e-6, z: 0 }, 1: red }, [1]), true);
    // Touching a ball on (within 0.1 mm), with colours frozen either side:
    // touching it, so not snookered.
    const frozen = { 0: cue, 1: { x: 2 * R + 5e-5, z: 0 }, [BLUE]: { x: 0, z: 2 * R + 1e-5 }, [PINK]: { x: 0, z: -(2 * R + 1e-5) } };
    assert.deepEqual(touchingBalls(frozen), [1, BLUE, PINK]);
    assert.equal(isSnookered(frozen, [1]), false);

    // After a foul the cue ball rests against the yellow (1 micron sunk), on
    // the side away from a red in full view: no free ball.
    const rules = rulesAt();
    const yel = SPOTS[YELLOW];
    const before = spotsWith({ 0: { x: 0.5, z: 0.3 }, 1: { x: 1.2, z: 0.3 } });
    const v = stroke(rules, 'player', { on: [1, ...COLOURS], before,
                                        after: { ...before, 0: { x: yel.x + 2 * R - 1e-6, z: yel.z } }, firstContact: PINK });
    assert.equal(v.penalty, 6);
    assert.equal(v.freeBall, false);
});

test('full-ball contact (14(d)): the centre line for a colour, the whole diameter for a red', () => {
    const cue = { x: -0.5, z: 0 };
    // The green clips one thin edge of the yellow: snookered, but full ball on.
    const p = { 0: cue, [YELLOW]: { x: 0.5, z: 0 }, [GREEN]: { x: 0, z: 0.065 } };
    assert.equal(isSnookered(p, [YELLOW]), true);
    assert.deepEqual(directPaths(p, [YELLOW]), { clear: true, full: true });
    // The same with a red: its full diameter is not clear.
    assert.deepEqual(directPaths({ 0: cue, 1: { x: 0.5, z: 0 }, [GREEN]: { x: 0, z: 0.065 } }, [1]),
                     { clear: true, full: false });

    // So three failures on the yellow lose the frame after the warning.
    const rules = rulesAt('player', { phase: 'colours', cleared: 0, redsLeft: 0 });
    const before = spotsWith({ 0: cue, [YELLOW]: { x: 0.5, z: 0 }, [GREEN]: { x: 0, z: 0.065 },
                               [BLUE]: { x: -1.2, z: -0.6 } });
    const fail = () => stroke(rules, 'player', { on: COLOURS, before });
    assert.equal(fail().miss, true);
    rules.afterFoul('replace');
    assert.equal(fail().warning, true);
    rules.afterFoul('replace');
    assert.equal(fail().end.winner, 'opponent');
});

test('afterFoul without a table names the reds really on the table', () => {
    const on = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, ...COLOURS];
    const before = spotsWith({ 0: { x: -0.8, z: 0 }, 6: { x: 0.2, z: 0.3 } });
    for (const id of [7, 8, 9, 10, 11, 12, 13, 14, 15]) before[id] = { x: 1.2, z: -0.7 + id * 0.06 };
    const rules = rulesAt();
    const v = stroke(rules, 'player', { on, before, firstContact: 6, scratch: true });
    assert.deepEqual(v.ballOn.ids, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    assert.deepEqual(rules.afterFoul('play').ballOn.ids, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
});

test("no 'replace' without the positions to put back", () => {
    const rules = rulesAt();
    const snap = rules.beforeShot('player', tableOf(ALL));
    const v = rules.judge({ shooter: 'player', snapshot: snap, table: tableOf(ALL), potted: [], scratch: false, firstContact: null });
    assert.equal(v.miss, true);
    assert.deepEqual(v.options, ['play', 'playAgain']);
    assert.throws(() => rules.afterFoul('replace'));
});

test('TOUCHING BALL is called only for balls on or that could be on (rule 8(a), (e))', () => {
    // The cue ball comes to rest against a red and the blue; the AI is on a red.
    const cue = { x: 0.3, z: 0.4 };
    const after = spotsWith({ 0: cue, 1: { x: cue.x + 2 * R + 5e-5, z: cue.z }, [BLUE]: { x: cue.x, z: cue.z - 2 * R - 5e-5 } },
                            [YELLOW, GREEN, BROWN, PINK, BLACK]);
    const before = { ...after, 0: { x: -0.6, z: 0.4 } };
    const v = stroke(rulesAt(), 'player', { on: [1, ...COLOURS], before, after, firstContact: 1 });
    assert.equal(v.foul, null);
    assert.deepEqual(v.touchingAll, [1, BLUE]);
    assert.deepEqual(v.touching, [1]);
});

test('a good attempt to escape a snooker is no miss; with a clear path it still is (14(a), (c))', () => {
    const hidden = spotsWith({ 0: { x: -0.3, z: 0 }, 1: { x: 0.5, z: 0 } });
    let v = stroke(rulesAt(), 'player', { on: OPEN_ON, before: hidden, firstContact: BLUE, goodAttempt: true });
    assert.equal(v.penalty, 5);
    assert.equal(v.miss, false);
    v = stroke(rulesAt(), 'player', { on: OPEN_ON, before: hidden, firstContact: BLUE });
    assert.equal(v.miss, true);
    v = stroke(rulesAt(), 'player', { on: OPEN_ON, before: OPEN, goodAttempt: true });
    assert.equal(v.miss, true);
});

/* ---------- Determinism ---------- */

test('the rules never call Math.random', () => {
    const real = Math.random;
    Math.random = () => { throw new Error('Math.random called'); };
    try {
        const rules = new SnookerRules();
        rules.startFrame('player');
        rules.layout(R);
        stroke(rules, 'player', { on: ALL, before: rackWith({ 0: IN_D }), potted: [1], firstContact: 1 });
        const b = blackStage('player', { player: 0, ai: 7 });
        stroke(b, 'player', { on: [BLACK], before: BLACK_ONLY, firstContact: BLACK, potted: [BLACK] });
        isSnookered({ 1: { x: 0, z: 0 } }, [1], { inHand: true });
    } finally {
        Math.random = real;
    }
});
