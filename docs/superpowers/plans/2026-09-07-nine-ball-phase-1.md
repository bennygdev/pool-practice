# 9-ball Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Free-practice 9-ball: pure rules objects for both games with unit tests, a "Play 9-ball" rack, the rack strip, aim helpers on the lowest ball, and lesson mode enforcing the 9-ball order. 8-ball practice and the 8-ball match behave exactly as before.

**Architecture:** A new pure module `js/Rules.js` answers the rule questions for both games (rack layout, legal targets, verdicts) with no THREE/cannon/DOM imports, so it is unit-tested under Node. `Game.rack(layout)` becomes generic and gains `spotBall(id)`. `GameState` gets a `rules` field, a `rackGame(rules)` path shared by the 8-ball and 9-ball buttons, a `RackStrip` HUD element, and rules-aware target helpers. The match manager is touched only where it racks; its 8-ball logic is swapped onto the rules object in Phase 2.

**Tech Stack:** Vanilla ES modules in the browser (THREE r137, cannon-es), Python dev server (`python dev_server.py 8139` via `.claude/launch.json`), Node 24 `node --test` for the pure module.

Spec: `docs/superpowers/specs/2026-09-07-nine-ball-design.md`.

## Global Constraints

- **Do not commit.** Ben commits himself after the phase is built and verified. Every task ends with tests/verification, never `git commit`.
- `js/Rules.js` must import nothing from THREE, cannon or the DOM. It must run under `node --test`.
- 8-ball practice and the 8-ball match must behave exactly as today. The 8-ball verdict logic copied into `EightBallRules` keeps its log strings verbatim.
- Ball images are the existing `assets/pool-table/<N>ball.png` files. No new art.
- Physical constants stay where they are: `Ball.RADIUS = 0.05715 / 2`, `Table.LENGTH = 2.7432`, foot spot at `Table.LENGTH / 4`. Rack neighbours are `2 * RADIUS + 0.0001` apart.
- Code comments in this codebase are prose that explains *why*; keep that style. Log strings in existing code use em-dashes and that is fine there.
- Run the browser checks against the `pool-practice-preview` server (port 8139) with the browser tools. The render loop pauses while the browser pane is hidden, so drive the physics with the harness below instead of waiting.

## Shared browser harness

Paste this into the browser JavaScript tool once per page load before any browser check. It steps the game exactly as `Game.render` does, but on demand.

```js
window.__run = function(seconds){
  const g = window.game, FIXED = g.world.fixedTimeStep;
  for (let t = 0; t < seconds; t += FIXED){
    g.gameState.update(FIXED);
    g.world.step(FIXED);
    for (const b of g.balls) b.stepPhysics(FIXED);
    if (g.lagBall.onTable) g.lagBall.stepPhysics(FIXED);
    for (const b of g.balls) b.update(FIXED);
    if (g.lagBall.onTable) g.lagBall.update(FIXED);
  }
};
window.__settle = function(maxSeconds = 12){
  const g = window.game, FIXED = g.world.fixedTimeStep;
  for (let t = 0; t < maxSeconds; t += FIXED){
    window.__run(FIXED);
    if (t > 0.5 && g.balls.every(b => b.fallen || b.isSleeping)) break;
  }
  window.__run(1); // let the settle timers (lesson verdict, match referee) fire
};
window.__shoot = function(dir, impulse, spin = { x: 0, y: 0 }){
  const g = window.game, d = Math.hypot(dir.x, dir.z);
  g.gameState.spinControl.setSpin(spin.x, spin.y);
  g.cueball.forward.set(dir.x / d, 0, dir.z / d);
  g.gameState.fireShot(impulse, 0);
  window.__settle();
};
window.__aimAt = function(id){
  const g = window.game, c = g.cueball.mesh.position;
  const b = g.balls.find(x => x.id === id).mesh.position;
  return { x: b.x - c.x, z: b.z - c.z };
};
window.__table = () => window.game.balls.filter(b => b.id > 0).map(b => ({ id: b.id, on: b.onTable }));
'harness ready';
```

To get onto a practice table from the main menu: `document.getElementById('menuPracticeBtn').click()` after the page has loaded (wait ~4 s for the GLTF).

---

### Task 1: `js/Rules.js` with `NineBallRules` and the shared helpers

**Files:**
- Create: `js/Rules.js`
- Create: `test/rules.test.mjs`

**Interfaces:**
- Produces: `tableView(balls)`, `lowestOnTable(ids, table)`, `rackSpacing(radius)`, `rackRows(rows, radius, footX)`, `class NineBallRules` with `id`, `name`, `ids`, `breakInKitchen`, `requiresRailAfterContact`, `reset()`, `layout(radius, footX) -> {spots, ids}`, `lowest(table)`, `targets(who, table)`, `nextTargets(who, table, potId)`, `practiceTargets(table)`, `practiceNextTargets(table, potId)`, `tableOpen(who, isBreak)`, `beforeShot(who, table) -> {lowest}`, `judge(ctx) -> {foul, end, keepTurn, respot, log}`, `hud(who, table) -> {next, potted}`.
- A **table view** is `[{ id, onTable }]` for object balls. A **verdict** `end` is `null` or `{ winner: 'shooter' | 'opponent', detail }`.

- [ ] **Step 1: Write the failing tests**

Create `test/rules.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NineBallRules, lowestOnTable, tableView, rackSpacing } from '../js/Rules.js';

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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run from the project root:

```bash
node --test test/rules.test.mjs
```

Expected: the run errors with `Cannot find module '.../js/Rules.js'` (every test fails to load).

- [ ] **Step 3: Write `js/Rules.js`**

```js
/**
 * The rules of each game, as plain objects that free practice and the match
 * manager ask four questions of: how to rack, what is legal to hit, what a
 * finished shot means, and what to show on the HUD.
 *
 * Pure JavaScript — no THREE, cannon or DOM — so it runs under `node --test`.
 * Anything that looks at the table takes a "table view": an array of
 * { id, onTable } for the object balls, built with tableView(game.balls).
 */

const SOLIDS = [1, 2, 3, 4, 5, 6, 7];
const STRIPES = [9, 10, 11, 12, 13, 14, 15];

const groupOf = id => id === 8 ? 'eight' : (id < 8 ? 'solid' : 'stripe');
const other = who => who === 'player' ? 'ai' : 'player';
const nameOf = who => who === 'player' ? 'You' : 'The AI';

function shuffle(a){
    for (let i = a.length - 1; i > 0; i--){
        const j = (Math.random() * (i + 1)) | 0;
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/** The plain { id, onTable } list the rules read. Object balls only: the cue
    ball (0) and the AI's lag ball (-1) belong to no rack. */
export function tableView(balls){
    return balls.filter(b => b.id > 0).map(b => ({ id: b.id, onTable: !!b.onTable }));
}

function onTableIds(ids, table){
    return ids.filter(id => table.some(b => b.id === id && b.onTable));
}

function withoutBall(table, id){
    return table.map(b => b.id === id ? { id: b.id, onTable: false } : b);
}

/** Smallest id from `ids` still on the table, or null when none is. */
export function lowestOnTable(ids, table){
    const on = onTableIds(ids, table);
    return on.length ? Math.min(...on) : null;
}

/** Centre-to-centre spacing of a tight rack. Neighbours are a tenth of a
    millimetre apart — 1/570th of a ball, i.e. frozen. The 4 mm gaps a loose
    rack left swallowed the break instead of passing it along the row.

    Not literally zero, and that is deliberate: with the balls exactly tangent
    the solver sees every contact in the same step and resolves the rack as
    one rigid lump, which spreads the balls just as wide but pots almost
    nothing (measured over the same 16 racks at a 150% break: 0.06 balls
    potted per break at 0 mm vs 0.50 at 0.1 mm). A hair of clearance makes
    the blow cascade ball to ball, which is what a real break does. */
export function rackSpacing(radius){
    const S = 2 * radius + 0.0001;
    return { S, ROW: S * Math.sqrt(3) / 2 };
}

/** Rack spots back from the foot spot. `rows` is how many balls each row
    holds, apex first; spots come out in that order, each row from -z to +z.
    The apex sits on the foot spot, mirroring the cue ball's head spot, and
    the rows run back toward the foot cushion. */
export function rackRows(rows, radius, footX){
    const { S, ROW } = rackSpacing(radius);
    const spots = [];
    rows.forEach((n, row) => {
        for (let i = 0; i < n; i++){
            spots.push({ x: footX + row * ROW, z: (i - (n - 1) / 2) * S });
        }
    });
    return spots;
}

/** An empty verdict. `foul` is a reason or null; `end` is null or
    { winner: 'shooter' | 'opponent', detail }; `respot` lists ids to put
    back on the foot spot; `log` is already worded for the game log. */
function verdict(){
    return { foul: null, end: null, keepTurn: false, respot: [], log: [] };
}

/**
 * 9-ball (WPA, minus push-out and the three-foul rule). The lowest ball on
 * the table must be struck first; anything that drops after a legal contact
 * counts, and a legal 9 wins the rack, on the break included.
 */
export class NineBallRules {
    constructor(){
        this.id = '9ball';
        this.name = '9-ball';
        this.ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
        this.breakInKitchen = true;
        this.requiresRailAfterContact = true;
    }

    reset(){}

    /** The diamond: 1 at the apex on the foot spot, 9 in the middle of the
        third row, 2-8 wherever they fall. Slot order is apex first, then each
        row left to right, so slot 4 is the middle of the row of three. */
    layout(radius, footX){
        const spots = rackRows([1, 2, 3, 2, 1], radius, footX);
        const ids = new Array(9);
        ids[0] = 1;
        ids[4] = 9;
        const rest = shuffle([2, 3, 4, 5, 6, 7, 8]);
        for (let i = 0; i < 9; i++) if (ids[i] === undefined) ids[i] = rest.pop();
        return { spots, ids };
    }

    lowest(table){
        return lowestOnTable(this.ids, table);
    }

    /** The only legal ball is the lowest still up. */
    targets(who, table){
        const l = this.lowest(table);
        return l === null ? [] : [l];
    }

    /** After potId drops on a legal shot: the next lowest. Nothing after the
        9 — the rack is over. */
    nextTargets(who, table, potId){
        if (potId === 9) return [];
        return this.targets(who, withoutBall(table, potId));
    }

    practiceTargets(table){ return this.targets('player', table); }
    practiceNextTargets(table, potId){ return this.nextTargets('player', table, potId); }

    /** Only the actual break is a cluster break; a barely-touched rack after
        a foul still has to be played on the 1. */
    tableOpen(who, isBreak){ return isBreak; }

    beforeShot(who, table){
        return { lowest: this.lowest(table) };
    }

    judge({ shooter, potted, scratch, firstContact, railAfter, breakRailBalls, wasBreak, snapshot }){
        const v = verdict();
        const rails = breakRailBalls ? breakRailBalls.size : 0;

        if (scratch) v.foul = 'cue ball potted';
        else if (firstContact === null) v.foul = 'the cue ball hit nothing';
        else if (firstContact !== snapshot.lowest)
            v.foul = `wrong ball first (the ${firstContact}, the ${snapshot.lowest} was on)`;
        else if (wasBreak && !potted.length && rails < 4)
            v.foul = 'fewer than four balls to a cushion on the break';
        else if (!potted.length && !railAfter)
            v.foul = 'no ball reached a cushion after contact';

        if (v.foul){
            // Other balls that fell stay down; only the 9 comes back.
            if (potted.includes(9)){
                v.respot.push(9);
                v.log.push('The 9 ball goes back on the foot spot');
            }
            return v;
        }

        if (potted.includes(9)){
            v.end = { winner: 'shooter',
                      detail: `${nameOf(shooter)} potted the 9 ball${wasBreak ? ' on the break' : ''}.` };
            return v;
        }

        v.keepTurn = potted.length > 0;
        if (v.keepTurn){
            v.log.push(shooter === 'player' ? 'Nice — shoot again' : 'The AI stays at the table');
        }
        return v;
    }

    hud(who, table){
        return { next: this.lowest(table),
                 potted: this.ids.filter(id => !onTableIds([id], table).length) };
    }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

```bash
node --test test/rules.test.mjs
```

Expected: `# pass 6`, `# fail 0`.

---

### Task 2: `EightBallRules` in `js/Rules.js`

**Files:**
- Modify: `js/Rules.js` (append the class)
- Modify: `test/rules.test.mjs` (append tests)

**Interfaces:**
- Consumes: `rackRows`, `onTableIds`, `withoutBall`, `verdict`, `groupOf`, `other`, `nameOf` from Task 1.
- Produces: `class EightBallRules` with the same interface as `NineBallRules` plus `groups` (`{ player, ai }` of `null | 'solid' | 'stripe'`), `groupIds(group)`, `isOnEight(who, table)`, `legalFirstContact(who, id, onEight)`, `beforeShot -> { onEight }`, `hud -> { group, potted }`. `tableOpen(who)` is true while `who` has no group.

- [ ] **Step 1: Append the failing tests**

Add to the import line of `test/rules.test.mjs`: `EightBallRules`. Then append:

```js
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
```

- [ ] **Step 2: Run the tests to verify the new ones fail**

```bash
node --test test/rules.test.mjs
```

Expected: 6 pass, 3 fail with `EightBallRules is not a constructor` (or an import error for the missing export).

- [ ] **Step 3: Append `EightBallRules` to `js/Rules.js`**

```js
/**
 * 8-ball as the match manager has always played it: the table is open after
 * the break, the first pot claims a group, an opponent's ball dropping off a
 * legal hit stays down, and the 8 ends the game whichever way it goes.
 */
export class EightBallRules {
    constructor(){
        this.id = '8ball';
        this.name = '8-ball';
        this.ids = [...SOLIDS, 8, ...STRIPES];
        this.breakInKitchen = false;
        this.requiresRailAfterContact = false;
        this.reset();
    }

    reset(){
        this.groups = { player: null, ai: null };
    }

    /** A legal WPA rack: the 8 in the middle of the third row, a solid and a
        stripe in the two back corners, the other twelve genuinely random, as
        the rules require ("placed at random"). Pros do not rack the same
        pyramid twice; only the constraints repeat. Slots are apex first, so
        the row of three is slots 3-5 and the back row is 10-14. */
    layout(radius, footX){
        const spots = rackRows([1, 2, 3, 4, 5], radius, footX);
        const solids = shuffle([...SOLIDS]);
        const stripes = shuffle([...STRIPES]);
        const ids = new Array(15);
        ids[4] = 8;                              // middle of the third row
        const solidLeft = Math.random() < 0.5;   // which corner each group takes
        ids[10] = solidLeft ? solids.pop() : stripes.pop();
        ids[14] = solidLeft ? stripes.pop() : solids.pop();
        const rest = shuffle([...solids, ...stripes]);
        for (let i = 0; i < 15; i++) if (ids[i] === undefined) ids[i] = rest.pop();
        return { spots, ids };
    }

    groupIds(group){
        return group === 'solid' ? SOLIDS : STRIPES;
    }

    /** Everything but the 8 while the table is open, then the group, then
        the 8 once the group is down. */
    targets(who, table){
        const group = this.groups[who];
        if (!group) return onTableIds([...SOLIDS, ...STRIPES], table);
        const ids = onTableIds(this.groupIds(group), table);
        return ids.length ? ids : onTableIds([8], table);
    }

    nextTargets(who, table, potId){
        if (potId === 8) return [];
        return this.targets(who, withoutBall(table, potId));
    }

    /** A practice run-out has no groups: every ball is fair game, the 8 too. */
    practiceTargets(table){ return onTableIds(this.ids, table); }
    practiceNextTargets(table, potId){ return onTableIds(this.ids, withoutBall(table, potId)); }

    /** The AI may smash a cluster while it has no group yet. */
    tableOpen(who, isBreak){ return !this.groups[who]; }

    isOnEight(who, table){
        const group = this.groups[who];
        return !!group && onTableIds(this.groupIds(group), table).length === 0;
    }

    beforeShot(who, table){
        return { onEight: this.isOnEight(who, table) };
    }

    /** Was `id` a legal first contact? Open table: anything but the 8. On
        the 8: only the 8. Otherwise the shooter's own group. `onEight` is
        the shooter's status when the shot began. */
    legalFirstContact(who, id, onEight){
        const group = this.groups[who];
        if (!group) return id !== 8;
        if (onEight) return id === 8;
        return groupOf(id) === group;
    }

    judge({ shooter, potted, scratch, firstContact, wasBreak, snapshot }){
        const v = verdict();
        const you = shooter === 'player';
        const name = nameOf(shooter);
        const opp = other(shooter);

        // The 8 ball ends the game whichever way it went down.
        if (potted.includes(8)){
            if (!snapshot.onEight){
                v.end = { winner: 'opponent', detail: `${name} potted the 8 ball too early.` };
            } else if (scratch){
                v.end = { winner: 'opponent', detail: `${name} sank the 8 ball but scratched with it.` };
            } else {
                v.end = { winner: 'shooter', detail: `${name} cleared up and sank the 8 ball.` };
            }
            return v;
        }

        // Fouls: a scratch, a whiff, or the wrong ball first.
        if (scratch) v.foul = 'cue ball potted';
        else if (firstContact === null) v.foul = 'the cue ball hit nothing';
        else if (!this.legalFirstContact(shooter, firstContact, snapshot.onEight))
            v.foul = `wrong ball first (the ${firstContact})`;
        if (v.foul) return v;

        if (wasBreak){
            // Pots off the break keep the turn but leave the table open.
            if (potted.length){
                v.keepTurn = true;
                v.log.push(you ? 'Balls off the break — shoot again, table still open'
                               : 'The AI potted off the break and stays at the table');
            }
            return v;
        }

        if (!this.groups.player){
            // Open table: the first ball potted claims that group.
            const first = potted[0];
            if (first !== undefined){
                const g = groupOf(first);
                this.groups[shooter] = g;
                this.groups[opp] = g === 'solid' ? 'stripe' : 'solid';
                v.log.push(`${name} ${you ? 'are' : 'is'} on ${g}s`);
                v.keepTurn = true;
            }
            return v;
        }

        // WPA: an opponent's ball dropping off a legal hit is no foul and
        // stays down; only whether one of the shooter's OWN balls fell
        // decides who shoots next — the 8 was already judged above.
        const own = this.groups[shooter];
        const oppGroup = this.groups[opp];
        const gifted = potted.find(id => groupOf(id) === oppGroup);
        if (gifted !== undefined){
            v.log.push(you ? `You sank the AI's ${gifted} ball — it stays down`
                           : `The AI sank your ${gifted} ball for you`);
        }
        if (potted.some(id => groupOf(id) === own)){
            v.keepTurn = true;
            v.log.push(you ? 'Nice — shoot again' : 'The AI stays at the table');
        }
        return v;
    }

    hud(who, table){
        return { group: this.groups[who],
                 potted: this.ids.filter(id => !onTableIds([id], table).length) };
    }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

```bash
node --test test/rules.test.mjs
```

Expected: `# pass 9`, `# fail 0`.

---

### Task 3: `Game.rack(layout)` and `Game.spotBall(id)`, callers switched

**Files:**
- Modify: `js/Game.js` (imports at top; `rackSpots`, `rackOrder`, `rack` around lines 232-289; `createBalls` around line 464)
- Modify: `js/MatchManager.js:291-297` (`startBreak`)
- Modify: `js/GameState.js` (imports; `resetTable` around lines 683-717)

**Interfaces:**
- Consumes: `EightBallRules.layout(radius, footX)`, `NineBallRules.layout` from Tasks 1-2.
- Produces: `Game.rack(layout)` where `layout` is `{ spots, ids }`; `Game.spotBall(id) -> { x, z }`; `GameState.resetTable(setup = 'rack', rules = null)` which sets `this.rules` (an `EightBallRules` by default for `'rack'`, `null` for `'empty'`); `MatchManager.startBreak` racks with `this.gameState.rules`.

- [ ] **Step 1: Replace the rack code in `js/Game.js`**

Add the import after the `WALL_X, WALL_Z` import line:

```js
import { EightBallRules } from './Rules.js';
```

Delete the three methods `rackSpots()`, `rackOrder()` and `rack()` (from the comment `/** The 15 rack positions, in the slot order...` through the end of `rack()`), and put these two in their place:

```js
    /** Rack from a rules layout: `layout.ids[i]` goes on `layout.spots[i]`.
        Object balls the layout doesn't mention come off the table (9-ball
        leaves the 10-15 in the box). The racked positions become each ball's
        reset position, so anything that rewinds the table returns to this
        rack. Cue ball back on the head spot. */
    rack(layout) {
        const placed = new Set(layout.ids);
        layout.ids.forEach((id, i) => {
            const ball = this.balls.find(b => b.id === id);
            ball.startPosition.set(layout.spots[i].x, Ball.RADIUS, layout.spots[i].z);
            ball.reset();
        });
        for (const ball of this.balls) {
            if (ball.id > 0 && !placed.has(ball.id)) ball.removeFromTable();
        }
        this.cueball.reset();
        if (this.lagBall) this.lagBall.removeFromTable();

        //if camera is looking away from the table, reset the camera
        if (this.camera.position.x > 0) this.camera.position.set(-3, 1.5, 0);
    }

    /** Put a ball back on the foot spot — 9-ball's respot after a foul. If
        the spot is taken the ball goes on the long string as close to it as
        it fits, toward the foot rail first (WPA 1.5), then toward the head. */
    spotBall(id) {
        const ball = this.balls.find(b => b.id === id);
        const R = Ball.RADIUS;
        const footX = Table.LENGTH / 4;
        const clear = x => this.balls.every(b => b === ball || !b.onTable ||
            Math.hypot(b.mesh.position.x - x, b.mesh.position.z) >= 2 * R + 0.002);
        let x = footX;
        while (!clear(x) && x + R / 2 <= WALL_X) x += R / 2;
        if (!clear(x)) {
            x = footX;
            while (!clear(x) && x - R / 2 >= -WALL_X) x -= R / 2;
        }
        ball.placeAt(x, 0);
        return { x, z: 0 };
    }
```

In `createBalls()`, replace `this.rack();` with:

```js
        this.rack(new EightBallRules().layout(Ball.RADIUS, Table.LENGTH / 4));
```

- [ ] **Step 2: Switch `MatchManager.startBreak`**

In `js/MatchManager.js`, `startBreak(who)`, replace `this.game.rack();` with:

```js
        this.game.rack(this.gameState.rules.layout(Ball.RADIUS, Table.LENGTH / 4));
```

(`Ball` and `Table` are already imported there.)

- [ ] **Step 3: Give `GameState.resetTable` the rules**

In `js/GameState.js` add these imports after the `trackAction` import:

```js
import { EightBallRules } from './Rules.js';
import { Ball } from './Ball.js';
import { Table } from './Table.js';
```

In the constructor, right after `this.matchManager = new MatchManager(game, this);`, add:

```js
      // The rules of the game on the table: null on a bare sandbox table, an
      // EightBallRules / NineBallRules after a rack (practice or match). Free
      // practice asks it which ball is next; the match manager asks it
      // everything. Set by resetTable.
      this.rules = null;
```

Replace the head of `resetTable` — its signature and the `if (setup === 'empty')` block — so it reads:

```js
    /** Clean slate shared by every mode. `setup` is 'rack' for a full rack of
        `rules` (an EightBallRules when none is given) or 'empty' for a bare
        table you populate yourself. */
    resetTable(setup = 'rack', rules = null){
      if (this.placeMode) this.exitPlaceMode();
      if (this.templatesOpen) this.closeTemplates();
      this.leaveCam();
      this.matchManager.abort();
      this.breakPending = false;
      if (setup === 'empty'){
        this.rules = null;
        this.game.clearTable();
        this.ballsOnTable = [];
      } else {
        this.rules = rules || new EightBallRules();
        // A fresh, legal, differently-ordered rack each time.
        this.game.rack(this.rules.layout(Ball.RADIUS, Table.LENGTH / 4));
        this.ballsOnTable = this.rules.ids.slice();
      }
```

The rest of `resetTable` (from `this.spinControl.setSpin(0, 0);` on) is unchanged.

- [ ] **Step 4: Unit tests still pass**

```bash
node --test test/rules.test.mjs
```

Expected: `# pass 9`.

- [ ] **Step 5: Browser check — 8-ball rack and match still rack, `spotBall` slides off an occupied spot**

Start the preview (`pool-practice-preview`), open the page, wait for the loading bar, paste the harness, then run:

```js
const g = window.game, gs = g.gameState, R = 0.05715 / 2, FOOT = 2.7432 / 4;
document.getElementById('menuPracticeBtn').click();
gs.rack8Ball();
const up = __table().filter(b => b.on).length;
const apex = g.balls.find(b => b.id > 0 && Math.abs(b.mesh.position.x - FOOT) < 1e-6 && Math.abs(b.mesh.position.z) < 1e-6);
const eight = g.balls.find(b => b.id === 8);
const eightRow = (eight.mesh.position.x - FOOT) / ((2 * R + 0.0001) * Math.sqrt(3) / 2);
g.clearTable();
g.balls.find(b => b.id === 1).placeAt(FOOT, 0);
const slid = g.spotBall(9);
g.balls.find(b => b.id === 1).removeFromTable();
const free = g.spotBall(2);
({ up, apexIsBall: !!apex, eightRow: +eightRow.toFixed(2),
   slidX: +slid.x.toFixed(4), expectSlid: +(FOOT + 2.5 * R).toFixed(4),
   freeX: +free.x.toFixed(4), expectFree: +FOOT.toFixed(4), nineUp: g.balls.find(b => b.id === 9).onTable });
```

Expected: `up: 15`, `apexIsBall: true`, `eightRow: 2`, `slidX === expectSlid` (0.7572), `freeX === expectFree` (0.6858), `nineUp: true`.

Then the match:

```js
const g = window.game, gs = g.gameState;
gs.exitToMenu();
document.getElementById('lagChk').checked = false;
gs.startMatch('easy');
({ up: __table().filter(b => b.on).length, isBreak: gs.matchManager.isBreak, turn: gs.matchManager.turn,
   cueAtHead: Math.abs(g.cueball.mesh.position.x + 2.7432 / 4) < 1e-6, rules: gs.rules.id });
```

Expected: `up: 15`, `isBreak: true`, `turn: 'player'`, `cueAtHead: true`, `rules: '8ball'`. Then `gs.exitToMenu()`.

---

### Task 4: The rack strip element

**Files:**
- Create: `js/RackStrip.js`
- Modify: `index.html` (after the `#matchHud` block)
- Modify: `css/styles.css` (append)

**Interfaces:**
- Produces: `class RackStrip { constructor(el); render(table, lowest); show(); hide(); }` where `table` is a table view and `lowest` an id or null. Elements: `#rackStrip > span.stripBall[data-id]` with classes `potted` / `next`.

- [ ] **Step 1: Write `js/RackStrip.js`**

```js
/**
 * The 9-ball rack strip: the nine balls in order across the top of the
 * screen, potted ones greyed out with a cross, the lowest ball still on the
 * table ringed as the one to hit next. Free practice and the match both
 * feed it a table view (see Rules.tableView) and the lowest id.
 */
class RackStrip {
    constructor(el){
        this.el = el;
        this.icons = new Map();
        this.build();
    }

    /** The nine icons, built once; render() only flips their classes. The
        ball art is the same file the catalogue drawer shows. */
    build(){
        this.el.innerHTML = '';
        for (let id = 1; id <= 9; id++){
            const icon = document.createElement('span');
            icon.className = 'stripBall';
            icon.dataset.id = id;
            icon.innerHTML =
                `<img src="/assets/pool-table/${id}ball.png" alt="${id} ball" draggable="false">` +
                `<span class="stripNext">next</span>`;
            this.el.appendChild(icon);
            this.icons.set(id, icon);
        }
    }

    render(table, lowest){
        for (const [id, icon] of this.icons){
            const entry = table.find(b => b.id === id);
            icon.classList.toggle('potted', !entry || !entry.onTable);
            icon.classList.toggle('next', id === lowest);
        }
    }

    show(){ this.el.classList.remove('hide'); }
    hide(){ this.el.classList.add('hide'); }
}

export { RackStrip };
```

- [ ] **Step 2: Add the element to `index.html`**

Directly after the closing `</div>` of `<div id="matchHud" class="hide">…</div>`, add:

```html
    <!-- 9-ball rack strip: the nine balls in order, potted ones greyed out,
         the lowest still up ringed as the ball to hit next. Practice and
         match alike; GameState.refreshStrip drives it. -->
    <div id="rackStrip" class="hide"></div>
```

- [ ] **Step 3: Append the styles to `css/styles.css`**

```css
/* ---- 9-ball rack strip: the nine in order, potted greyed, lowest ringed ---- */
#rackStrip{
  position: absolute;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: 8px;
  padding: 6px 12px 18px;
  border-radius: 28px;
  background: rgba(20, 20, 20, 0.6);
  z-index: 12;
}
/* Under the two player panels in a match. */
body.match #rackStrip{ top: 90px; }

.stripBall{
  position: relative;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.25);
  box-sizing: border-box;
  transition: transform 0.2s, opacity 0.2s;
}
.stripBall img{
  width: 100%;
  height: 100%;
  border-radius: 50%;
  display: block;
  object-fit: cover;
  pointer-events: none;
}
.stripBall.potted{
  filter: grayscale(1);
  opacity: 0.35;
}
.stripBall.potted::after{
  content: '\2715';
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: 18px;
  font-weight: 700;
  text-shadow: 0 0 3px #000;
}
.stripBall.next{
  border-color: #ffd54a;
  box-shadow: 0 0 10px #ffd54a;
  transform: scale(1.12);
}
.stripBall .stripNext{
  display: none;
  position: absolute;
  left: 50%;
  top: 100%;
  transform: translateX(-50%);
  margin-top: 2px;
  font-size: 9px;
  letter-spacing: 1px;
  text-transform: uppercase;
  color: #ffd54a;
  text-shadow: 0 0 3px #000;
}
.stripBall.next .stripNext{ display: block; }

@media (max-width: 700px) {
  #rackStrip{ gap: 5px; padding: 4px 8px 15px; }
  body.match #rackStrip{ top: 118px; }
  .stripBall{ width: 28px; height: 28px; }
  .stripBall.potted::after{ font-size: 14px; }
}
```

- [ ] **Step 4: Browser check — the strip renders potted and next states**

Reload the page (the CSS and HTML changed), then:

```js
const { RackStrip } = await import('/js/RackStrip.js');
const el = document.getElementById('rackStrip');
const strip = new RackStrip(el);
strip.render([1,2,3,4,5,6,7,8,9].map(id => ({ id, onTable: id !== 1 && id !== 3 })), 2);
strip.show();
({ count: el.children.length,
   potted: [...el.querySelectorAll('.stripBall.potted')].map(e => e.dataset.id),
   next: el.querySelector('.stripBall.next').dataset.id,
   display: getComputedStyle(el).display,
   imgs: [...el.querySelectorAll('img')].every(i => i.getAttribute('src').endsWith('ball.png')) });
```

Expected: `count: 9`, `potted: ['1', '3']`, `next: '2'`, `display: 'flex'`, `imgs: true`. Take a screenshot to confirm the 9 is gold with a stripe, the 1 and 3 are greyed with crosses, and the 2 is ringed with "NEXT" under it. Then `strip.hide()`.

---

### Task 5: "Play 9-ball" in free practice with the strip

**Files:**
- Modify: `index.html` (sidebar button after `#playBtn`; help list)
- Modify: `js/GameUI.js` (`showPracticeHud`, `showMatchHud`, `hideAllHud`)
- Modify: `js/GameState.js` (imports; constructor hooks; `resetTable`; `startPractice`; `rack8Ball`; `emptyTable`; `applyTemplate`; `restoreState`; `exitToMenu`; `coloredBallEnteredHole`)

**Interfaces:**
- Consumes: `NineBallRules`, `EightBallRules`, `tableView` (Tasks 1-2); `RackStrip` (Task 4); `resetTable(setup, rules)` (Task 3).
- Produces: `GameState.rackGame(rules)`, `rack9Ball()`, `rackAgain()`, `refreshStrip()`, `practiceGame` (`'8ball' | '9ball'`), `this.strip` (a `RackStrip`). Button `#play9Btn`.

- [ ] **Step 1: The button and help line in `index.html`**

After `<button type="button" id="playBtn" class="hide">Play 8-ball</button>` add:

```html
      <button type="button" id="play9Btn" class="hide">Play 9-ball</button>
```

In the `#help` list, replace the line

```html
        <li>Balls — set up a shot: add any ball from the drawer, drag balls to place them; Play 8-ball racks a full pyramid</li>
```

with

```html
        <li>Balls — set up a shot: add any ball from the drawer, drag balls to place them; Play 8-ball racks a full pyramid, Play 9-ball racks the diamond</li>
        <li>9-ball — the strip across the top shows the nine in order: greyed ones are down, the ringed one is next. Run them in order; the rack ends when the 9 drops. With Lesson on, hitting the wrong ball first rewinds the table</li>
```

- [ ] **Step 2: Show and hide it in `js/GameUI.js`**

In `showPracticeHud()`, after `this.show('playBtn');` add:

```js
    this.show('play9Btn');
```

In `showMatchHud()`, after `this.hide('playBtn');` add:

```js
    this.hide('play9Btn');
    this.hide('rackStrip');
```

In `hideAllHud()`, add `'play9Btn'` after `'playBtn'` and `'rackStrip'` after `'matchHud'` in the id list.

- [ ] **Step 3: Wire the game state**

In `js/GameState.js`, change the Rules import to:

```js
import { EightBallRules, NineBallRules, tableView } from './Rules.js';
import { RackStrip } from './RackStrip.js';
```

In the constructor, directly after the `this.rules = null;` block from Task 3, add:

```js
      // Which game "Play again" re-racks.
      this.practiceGame = '8ball';
      // The 9-ball strip across the top: the nine in order, potted greyed,
      // the lowest still up ringed as next. refreshStrip keeps it honest.
      this.strip = new RackStrip(document.getElementById('rackStrip'));
```

Add the button hook next to the existing `playBtn` one:

```js
      document.getElementById('play9Btn').onclick = this.rack9Ball.bind(this);
```

and change the `playAgainBtn` hook from `this.rack8Ball.bind(this)` to:

```js
      document.getElementById('playAgainBtn').onclick = this.rackAgain.bind(this);
```

In `resetTable`, after the `if (setup === 'empty'){ … } else { … }` block, add:

```js
      this.refreshStrip();
```

Replace `rack8Ball()` with these three methods:

```js
    /** Rack `rules` and break as usual — the shared path behind the Play
        8-ball and Play 9-ball buttons. */
    rackGame(rules){
      this.resetTable('rack', rules);
      this.practiceGame = rules.id;
      this.practiceMode = 'rack';
      this.breakPending = true;
      this.state = 'playing';
      this.ui.showPracticeHud();
      this.ui.log(rules.id === '9ball'
        ? '9-ball racked — 1 at the front, 9 in the middle. Break, then run them in order'
        : '8-ball racked (fresh WPA order) — line up your break!');
      this.ui.log(this.timedBreak
        ? 'Timed break: stop the needle in the zones — up to 200%'
        : 'Break shot: the power bar opens up to 150%');
      trackAction('practice');
    }

    rack8Ball(){ this.rackGame(new EightBallRules()); }

    rack9Ball(){ this.rackGame(new NineBallRules()); }

    /** "Play again" on the cleared banner: the same game, freshly racked. */
    rackAgain(){
      this.rackGame(this.practiceGame === '9ball' ? new NineBallRules() : new EightBallRules());
    }
```

In `startPractice()`, change the log line to:

```js
      this.ui.log('Empty table — tap "Balls" to set up a shot, or "Play 8-ball" / "Play 9-ball" to rack.');
```

In `emptyTable()`, after `this.ballsOnTable = [];` add:

```js
      this.rules = null;
      this.refreshStrip();
```

In `applyTemplate(t)`, after `this.practiceMode = 'sandbox';` add:

```js
      this.rules = null;
      this.refreshStrip();
```

At the end of `restoreState(s)` (after the `if (this.state === 'cleared')…` line) add:

```js
      this.refreshStrip();
```

In `exitToMenu()`, after `this.coach = null;` add:

```js
      this.rules = null;
      this.strip.hide();
```

Add the strip refresher next to `refreshCatalog`:

```js
    /** Keep the 9-ball strip matching the table. Only 9-ball has a strip;
        any other table hides it. */
    refreshStrip(){
      if (!this.rules || this.rules.id !== '9ball'){
        this.strip.hide();
        return;
      }
      const table = tableView(this.game.balls);
      this.strip.render(table, this.rules.lowest(table));
      this.strip.show();
    }
```

In `coloredBallEnteredHole(id)`, replace everything from `if (this.placeMode) this.refreshCatalog();` to the end of the method with:

```js
      if (this.placeMode) this.refreshCatalog();
      this.refreshStrip();

      // Sandbox practice has no "clear the table" goal — you set up whatever
      // shots you like — so only a rack shows the cleared banner.
      if (this.practiceMode !== 'rack'){
        this.ui.log(`${id} ball pocketed`);
        return;
      }

      // 9-ball: the rack is over when the 9 drops, whatever else is still up.
      // Order isn't enforced here (lesson mode does that), so an early 9
      // simply ends the rack.
      if (this.rules && this.rules.id === '9ball'){
        if (id === 9){
          this.state = 'cleared';
          this.ui.showMessage('Rack finished!', '9 ball potted',
                              ['playAgainBtn', 'msgMenuBtn']);
        } else {
          const next = this.rules.lowest(tableView(this.game.balls));
          this.ui.log(`${id} ball pocketed — the ${next} is next`);
        }
        return;
      }

      this.ui.log(`${id} ball pocketed — ${this.ballsOnTable.length} to go`);

      if (this.ballsOnTable.length === 0) {
        this.state = 'cleared';
        this.ui.showMessage('Table cleared!', 'Nice shooting!',
                            ['playAgainBtn', 'msgMenuBtn']);
      }
```

- [ ] **Step 4: Unit tests still pass**

```bash
node --test test/rules.test.mjs
```

Expected: `# pass 9`.

- [ ] **Step 5: Browser check — rack, strip, pots, the 9 ends the rack, Play again re-racks 9-ball**

Reload, paste the harness, then:

```js
const g = window.game, gs = g.gameState;
document.getElementById('menuPracticeBtn').click();
document.getElementById('play9Btn').click();
const el = document.getElementById('rackStrip');
const before = { up: __table().filter(b => b.on).map(b => b.id), stripShown: !el.classList.contains('hide'),
  next: el.querySelector('.stripBall.next').dataset.id, rules: gs.rules.id, breakPending: gs.breakPending };
// Pot the 1 by hand: take it off the way a pocket does.
g.balls.find(b => b.id === 1).onEnterHole();
const afterOne = { next: el.querySelector('.stripBall.next').dataset.id,
  potted: [...el.querySelectorAll('.stripBall.potted')].map(e => e.dataset.id), state: gs.state };
g.balls.find(b => b.id === 9).onEnterHole();
const afterNine = { state: gs.state, banner: document.querySelector('#message h1').textContent,
  bannerShown: !document.getElementById('message').classList.contains('hide') };
document.getElementById('playAgainBtn').click();
const again = { rules: gs.rules.id, up: __table().filter(b => b.on).length, state: gs.state,
  next: el.querySelector('.stripBall.next').dataset.id };
({ before, afterOne, afterNine, again, lastLogs: [...document.querySelectorAll('#gamelog li')].slice(-4).map(li => li.textContent) });
```

Expected: `before.up` is `[1..9]`, `stripShown: true`, `next: '1'`, `rules: '9ball'`, `breakPending: true`. `afterOne.next: '2'`, `potted: ['1']`, `state: 'playing'`, and a log line "1 ball pocketed — the 2 is next". `afterNine.state: 'cleared'`, `banner: 'Rack finished!'`, `bannerShown: true`. `again.rules: '9ball'`, `up: 9`, `state: 'playing'`, `next: '1'`.

Then confirm 8-ball practice is untouched and the strip hides on the sandbox:

```js
const g = window.game, gs = g.gameState, el = document.getElementById('rackStrip');
document.getElementById('playBtn').click();
const eight = { rules: gs.rules.id, up: __table().filter(b => b.on).length, stripHidden: el.classList.contains('hide') };
document.getElementById('clearBtn').click();
const cleared = { rules: gs.rules, stripHidden: el.classList.contains('hide') };
({ eight, cleared });
```

Expected: `eight: { rules: '8ball', up: 15, stripHidden: true }`, `cleared: { rules: null, stripHidden: true }`. Take a screenshot with the 9-ball rack on the table showing the strip at the top.

---

### Task 6: Aim helpers and the coach target the lowest ball

**Files:**
- Modify: `js/GameState.js` (`aimedBall`, `adviceContext`; two new helpers)
- Modify: `js/ShotAdvisor.js:83` (`choosePosition` signature) and `:398-413` (`advise`)

**Interfaces:**
- Consumes: `rules.practiceTargets(table)`, `rules.practiceNextTargets(table, potId)`, `tableView`.
- Produces: `GameState.practiceTargets() -> Ball[]`, `GameState.practiceNextFor(ball) -> Ball[]`; `adviceContext()` gains `nextFor(ball)`; `ShotAdvisor.choosePosition(shot, targets, style, nextBalls = null)`.

- [ ] **Step 1: The two helpers and `aimedBall` in `js/GameState.js`**

Add next to `adviceContext`:

```js
    /** The balls free practice counts as targets: everything on the bed in
        the sandbox or an 8-ball run-out, only the lowest in 9-ball — so the
        A key, ghost ball, parallel aim and coach all point at the ball the
        game says is next. */
    practiceTargets(){
      const balls = this.game.balls.filter(b => b.id !== 0 && b.onTable && !b.fallen);
      if (!this.rules) return balls;
      const ids = this.rules.practiceTargets(tableView(this.game.balls));
      return balls.filter(b => ids.includes(b.id));
    }

    /** What is on after `ball` drops — where the coach plays position to. */
    practiceNextFor(ball){
      const balls = this.game.balls.filter(b => b.id !== 0 && b.onTable && !b.fallen && b !== ball);
      if (!this.rules) return balls;
      const ids = this.rules.practiceNextTargets(tableView(this.game.balls), ball.id);
      return balls.filter(b => ids.includes(b.id));
    }
```

In `aimedBall()`, replace

```js
      const legal = this.matchManager.active
        ? this.matchManager.targetsFor('player')
        : this.game.balls;
```

with

```js
      const legal = this.matchManager.active
        ? this.matchManager.targetsFor('player')
        : this.practiceTargets();
```

In `adviceContext()`, replace the practice return with:

```js
        return {
            targets: this.practiceTargets(),
            opponents: [],
            tableOpen: false,
            matchPlay: false,
            nextFor: ball => this.practiceNextFor(ball),
        };
```

- [ ] **Step 2: Let the advisor take the next balls directly**

In `js/ShotAdvisor.js`, change the `choosePosition` signature to

```js
    choosePosition(shot, targets, style, nextBalls = null){
```

and replace the block

```js
        // What's left to shoot at after this ball drops (the 8 when it was
        // the last of the group) — position play aims at that.
        let next = targets.filter(b => b !== shot.ball && !b.fallen);
        if (!next.length && shot.ball.id !== 8){
            const eight = this.game.balls.find(b => b.id === 8 && !b.fallen);
            if (eight) next = [eight];
        }
```

with

```js
        // What's left to shoot at after this ball drops — position play aims
        // at that. Callers that know the rules pass it in (9-ball: the next
        // lowest); otherwise fall back to the 8-ball reading: any other
        // target, then the 8 once the group is down.
        let next;
        if (nextBalls){
            next = nextBalls.filter(b => !b.fallen);
        } else {
            next = targets.filter(b => b !== shot.ball && !b.fallen);
            if (!next.length && shot.ball.id !== 8){
                const eight = this.game.balls.find(b => b.id === 8 && !b.fallen);
                if (eight) next = [eight];
            }
        }
```

In `advise(ctx)`, change the destructuring to

```js
        const { targets, opponents = [], matchPlay = false, tableOpen = false, nextFor = null } = ctx;
```

and the position line to

```js
        const position = pot
            ? this.choosePosition(pot, targets, 'full', nextFor ? nextFor(pot.ball) : null)
            : null;
```

- [ ] **Step 3: Browser check — helpers and coach on the 1, position on the 2**

Reload, paste the harness, then:

```js
const g = window.game, gs = g.gameState;
document.getElementById('menuPracticeBtn').click();
document.getElementById('play9Btn').click();
// Open the rack out by hand so there is a real pot on the 1 and a next ball.
g.clearTable();
g.cueball.placeAt(-0.6, 0);
g.balls.find(b => b.id === 1).placeAt(0.3, 0.25);
g.balls.find(b => b.id === 2).placeAt(-0.9, -0.4);
g.balls.find(b => b.id === 5).placeAt(0.0, -0.3);
gs.breakPending = false;
const aimed = gs.aimedBall().id;
const ctx = gs.adviceContext();
const advice = gs.advisor.advise(ctx);
({ aimed, targets: ctx.targets.map(b => b.id), nextForOne: ctx.nextFor(ctx.targets[0]).map(b => b.id),
   adviceBall: advice.shot ? advice.shot.ball.id : null, headline: advice.headline,
   positionNext: advice.position && advice.position.next ? advice.position.next.ball.id : null });
```

Expected: `aimed: 1` (whatever the camera faces), `targets: [1]`, `nextForOne: [2]`, `adviceBall: 1`, headline names the 1 ball, `positionNext` is `2` or `null` (never `5` or `8`).

Then the 8-ball run-out keeps every ball, the 8 included:

```js
const g = window.game, gs = g.gameState;
document.getElementById('playBtn').click();
const ids = gs.practiceTargets().map(b => b.id);
({ count: ids.length, hasEight: ids.includes(8) });
```

Expected: `count: 15`, `hasEight: true`.

---

### Task 7: Lesson mode enforces the order; `respot(id)`

**Files:**
- Modify: `js/GameState.js` (constructor; `fireShot` around line 1447; `updateLesson` around line 975; new `respot`)

**Interfaces:**
- Consumes: `game.spotBall(id)` (Task 3), `refreshStrip()` (Task 5), `rules.lowest(table)`.
- Produces: `GameState.respot(id)`; `lessonLowest` (id or null).

- [ ] **Step 1: Track the lowest ball at the strike**

In the constructor, after `this.lessonSettle = 0;` add:

```js
      // 9-ball lesson: the lowest ball when the shot was struck. The cue ball
      // had to touch it first or the shot is rewound like a miss.
      this.lessonLowest = null;
```

In `fireShot`, inside the `if (this.lessonActive){ … }` block, after `this.lessonSettle = 0.35;` add:

```js
        this.lessonLowest = this.rules && this.rules.id === '9ball'
          ? this.rules.lowest(tableView(this.game.balls)) : null;
```

- [ ] **Step 2: Judge the order in `updateLesson`**

Replace

```js
      this.lessonPending = false;
      const success = this.lessonPotted > 0 && !this.lessonScratch;
      if (success){
        if (this.ballsOnTable.length === 0){
```

with

```js
      this.lessonPending = false;
      // 9-ball: the order is part of the lesson — the lowest ball at the
      // strike had to be the first thing the cue ball touched.
      const wrongBall = this.lessonLowest !== null &&
                        this.game.cueball.firstContactId !== this.lessonLowest;
      const success = this.lessonPotted > 0 && !this.lessonScratch && !wrongBall;
      if (success){
        if (this.ballsOnTable.length === 0 || this.state === 'cleared'){
```

and replace the failure branch

```js
      } else {
        this.restoreState(this.lessonSnapshot);
        this.ui.log(this.lessonScratch ? 'Scratch — back to the start.'
                                       : 'Missed — table rewound, try again.');
      }
```

with

```js
      } else {
        const why = this.lessonScratch ? 'Scratch — back to the start.'
                  : wrongBall ? `Wrong ball first — the ${this.lessonLowest} was on. Table rewound.`
                  : 'Missed — table rewound, try again.';
        this.restoreState(this.lessonSnapshot);
        this.ui.log(why);
      }
```

- [ ] **Step 3: Add `respot`**

Next to `refreshStrip`:

```js
    /** Put a potted ball back on the foot spot (9-ball's respot of the 9
        after a foul) and count it as on the table again. */
    respot(id){
      this.game.spotBall(id);
      if (!this.ballsOnTable.includes(id)) this.ballsOnTable.push(id);
      this.refreshStrip();
      if (this.placeMode) this.refreshCatalog();
    }
```

- [ ] **Step 4: Browser check — a wrong-ball pot rewinds, a right-ball pot keeps, respot works**

Reload, paste the harness, then set up a straight pot of the 2 into the head-right corner while the 1 sits elsewhere:

```js
const g = window.game, gs = g.gameState;
document.getElementById('menuPracticeBtn').click();
document.getElementById('play9Btn').click();
gs.breakPending = false;
g.cueball.placeAt(-0.6, -0.07);
g.balls.find(b => b.id === 2).placeAt(-1.1, 0.42);
g.balls.find(b => b.id === 1).placeAt(0.2, -0.4);
if (!gs.lessonMode) gs.toggleLesson();
gs.recaptureLesson();
__shoot(__aimAt(2), 0.5);
const two = g.balls.find(b => b.id === 2);
({ lessonActive: gs.lessonActive, twoBack: two.onTable && Math.abs(two.mesh.position.x + 1.1) < 1e-3,
   cueBack: Math.abs(g.cueball.mesh.position.x + 0.6) < 1e-3,
   lastLogs: [...document.querySelectorAll('#gamelog li')].slice(-3).map(li => li.textContent) });
```

Expected: `lessonActive: true`, `twoBack: true`, `cueBack: true`, and a log line starting "Wrong ball first — the 1 was on". (If the 2 rattles out instead of dropping, the log says "Missed" — nudge the impulse to 0.45 or 0.55 and rerun; the rewind assertion holds either way, the wrong-ball wording is what this checks.)

Now the same pot on the right ball keeps the table:

```js
const g = window.game, gs = g.gameState;
g.balls.find(b => b.id === 1).placeAt(-1.1, 0.42);
g.balls.find(b => b.id === 2).placeAt(0.2, -0.4);
gs.recaptureLesson();
__shoot(__aimAt(1), 0.5);
const one = g.balls.find(b => b.id === 1);
({ onePotted: !one.onTable, next: document.querySelector('#rackStrip .stripBall.next').dataset.id,
   lastLogs: [...document.querySelectorAll('#gamelog li')].slice(-3).map(li => li.textContent) });
```

Expected: `onePotted: true`, `next: '2'`, a log "Potted — keep going."

And the respot:

```js
const g = window.game, gs = g.gameState, FOOT = 2.7432 / 4;
g.balls.find(b => b.id === 9).onEnterHole();   // ends the rack in practice, which is fine here
gs.respot(9);
const nine = g.balls.find(b => b.id === 9);
const clearOfOthers = g.balls.every(b => b === nine || !b.onTable ||
  Math.hypot(b.mesh.position.x - nine.mesh.position.x, b.mesh.position.z - nine.mesh.position.z) >= 0.05715 + 0.002);
({ nineUp: nine.onTable, onLongString: Math.abs(nine.mesh.position.z) < 1e-6 && nine.mesh.position.x >= FOOT - 1e-9,
   clearOfOthers, listed: gs.ballsOnTable.includes(9),
   stripNine: !document.querySelector('#rackStrip [data-id="9"]').classList.contains('potted') });
```

Expected: `nineUp: true`, `onLongString: true`, `clearOfOthers: true` (the rack still sits on the long string, so the 9 slides back behind it rather than landing on the spot itself), `listed: true`, `stripNine: true`.

---

### Task 8: Regression run-through

**Files:** none changed. This task is the phase's exit check.

- [ ] **Step 1: Unit tests**

```bash
node --test test/rules.test.mjs
```

Expected: `# pass 9`, `# fail 0`.

- [ ] **Step 2: 8-ball practice, break and pot**

Reload, paste the harness, then:

```js
const g = window.game, gs = g.gameState;
document.getElementById('menuPracticeBtn').click();
document.getElementById('playBtn').click();
__shoot(__aimAt(g.balls.find(b => b.id > 0 && b.mesh.position.x < 0.7).id), 2.0);   // a 133% break through the apex
const up = __table().filter(b => b.on).length;
({ up, spread: g.balls.filter(b => b.id > 0 && b.onTable).some(b => b.mesh.position.x < 0), breakPending: gs.breakPending, state: gs.state });
```

Expected: `up` ≤ 15, `spread: true`, `breakPending: false`, `state: 'playing'`, no console errors (`read_console_messages` with `onlyErrors`).

- [ ] **Step 3: 8-ball match, lag off, AI easy plays a shot**

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
gs.exitToMenu();
document.getElementById('lagChk').checked = false;
gs.startMatch('easy');
__shoot({ x: 1, z: 0 }, 2.0);                 // the player's break
const afterBreak = { turn: mm.turn, state: gs.state, isBreak: mm.isBreak };
__run(8);                                     // long enough for an easy AI turn if it has one
__settle();
({ afterBreak, now: { turn: mm.turn, state: gs.state, active: mm.active }, matchHudShown: !document.getElementById('matchHud').classList.contains('hide'),
   stripHidden: document.getElementById('rackStrip').classList.contains('hide') });
```

Expected: `afterBreak.isBreak: false`; the turn is `'player'` (something dropped) or `'ai'` (dry break). If it went to the AI, `now.turn` may have come back to `'player'` after its shot. No exceptions in the console, `matchHudShown: true`, `stripHidden: true`. Then `gs.exitToMenu()`.

- [ ] **Step 4: 9-ball practice end to end**

```js
const g = window.game, gs = g.gameState, el = document.getElementById('rackStrip');
document.getElementById('menuPracticeBtn').click();
document.getElementById('play9Btn').click();
__shoot(__aimAt(1), 2.0);                                   // break
const afterBreak = { up: __table().filter(b => b.on).length, next: el.querySelector('.stripBall.next').dataset.id, stripShown: !el.classList.contains('hide') };
// Run the remaining balls out by hand, lowest first, the way the strip says.
while (gs.state === 'playing'){
  const next = gs.rules.lowest(__table().map(b => ({ id: b.id, onTable: b.on })));
  g.balls.find(b => b.id === next).onEnterHole();
}
({ afterBreak, state: gs.state, banner: document.querySelector('#message h1').textContent, potted: [...el.querySelectorAll('.stripBall.potted')].length });
```

Expected: `afterBreak.stripShown: true`, `next` is `'1'` unless the break potted it, `state: 'cleared'`, `banner: 'Rack finished!'`, `potted: 9`. Take a screenshot of the finished rack with the banner and the fully greyed strip, and one earlier with balls still up if the screenshot is easier to read.

- [ ] **Step 5: Report**

Tell Ben phase 1 is built and verified, list the files touched, and stop. He commits.
