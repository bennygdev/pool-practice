import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NineBallRules, EightBallRules, lowestOnTable, tableView, rackSpacing, looseSpots,
         nearestFreeSpot } from '../js/match/Rules.js';

const R = 0.05715 / 2;
const FOOT = 2.7432 / 4;
const { S, ROW } = rackSpacing(R);
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

/** A table view with the `on` balls still up, for a game racking `ids`. */
const table = (on, ids) => ids.map(id => ({ id, onTable: on.includes(id) }));
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** A shot context with quiet defaults; each case overrides what it cares about. */
const shot = (over = {}) => ({
  shooter: 'player', potted: [], scratch: false, firstContact: null,
  railAfter: false, breakRailBalls: new Set(), wasBreak: false, snapshot: null, table: null,
  ...over,
});

test('tableView keeps object balls only, as {id, onTable}', () => {
  const balls = [{ id: 0, onTable: true }, { id: 1, onTable: true },
                 { id: 9, onTable: false }, { id: -1, onTable: false }];
  assert.deepEqual(tableView(balls), [{ id: 1, onTable: true }, { id: 9, onTable: false }]);
});

test('lowestOnTable picks the smallest id still up', () => {
  assert.equal(lowestOnTable(NINE, table([3, 9, 5], NINE)), 3);
  assert.equal(lowestOnTable(NINE, table([], NINE)), null);
});

test('9-ball racks a diamond: 1 at the apex on the foot spot, 9 in the middle, 2-8 shuffled', () => {
  const rules = new NineBallRules();
  const { spots, ids } = rules.layout(R, FOOT);
  assert.equal(spots.length, 9);
  assert.equal(ids.length, 9);
  assert.equal(ids[0], 1);
  assert.equal(ids[4], 9);
  assert.deepEqual([...ids].sort((a, b) => a - b), NINE);
  assert.ok(near(spots[0].x, FOOT) && near(spots[0].z, 0));
  // second row: one row back, half a ball either side of the centre line
  assert.ok(near(spots[1].x, FOOT + ROW) && near(spots[1].z, -S / 2));
  assert.ok(near(spots[2].x, FOOT + ROW) && near(spots[2].z, S / 2));
  // the 9's slot is the middle of the third row
  assert.ok(near(spots[4].x, FOOT + 2 * ROW) && near(spots[4].z, 0));
  // the back ball sits on the centre line four rows back
  assert.ok(near(spots[8].x, FOOT + 4 * ROW) && near(spots[8].z, 0));
});

test('9-ball: the lowest ball is the only target and the next lowest follows it', () => {
  const rules = new NineBallRules();
  const t = table([2, 5, 9], NINE);
  assert.deepEqual(rules.targets('player', t), [2]);
  assert.deepEqual(rules.nextTargets('player', t, 2), [5]);
  assert.deepEqual(rules.nextTargets('player', t, 9), []);
  assert.deepEqual(rules.practiceTargets(t), [2]);
  assert.deepEqual(rules.practiceNextTargets(t, 2), [5]);
  assert.deepEqual(rules.beforeShot('player', t), { lowest: 2 });
  assert.equal(rules.tableOpen('ai', true), true);
  assert.equal(rules.tableOpen('ai', false), false);
  assert.deepEqual(rules.targets('player', table([], NINE)), []);
});

test('9-ball hud: next ball and potted list', () => {
  const rules = new NineBallRules();
  assert.deepEqual(rules.hud('player', table([3, 4, 9], NINE)),
                   { next: 3, potted: [1, 2, 5, 6, 7, 8] });
});

test('9-ball verdicts', () => {
  const rules = new NineBallRules();
  const snap = { lowest: 1 };
  const legal = over => rules.judge(shot({ firstContact: 1, snapshot: snap, ...over }));
  let v;

  // a legal pot keeps the turn
  v = legal({ potted: [1] });
  assert.equal(v.foul, null); assert.equal(v.keepTurn, true); assert.equal(v.end, null);
  // a dry shot that reaches a rail passes the turn
  v = legal({ railAfter: true });
  assert.equal(v.foul, null); assert.equal(v.keepTurn, false);
  // a dry shot with no rail is a foul
  v = legal({});
  assert.match(v.foul, /cushion/);
  // wrong ball first, even if it pots
  v = rules.judge(shot({ firstContact: 3, snapshot: snap, potted: [3] }));
  assert.match(v.foul, /wrong ball first/); assert.equal(v.keepTurn, false);
  // hit nothing
  v = rules.judge(shot({ snapshot: snap }));
  assert.match(v.foul, /hit nothing/);
  // a scratch is a foul even with a pot; a 9 that fell goes back up, other balls stay down
  v = legal({ potted: [1, 9], scratch: true });
  assert.match(v.foul, /cue ball/); assert.deepEqual(v.respot, [9]); assert.equal(v.end, null);
  v = legal({ potted: [1, 4], scratch: true });
  assert.deepEqual(v.respot, []);
  // a legal 9 wins, by combination too
  v = legal({ potted: [9] });
  assert.deepEqual(v.end, { winner: 'shooter', detail: 'You potted the 9 ball.' });
  v = rules.judge(shot({ shooter: 'ai', firstContact: 1, snapshot: snap, potted: [1, 9] }));
  assert.deepEqual(v.end, { winner: 'shooter', detail: 'The AI potted the 9 ball.' });
  // the break: a pot or four balls to a cushion makes it legal
  v = legal({ wasBreak: true, potted: [3] });
  assert.equal(v.foul, null); assert.equal(v.keepTurn, true);
  v = legal({ wasBreak: true, breakRailBalls: new Set([2, 3, 4, 5]), railAfter: true });
  assert.equal(v.foul, null); assert.equal(v.keepTurn, false);
  v = legal({ wasBreak: true, breakRailBalls: new Set([2, 3, 4]), railAfter: true });
  assert.match(v.foul, /four balls/);
  // the 9 on the break wins
  v = legal({ wasBreak: true, potted: [9] });
  assert.equal(v.end.winner, 'shooter'); assert.match(v.end.detail, /on the break/);
  // a 9 potted on a foul never wins
  v = rules.judge(shot({ firstContact: 2, snapshot: snap, potted: [9] }));
  assert.equal(v.end, null); assert.deepEqual(v.respot, [9]);
});

const FIFTEEN = [...Array(15)].map((_, i) => i + 1);

test('8-ball racks a triangle with the 8 in the middle and mixed back corners', () => {
  const rules = new EightBallRules();
  const { spots, ids } = rules.layout(R, FOOT);
  assert.equal(spots.length, 15);
  assert.equal(ids.length, 15);
  assert.deepEqual([...ids].sort((a, b) => a - b), FIFTEEN);
  assert.equal(ids[4], 8);                                     // middle of the third row
  const corners = [ids[10], ids[14]].map(id => id < 8 ? 'solid' : 'stripe');
  assert.deepEqual(corners.sort(), ['solid', 'stripe']);        // one of each, either way round
  assert.ok(near(spots[0].x, FOOT) && near(spots[0].z, 0));    // apex on the foot spot
  assert.ok(near(spots[10].x, FOOT + 4 * ROW) && near(spots[10].z, -2 * S));
  assert.ok(near(spots[14].x, FOOT + 4 * ROW) && near(spots[14].z, 2 * S));
});

test('Heyball racks solids and stripes apart: every row alternates, the back row breaks once', () => {
  const rules = new EightBallRules();
  const group = id => id === 8 ? 'eight' : id < 8 ? 'solid' : 'stripe';
  const rows = [[0], [1, 2], [3, 4, 5], [6, 7, 8, 9], [10, 11, 12, 13, 14]];
  const patterns = new Set();
  for (let n = 0; n < 400; n++){
    const { spots, ids } = rules.layout(R, FOOT, true);
    assert.equal(spots.length, 15);
    assert.deepEqual([...ids].sort((a, b) => a - b), FIFTEEN);
    assert.equal(ids[4], 8);
    assert.notEqual(group(ids[10]), group(ids[14]));            // mixed back corners
    const g = ids.map(group);
    const sameInRow = rows.map(r => r.slice(1).filter((k, i) => g[k] !== 'eight' && g[k] === g[r[i]]).length);
    assert.deepEqual(sameInRow, [0, 0, 0, 0, 1]);
    patterns.add(g.join(','));
  }
  assert.equal(patterns.size, 16);                              // every tied pattern turns up
});

test('A random rack moves each ball microns off its spot and never overlaps two', () => {
  const { spots } = new EightBallRules().layout(R, FOOT);
  const moved = new Set();
  for (let n = 0; n < 200; n++){
    const loose = looseSpots(spots, R);
    assert.equal(loose.length, 15);
    loose.forEach((p, i) => {
      const off = Math.hypot(p.x - spots[i].x, p.z - spots[i].z);
      assert.ok(off <= 0.4 * (S - 2 * R) + 1e-12);              // a few microns at most
      moved.add(p.x.toFixed(9) + ',' + p.z.toFixed(9));
      for (let j = 0; j < i; j++){
        assert.ok(Math.hypot(p.x - loose[j].x, p.z - loose[j].z) > 2 * R);
      }
    });
  }
  assert.equal(moved.size, 200 * 15);                           // a different rack every time
});

test('8-ball targets: open table, then the group, then the 8', () => {
  const rules = new EightBallRules();
  assert.deepEqual(rules.targets('player', table(FIFTEEN, FIFTEEN)), FIFTEEN.filter(id => id !== 8));
  assert.equal(rules.tableOpen('ai', false), true);
  rules.groups = { player: 'solid', ai: 'stripe' };
  assert.equal(rules.tableOpen('ai', false), false);
  assert.deepEqual(rules.targets('player', table([1, 2, 8, 9], FIFTEEN)), [1, 2]);
  assert.deepEqual(rules.targets('ai', table([1, 2, 8, 9], FIFTEEN)), [9]);
  assert.deepEqual(rules.targets('player', table([8, 9], FIFTEEN)), [8]);
  assert.deepEqual(rules.beforeShot('player', table([8, 9], FIFTEEN)), { onEight: true });
  assert.deepEqual(rules.beforeShot('player', table([1, 8, 9], FIFTEEN)), { onEight: false });
  // next targets: the rest of the group, then the 8 once it is cleared, nothing after the 8
  assert.deepEqual(rules.nextTargets('player', table([1, 2, 8, 9], FIFTEEN), 1), [2]);
  assert.deepEqual(rules.nextTargets('player', table([1, 8, 9], FIFTEEN), 1), [8]);
  assert.deepEqual(rules.nextTargets('player', table([8, 9], FIFTEEN), 8), []);
  // a practice run-out has no groups: everything is a target, the 8 included
  assert.deepEqual(rules.practiceTargets(table([1, 8, 9], FIFTEEN)), [1, 8, 9]);
  assert.deepEqual(rules.practiceNextTargets(table([1, 8, 9], FIFTEEN), 1), [8, 9]);
  assert.deepEqual(rules.hud('player', table([1, 8, 9], FIFTEEN)),
                   { group: 'solid', potted: [2, 3, 4, 5, 6, 7, 10, 11, 12, 13, 14, 15] });
  rules.reset();
  assert.deepEqual(rules.groups, { player: null, ai: null });
});

test('8-ball verdicts match the old match manager branch for branch', () => {
  const rules = new EightBallRules();
  const open = { onEight: false };
  let v;
  // the 8 ends the game three ways
  v = rules.judge(shot({ potted: [8], firstContact: 1, snapshot: open }));
  assert.deepEqual(v.end, { winner: 'opponent', detail: 'You potted the 8 ball too early.' });
  v = rules.judge(shot({ potted: [8], firstContact: 8, scratch: true, snapshot: { onEight: true } }));
  assert.deepEqual(v.end, { winner: 'opponent', detail: 'You sank the 8 ball but scratched with it.' });
  v = rules.judge(shot({ shooter: 'ai', potted: [8], firstContact: 8, snapshot: { onEight: true } }));
  assert.deepEqual(v.end, { winner: 'shooter', detail: 'The AI cleared up and sank the 8 ball.' });
  // the three fouls
  assert.equal(rules.judge(shot({ scratch: true, firstContact: 1, snapshot: open })).foul, 'cue ball potted');
  assert.equal(rules.judge(shot({ snapshot: open })).foul, 'the cue ball hit nothing');
  assert.equal(rules.judge(shot({ firstContact: 8, snapshot: open })).foul, 'wrong ball first (the 8)');
  // the break: a pot keeps the turn and leaves the table open; a dry break passes
  v = rules.judge(shot({ wasBreak: true, potted: [3], firstContact: 1, snapshot: open }));
  assert.equal(v.keepTurn, true); assert.deepEqual(rules.groups, { player: null, ai: null });
  assert.ok(v.log.includes('Balls off the break — shoot again, table still open'));
  v = rules.judge(shot({ wasBreak: true, firstContact: 1, snapshot: open }));
  assert.equal(v.keepTurn, false); assert.equal(v.foul, null);
  // open table: a dry shot passes, the first pot claims a group
  v = rules.judge(shot({ firstContact: 1, snapshot: open }));
  assert.equal(v.keepTurn, false); assert.equal(v.foul, null);
  v = rules.judge(shot({ shooter: 'ai', potted: [12], firstContact: 12, snapshot: open }));
  assert.equal(v.keepTurn, true); assert.deepEqual(rules.groups, { player: 'solid', ai: 'stripe' });
  assert.ok(v.log.includes('The AI is on stripes'));
  // groups set: wrong group first fouls, own ball keeps, opponent's ball stays down and passes
  assert.equal(rules.judge(shot({ firstContact: 9, snapshot: open })).foul, 'wrong ball first (the 9)');
  v = rules.judge(shot({ potted: [2], firstContact: 2, snapshot: open }));
  assert.equal(v.keepTurn, true); assert.equal(v.foul, null);
  assert.ok(v.log.includes('Nice — shoot again'));
  v = rules.judge(shot({ potted: [9], firstContact: 2, snapshot: open }));
  assert.equal(v.keepTurn, false); assert.equal(v.foul, null);
  assert.ok(v.log.some(l => l.includes("the AI's 9 ball")));
  // on the 8: only the 8 may be struck first
  assert.equal(rules.judge(shot({ firstContact: 9, snapshot: { onEight: true } })).foul, 'wrong ball first (the 9)');
  v = rules.judge(shot({ firstContact: 8, snapshot: { onEight: true } }));
  assert.equal(v.foul, null); assert.equal(v.keepTurn, false);
});

// A scratched pool cue ball comes back on the head spot, or the nearest free
// spot to it (Game.headSpot): the bed's centre limits and the 2 mm clearance
// it keeps from every ball.
const HEAD = { x: -FOOT, z: 0 };
const XMAX = 2.54 / 2 - R - 0.0025, ZMAX = 1.27 / 2 - R;
const GAP = 2 * R + 0.002;
const clearOf = (p, others) => others.every(o => Math.hypot(o.x - p.x, o.z - p.z) >= GAP - 1e-12);

test('nearestFreeSpot gives the spot itself when nothing is in the way', () => {
  assert.deepEqual(nearestFreeSpot(HEAD, [], R, XMAX, ZMAX), HEAD);
  // A ball just clear (touching distance plus the 2 mm) is not in the way.
  const by = [{ x: HEAD.x + GAP, z: 0 }];
  assert.deepEqual(nearestFreeSpot(HEAD, by, R, XMAX, ZMAX), HEAD);
});

test('nearestFreeSpot with a ball on the spot: just clear of it, on the head rail side', () => {
  const on = [{ x: HEAD.x, z: 0 }];
  const p = nearestFreeSpot(HEAD, on, R, XMAX, ZMAX);
  assert.ok(clearOf(p, on));
  const moved = Math.hypot(p.x - HEAD.x, p.z - HEAD.z);
  assert.ok(moved >= GAP && moved < GAP + 0.002, `moved ${moved}`);
  assert.ok(p.x < HEAD.x && Math.abs(p.z) < 1e-9, `${p.x}, ${p.z}`);
});

test('nearestFreeSpot moves away from a ball partly over the spot, by the least it can', () => {
  // A ball a radius toward the foot: the cue ball backs off toward the head rail.
  const by = [{ x: HEAD.x + R, z: 0 }];
  const p = nearestFreeSpot(HEAD, by, R, XMAX, ZMAX);
  assert.ok(clearOf(p, by));
  const moved = Math.hypot(p.x - HEAD.x, p.z - HEAD.z);
  assert.ok(moved >= GAP - R && moved < GAP - R + 0.002, `moved ${moved}`);
  assert.ok(p.x < HEAD.x);
});

test('nearestFreeSpot finds a way out of a ring of balls and keeps to the bed', () => {
  // Six balls round the spot leave no room inside the ring.
  const ring = [0, 1, 2, 3, 4, 5].map(k => ({ x: HEAD.x + 0.06 * Math.cos(k * Math.PI / 3),
                                              z: 0.06 * Math.sin(k * Math.PI / 3) }));
  const p = nearestFreeSpot(HEAD, ring, R, XMAX, ZMAX);
  assert.ok(clearOf(p, ring));
  assert.ok(Math.abs(p.x) <= XMAX && Math.abs(p.z) <= ZMAX);
  // By a rail, with a ball on the spot: never past the cushion line.
  const rail = { x: HEAD.x, z: ZMAX };
  const q = nearestFreeSpot(rail, [{ ...rail }], R, XMAX, ZMAX);
  assert.ok(clearOf(q, [rail]) && Math.abs(q.z) <= ZMAX && Math.abs(q.x) <= XMAX);
});

test('nearestFreeSpot is null when the bed has no room', () => {
  // A bed only a ball wide, with a ball in its middle.
  assert.equal(nearestFreeSpot({ x: 0, z: 0 }, [{ x: 0, z: 0 }], R, 0.01, 0.01), null);
});
