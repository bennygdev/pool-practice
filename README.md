# Pool Practice

A 3D pool table built with three.js and cannon-es. Practise on your own with
aiming aids and a coach, or play 8-ball or 9-ball against an AI.

Play it at https://pool.outerpixel.com

## Features
- **Free practice**: rack 8-ball or 9-ball, or set up any position from the
  ball drawer or the practice templates. Lesson mode rewinds the table after
  a miss.
- **Match vs AI**: 8-ball or 9-ball at four difficulty levels, with an
  optional lag for the break and ball in hand after fouls.
- **Aiming aids**: shot recommendation (with the way out of a snooker),
  ghost ball, parallel aim, target lines and a coach that suggests a pot,
  position or safety.
- **Cue control**: spin pad, draggable cue stick with elevation, and a timed
  break.
- **Physics**: balls slide, then roll, on the cloth. The tip's contact point
  sets the spin, so draw, follow, side, squirt and swerve behave as on a
  real table, along with collision throw, cushion rebounds and a frozen rack
  that breaks the way a real one does.
- **Two tables**: Heyball (rounded snooker-style jaws, 86 mm at the fall)
  and Billiards (straight-cut WPA pockets), both with the standard 9-ft
  playing area of 2.54 x 1.27 m. The physics and the drawn table share one
  pocket spec, so the ball meets the jaws you see.

Controls are listed in the game under **How to play**.

## Running locally
No build step. Serve the project root:

```
python dev_server.py
```

Then open http://localhost:8138. Any static server works, but
`dev_server.py` sends no-cache headers so edited modules always reload.

## Tests
```
node --test test/rules.test.mjs
```

## Layout
| Folder | Contents |
| --- | --- |
| `js/game` | game loop, state, input, cameras, aiming, the A and G keys, ball setup, lesson mode |
| `js/scene` | the table as you see it: lamps, table model, playing surfaces, potted balls in the pockets |
| `js/physics` | balls, cue strike and spin, cue reach (what the stick can hit past rails and balls), cloth, ball-on-ball and cushion models, table, shadow simulation, tuning constants |
| `js/assist` | aim assist, bank shots, shot lines, shot advisor, coach advice, position search, snooker escape, shot odds (pot chances for the AI and the A key), ghost ball, parallel aim |
| `js/match` | match flow, the lag, rules, AI levels, AI strategy, AI player |
| `js/ui` | HUD, match panels, power bar, spin pad, cue stick, free camera, templates |
| `js/audio` | sound |
| `libs` | three.js r137, cannon-es |
| `assets` | table model, ball textures, environment map, sounds, icons |

## Credits
Contains code and resources derived from:
- https://github.com/NikLever/threejs-games-course
- https://github.com/jaks6/WebGL-Billiards
