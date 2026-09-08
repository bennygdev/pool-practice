# 9-ball Phase 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A 9-ball match against the AI, chosen from the main menu, with the match manager running both games off the rules objects from phase 1, the rail-after-contact foul, kitchen break placement, the 9 respotted after a foul, and the AI's position play scaled by difficulty.

**Architecture:** `MatchManager` keeps the turn machine, ball in hand, the lag and the settle timing, and delegates targets, first-contact legality, the verdict and the HUD data to `this.rules`. Rail contacts are recorded per shot. `FreeCam` gains placement bounds so the 9-ball break stays behind the head string. `ShotAdvisor.choosePosition` grows an `analytic` style (tip heights times powers) and `bestBallInHandSpot` weighs the leave on the next ball; `AIPlayer` maps difficulty to a position style and a tip error.

**Tech Stack:** as phase 1. Unit tests unchanged (`node --test test/rules.test.mjs`); everything else is verified in the browser with the harness from the phase 1 plan.

Spec: `docs/superpowers/specs/2026-09-07-nine-ball-design.md`. Phase 1 plan (harness, conventions): `docs/superpowers/plans/2026-09-07-nine-ball-phase-1.md`.

## Global Constraints

- **Do not commit.** Ben commits after all three phases and his own playtest.
- 8-ball matches must play exactly as before: same fouls, same group logic, same logs. The rules object already reproduces them (unit-tested); the manager must route every branch through it.
- Pot accuracy per level (`aimErrDeg`, `powerErr`) is unchanged. Only position play and tip error change.
- `'sim'` position style (Pro) is phase 3. In this phase it behaves as `'analytic'`.
- Log strings copied from existing code keep their wording.

## Shared browser harness

Same as the phase 1 plan. Paste after every reload. It defines `__run(seconds)`, `__settle()`, `__shoot(dir, impulse, spin)`, `__aimAt(id)`, `__table()`.

---

### Task 1: Placement bounds in `FreeCam`

**Files:**
- Modify: `js/FreeCam.js` (constructor around line 55; `moveBallTo` around line 183)

**Interfaces:**
- Produces: `FreeCam.setBounds(b)` where `b` is `null` or any of `{ xMin, xMax, zMin, zMax }` (missing sides default to the wall lines); `FreeCam.clampToBounds(x, z) -> { x, z }`.

- [ ] **Step 1: Replace the fixed limits**

Replace

```js
        // Keep the ball centre inside the cushions — right up to the measured
        // wall-contact lines, so it can be frozen against any cushion.
        this.xLimit = WALL_X;
        this.zLimit = WALL_Z;
```

with

```js
        // Keep the ball centre inside the cushions — right up to the measured
        // wall-contact lines, so it can be frozen against any cushion. A
        // 9-ball break narrows this to the kitchen (see setBounds).
        this.setBounds(null);
```

Add after the constructor:

```js
    /** Where a dragged ball may go. Any side left out of `b` falls back to
        the cushion line; the match passes { xMax } to keep a 9-ball break
        behind the head string. */
    setBounds(b) {
        this.bounds = { xMin: -WALL_X, xMax: WALL_X, zMin: -WALL_Z, zMax: WALL_Z, ...(b || {}) };
    }

    clampToBounds(x, z) {
        const b = this.bounds;
        return { x: Math.max(b.xMin, Math.min(b.xMax, x)),
                 z: Math.max(b.zMin, Math.min(b.zMax, z)) };
    }
```

In `moveBallTo`, replace

```js
        const x = Math.max(-this.xLimit, Math.min(this.xLimit, this.hit.x));
        const z = Math.max(-this.zLimit, Math.min(this.zLimit, this.hit.z));
```

with

```js
        const { x, z } = this.clampToBounds(this.hit.x, this.hit.z);
```

- [ ] **Step 2: Browser check**

```js
const fc = window.game.gameState.freeCam;
fc.setBounds({ xMax: -0.6858 });
const a = fc.clampToBounds(0.5, 0.9);
fc.setBounds(null);
const b = fc.clampToBounds(0.5, 0.9);
({ a, b });
```

Expected: `a: { x: -0.6858, z: 0.6572 }`, `b: { x: 0.5, z: 0.6572 }`.

---

### Task 2: Match manager on the rules objects

**Files:**
- Modify: `js/MatchManager.js` (whole file apart from the lag section)

**Interfaces:**
- Consumes: `EightBallRules` / `NineBallRules` interface, `tableView` from `js/Rules.js`; `gameState.respot(id)`, `gameState.refreshStrip()`, `gameState.strip`.
- Produces: `start(difficulty, lag, rules)`, `tableView()`, `ballsFor(ids)`, `targetsFor(who)`, `nextFor(who, ball)`, `aiContext() -> { targets, opponents, tableOpen, nextFor, rules }`, `placementBounds() -> { xMax } | null`, `shotEvents = { potted, scratch, railAfter, railBalls: Set, snapshot }`, `onRailContact` recording during play, `resolveShot` via `rules.judge`, `updateHud` via `rules.hud`, `this.rules`.

- [ ] **Step 1: Constants and imports**

Replace

```js
import { WALL_X } from './AimAssist.js';

const SOLIDS = [1, 2, 3, 4, 5, 6, 7];
const STRIPES = [9, 10, 11, 12, 13, 14, 15];
```

with

```js
import { WALL_X } from './AimAssist.js';
import { tableView } from './Rules.js';
```

Delete the line `const groupOf = id => id === 8 ? 'eight' : (id < 8 ? 'solid' : 'stripe');` (keep `colorOf` and `BALL_COLORS`).

Replace the class doc comment (the block starting `/**\n * A match of 8-ball against the AI.`) with:

```js
/**
 * A match against the AI, 8-ball or 9-ball. Owns the turn state machine,
 * ball in hand, the lag and the settle timing; the game's own rules — how to
 * rack, what is legal to hit, what a finished shot means, what the HUD shows
 * — come from the rules object handed to start() (see Rules.js), so this
 * file never asks which game it is playing except to lay out the HUD.
 */
```

- [ ] **Step 2: `start`, table helpers, placement bounds**

In the constructor, after `this.phase = 'play';` add:

```js
        // The rules object for the game being played; set by start().
        this.rules = null;
```

Replace the body of `start(difficulty, lag = true)`:

```js
    start(difficulty, lag = true, rules){
        this.active = true;
        this.rules = rules;
        this.rules.reset();
        this.setDifficulty(difficulty);
        this.isBreak = true;
        this.shotActive = false;
        this.shotEvents = null;
        this.ballInHand = null;
        this.aiDelay = 0;
        document.body.classList.add('match');
        this.updateHud();
        this.ui.log(`${rules.name} match vs AI (${difficulty})`);
        if (lag) this.startLag();
        else this.startBreak('player');
    }
```

Add after `start`:

```js
    /** The plain { id, onTable } list the rules read. */
    tableView(){
        return tableView(this.game.balls);
    }

    /** Ball objects for a list of ids, potted ones left out. */
    ballsFor(ids){
        return this.game.balls.filter(b => ids.includes(b.id) && !b.fallen);
    }

    /** May the player reposition the cue ball, and where? A 9-ball break has
        to be placed behind the head string; ball in hand goes anywhere. */
    placementBounds(){
        if (this.active && this.isBreak && this.rules.breakInKitchen && this.turn === 'player'){
            return { xMax: -Table.LENGTH / 4 };
        }
        return null;
    }
```

- [ ] **Step 3: The lag hides the strip, the break racks from the rules**

In `startLag()`, after `this.game.clearTable();` add:

```js
        this.gameState.strip.hide(); // nothing racked yet — nothing to show
```

Replace `startBreak(who)`:

```js
    /** Lag settled (or skipped): rack the game and hand `who` the break. */
    startBreak(who){
        this.phase = 'play';
        this.isBreak = true;
        this.shotActive = false;
        this.lag = null;
        this.game.rack(this.rules.layout(Ball.RADIUS, Table.LENGTH / 4));
        this.setTurn(who, true);
        if (who === 'player'){
            this.ui.log(this.gameState.timedBreak
                ? 'Your break — time the needle, up to 200% if you find the red'
                : 'Your break — the power bar opens up to 150% for it');
            // The break can be placed: offer the placement camera.
            this.ui.show('placeBallBtn');
            this.ui.log(this.rules.breakInKitchen
                ? 'Place your break anywhere behind the head string with Place Ball (P), or just shoot from here'
                : 'Place your break with Place Ball (P), or just shoot from here');
            if (this.rules.id === '9ball'){
                this.ui.log('Hit the 1 first — a pot or four balls to a cushion makes the break legal');
            }
        } else {
            this.ui.log('The AI breaks');
        }
    }
```

At the end of `setTurn(who, keepTurn = false)` (after the `else { … }` block) add:

```js
        this.updateHud();
```

- [ ] **Step 4: Targets and the AI's context**

Replace `targetsFor`, `isOnEight` and `legalFirstContact` (three methods) with:

```js
    /** Legal target balls for `who` right now, from the rules. Nothing to
        aim at during the lag but the far rail. */
    targetsFor(who){
        if (this.phase === 'lag') return [];
        return this.ballsFor(this.rules.targets(who, this.tableView()));
    }

    /** What `who` would be on after potting `ball` — the AI and the coach
        play position to this. */
    nextFor(who, ball){
        return this.ballsFor(this.rules.nextTargets(who, this.tableView(), ball.id));
    }

    /** Everything the AI needs to plan a turn. */
    aiContext(){
        return {
            targets: this.targetsFor('ai'),
            opponents: this.targetsFor('player'),
            tableOpen: this.rules.tableOpen('ai', this.isBreak),
            nextFor: ball => this.nextFor('ai', ball),
            rules: this.rules,
        };
    }
```

- [ ] **Step 5: Shot events, rail tracking, potting**

Replace the `this.shotEvents = { … }` literal in `onShotFired` with:

```js
        this.shotEvents = {
            potted: [],
            scratch: false,
            // The rail rule: has any ball touched a cushion since the cue ball's
            // first object-ball contact? And which object balls have touched
            // one at all — the break needs four.
            railAfter: false,
            railBalls: new Set(),
            // Whatever the verdict will need to know about how things stood
            // when the shot began (8-ball: was the shooter on the 8?; 9-ball:
            // which ball was lowest).
            snapshot: this.rules.beforeShot(by, this.tableView()),
        };
```

In `onBallPotted(id)`, delete the line `this.potted.add(id);`.

Replace `onRailContact(ball, rail)`:

```js
    /** Cushion contacts, routed here from Game.onBallCollide. The lag cares
        which rail: the foot cushion exactly once, a side rail never. In play
        the 9-ball rail rule only cares that some ball touched one after the
        first contact, and the break counts how many object balls did. */
    onRailContact(ball, rail){
        if (this.phase === 'lag'){
            const who = ball === this.game.cueball ? 'player'
                      : (ball === this.game.lagBall ? 'ai' : null);
            if (!who) return;
            const st = this.lag[who];
            if (rail === 'long'){
                st.side++;
            } else if (rail === 'foot'){
                // Cannon fires a contact per step while the ball is against the
                // cushion; only count separate visits to it.
                if (this.lagTime - st.lastFoot > 0.25) st.foot++;
                st.lastFoot = this.lagTime;
            }
            return;
        }
        if (!this.shotActive) return;
        const ev = this.shotEvents;
        if (this.game.cueball.firstContactId !== null) ev.railAfter = true;
        if (ball.id > 0) ev.railBalls.add(ball.id);
    }
```

In `update(dt)`, replace

```js
                if (this.ballInHand === 'ai'){
                    this.ballInHand = null;
                    this.ai.chooseBallInHand(this.targetsFor('ai'));
                    this.ui.log('The AI places the cue ball');
                }
                this.ai.beginTurn(this.targetsFor('ai'), this.targetsFor('player'),
                                  !this.groups.ai);
```

with

```js
                if (this.ballInHand === 'ai'){
                    this.ballInHand = null;
                    this.ai.chooseBallInHand(this.aiContext());
                    this.ui.log('The AI places the cue ball');
                }
                this.ai.beginTurn(this.aiContext());
```

- [ ] **Step 6: The verdict**

Replace the whole of `resolveShot()`:

```js
    resolveShot(){
        this.shotActive = false;
        const shooter = this.turn;
        const ev = this.shotEvents;
        const wasBreak = this.isBreak;
        this.isBreak = false;

        const v = this.rules.judge({
            shooter,
            potted: ev.potted,
            scratch: ev.scratch,
            firstContact: this.game.cueball.firstContactId,
            railAfter: ev.railAfter,
            breakRailBalls: ev.railBalls,
            wasBreak,
            snapshot: ev.snapshot,
            table: this.tableView(),
        });

        for (const id of v.respot) this.gameState.respot(id);
        for (const line of v.log) this.ui.log(line);
        this.updateHud();

        if (v.end){
            const winner = v.end.winner === 'shooter' ? shooter : this.other(shooter);
            this.endMatch(winner, v.end.detail);
            return;
        }

        if (v.foul){
            // The incoming player gets the cue ball in hand, anywhere on the table.
            const opp = this.other(shooter);
            this.ballInHand = opp;
            this.ui.log(`Foul by ${shooter === 'player' ? 'you' : 'the AI'} — ${v.foul}`);
            this.setTurn(opp, true);
            if (opp === 'player'){
                // The placement camera is the precise way to set the ball down —
                // offered in a match only while ball in hand is held (exit = confirm).
                this.ui.show('placeBallBtn');
                this.ui.log('Ball in hand — press Place Ball (P) to move the cue ball, exit to confirm');
            } else {
                this.ui.log('The AI has ball in hand');
            }
            return;
        }

        if (v.keepTurn) this.setTurn(shooter, true);
        else this.setTurn(this.other(shooter));
    }
```

- [ ] **Step 7: The HUD**

Replace `updateHud()` and `renderPanel(panelId, group)`:

```js
    updateHud(){
        if (!this.rules) return;
        const table = this.tableView();
        if (this.rules.id === '9ball'){
            // One shared rack for both sides: the strip carries it. The panels
            // just say whose turn it is and whether they hold ball in hand.
            for (const who of ['player', 'ai']){
                const panel = document.getElementById(who === 'player' ? 'p1Panel' : 'aiPanel');
                panel.querySelector('.ballRow').innerHTML = '';
                const mine = this.turn === who && this.phase === 'play';
                panel.querySelector('.groupLabel').textContent =
                    !mine ? '' : (this.ballInHand === who ? 'Ball in hand' : 'Shooting');
            }
            this.gameState.refreshStrip();
            return;
        }
        this.renderPanel('p1Panel', this.rules.hud('player', table));
        this.renderPanel('aiPanel', this.rules.hud('ai', table));
    }

    renderPanel(panelId, { group, potted }){
        const panel = document.getElementById(panelId);
        const label = panel.querySelector('.groupLabel');
        const row = panel.querySelector('.ballRow');

        if (!group){
            label.textContent = 'Open table';
            row.innerHTML = '';
            return;
        }

        label.textContent = group === 'solid' ? 'Solids' : 'Stripes';
        row.innerHTML = '';
        const ids = [...this.rules.groupIds(group), 8];
        for (const id of ids){
            const icon = document.createElement('span');
            icon.className = 'ballIcon'
                + (id > 8 ? ' stripe' : '')
                + (potted.includes(id) ? ' potted' : '');
            icon.style.setProperty('--ball-color', colorOf(id));
            const num = document.createElement('span');
            num.className = 'ballNum';
            num.textContent = id;
            icon.appendChild(num);
            row.appendChild(icon);
        }
    }
```

- [ ] **Step 8: Grep for leftovers**

```bash
grep -n "groups\|potted\.\|SOLIDS\|STRIPES\|groupOf\|isOnEight\|legalFirstContact" js/MatchManager.js
```

Expected: only `potted.includes(id)` inside `renderPanel` and the `potted` destructuring / `ev.potted` uses. No `this.groups`, no `this.potted`.

---

### Task 3: Game chooser, match start, placement bounds in the game state

**Files:**
- Modify: `index.html` (main menu; help list)
- Modify: `css/styles.css` (`#tableChoice` rules become shared)
- Modify: `js/GameState.js` (constructor; `startMatch`; `enterCam`; `togglePlaceCam`; `exitCam`; `adviceContext`)

- [ ] **Step 1: The chooser in `index.html`**

Before `<div id="tableChoice">` in the main menu insert:

```html
      <div id="gameChoice">
        <span>Game</span>
        <button type="button" id="gameEightBtn" class="active">8-ball</button>
        <button type="button" id="gameNineBtn">9-ball</button>
      </div>
```

In the help list, after the `9-ball —` line from phase 1, add:

```html
        <li>9-ball match — lowest ball first, every shot. A scratch, wrong ball first, hitting nothing, or no ball reaching a cushion after contact is a foul: ball in hand for the other side, and the 9 goes back on the spot if it fell. Break from behind the head string; a legal 9 wins the rack, on the break too</li>
```

- [ ] **Step 2: Share the chooser styles**

In `css/styles.css` change the four selectors `#tableChoice{`, `#tableChoice button{`, `#tableChoice button:hover{`, `#tableChoice button.active{` to `#tableChoice, #gameChoice{`, `#tableChoice button, #gameChoice button{`, `#tableChoice button:hover, #gameChoice button:hover{`, `#tableChoice button.active, #gameChoice button.active{`. Inside the `(max-width: 600px)` block change `#tableChoice button{ width: auto; … }` to `#tableChoice button, #gameChoice button{ … }`. Then give the two rows different spacing: after the shared `#tableChoice, #gameChoice{ … }` rule add

```css
#gameChoice{ margin-top: 22px; }
#tableChoice{ margin-top: 10px; }
```

- [ ] **Step 3: Game state**

Constructor, after `this.practiceGame = '8ball';`:

```js
      // Which game the next match plays; the main-menu chooser sets it.
      this.matchGame = '8ball';
```

Button hooks, next to the table chooser hooks:

```js
      document.getElementById('gameEightBtn').onclick = () => this.setMatchGame('8ball');
      document.getElementById('gameNineBtn').onclick = () => this.setMatchGame('9ball');
```

Add next to `setTableMode`:

```js
    /** Which game the next match plays. The chooser buttons and the
        difficulty menu's heading follow it. */
    setMatchGame(id){
      this.matchGame = id;
      document.getElementById('gameEightBtn').classList.toggle('active', id === '8ball');
      document.getElementById('gameNineBtn').classList.toggle('active', id === '9ball');
      document.querySelector('#difficultyMenu h1').textContent =
        id === '9ball' ? '9-ball · AI difficulty' : 'AI difficulty';
    }
```

Replace `startMatch`:

```js
    startMatch(difficulty){
      const rules = this.matchGame === '9ball' ? new NineBallRules() : new EightBallRules();
      this.resetTable('rack', rules);
      this.ui.showMatchHud();
      // Lag for the break like the pros, unless you'd rather always go first.
      this.matchManager.start(difficulty,
        document.getElementById('lagChk').checked, rules); // sets state via setTurn
      trackAction('match');
    }
```

In `enterCam(mode)`, after `this.freeCam.enable(mode);` add:

```js
      // A 9-ball break is placed behind the head string; otherwise anywhere.
      this.freeCam.setBounds(this.matchManager.placementBounds());
```

In `togglePlaceCam`, replace

```js
      if (fc.enabled) fc.mode = 'place';
      else this.enterCam('place');
```

with

```js
      if (fc.enabled){
        fc.mode = 'place';
        fc.setBounds(this.matchManager.placementBounds());
      } else {
        this.enterCam('place');
      }
```

In `exitCam()`, after `this.freeCam.disable();` add:

```js
      this.freeCam.setBounds(null);
```

In `adviceContext()`, replace the match branch's return with:

```js
            return {
                targets: mm.targetsFor('player'),
                opponents: mm.targetsFor('ai'),
                tableOpen: mm.isBreak,
                matchPlay: true,
                nextFor: ball => mm.nextFor('player', ball),
                rules: mm.rules,
            };
```

and add `rules: this.rules,` to the practice branch's return.

- [ ] **Step 4: Browser check — chooser, 9-ball match start, bounds**

Reload, paste the harness, then:

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
document.getElementById('gameNineBtn').click();
const chooser = { matchGame: gs.matchGame, heading: document.querySelector('#difficultyMenu h1').textContent,
  nineActive: document.getElementById('gameNineBtn').classList.contains('active') };
document.getElementById('lagChk').checked = false;
gs.startMatch('easy');
const el = document.getElementById('rackStrip');
gs.togglePlaceCam();
const bounds = gs.freeCam.bounds;
const clamped = gs.freeCam.clampToBounds(0.5, 0);
gs.leaveCam();
({ chooser, rules: mm.rules.id, up: __table().filter(b => b.on).length, stripShown: !el.classList.contains('hide'),
   next: el.querySelector('.stripBall.next').dataset.id,
   p1: document.querySelector('#p1Panel .groupLabel').textContent, ai: document.querySelector('#aiPanel .groupLabel').textContent,
   rows: document.querySelectorAll('#matchHud .ballIcon').length,
   xMax: +bounds.xMax.toFixed(4), clampedX: +clamped.x.toFixed(4), boundsCleared: gs.freeCam.bounds.xMax > 1,
   lastLogs: [...document.querySelectorAll('#gamelog li')].slice(-4).map(li => li.textContent) });
```

Expected: `matchGame: '9ball'`, heading `'9-ball · AI difficulty'`, `rules: '9ball'`, `up: 9`, `stripShown: true`, `next: '1'`, `p1: 'Shooting'`, `ai: ''`, `rows: 0`, `xMax: -0.6858`, `clampedX: -0.6858`, `boundsCleared: true`, and logs mentioning the head string and the 1.

---

### Task 4: AI position tiers

**Files:**
- Modify: `js/ShotAdvisor.js` (`choosePosition`, `planBreak`, `safetyCandidates`, `bestBallInHandSpot`, `advise`, `describePot`)
- Modify: `js/AIPlayer.js` (`PROFILES`, `beginTurn`, `planShot`, `planNoPot`, `pickSafety`, `chooseBallInHand`, `resolveStroke`, `poseStick`, the strike)

**Interfaces:**
- Produces: `choosePosition(shot, targets, style, nextBalls) -> { x, y, power, rest, next }` with styles `'none' | 'safe' | 'analytic'` (`'full'` accepted as `'analytic'`); `planBreak(mustHit = null)`; safety candidates carry `railOk`; `bestBallInHandSpot(targets, samples, nextFor = null, style = 'none')`; `AIPlayer.beginTurn(ctx)`, `chooseBallInHand(ctx)`; plans carry `spinX`, `spinY`; `PROFILES[level].position`, `.tipErr`.

- [ ] **Step 1: `choosePosition` with powers**

Replace the whole method (from its doc comment through the closing brace) with:

```js
    /** Pick the tip contact and pace for a pot: predict where each option
        leaves the cue ball — the same slide/grab model the cue ball itself
        runs — and keep the one that avoids following it into a pocket
        ('safe') and, at 'analytic', leaves the best shot on the next ball,
        trying a few firmer strokes as well as the pot's own pace. Returns
        the tip offset (x is always 0 here — side english is the shadow
        search's job), the power as a fraction of a full stroke, the
        predicted cue-ball rest and the shot that would then be on.

        `nextBalls` is what the shooter is on once `shot.ball` drops. Callers
        that know the rules pass it (9-ball: the next lowest); without it the
        8-ball reading applies: any other target, then the 8. */
    choosePosition(shot, targets, style, nextBalls = null){
        const none = { x: 0, y: 0, power: shot.power, rest: null, next: null };
        if (style === 'none') return none;
        if (style === 'full') style = 'analytic'; // the coach's old name for it

        const assist = this.assist;
        const q = shot.cuePath[0], g = shot.cuePath[1];
        const dCue = Math.hypot(g.x - q.x, g.z - q.z);
        if (dCue < 1e-3) return none;
        const dir = { x: (g.x - q.x) / dCue, z: (g.z - q.z) / dCue };
        const cos2 = shot.cut * shot.cut;
        const sin2 = 1 - cos2;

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

        const tips = style === 'safe' ? [0, -0.35, -0.7] : [-0.7, -0.35, 0, 0.35, 0.7];
        // 'safe' plays the pot's own pace; 'analytic' also tries firmer
        // strokes for shape, each capped at a full stroke.
        const powers = [];
        for (const m of (style === 'analytic' ? [1, 1.4, 1.9] : [1])){
            const p = Math.min(1, shot.power * m);
            if (!powers.includes(p)) powers.push(p);
        }

        const cue = this.game.cueball;
        let best = { ...none, score: -Infinity };
        powers.forEach((power, pi) => {
            const v0 = (power * MAX_IMPULSE / Ball.MASS) * SETTLE;
            const vcSq = v0 * v0 - A * dCue;
            if (vcSq <= 0.04) return;
            const vc = Math.sqrt(vcSq);
            for (const y of tips){
                // Tip offset sets ωR/v; the cloth erodes it toward natural roll
                // over the approach, then the grab converts what survives.
                const k0 = TIP_K * y;
                const erode = SLIP_DECEL * dCue / Math.max(0.2, v0 * vc);
                const k = k0 < 1 ? Math.min(1, k0 + erode) : Math.max(1, k0 - erode);
                const spinTerm = Math.max(-SPIN_CAP,
                    Math.min(SPIN_CAP, ROLL_GAIN * k * vc * cos2));
                const vAfter = vc * sin2 + spinTerm; // along the shot line after the grab
                const run = Math.sign(vAfter) * vAfter * vAfter / A;
                const rx = reflect1D(g.x + dir.x * run, RAIL_X);
                const rz = reflect1D(g.z + dir.z * run, RAIL_Z);

                // Prefer the natural stroke and the softer pace on ties.
                let score = -0.05 * Math.abs(y) - 0.03 * pi;
                // Never follow (or screw) the cue toward a pocket mouth.
                for (const p of assist.pockets){
                    if (Math.hypot(rx - p.x, rz - p.z) < 0.16) score -= 5;
                }
                let reply = null;
                if (style === 'analytic' && next.length){
                    const saved = cue.mesh.position.clone();
                    const wasFallen = shot.ball.fallen;
                    cue.mesh.position.set(rx, Ball.RADIUS, rz);
                    shot.ball.fallen = true; // it will be in the pocket
                    reply = assist.findBest(next);
                    shot.ball.fallen = wasFallen;
                    cue.mesh.position.copy(saved);
                    if (reply) score += 3 * reply.score;
                }
                if (score > best.score){
                    best = { x: 0, y, power, rest: { x: rx, z: rz }, next: reply, score };
                }
            }
        });
        return best.score === -Infinity ? none : best;
    }
```

- [ ] **Step 2: `planBreak` through a required ball**

Change the signature to `planBreak(mustHit = null)` and replace the apex search (from `// Drive through the ball of the cluster nearest the cue` through the closing brace of the `for` loop) with:

```js
        // The ball to drive through: the one the rules say must be struck
        // first, if it is in the pack (9-ball's 1), else the one nearest the
        // cue — the apex off a fresh rack — so the full blow lands in the pack.
        const cue = this.game.cueball.mesh.position;
        let apex = null, bestD = Infinity;
        if (mustHit && packed.includes(mustHit)){
            apex = mustHit;
            bestD = Math.hypot(apex.mesh.position.x - cue.x, apex.mesh.position.z - cue.z);
        } else {
            for (const b of packed){
                const d = Math.hypot(b.mesh.position.x - cue.x, b.mesh.position.z - cue.z);
                if (d < bestD){ bestD = d; apex = b; }
            }
        }
```

- [ ] **Step 3: Rail-aware safeties**

In `safetyCandidates`, after the line computing `rz`, add:

```js
                // Does either ball reach a cushion? 9-ball's rail rule makes a
                // safety that leaves both balls short a foul.
                const railOk = Math.abs(C.x + ux * dOb) > RAIL_X || Math.abs(C.z + uz * dOb) > RAIL_Z
                            || Math.abs(C.x - ux * D + ux * dCue) > RAIL_X
                            || Math.abs(C.z - uz * D + uz * dCue) > RAIL_Z;
```

and add `railOk,` to the pushed candidate object (after `errMult: 1,`).

- [ ] **Step 4: Ball in hand that weighs the leave**

Replace `bestBallInHandSpot(targets, samples)`:

```js
    /** Ball in hand: sample legal cue-ball spots, keep the one offering the
        best shot on a legal target. More samples = better placement sense.
        Levels that play position (`style` analytic or sim) also weigh the
        leave on the next ball for the dozen best pots: the spot that makes
        the pot AND leaves the run-out beats the spot that merely makes the pot. */
    bestBallInHandSpot(targets, samples, nextFor = null, style = 'none'){
        const assist = this.assist;
        const cue = this.game.cueball;
        const saved = cue.mesh.position.clone();

        const legalSpot = () => {
            for (let t = 0; t < 40; t++){
                const x = (Math.random() * 2 - 1) * RAIL_X;
                const z = (Math.random() * 2 - 1) * RAIL_Z;
                const clear = this.game.balls.every(b =>
                    b === cue || b.fallen ||
                    Math.hypot(b.mesh.position.x - x, b.mesh.position.z - z) > D + 0.002);
                if (clear) return { x, z };
            }
            return null;
        };

        const cands = [];
        for (let i = 0; i < samples; i++){
            const spot = legalSpot();
            if (!spot) continue;
            cue.mesh.position.set(spot.x, Ball.RADIUS, spot.z);
            const s = assist.findBest(targets);
            cands.push({ spot, score: s ? s.score : -1, shot: s });
        }
        cands.sort((a, b) => b.score - a.score);
        let best = cands[0] || null;

        if (best && nextFor && (style === 'analytic' || style === 'sim')){
            let top = null;
            for (const c of cands.slice(0, 12)){
                if (!c.shot) continue;
                cue.mesh.position.set(c.spot.x, Ball.RADIUS, c.spot.z);
                const pos = this.choosePosition(c.shot, targets, 'analytic', nextFor(c.shot.ball));
                const total = c.score + 0.5 * (pos.next ? pos.next.score : 0);
                if (!top || total > top.total) top = { ...c, total, position: pos };
            }
            if (top) best = top;
        }

        cue.mesh.position.copy(saved);
        return best;
    }
```

- [ ] **Step 5: The coach uses the rules too**

In `advise(ctx)`:

- destructure `rules = null` as well: `const { targets, opponents = [], matchPlay = false, tableOpen = false, nextFor = null, rules = null } = ctx;`
- change `const brk = this.planBreak();` to `const brk = this.planBreak(targets.length === 1 ? targets[0] : null);`
- replace `const safety = wantSafety ? (this.safetyCandidates(targets, opponents)[0] || null) : null;` with

```js
        let safeties = wantSafety ? this.safetyCandidates(targets, opponents) : [];
        if (rules && rules.requiresRailAfterContact) safeties = safeties.filter(s => s.railOk);
        const safety = safeties[0] || null;
```

In `describePot`, the power the coach quotes should be the position's: replace the two `${Math.round(shot.power * 100)}%` with `${pct}%` and add `const pct = Math.round((position ? position.power : shot.power) * 100);` after `const cut = shot.cutDeg;`. In the returned object change `power: shot.power,` to `power: position ? position.power : shot.power,`.

- [ ] **Step 6: The AI**

In `js/AIPlayer.js` replace the `spinPlay` comment lines in the PROFILES doc with:

```js
// position — how the level plays for shape: 'none' always centre ball at the
//   pot's pace; 'safe' stop/draw only to avoid following the object ball into
//   a pocket; 'analytic' tip heights and a few paces, leave scored on the next
//   ball, and ball in hand weighed for the run-out; 'sim' the shadow-physics
//   search (phase 3 — plays as 'analytic' until then).
// tipErr — σ of where the tip actually lands, in spin-pad units, on both axes.
//   A shaky cue costs position even when the pot drops.
```

and in the four profiles replace `spinPlay: 'none'` → `position: 'none', tipErr: 0.15`, `spinPlay: 'safe'` → `position: 'safe', tipErr: 0.10`, hard's `spinPlay: 'full'` → `position: 'analytic', tipErr: 0.05`, pro's `spinPlay: 'full'` → `position: 'sim', tipErr: 0.02`.

Replace `beginTurn(targets, opponents = [], tableOpen = false)`:

```js
    /** Plan a shot from the match's context — legal targets, the other
        side's balls (for judging safeties), whether a cluster break is on,
        and what comes next after each ball — and start the stroke sequence. */
    beginTurn(ctx){
        this.plan = this.planShot(ctx);
        this.pull = 0;
        this.timer = this.profile.think;
        this.state = this.plan ? 'think' : 'idle';
        // Show the chosen tip contact on the spin pad as the AI settles in —
        // the same control the player uses, moving in real time.
        if (this.plan){
            this.game.gameState.spinControl.setSpin(this.plan.spinX || 0, this.plan.spinY || 0);
            // A timed break is played on the meter in front of you, not decided
            // off screen — put the bar up and let it sweep while the AI settles.
            if (this.plan.breakZone) this.game.gameState.showAIBreakMeter(this.plan.breakAt);
        }
    }
```

Replace the head of `planShot` through the `if (!plan) return null;` line:

```js
    planShot({ targets, opponents = [], tableOpen = false, nextFor = null, rules = null }){
        const shots = this.advisor.potCandidates(targets);

        let plan = null;
        if (shots.length){
            const shot = this.profile.pickRandom
                ? shots[(Math.random() * shots.length) | 0]
                : shots[0];
            // A desperate best pot (long, thin, or a low-percentage bank) —
            // a disciplined level would rather play safe than donate the table.
            if (shot.score >= this.profile.minPotScore){
                // Position play by level. 'sim' is the shadow search of phase 3;
                // until it lands, Pro plays the analytic search like Hard.
                const style = this.profile.position === 'sim' ? 'analytic' : this.profile.position;
                const pos = this.advisor.choosePosition(shot, targets, style,
                                                        nextFor ? nextFor(shot.ball) : null);
                plan = {
                    dir: { x: shot.aimDir.x, z: shot.aimDir.z },
                    impulse: pos.power * MAX_IMPULSE,
                    errMult: 1,
                    spinX: pos.x,
                    spinY: pos.y,
                };
            }
        }
        if (!plan) plan = this.planNoPot(targets, opponents, tableOpen, rules);
        if (!plan) return null;
```

After the block that scales `plan.impulse` by the power error (ending `plan.impulse * (1 + gauss() * this.profile.powerErr)));`) add:

```js
        // The tip lands a little off the spot the level chose, so a shaky cue
        // costs position even when the pot drops. Sampled once here, not per
        // frame, so the stick addresses one contact and strikes that one.
        const t = this.profile.tipErr;
        let sx = (plan.spinX || 0) + gauss() * t;
        let sy = (plan.spinY || 0) + gauss() * t;
        const m = Math.hypot(sx, sy);
        if (m > 1){ sx /= m; sy /= m; }
        plan.spinX = sx;
        plan.spinY = sy;
```

Replace `planNoPot(targets, opponents, tableOpen)`:

```js
    planNoPot(targets, opponents, tableOpen, rules = null){
        const advisor = this.advisor;

        if (tableOpen){
            // One legal ball only (9-ball's lowest): the break must go through it.
            const b = advisor.planBreak(targets.length === 1 ? targets[0] : null);
            if (b) return b;
        }

        if (Math.random() >= this.profile.sprayChance){
            const s = this.pickSafety(targets, opponents, rules);
            if (s) return s;
        }
        return advisor.planSpray(targets)
            || advisor.planKick(targets)
            || advisor.planSpray(targets, false);
    }
```

Replace `pickSafety(targets, opponents)`:

```js
    pickSafety(targets, opponents, rules = null){
        let candidates = this.advisor.safetyCandidates(targets, opponents);
        // 9-ball: a safety that leaves both balls short of a cushion is a foul.
        if (rules && rules.requiresRailAfterContact) candidates = candidates.filter(c => c.railOk);
        if (!candidates.length) return null;
        const pool = candidates.slice(0, Math.min(this.profile.safetyPool, candidates.length));
        const pick = pool[(Math.random() * pool.length) | 0];
        return { ...pick, errMult: this.profile.safetyErrMult };
    }
```

Replace the head of `chooseBallInHand(targets)`:

```js
    /** Ball in hand: sample legal cue-ball spots, keep the one offering the
        best shot on a legal target — and, at the levels that play position,
        the best leave on the ball after it. More samples = better placement. */
    chooseBallInHand(ctx){
        const best = this.advisor.bestBallInHandSpot(
            ctx.targets, this.profile.bihSamples, ctx.nextFor, this.profile.position);
        if (!best) return;
```

Replace `resolveStroke()`:

```js
    resolveStroke(){
        const dir = this.plan.dir;
        const constraints = gatherStickConstraints(
            this.game, -dir.x, -dir.z, this.target.mesh.position);
        const yMin = reachableYMin(constraints);
        const spinY = Math.max(yMin, this.plan.spinY || 0);
        // Side stays inside the pad's circle once the height is clamped.
        const maxX = Math.sqrt(Math.max(0, 1 - spinY * spinY));
        const spinX = Math.max(-maxX, Math.min(maxX, this.plan.spinX || 0));
        const cx = spinX * MAX_TIP * Ball.RADIUS;
        const cy = spinY * MAX_TIP * Ball.RADIUS;
        return { yMin, spinX, spinY, cx, cy, elev: elevationFor(constraints, cy).elev };
    }
```

In `poseStick()`, replace

```js
        // Address the contact that survived, with the backswing behind it.
        const cy = stroke.cy;
        const surf = Math.sqrt(Math.max(Ball.RADIUS * Ball.RADIUS - cy * cy, 1e-6));
        this.stick.position.set(0, cy, surf + TIP_GAP + this.pull);
```

with

```js
        // Address the contact that survived, with the backswing behind it.
        // Group +X is the shooter's right, as on the player's stick.
        const { cx, cy } = stroke;
        const surf = Math.sqrt(Math.max(Ball.RADIUS * Ball.RADIUS - cx * cx - cy * cy, 1e-6));
        this.stick.position.set(cx, cy, surf + TIP_GAP + this.pull);
```

In the `'strike'` case replace `this.game.cueball.setSpin(0, stroke.spinY);` with `this.game.cueball.setSpin(stroke.spinX, stroke.spinY);`.

- [ ] **Step 7: Browser check — Hard AI plans position and side-capable strokes**

Reload, paste the harness, then:

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
document.getElementById('gameNineBtn').click();
document.getElementById('lagChk').checked = false;
gs.startMatch('hard');
mm.isBreak = false;
g.clearTable();
g.cueball.placeAt(-0.3, 0.1);
g.balls.find(b => b.id === 1).placeAt(0.9, 0.5);
g.balls.find(b => b.id === 2).placeAt(-0.9, -0.3);
g.balls.find(b => b.id === 9).placeAt(0.2, -0.5);
const ctx = mm.aiContext();
const plan = mm.ai.planShot(ctx);
const bih = gs.advisor.bestBallInHandSpot(ctx.targets, 30, ctx.nextFor, 'analytic');
({ profile: mm.ai.profile.position, tipErr: mm.ai.profile.tipErr,
   plan: plan && { hasSpin: typeof plan.spinX === 'number' && typeof plan.spinY === 'number', impulse: +plan.impulse.toFixed(3) },
   bih: bih && { score: +bih.score.toFixed(3), weighed: !!bih.position, total: bih.total && +bih.total.toFixed(3) },
   nextForOne: ctx.nextFor(ctx.targets[0]).map(b => b.id) });
```

Expected: `profile: 'analytic'`, `tipErr: 0.05`, `plan.hasSpin: true`, `plan.impulse > 0`, `bih.weighed: true`, `nextForOne: [2]`.

---

### Task 5: 9-ball match rules end to end, 8-ball match regression

**Files:** none changed.

- [ ] **Step 1: Unit tests**

```bash
node --test test/rules.test.mjs
```

Expected: `# pass 9`.

- [ ] **Step 2: 9-ball fouls and the win**

Reload, paste the harness. Each block starts a fresh match so the turn is the player's, then skips the break rule with `mm.isBreak = false`.

Wrong ball first:

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
const fresh = () => { gs.exitToMenu(); document.getElementById('gameNineBtn').click(); document.getElementById('lagChk').checked = false; gs.startMatch('easy'); mm.isBreak = false; g.clearTable(); };
fresh();
g.cueball.placeAt(-0.6, 0);
g.balls.find(b => b.id === 1).placeAt(0.3, 0.3);
g.balls.find(b => b.id === 2).placeAt(0.0, 0);
__shoot(__aimAt(2), 0.4);
({ turn: mm.turn, bih: mm.ballInHand, lastLogs: [...document.querySelectorAll('#gamelog li')].slice(-3).map(li => li.textContent) });
```

Expected: a "Foul by you — wrong ball first (the 2, the 1 was on)" log, then `turn: 'ai'` (the AI may already have been given ball in hand and placed; `bih` is `'ai'` or `null` if it has already placed).

No rail after contact:

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
gs.exitToMenu(); document.getElementById('gameNineBtn').click(); document.getElementById('lagChk').checked = false; gs.startMatch('easy'); mm.isBreak = false; g.clearTable();
g.cueball.placeAt(-0.3, 0);
g.balls.find(b => b.id === 1).placeAt(0.0, 0);
__shoot(__aimAt(1), 0.12);
({ turn: mm.turn, lastLogs: [...document.querySelectorAll('#gamelog li')].slice(-3).map(li => li.textContent) });
```

Expected: "Foul by you — no ball reached a cushion after contact", `turn: 'ai'`.

The same tap but firm enough for the 1 to reach the foot rail is a legal dry shot: rerun with impulse `0.5`. Expected: no foul log, `turn: 'ai'`, a "Your turn"-free log tail (the AI is simply on).

9 on a foul is respotted:

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
gs.exitToMenu(); document.getElementById('gameNineBtn').click(); document.getElementById('lagChk').checked = false; gs.startMatch('easy'); mm.isBreak = false; g.clearTable();
g.cueball.placeAt(-0.6, -0.07);
g.balls.find(b => b.id === 9).placeAt(-1.1, 0.42);
g.balls.find(b => b.id === 1).placeAt(0.5, -0.4);
__shoot(__aimAt(9), 0.5, { x: 0, y: -0.8 });
const nine = g.balls.find(b => b.id === 9);
({ nineUp: nine.onTable, nineX: +nine.mesh.position.x.toFixed(3), state: gs.state, turn: mm.turn,
   lastLogs: [...document.querySelectorAll('#gamelog li')].slice(-4).map(li => li.textContent) });
```

Expected: `nineUp: true`, `nineX: 0.686` (the foot spot), `state` is `'watching'` (AI's turn), logs include "The 9 ball goes back on the foot spot" and the wrong-ball foul, and no win banner.

A legal 9 wins:

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
gs.exitToMenu(); document.getElementById('gameNineBtn').click(); document.getElementById('lagChk').checked = false; gs.startMatch('easy'); mm.isBreak = false; g.clearTable();
g.cueball.placeAt(-0.6, -0.07);
g.balls.find(b => b.id === 9).placeAt(-1.1, 0.42);
__shoot(__aimAt(9), 0.5, { x: 0, y: -0.8 });
({ state: gs.state, title: document.querySelector('#message h1').textContent, body: document.querySelector('#message h2').textContent });
```

Expected: `state: 'matchover'`, `title: 'You win!'`, body "You potted the 9 ball. Nice shooting."

- [ ] **Step 3: 9-ball break tracks rails**

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
gs.exitToMenu(); document.getElementById('gameNineBtn').click(); document.getElementById('lagChk').checked = false; gs.startMatch('easy');
g.cueball.forward.set(1, 0, 0);
gs.fireShot(2.0, 0);
__run(1.5);
const mid = { rails: mm.shotEvents.railBalls.size, railAfter: mm.shotEvents.railAfter, first: g.cueball.firstContactId };
__settle();
({ mid, turn: mm.turn, lastLogs: [...document.querySelectorAll('#gamelog li')].slice(-3).map(li => li.textContent) });
```

Expected: `mid.first: 1`, `mid.railAfter: true`, `mid.rails >= 4` on a full-power break; no "four balls" foul in the logs.

- [ ] **Step 4: 8-ball match regression**

```js
const g = window.game, gs = g.gameState, mm = gs.matchManager;
gs.exitToMenu(); document.getElementById('gameEightBtn').click(); document.getElementById('lagChk').checked = false; gs.startMatch('easy'); mm.isBreak = false; g.clearTable();
g.cueball.placeAt(-0.6, -0.07);
g.balls.find(b => b.id === 1).placeAt(-1.1, 0.42);
g.balls.find(b => b.id === 9).placeAt(0.5, -0.4);
g.balls.find(b => b.id === 8).placeAt(0.9, 0.3);
__shoot(__aimAt(1), 0.5, { x: 0, y: -0.8 });
const afterOne = { groups: { ...mm.rules.groups }, turn: mm.turn, label: document.querySelector('#p1Panel .groupLabel').textContent,
  icons: document.querySelectorAll('#p1Panel .ballIcon').length, pottedIcons: document.querySelectorAll('#p1Panel .ballIcon.potted').length,
  stripHidden: document.getElementById('rackStrip').classList.contains('hide') };
g.balls.find(b => b.id === 9).placeAt(-1.1, 0.42);
__shoot(__aimAt(9), 0.5, { x: 0, y: -0.8 });
({ afterOne, afterNine: { turn: mm.turn, lastLogs: [...document.querySelectorAll('#gamelog li')].slice(-4).map(li => li.textContent) } });
```

Expected: `afterOne.groups: { player: 'solid', ai: 'stripe' }`, `turn: 'player'`, `label: 'Solids'`, `icons: 8`, `pottedIcons: 1`, `stripHidden: true`. After the 9: a "You sank the AI's 9 ball — it stays down" log and `turn: 'ai'`.

- [ ] **Step 5: Console clean, screenshot**

`read_console_messages` with `onlyErrors` shows nothing. Take a screenshot of a 9-ball match in progress with the strip under the panels.
