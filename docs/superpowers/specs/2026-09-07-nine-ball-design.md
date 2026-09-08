# 9-ball design

Date: 2026-09-07
Status: all three phases implemented on 2026-09-08, awaiting Ben's playtest before commit

## Goal

Add 9-ball to the game in two places: a "Play 9-ball" run-out in free practice, and a 9-ball match against the AI chosen from the main menu. Both follow standard 9-ball rules (WPA), minus push-out and the three-foul rule. A shared rack strip shows the nine balls, which are down, and which is next. The aim assist in 9-ball also sets the cue-ball tip position for position on the next ball, and the AI's position play scales by difficulty in 9-ball.

## Non-goals

- Push-out after the break. Three consecutive fouls losing the game.
- 9-ball combination or carom search in the AI.
- Race-to-N matches. One rack is one match, as 8-ball is today.
- Changing 8-ball's rules or its anywhere-on-the-table break placement.
- Changing the english physics (squirt, swerve, max tip offset, cushion reverse response). Measured findings are recorded separately and can be a later phase.

## Rules of 9-ball as implemented

- The rack is a diamond of nine balls on the foot spot: 1 at the apex, 9 in the centre, 2 to 8 in random order.
- The break is played from behind the head string. The cue ball must hit the 1 first.
- On every shot the cue ball must contact the lowest-numbered ball on the table first.
- After a legal contact, any ball that drops counts, including the 9 by combination or carom. Potting the 9 on a legal shot, break included, wins the rack.
- A shot is a foul when the cue ball is pocketed, hits nothing, hits a ball other than the lowest first, or when nothing is potted and no ball (cue ball included) touches a cushion after the first contact. A break is also a foul when nothing is potted and fewer than four object balls touch a cushion.
- After a foul the opponent has ball in hand anywhere. If the 9 dropped on that shot it is respotted on the foot spot. Any other ball that dropped stays down.
- On a legal shot: a ball dropped keeps the turn, nothing dropped passes it.

## Architecture

### Rules objects (`js/Rules.js`)

Both games become a rules object with the same interface. The module is pure JavaScript with no THREE, cannon or DOM imports, so it runs under Node for unit tests. Callers pass in a plain **table view**: an array of `{ id, onTable }` for the object balls.

```
class NineBallRules / EightBallRules
  id                       '9ball' | '8ball'
  name                     '9-ball' | '8-ball'
  ids                      object-ball ids this game racks (1..9 or 1..15)
  breakInKitchen           true for 9-ball, false for 8-ball
  requiresRailAfterContact true for 9-ball, false for 8-ball
  reset()                  per-rack state (8-ball: groups)
  layout(radius, footX)    { spots: [{x,z}], ids: [...] }, spots[i] takes ids[i]
  targets(who, table)      legal target ids right now
  nextTargets(who, table, potId)
                           legal targets after potId drops on a legal shot
  practiceTargets(table)   free-practice targets (9-ball: the lowest; 8-ball: every ball, the 8 included)
  practiceNextTargets(table, potId)
                           free-practice targets after potId drops
  tableOpen(who, isBreak)  may the AI play a cluster break
  beforeShot(who, table)   snapshot the verdict needs (8-ball: on the 8?; 9-ball: lowest id)
  judge(ctx)               verdict, see below
  hud(who, table)          data for the HUD (8-ball: groups + potted; 9-ball: next + potted)
```

`judge` receives `{ shooter, potted, scratch, firstContact, railAfter, breakRailBalls, wasBreak, snapshot, table }` where `shooter` is `'player'` or `'ai'`, `potted` is the ids that dropped this shot in order, `railAfter` is whether any ball touched a cushion after the cue ball's first object-ball contact, and `breakRailBalls` is the set of object-ball ids that touched a cushion during the shot. It returns:

```
{ foul: null | 'reason text',
  end:  null | { winner: 'shooter' | 'opponent', detail: 'text' },
  keepTurn: boolean,
  respot: [ids],
  log: ['lines already worded for the log'] }
```

Log lines use "You" / "The AI" from `shooter`. The 8-ball judge reproduces every branch of today's `MatchManager.resolveShot` exactly: the 8 ending the game three ways, the three foul reasons, break pots keeping the turn with the table open, the first pot claiming a group, the opponent's ball staying down, and own-ball pots keeping the turn.

The 9-ball judge:

1. Foul if `scratch`, if `firstContact` is null ("the cue ball hit nothing"), or if `firstContact` is not `snapshot.lowest` ("wrong ball first").
2. Otherwise, if `wasBreak`: foul if nothing potted and `breakRailBalls.size < 4` ("fewer than four balls to a cushion on the break").
3. Otherwise, if nothing potted and not `railAfter`: foul ("no ball reached a cushion").
4. On a foul: `respot` contains 9 if 9 is in `potted`; `keepTurn` false; no `end`.
5. Legal: if 9 in `potted`, `end` with `winner: 'shooter'` ("potted the 9 ball", with "on the break" appended when `wasBreak`). Else `keepTurn` is `potted.length > 0`.

A helper `lowestOnTable(ids, table)` is exported. Rack layouts:

- 8-ball moves `Game.rackSpots` and `Game.rackOrder` into `EightBallRules.layout` unchanged, including the 0.1 mm gap and the WPA corner constraints.
- 9-ball builds rows of 1, 2, 3, 2, 1 back from the foot spot with the same spacing maths. Slot order is apex, then each row left to right. Slot 0 is the 1, slot 4 (middle of the third row) is the 9, slots 1 to 3 and 5 to 8 take a shuffle of 2 to 8.

### Game (`js/Game.js`)

- `rack(layout)` takes the layout from a rules object. Balls in `layout.ids` are placed and reset; object balls not in the layout are taken off the table with `removeFromTable`. Cue ball resets to the head spot, the lag ball is removed, the camera resets as now.
- `spotBall(id)` places a ball on the foot spot. If another ball is within a diameter plus 2 mm, the spot moves toward the foot rail in steps of half a radius until it is clear. If it reaches the rail without finding room it moves toward the head instead from the foot spot.
- `onBallCollide` keeps routing cushion contacts to the match manager for the lag, and now also during play.

### Rail tracking (`js/MatchManager.js`)

`onRailContact(ball, rail)` during play, while a shot is active: if the cue ball's `firstContactId` is not null, set `shotEvents.railAfter = true`; if the ball is an object ball, add its id to `shotEvents.railBalls`. Contacts before the first object-ball contact do not satisfy the rail rule.

### Match manager

Keeps the turn machine, ball in hand, the lag, the settle timing and the end-of-match overlay. Loses the solids/stripes constants, `groups`, `potted`, `groupOf`, `isOnEight` and `legalFirstContact`. In their place:

- `start(difficulty, lag, rules)` stores the rules object and calls `rules.reset()`.
- `tableView()` builds the table view from `game.balls`.
- `targetsFor(who)` maps `rules.targets(who, tableView())` to ball objects. Empty during the lag, as now.
- `startBreak(who)` racks with `rules.layout(Ball.RADIUS, Table.LENGTH / 4)`. For 9-ball the log says the break is placed behind the head string.
- `placementBounds()` returns `{ xMax: -Table.LENGTH / 4 }` when the player is placing for a 9-ball break, otherwise null. The place camera applies it (see FreeCam).
- `onShotFired(by)` builds `shotEvents = { potted: [], scratch: false, railAfter: false, railBalls: new Set(), snapshot: rules.beforeShot(by, tableView()) }`.
- `resolveShot()` calls `rules.judge(...)`, respots each id in `verdict.respot` through the game state, writes `verdict.log`, then: `end` maps `'shooter'`/`'opponent'` to `'player'`/`'ai'` and ends the match; a `foul` follows today's ball-in-hand flow; otherwise the turn goes to the shooter when `keepTurn` is true, else to the other side.
- `updateHud()` uses `rules.hud`. 8-ball renders the two group rows as today. 9-ball leaves the ball rows empty, sets the active panel's label to "Shooting" or "Ball in hand" and the other's to blank, and renders the shared strip.
- The AI is started with a context object (see AI) built from the rules: targets, opponents, `tableOpen`, and a `nextFor(ball)` function.

### FreeCam placement bounds

`FreeCam` gains `setBounds({ xMin, xMax, zMin, zMax })`, all optional, defaulting to the wall limits. `moveBallTo` clamps to them. The game state passes the match manager's `placementBounds()` when entering the place camera and clears them on exit.

### Game state (practice)

- New button `play9Btn` "Play 9-ball" directly under "Play 8-ball". Shown by `showPracticeHud`, hidden by `showMatchHud` and `hideAllHud`.
- `rules` is null in the sandbox or a rules object after a rack. `practiceGame` remembers the last racked game so "Play again" re-racks the same one.
- `rack8Ball()` and `rack9Ball()` share `rackGame(rules)`: `resetTable('rack', rules)`, `ballsOnTable = rules.ids.slice()`, `practiceMode = 'rack'`, `breakPending = true`, practice HUD, log line, strip shown for 9-ball.
- Sandbox entry points (`resetTable('empty')`, `emptyTable`, `applyTemplate`) set `rules` to null and hide the strip.
- `coloredBallEnteredHole` in a 9-ball practice rack logs the pot and refreshes the strip. Potting the 9 ends the rack: state `'cleared'`, banner "Rack finished!" / "9 ball potted", buttons Play again and Exit to menu. Balls potted out of order are allowed. 8-ball practice is unchanged.
- `aimedBall()` and `adviceContext()` use `rules.practiceTargets(table)` when a rules object is set, so the A key, coach, ghost ball and parallel aim target the lowest ball in 9-ball practice while 8-ball practice keeps every ball, the 8 included, as a target. `adviceContext` also carries `nextFor(ball)` from `rules.practiceNextTargets`, and `ShotAdvisor.choosePosition` accepts the next balls directly so the coach in 9-ball positions for the next lowest ball rather than falling back to the 8.
- `fireShot` records `lessonLowest` (the lowest ball at strike, 9-ball practice only). `updateLesson` counts a shot as a success only if it potted a ball, did not scratch, and, when `lessonLowest` is set, the cue ball's first contact was that ball. The wrong-ball case logs "Wrong ball first, table rewound".
- `restoreState` and `respot(id)` refresh the strip. `respot(id)` calls `game.spotBall(id)` and adds the id back to `ballsOnTable`.
- Main menu gains a Game chooser beside the Table chooser: two buttons, 8-ball (default) and 9-ball. `matchGame` stores the choice. `startMatch(difficulty)` creates the matching rules object, and the difficulty menu's heading reads "9-ball · AI difficulty" when 9-ball is chosen.

### Rack strip (`js/RackStrip.js`, `#rackStrip`)

A fixed element at the top centre, below the match panels in a match. Nine ball images from `assets/pool-table/Nball.png`, the same files the catalogue uses, each in a round frame. Potted balls are greyed with the existing cross overlay. The lowest ball on the table gets a bright ring and a small "next" caption. `render(table, lowest)` rebuilds the nine icons; `show()` / `hide()`. Sizes follow the existing HUD media queries.

### A key in 9-ball (position assist)

When a rules object with `id === '9ball'` is active and the player may shoot, the A key runs the position search (below) for the lowest ball. While it runs, the log says "Working out the position" and repeat presses are ignored. When it finishes the aim snaps to the chosen line, the spin pad dot moves to the chosen tip position, and one log line reads like today's with the tip added: "1 ball into the foot-right corner, cut 23°, power ~45%, half a tip of draw with a touch of left english". If no pot exists the log says so, as today. Nothing is drawn on the cloth. Outside 9-ball the A key is unchanged.

### AI position tiers

`AIPlayer.PROFILES` renames `spinPlay` to `position` and adds `tipErr`:

| Level  | position   | tipErr |
|--------|------------|--------|
| easy   | none       | 0.15   |
| medium | safe       | 0.10   |
| hard   | analytic   | 0.05   |
| pro    | sim        | 0.02   |

`tipErr` is the standard deviation of a gaussian added to the chosen tip x and y at strike, in pad units, then clamped to the pad and the stick's reachable zone. Pot accuracy (`aimErrDeg`, `powerErr`) is unchanged.

`ShotAdvisor.choosePosition(shot, nextBalls, style)`:

- `none`: centre ball, pot pace.
- `safe`: as today (stop or draw only to avoid a scratch), one power.
- `analytic`: tip heights -0.7, -0.35, 0, 0.35, 0.7 times power multipliers 1, 1.4, 1.9 of the pot pace, capped at full power. The leave is predicted with the existing one-cushion model and scored by the best shot on `nextBalls` from the predicted rest, times 3, minus 0.05 per unit of tip offset, minus 0.03 per power step, minus 5 if the rest is within 0.16 m of a pocket. Returns `{ x: 0, y, power, rest, next }`.
- `sim`: the position search below, falling back to `analytic` if it finds nothing.

`nextBalls` comes from the caller's `nextFor(shot.ball)`. The 8-ball fallback to the 8 ball lives in `EightBallRules.nextTargets`, so the advisor no longer special-cases it.

`bestBallInHandSpot(targets, samples, nextFor)` samples as today, keeps the best twelve spots by pot score, and for `analytic` and `sim` levels rescores each as pot score plus half the leave score from `choosePosition(..., 'analytic')`. `none` and `safe` levels keep the plain best-pot choice.

`safetyCandidates` marks each candidate `railOk` when the predicted straight path of either ball crosses a rail line. When the rules require a rail after contact, candidates without `railOk` are dropped.

`planBreak(targets)` drives through the lowest target when it is in the pack, otherwise the nearest packed ball as today. In 9-ball `tableOpen` is true only on the actual break.

`AIPlayer.resolveStroke` applies tip error and side, and `poseStick` offsets the tip sideways by the chosen x so the AI's stick shows the english it plays. Execution error (aim and power) is applied when the plan is final, which for `sim` is after the search completes.

### Shadow simulation (`js/ShadowSim.js`)

`simulateShot(game, { dir, impulse, spin, elev }, { maxTime, settleSpeed })` plays a shot through the real engine and returns `{ potted, scratch, firstContact, railAfter, cueRest, objRest, time }` without changing the visible table.

- Muting: `game.simEvents` is an array while a simulation runs. `Game.onBallCollide` records rail contacts into it and returns before sound and match routing. `Game.updateUI` pushes ball-drop events into it instead of dispatching them. `Ball.onEnterHole` and `WhiteBall.onEnterHole` skip the pocket sound while it is set.
- Snapshot per ball: body position, quaternion, velocity, angular velocity, sleep state, `fallen`, `onTable`, mesh visibility. Cue ball extras: `spin`, `spinArmed`, `followDrawActive`, `spinRatio`, `shotDir`, `fdTangent`, `fdSpin`, `followDrawDelay`, `followDrawTimer`, `firstContactId`.
- Run: set spin, `hitDir`, then loop `world.step(FIXED)` and `stepPhysics(FIXED)` for every ball, dropping any ball whose centre falls below the bed through `onEnterHole`. Stop when every ball still on the table is under `settleSpeed` (default 0.15 m/s), when the cue ball scratches, or at `maxTime` (default 6 s).
- Restore: every body is removed from the world, its state written back, re-added if it was on the table, and put to sleep or woken to match. Flags and meshes follow. `simEvents` is cleared.
- Running the same simulation twice from the same table must give identical results, and the table view, positions and sleep states must be identical before and after a run.

### Position search (`js/PositionSearch.js`)

Input: the pot (`AimAssist.findBest` result for the target), `nextBalls`, the rules object, the game. Candidates are tip height -0.7, -0.35, 0, 0.35, 0.7 by power multiplier 1, 1.4, 1.9 (capped at full power), first at zero side, then the three best of those with side -0.6 and +0.6. A side candidate whose object ball misses is corrected once: the object ball's simulated departure direction is compared with the pocket line, the aim is rotated by the difference, and the candidate is simulated again. At most 27 simulations, one per frame through `step()`, so the game keeps rendering.

Scoring: candidates that do not pot the target or that scratch are rejected. The rest score as the best shot on `nextBalls` from the simulated cue rest with the target removed, minus 0.02 per power step, minus 0.02 per unit of side, minus 0.02 per unit of tip height, minus 0.5 if the rest is within 0.16 m of a pocket. With no next ball (the target is the 9) every legal candidate scores zero before penalties, so the plainest stroke wins.

Output: `{ x, y, power, aimDir, rest, next, cutDeg, label }`. Consumers are the 9-ball A key and the Pro AI, which waits in its think state until the search finishes.

## Phases

1. Rules objects with unit tests, `Game.rack(layout)`, `spotBall`, free practice 9-ball button, strip, lesson enforcement, helpers targeting the lowest ball. 8-ball practice and match behave exactly as before.
2. 9-ball match: Game chooser, match manager on rules objects, rail tracking, kitchen placement, respot, HUD, end of match. AI analytic tiers, tip error, ball in hand with the next ball, rail-aware safeties. 8-ball AI inherits the Hard and Pro upgrades.
3. Shadow simulation, position search, the 9-ball A key, Pro AI on the search.

Each phase ends in a working game. Commits are made by Ben after each phase.

## Testing

- `test/rules.test.mjs` run with `node --test`: diamond layout geometry (nine spots, apex on the foot spot, 9 in slot 4, 2 to 8 a permutation, neighbours a diameter plus 0.1 mm apart); `lowestOnTable`; `targets` and `nextTargets` for both games; every 9-ball verdict branch listed above; 8-ball verdicts for every branch of today's `resolveShot`.
- Browser checks through the preview, driving the engine by hand as in the english measurements: rail tracking sets `railAfter` and `railBalls` correctly; the strip renders potted and next states; the kitchen bound clamps placement; `spotBall` slides off an occupied spot; the shadow simulation restores the table exactly and is deterministic; the A key in 9-ball snaps the aim and moves the dot.
- A full 8-ball match and 8-ball practice rack are played through after phases 1 and 2 to confirm nothing regressed.
