# 9-ball Phase 3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A shadow simulation that plays a candidate shot through the real physics without disturbing the table, a position search built on it that picks tip height, side english and power for the leave on the next ball, the 9-ball A key using that search (snap aim, move the spin dot, one log line), and the Pro AI playing off the same search.

**Architecture:** `js/ShadowSim.js` snapshots every ball, mutes sound, pocket events and match routing through a `game.simEvents` array, runs the shot with the same step loop `Game.render` uses, reads the outcome, and restores. `js/PositionSearch.js` queues candidates and simulates one per `step()` call so the game keeps rendering; `GameState.update` and the AI's think state drive it. Scoring reuses `AimAssist.findBest` on the simulated rest by temporarily moving the ball meshes.

**Tech Stack:** as before. Verified in the browser with the phase 1 harness.

Spec: `docs/superpowers/specs/2026-09-07-nine-ball-design.md`.

## Global Constraints

- **Do not commit.** Ben commits after his playtest of all three phases.
- The simulation must leave the table exactly as it found it: body positions, velocities, sleep states, on/off table flags, mesh visibility, and the cue ball's spin-model fields.
- Nothing is drawn on the cloth by the 9-ball A key beyond what the plain A key already draws. No path, no next-ball marker.
- A search never runs while balls are moving. Both consumers only start one when the table is at rest.

## Shared browser harness

Same as the phase 1 plan (`__run`, `__settle`, `__shoot`, `__aimAt`, `__table`, `__logs`, `__fresh`).

---

### Task 1: `js/ShadowSim.js` and the muting hooks

**Files:**
- Create: `js/ShadowSim.js`
- Modify: `js/Game.js` (`onBallCollide`, `updateUI`)
- Modify: `js/Ball.js` (`onEnterHole`)
- Modify: `js/WhiteBall.js` (`onEnterHole`)

**Interfaces:**
- Produces: `simulateShot(game, { dir, impulse, spin: {x, y}, elev }, { maxTime = 6, settleSpeed = 0.15 }) -> { potted: number[], scratch, firstContact, railAfter, cueRest: {x, z}, objRest: Map<id, {x, z}>, objDeparture: Map<id, {x, z}>, time }`. `game.simEvents` is an array while a simulation runs, else `null`/undefined.

- [ ] **Step 1: Mute the side effects**

In `js/Game.js`, `onBallCollide(ball, e)`: replace the first lines

```js
        const speed = Math.abs(e.contact.getImpactVelocityAlongNormal());
        const other = e.body;
        const name = other.material && other.material.name;
```

with

```js
        const other = e.body;
        // A shadow simulation (ShadowSim) is running: no sound, no referee —
        // just note the cushion contacts it needs for the rail rule.
        if (this.simEvents) {
            if (other.rail) {
                this.simEvents.push({ event: 'rail', id: ball.id,
                                      after: this.cueball.firstContactId !== null });
            }
            return;
        }
        const speed = Math.abs(e.contact.getImpactVelocityAlongNormal());
        const name = other.material && other.material.name;
```

In `updateUI(evt)`, add as the first line of the method:

```js
        if (this.simEvents) { this.simEvents.push(evt); return; } // shadow run: record, don't react
```

In `js/Ball.js`, `onEnterHole()`, change `if (this.game.sound) this.game.sound.pocket(...)` to `if (this.game.sound && !this.game.simEvents) this.game.sound.pocket(Math.hypot(v.x, v.y, v.z));`. Same change in `js/WhiteBall.js`, `onEnterHole()`.

- [ ] **Step 2: Write `js/ShadowSim.js`**

```js
import * as CANNON from '../../libs/cannon-es.js';
import { Ball } from './Ball.js';

/**
 * The shadow simulation: play a candidate shot through the real physics —
 * cushions, throw, english, follow and draw exactly as the table would have
 * them — read where everything finishes, then put the table back the way it
 * was. Sounds, pocket bookkeeping and the match referee are muted for the
 * duration through `game.simEvents`, which collects what they would have
 * been told instead.
 *
 * Runs synchronously and costs roughly a tenth of a second of real time per
 * candidate, so callers spread candidates across frames (PositionSearch).
 */

function snapshot(game){
    const cue = game.cueball;
    return {
        balls: game.balls.map(b => ({
            b,
            p: b.rigidBody.position.clone(), q: b.rigidBody.quaternion.clone(),
            v: b.rigidBody.velocity.clone(), w: b.rigidBody.angularVelocity.clone(),
            sleep: b.rigidBody.sleepState,
            fallen: b.fallen, onTable: b.onTable, visible: b.mesh.visible,
            mp: b.mesh.position.clone(), mq: b.mesh.quaternion.clone(),
        })),
        cue: {
            spin: { x: cue.spin.x, y: cue.spin.y },
            forward: cue.forward.clone(),
            shotDir: cue.shotDir.clone(),
            spinArmed: cue.spinArmed, followDrawActive: cue.followDrawActive,
            spinRatio: cue.spinRatio, fdTangent: cue.fdTangent, fdSpin: cue.fdSpin,
            followDrawDelay: cue.followDrawDelay, followDrawTimer: cue.followDrawTimer,
            firstContactId: cue.firstContactId,
        },
    };
}

function restore(game, snap){
    const world = game.world;
    for (const s of snap.balls){
        const b = s.b, body = b.rigidBody;
        // Out of the world whatever state the run left it in, state written
        // back, and back in only if it was on the table to begin with.
        world.removeBody(body);
        body.position.copy(s.p);
        body.quaternion.copy(s.q);
        body.velocity.copy(s.v);
        body.angularVelocity.copy(s.w);
        body.force.set(0, 0, 0);
        body.torque.set(0, 0, 0);
        body.previousPosition.copy(s.p);
        body.interpolatedPosition.copy(s.p);
        if (s.onTable) world.addBody(body);
        if (s.sleep === CANNON.Body.SLEEPING){
            body.sleep();
        } else {
            body.wakeUp();
            body.sleepState = s.sleep;
        }
        b.fallen = s.fallen;
        b.onTable = s.onTable;
        b.mesh.visible = s.visible;
        b.mesh.position.copy(s.mp);
        b.mesh.quaternion.copy(s.mq);
    }
    const cue = game.cueball, c = snap.cue;
    cue.spin.x = c.spin.x; cue.spin.y = c.spin.y;
    cue.forward.copy(c.forward);
    cue.shotDir.copy(c.shotDir);
    cue.spinArmed = c.spinArmed;
    cue.followDrawActive = c.followDrawActive;
    cue.spinRatio = c.spinRatio;
    cue.fdTangent = c.fdTangent;
    cue.fdSpin = c.fdSpin;
    cue.followDrawDelay = c.followDrawDelay;
    cue.followDrawTimer = c.followDrawTimer;
    cue.firstContactId = c.firstContactId;
}

/** Play `shot` ({ dir, impulse, spin, elev }) from the table as it stands and
    report the outcome. The run stops when every ball still up is slower than
    `settleSpeed` (the remaining creep is small and predictable), when the cue
    ball scratches, or at `maxTime` seconds of simulated play. */
export function simulateShot(game, shot, opts = {}){
    const maxTime = opts.maxTime ?? 6;
    const settleSpeed = opts.settleSpeed ?? 0.15;
    const FIXED = game.world.fixedTimeStep;
    const cue = game.cueball;
    const snap = snapshot(game);
    const events = [];
    game.simEvents = events;

    const result = { potted: [], scratch: false, firstContact: null, railAfter: false,
                     cueRest: null, objRest: new Map(), objDeparture: new Map(), time: 0 };
    try {
        cue.setSpin(shot.spin ? shot.spin.x : 0, shot.spin ? shot.spin.y : 0);
        cue.hitDir(shot.dir, shot.impulse, shot.elev || 0);

        let t = 0;
        for (; t < maxTime; t += FIXED){
            game.world.step(FIXED);
            for (const b of game.balls) if (!b.fallen) b.stepPhysics(FIXED);
            // Drops, the same way Ball.update catches them.
            for (const b of game.balls){
                if (!b.fallen && b.rigidBody.position.y < -Ball.RADIUS) b.onEnterHole();
            }
            if (events.some(e => e.event === 'whitedrop')){ result.scratch = true; break; }

            let moving = false;
            for (const b of game.balls){
                if (b.fallen) continue;
                const v = b.rigidBody.velocity;
                const sp = Math.hypot(v.x, v.z);
                // The direction each object ball first sets off in — the
                // position search reads the throw off this.
                if (b.id > 0 && sp > 0.1 && !result.objDeparture.has(b.id)){
                    result.objDeparture.set(b.id, { x: v.x / sp, z: v.z / sp });
                }
                if (sp > settleSpeed) moving = true;
            }
            if (t > 0.2 && !moving) break;
        }

        result.time = t;
        result.firstContact = cue.firstContactId;
        for (const e of events){
            if (e.event === 'balldrop' && e.id > 0) result.potted.push(e.id);
            if (e.event === 'rail' && e.after) result.railAfter = true;
        }
        result.cueRest = { x: cue.rigidBody.position.x, z: cue.rigidBody.position.z };
        for (const b of game.balls){
            if (b.id > 0 && !b.fallen){
                result.objRest.set(b.id, { x: b.rigidBody.position.x, z: b.rigidBody.position.z });
            }
        }
    } finally {
        game.simEvents = null;
        restore(game, snap);
    }
    return result;
}
```

- [ ] **Step 3: Browser check — determinism, fidelity, cost**

Reload, paste the harness, then:

```js
const { simulateShot } = await import('/js/ShadowSim.js');
const g = window.game, gs = g.gameState;
document.getElementById('menuPracticeBtn').click();
document.getElementById('play9Btn').click();
g.clearTable();
g.cueball.placeAt(-0.6, -0.07);
g.balls.find(b => b.id === 1).placeAt(-1.1, 0.42);
g.balls.find(b => b.id === 2).placeAt(0.4, -0.3);
__run(1);
const before = g.balls.map(b => ({ id: b.id, on: b.onTable, sleep: b.rigidBody.sleepState, x: b.rigidBody.position.x, z: b.rigidBody.position.z, vis: b.mesh.visible }));
const bodies = g.world.bodies.length;
const dir = __aimAt(1);
const t0 = performance.now();
const r1 = simulateShot(g, { dir, impulse: 0.5, spin: { x: 0, y: -0.8 } });
const ms = performance.now() - t0;
const r2 = simulateShot(g, { dir, impulse: 0.5, spin: { x: 0, y: -0.8 } });
const after = g.balls.map(b => ({ id: b.id, on: b.onTable, sleep: b.rigidBody.sleepState, x: b.rigidBody.position.x, z: b.rigidBody.position.z, vis: b.mesh.visible }));
({ potted: r1.potted, scratch: r1.scratch, first: r1.firstContact, railAfter: r1.railAfter, simSeconds: +r1.time.toFixed(2), ms: +ms.toFixed(0),
   cueRest: r1.cueRest, deterministic: JSON.stringify(r1.cueRest) === JSON.stringify(r2.cueRest),
   restored: JSON.stringify(before) === JSON.stringify(after), bodiesSame: g.world.bodies.length === bodies,
   simEventsCleared: g.simEvents === null, logsUnchanged: __logs(1), oneStillUp: g.balls.find(b => b.id === 1).onTable });
```

Expected: `potted: [1]`, `scratch: false`, `first: 1`, `deterministic: true`, `restored: true`, `bodiesSame: true`, `simEventsCleared: true`, `oneStillUp: true`, no new log line about a pot, and `ms` in the low hundreds at most. Note `ms` for the budget below.

---

### Task 2: `js/PositionSearch.js` and the tip label

**Files:**
- Create: `js/PositionSearch.js`
- Modify: `js/ShotAdvisor.js` (add `tipLabel` next to `spinLabel`)

**Interfaces:**
- Produces: `class PositionSearch { constructor(game, shot, nextBalls, rules); step() -> boolean (more to do); done; best: null | { x, y, power, aimDir, rest, next, cutDeg, label, shot }; simulated }`. `ShotAdvisor.tipLabel(x, y) -> string`.

- [ ] **Step 1: Write `js/PositionSearch.js`**

```js
import { Ball } from './Ball.js';
import { MAX_IMPULSE } from './StrengthBar.js';
import { simulateShot } from './ShadowSim.js';

const TIPS = [-0.7, -0.35, 0, 0.35, 0.7];
const POWER_MULTS = [1, 1.4, 1.9];
const SIDES = [-0.6, 0.6];
const SIDE_SEEDS = 3;       // the best centre-ball candidates that also get side tried
const MAX_SIMS = 40;        // hard ceiling on shadow runs per search
const POCKET_ZONE = 0.16;   // a rest this close to a pocket is a scratch waiting to happen

/**
 * The position search: given a pot (an AimAssist shot) and the balls the
 * shooter is on next, find the tip height, side and pace that make the pot
 * AND leave the best shot on the next ball — by playing each candidate
 * through the shadow simulation rather than guessing with a model.
 *
 * Candidates are tried centre-ball first (tip heights × paces), then the
 * best few of those with side english either way. A candidate whose object
 * ball misses gets one correction: the simulated departure is compared with
 * the pot line and the aim rotated by the difference, scaled down by the
 * cue-to-object distance (the object ball swings d/2R times as far as the
 * cue line does). One simulation per step() so the game keeps rendering.
 */
class PositionSearch {
    constructor(game, shot, nextBalls, rules){
        this.game = game;
        this.shot = shot;
        this.next = (nextBalls || []).filter(b => !b.fallen);
        this.rules = rules;
        this.queue = [];
        this.results = [];
        this.simulated = 0;
        this.phase = 'centre';
        this.done = false;
        this.best = null;

        const powers = [];
        for (const m of POWER_MULTS){
            const p = Math.min(1, shot.power * m);
            if (!powers.includes(p)) powers.push(p);
        }
        powers.forEach((power, pi) => {
            for (const y of TIPS){
                this.queue.push({ x: 0, y, power, pi, aimDir: { x: shot.aimDir.x, z: shot.aimDir.z }, corrected: false });
            }
        });
    }

    /** Simulate one candidate. Returns true while there is more to do. */
    step(){
        if (this.done) return false;
        const c = this.queue.shift();
        if (!c || this.simulated >= MAX_SIMS){
            if (this.phase === 'centre' && this.simulated < MAX_SIMS){
                this.phase = 'side';
                this.queueSides();
                if (this.queue.length) return true;
            }
            return this.finish();
        }

        const r = simulateShot(this.game, {
            dir: c.aimDir, impulse: c.power * MAX_IMPULSE, spin: { x: c.x, y: c.y } });
        this.simulated++;

        const potted = r.potted.includes(this.shot.ball.id);
        if (!potted && !r.scratch && !c.corrected){
            const fix = this.correction(r);
            if (fix){
                this.queue.unshift({ ...c, aimDir: fix, corrected: true });
                return true;
            }
        }
        if (potted && !r.scratch){
            const scored = this.score(c, r);
            this.results.push({ ...c, ...scored, rest: r.cueRest });
        }
        return true;
    }

    /** The aim that would have sent the object ball down the pot line, from
        how far off it actually set off. Null when the sim never moved it. */
    correction(r){
        const dep = r.objDeparture.get(this.shot.ball.id);
        if (!dep) return null;
        const C = this.shot.objectPath[0], P = this.shot.objectPath[1];
        let wx = P.x - C.x, wz = P.z - C.z;
        const wl = Math.hypot(wx, wz) || 1;
        wx /= wl; wz /= wl;
        // Signed angle from the wanted line to the actual departure.
        const err = Math.atan2(wx * dep.z - wz * dep.x, wx * dep.x + wz * dep.z);
        if (Math.abs(err) > 0.35) return null; // not a near miss — something else went on
        const q = this.shot.cuePath[0], gpt = this.shot.cuePath[1];
        const dCue = Math.max(0.05, Math.hypot(gpt.x - q.x, gpt.z - q.z));
        const delta = -err * (2 * Ball.RADIUS) / dCue;
        const a = this.shot.aimDir;
        const cp = Math.cos(delta), sp = Math.sin(delta);
        return { x: a.x * cp - a.z * sp, z: a.x * sp + a.z * cp };
    }

    /** Score a potting candidate by the shot it leaves on the next ball from
        the simulated rest, with the table as the simulation left it. Softer,
        plainer strokes win ties; a rest by a pocket mouth is punished. */
    score(c, r){
        const assist = this.game.gameState.aimAssist;
        let reply = null;
        if (this.next.length){
            reply = this.withTable(r, () => assist.findBest(this.next));
        }
        let score = (reply ? reply.score : (this.next.length ? -0.2 : 0))
                  - 0.02 * c.pi - 0.02 * Math.abs(c.x) - 0.02 * Math.abs(c.y);
        for (const p of assist.pockets){
            if (Math.hypot(r.cueRest.x - p.x, r.cueRest.z - p.z) < POCKET_ZONE) score -= 0.5;
        }
        return { score, reply };
    }

    /** Run `fn` with every ball's mesh where the simulation left it and the
        potted ones marked fallen, then put the meshes back. AimAssist reads
        mesh positions, so this is how it sees the leave. */
    withTable(r, fn){
        const saved = this.game.balls.map(b => ({ b, p: b.mesh.position.clone(), fallen: b.fallen }));
        for (const b of this.game.balls){
            if (b.id === 0){ b.mesh.position.set(r.cueRest.x, Ball.RADIUS, r.cueRest.z); continue; }
            if (r.potted.includes(b.id)){ b.fallen = true; continue; }
            const o = r.objRest.get(b.id);
            if (o) b.mesh.position.set(o.x, Ball.RADIUS, o.z);
        }
        try { return fn(); }
        finally { for (const s of saved){ s.b.mesh.position.copy(s.p); s.b.fallen = s.fallen; } }
    }

    /** Side english for the best few centre-ball candidates. */
    queueSides(){
        const seeds = [...this.results].sort((a, b) => b.score - a.score).slice(0, SIDE_SEEDS);
        for (const s of seeds){
            for (const x of SIDES){
                this.queue.push({ x, y: s.y, power: s.power, pi: s.pi,
                                  aimDir: { x: this.shot.aimDir.x, z: this.shot.aimDir.z }, corrected: false });
            }
        }
    }

    finish(){
        this.done = true;
        let top = null;
        for (const c of this.results) if (!top || c.score > top.score) top = c;
        this.best = top ? {
            x: top.x, y: top.y, power: top.power, aimDir: top.aimDir, rest: top.rest,
            next: top.reply, cutDeg: this.shot.cutDeg, label: this.shot.label, shot: this.shot,
        } : null;
        return false;
    }
}

export { PositionSearch };
```

- [ ] **Step 2: `tipLabel` in `js/ShotAdvisor.js`**

After `spinLabel(y)` add:

```js
    /** The whole tip position in words: height as spinLabel has it, plus
        the side, from the shooter's point of view (+x is right). */
    tipLabel(x, y){
        const height = this.spinLabel(y);
        const ax = Math.abs(x);
        if (ax < 0.2) return height;
        const side = `${ax > 0.5 ? 'plenty of' : 'a touch of'} ${x > 0 ? 'right' : 'left'} english`;
        return height === 'centre ball' ? side : `${height} with ${side}`;
    }
```

- [ ] **Step 3: Browser check — the search finds a potting leave and the real shot agrees**

```js
const { PositionSearch } = await import('/js/PositionSearch.js');
const g = window.game, gs = g.gameState;
document.getElementById('menuPracticeBtn').click();
document.getElementById('play9Btn').click();
g.clearTable();
g.cueball.placeAt(-0.6, -0.07);
g.balls.find(b => b.id === 1).placeAt(-1.1, 0.42);
g.balls.find(b => b.id === 2).placeAt(0.4, -0.3);
g.balls.find(b => b.id === 9).placeAt(0.9, 0.4);
__run(1);
const shot = gs.aimAssist.recommend(g.balls.find(b => b.id === 1));
const ctx = gs.adviceContext();
const search = new PositionSearch(g, shot, ctx.nextFor(shot.ball), ctx.rules);
const t0 = performance.now();
while (search.step()){}
const ms = performance.now() - t0;
const best = search.best;
const label = gs.advisor.tipLabel(best.x, best.y);
__shoot(best.aimDir, best.power * 1.5, { x: best.x, y: best.y });
const cue = g.cueball.mesh.position;
({ sims: search.simulated, candidates: search.results.length, ms: +ms.toFixed(0),
   best: { x: best.x, y: best.y, power: +best.power.toFixed(2), next: best.next && best.next.ball.id, rest: { x: +best.rest.x.toFixed(2), z: +best.rest.z.toFixed(2) } },
   label, realPot: !g.balls.find(b => b.id === 1).onTable,
   realRest: { x: +cue.x.toFixed(2), z: +cue.z.toFixed(2) } });
```

Expected: `candidates > 0`, `best.next: 2`, `realPot: true`, and `realRest` within a few centimetres of `best.rest` (the same physics ran both). `sims ≤ 40`. Note `ms`.

---

### Task 3: The 9-ball A key

**Files:**
- Modify: `js/GameState.js` (imports; constructor; `recommendShot`; new `startPositionAssist`, `finishPositionAssist`; `update`)

- [ ] **Step 1: Wire it**

Import: `import { PositionSearch } from './PositionSearch.js';`

Constructor, after `this.strip = …`:

```js
      // The 9-ball A key's search, while it is working. update() drives it
      // one simulation per frame and applies the answer when it finishes.
      this.positionSearch = null;
```

Replace `recommendShot()`:

```js
    /** Find the best pot for the ball being aimed at and snap the aim onto
        it. In 9-ball the search goes further: it also picks the tip position
        and pace for the leave on the next ball, and moves the spin dot. */
    recommendShot(){
      if (!this.canShoot) return;

      const ball = this.aimedBall();
      if (!ball) return;

      const shot = this.aimAssist.recommend(ball);
      if (!shot){
        this.ui.log(`No pot for the ${ball.id} ball, not even a bank — aim near another ball`);
        return;
      }

      const rules = this.matchManager.active ? this.matchManager.rules : this.rules;
      if (rules && rules.id === '9ball'){
        this.startPositionAssist(shot);
        return;
      }

      this.aimAlong(Math.atan2(-shot.aimDir.x, -shot.aimDir.z));

      this.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%`);
    }

    /** 9-ball: run the shadow-simulation search for `shot` over the next
        frames. A repeat press while it works is ignored. */
    startPositionAssist(shot){
      if (this.positionSearch && !this.positionSearch.done) return;
      const ctx = this.adviceContext();
      this.positionSearch = new PositionSearch(this.game, shot, ctx.nextFor(shot.ball), ctx.rules);
      this.ui.log(`Working out the position on the ${shot.ball.id}…`);
    }

    /** The search has finished: aim, dot, one line. Without a potting
        candidate fall back to the plain recommendation, centre ball. */
    finishPositionAssist(){
      const s = this.positionSearch;
      this.positionSearch = null;
      const best = s.best;
      if (!best){
        const shot = s.shot;
        this.aimAlong(Math.atan2(-shot.aimDir.x, -shot.aimDir.z));
        this.spinControl.setSpin(0, 0);
        this.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%, centre ball (no position found)`);
        return;
      }
      this.aimAlong(Math.atan2(-best.aimDir.x, -best.aimDir.z));
      this.spinControl.setSpin(best.x, best.y);
      this.ui.log(`${best.label} — cut ${best.cutDeg}°, power ~${Math.round(best.power * 100)}%, ` +
                  this.advisor.tipLabel(best.x, best.y));
    }
```

In `update(dt)`, before `this.ui.update(dt);` add:

```js
      // The 9-ball A key: one shadow run per frame, then the answer. A shot
      // played in the meantime makes the search moot, so it is dropped.
      if (this.positionSearch){
        if (!this.canShoot) this.positionSearch = null;
        else if (!this.positionSearch.done) this.positionSearch.step();
        else this.finishPositionAssist();
      }
```

- [ ] **Step 2: Browser check**

```js
const g = window.game, gs = g.gameState;
document.getElementById('menuPracticeBtn').click();
document.getElementById('play9Btn').click();
g.clearTable();
g.cueball.placeAt(-0.6, -0.07);
g.balls.find(b => b.id === 1).placeAt(-1.1, 0.42);
g.balls.find(b => b.id === 2).placeAt(0.4, -0.3);
__run(1);
gs.recommendShot();
const working = __logs(1)[0];
let frames = 0;
while (gs.positionSearch && frames++ < 200) gs.update(1 / 60);
const pad = { ...gs.spinControl.spin };
const aim = g.aimAngle();
({ working, frames, pad, aimDeg: +(aim * 180 / Math.PI).toFixed(1), last: __logs(1)[0], guides: g.cueball.guideLine.visible });
```

Expected: `working` is "Working out the position on the 1…", the search finishes within the frame budget, `pad` holds the chosen tip (not necessarily zero), the last log line reads like "1 ball → corner pocket — cut N°, power ~P%, <tip words>", and the plain A key drawing is what is on the cloth (nothing extra).

Then the plain A key still works in 8-ball practice: `document.getElementById('playBtn').click(); __run(1); gs.recommendShot(); __logs(1)` gives a "N ball → …" line and `gs.positionSearch` is null.

---

### Task 4: Pro AI on the search

**Files:**
- Modify: `js/AIPlayer.js` (import; `planShot` split into `choosePlan` + `applyError`; `think` state; `adoptSearch`; `cancel`)

- [ ] **Step 1: Split planning from execution error**

Import: `import { PositionSearch } from './PositionSearch.js';`

In the constructor add `this.search = null; this.basePlan = null;` after `this.plan = null;`.

Rename the existing `planShot(ctx)` to `choosePlan(ctx)` and cut it at `if (!plan) return null;` → make that `return plan;` after the `if (!plan) plan = this.planNoPot(...)` line. Everything after that line (the aim/power error block, the tip error block, the timed-break block, `return plan;`) moves into a new method:

```js
    /** Execution error on a finished plan: rotate the aim, scale the power,
        nudge the tip — pace costs precision — and, on a timed break, replace
        the power error with the meter. */
    applyError(plan){
        const pace = Math.min(1, plan.impulse / MAX_IMPULSE);
        const err = gauss() * this.profile.aimErrDeg * plan.errMult
                    * (1 + PACE_ERR_GAIN * pace) * Math.PI / 180;
        const cp = Math.cos(err), sp = Math.sin(err);
        plan.dir = {
            x: plan.dir.x * cp - plan.dir.z * sp,
            z: plan.dir.x * sp + plan.dir.z * cp,
        };
        plan.impulse = Math.min(plan.maxImpulse || MAX_IMPULSE,
            Math.max(0.1, plan.impulse * (1 + gauss() * this.profile.powerErr)));

        const t = this.profile.tipErr;
        let sx = (plan.spinX || 0) + gauss() * t;
        let sy = (plan.spinY || 0) + gauss() * t;
        const m = Math.hypot(sx, sy);
        if (m > 1){ sx /= m; sy /= m; }
        plan.spinX = sx;
        plan.spinY = sy;

        if (plan.kind === 'break' && this.game.gameState.timedBreakFor('ai')){
            const roll = this.rollBreakZone();
            plan.breakZone = roll.zone;
            plan.breakAt = roll.at;
            plan.impulse = roll.zone.power * MAX_IMPULSE;
        }
        return plan;
    }

    /** A plan with its execution error applied. Pro's pots also start the
        shadow search; the analytic plan stands in until it answers. */
    planShot(ctx){
        this.search = null;
        const base = this.choosePlan(ctx);
        if (!base) return null;
        this.basePlan = { ...base, dir: { ...base.dir } };
        if (this.profile.position === 'sim' && base.shot && ctx.rules){
            this.search = new PositionSearch(this.game, base.shot,
                ctx.nextFor ? ctx.nextFor(base.shot.ball) : [], ctx.rules);
        }
        return this.applyError({ ...base, dir: { ...base.dir } });
    }

    /** The search has answered: rebuild the plan on its aim, tip and pace,
        with fresh execution error, and show the tip on the pad. */
    adoptSearch(){
        const best = this.search.best;
        this.search = null;
        if (!best) return;
        this.plan = this.applyError({
            ...this.basePlan, dir: { x: best.aimDir.x, z: best.aimDir.z },
            impulse: best.power * MAX_IMPULSE, spinX: best.x, spinY: best.y,
        });
        this.game.gameState.spinControl.setSpin(this.plan.spinX, this.plan.spinY);
    }
```

In `choosePlan`, the pot plan literal gains `shot,` so the search can be built from it:

```js
                plan = {
                    dir: { x: shot.aimDir.x, z: shot.aimDir.z },
                    impulse: pos.power * MAX_IMPULSE,
                    errMult: 1,
                    spinX: pos.x,
                    spinY: pos.y,
                    shot,
                };
```

In `cancel()` add `this.search = null;`.

In `update(dt)`, replace the `'think'` case:

```js
            case 'think':
                // Sighting the shot — the stick rests at address. Pro also
                // plays candidates through the shadow simulation, one per
                // frame, and only gets down once it has its answer.
                this.timer -= dt;
                if (this.search){
                    if (!this.search.done) this.search.step();
                    else this.adoptSearch();
                }
                if (this.timer <= 0 && !this.search){
                    this.state = this.plan.breakZone ? 'meter' : 'pullback';
                    if (this.state === 'pullback') this.setPullTarget();
                    this.timer = 0;
                }
                break;
```

- [ ] **Step 2: Browser check — Pro plans through the search, the shot plays**

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
__fresh('9ball', 'pro');
g.cueball.placeAt(-0.6, -0.07);
g.balls.find(b => b.id === 1).placeAt(-1.1, 0.42);
g.balls.find(b => b.id === 2).placeAt(0.4, -0.3);
g.balls.find(b => b.id === 9).placeAt(0.9, 0.4);
__run(1);
mm.turn = 'player';
__shoot(__aimAt(2), 0.4);   // wrong ball: foul, AI gets ball in hand and its turn
__run(1.2);                 // AI delay + placement + beginTurn
const started = { state: mm.ai.state, searching: !!mm.ai.search, position: mm.ai.profile.position };
let frames = 0;
while (mm.ai.search && frames++ < 300) __run(1 / 60);
const adopted = { frames, plan: mm.ai.plan && { spinX: +mm.ai.plan.spinX.toFixed(2), spinY: +mm.ai.plan.spinY.toFixed(2), impulse: +mm.ai.plan.impulse.toFixed(2) }, state: mm.ai.state };
__run(4); __settle();
({ started, adopted, turn: mm.turn, oneUp: g.balls.find(b => b.id === 1).onTable, logs: __logs(4) });
```

Expected: `started.searching: true`, `position: 'sim'`, the search finishes (`frames` well under 300), `adopted.plan` has spin and impulse, and after the stroke the log shows the AI's shot resolved (it either potted the 1 and stayed, or missed and the turn came back).

---

### Task 5: Regression and budget

- [ ] **Step 1: Unit tests** — `node --test test/rules.test.mjs` passes.
- [ ] **Step 2: 8-ball match with the Pro AI** — `__fresh('8ball','pro', false)`, break, run the AI's turn with `__run(6); __settle();` twice; no console errors; the AI plays.
- [ ] **Step 3: 9-ball practice and match** as in the phase 1 and 2 plans' final checks, plus the A key in a match on the player's turn.
- [ ] **Step 4: Budget** — note the search's `ms` from Task 2 and the AI's `frames` from Task 4 in the report.
