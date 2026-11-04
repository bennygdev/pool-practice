# Pool Practice

![A match against the computer on the blue Billiards table](docs/screenshot.png)

A 3D pool game for practising on your own or playing against the computer.
It runs in the browser on desktop, tablet and phone. Aiming aids and a coach
help you learn the angles, and the ball physics is built on real-table
measurements, so what you practise here carries over to a real table.

**Play it at https://pool.outerpixel.com**

## Features
- **Free practice**: rack 8-ball or 9-ball, set up any position from the
  ball drawer, or start from one of 8 practice templates (straight pots, cut
  angles, long pots, rail cuts, banks, safeties and more). Lesson mode puts
  the balls back after a miss so you can try the same shot again.
- **Play the computer**: 8-ball or 9-ball at four levels, from beginner to
  pro, with an optional lag for the break and ball in hand after fouls.
- **Aiming aids**: shot suggestion, ghost ball, parallel aim and aim lines.
  When you are snookered in a match or in 9-ball practice, the suggestion
  finds the way out off one, two or three cushions.
- **Coach**: says what a strong player would do from here: pot, position,
  play safe or escape a snooker. For a pot it gives the aim margin (how far
  off you can be and still pot it) and the pot chance for an experienced
  player. It thinks three balls ahead, like a good player: it shows where to
  strike the cue ball on a small spin pad (draw, stop, follow, side), says
  why that tip beats the plain one, marks where the cue ball should stop,
  and gives the order for the next balls. Advice only, it never moves your
  aim or your spin.
- **Cue control**: spin pad, a cue stick you pull back and push through,
  cue elevation, a fine-touch mode for soft shots and a timed break meter.
  The stick only lifts as far as it needs to clear a rail or a ball, so it
  stays out of your view of the shot.
- **Real-table physics**: balls slide, then roll. Where the tip strikes sets
  the spin, so draw, follow, side, squirt and swerve behave as they do on a
  real table, along with throw, cushion rebounds and a break that spreads
  the pack the way a real one does.
- **Two tables**: Heyball (rounded snooker-style pockets) and Billiards
  (straight-cut WPA pockets), both with the standard 9 ft playing area of
  2.54 x 1.27 m. The physics and the table you see share one set of
  measurements, so the ball meets the pocket you see.
- **Free camera**: fly anywhere around the table, even while the computer
  is down on its shot.

## How to play

### Getting started
1. On the main menu pick **Match vs AI** or **Free Practice**, and a table.
2. Drag (or swipe) to aim. The camera turns around the cue ball.
3. Hold **Space**, or tap the cue ball, to build power. Let go to shoot.
4. Set spin on the cue ball picture at the bottom right, or pick Follow,
   Stop or Draw.
5. Not sure what to play? Press **A** for a suggested shot, or **K** for
   the coach.

### Controls
| Key | What it does |
| --- | --- |
| Drag / swipe | Aim and turn the camera |
| Scroll / pinch | Zoom |
| Left / Right | Fine aim (hold Shift for even finer) |
| Up / Down | Tilt the camera |
| Space (hold) | Build power, let go to shoot |
| Esc | Cancel the shot |
| A | Suggest a shot, or the way out of a snooker |
| K | Coach |
| G | Ghost ball: where the cue ball has to be when it hits |
| V | Parallel aim: two dots to bring together |
| T | Show or hide the object ball's path |
| C | Cue stick: drag it back and let go to shoot (hold Shift for soft shots) |
| B | Timed break meter |
| L | Lesson mode |
| F | Free camera (WASD or arrows to fly, E / Q for height) |
| P | Place the cue ball when you have ball in hand |
| M | Mute |

On phones and tablets, buttons on screen cover fine aim, camera tilt, the
aim line and the shot suggestion. The full list, with more detail, is in
the game under **How to play**.

### Rules
**8-ball.** The table is open after the break, and the first ball you pot
makes solids or stripes yours. Clear your group, then pot the 8 to win.
Potting the 8 before your group is cleared (the break included), or
scratching as it goes down, loses the game. You don't call pockets: any
legal pot counts. A foul (potting the cue ball, hitting nothing, or hitting
the wrong ball first) gives the other player ball in hand.

**9-ball.** Hit the lowest numbered ball first on every shot. A legal pot of
the 9 wins, on the break too. Break from behind the head string, and either
pot a ball or drive at least four balls to a cushion. The fouls are the same
as 8-ball, plus no ball reaching a cushion after contact; the other player
gets ball in hand, and the 9 goes back on its spot if it went down. These
are the WPA rules without the push-out and the three-foul rule.

### Computer levels
| Level | Plays like |
| --- | --- |
| Easy | a beginner |
| Medium | someone who has played for a few months to a year |
| Hard | an experienced player, 2 to 5 years in |
| Pro | a top player: near-perfect aim, strong position and safety play |

## Running it yourself
There is nothing to install or build. Serve the project folder with any
static web server, for example:

```bash
npx serve .
```

Then open the address it prints (http://localhost:3000 by default). This
needs [Node.js](https://nodejs.org). Opening `index.html` straight from disk
won't work, because browsers only load JavaScript modules over http.

If you are changing the code, `python dev_server.py` (http://localhost:8138)
tells the browser not to cache files, so every reload picks up your edits.

## Tests
```bash
node --test test/rules.test.mjs
```

Checks the 8-ball and 9-ball rules and the rack layouts.

## Layout
| Folder | Contents |
| --- | --- |
| `js/game` | game loop, state, input, cameras, aiming, the A and G keys, ball setup, lesson mode |
| `js/scene` | the table as you see it: lamps, table model, playing surfaces, potted balls in the pockets |
| `js/physics` | balls, cue strike and spin, cue reach (what the stick can hit past rails and balls), cloth, ball-on-ball and cushion models, pockets, table, shadow simulation, tuning constants |
| `js/assist` | aim assist, bank shots, shot lines, shot advisor, coach advice, thinking ahead (the coach's plan for the next balls), position search, snooker escape, shot odds (pot chances for the AI and the A key), ghost ball, parallel aim |
| `js/match` | match flow, the lag, rules, AI levels, AI strategy, AI player |
| `js/ui` | HUD, match panels, coach panel, power bar, spin pad, cue stick, free camera, templates |
| `js/audio` | sound |
| `libs` | three.js r137, cannon-es |
| `assets` | table model, ball textures, environment map, sounds, icons |

## The physics
The ball model and its numbers come from published research and
measurements:
- Dr. Dave Alciatore's [technical proofs](https://drdavepoolinfo.com/technical-proof/)
  for the ball on the cloth, the cue strike, squirt and throw
- the [pooltool](https://github.com/ekiefl/pooltool) simulator and Leckie
  and Greenspan's slide, roll and spin model
- Han (2005) for how balls rebound off the cushions
- Marlow's measurements for the friction between two balls
- WPA rules and equipment specs for the pockets, cushions, rack and the lag

## Privacy
The live site at pool.outerpixel.com sends a small usage ping to the
author's analytics when the page opens and when a practice or match starts.
It holds the event name, the page path and the referring site, nothing else.
Copies running anywhere else, your own included, send nothing (see
`js/tracker.js`).

## Contributing
Bug reports and ideas are welcome as GitHub issues. If you want to change
the code, please open an issue first so we can talk it through. The code is
plain JavaScript modules with no build step; run the tests before sending a
pull request.

## Credits
- Started from [Billiards](https://github.com/elijah-atkins/Billiards) by
  elijah-atkins, where the table model, ball textures, environment map and
  site icons come from. That project in turn builds on Nik Lever's
  [three.js games course](https://github.com/NikLever/threejs-games-course)
  and [WebGL-Billiards](https://github.com/jaks6/WebGL-Billiards) by jaks6.
- [three.js](https://threejs.org) r137 and
  [cannon-es](https://github.com/pmndrs/cannon-es), both MIT licensed,
  are bundled in `libs/`.
- Font: [Rubik](https://fonts.google.com/specimen/Rubik) from Google Fonts.

## License
Copyright (C) 2026 bennygdev

Pool Practice is licensed under the Apache License, Version 2.0. You can
use, change and share it, including in other projects, as long as you keep
the copyright and licence notices and say which files you changed. See
[LICENSE](LICENSE) for the full text. It comes with no warranty.