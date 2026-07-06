# Pool Practice

A free-practice pool table for training your aim and shot visualisation — no ads,
no multiplayer, and the aiming guide can be switched off so you learn to see the
lines yourself.

## Run it

```bash
npm install
npm run dev
```

Then open the printed local URL (production build: `npm run build && npm run preview`).

## Controls

- **Aim** — move the mouse; the cue stick follows the cue ball → cursor direction.
- **Shoot** — press and drag *backwards* (like pulling the cue back) to charge
  power, release to strike. The vertical power bar on the left of the table and
  the planned launch speed (m/s) update live.
- **Spin / english** — click the small cue ball in the left panel to place the
  tip contact point: above center = follow, below = draw, sides = left/right
  english. The dot shows the current setting; "Center" resets it.
- **Reposition cue ball** — grab the cue ball itself and drag it (ball in hand).
- **Aiming guide** — toggle in the top bar or in Settings. When on, it shows the
  cue path, the ghost ball at contact, the object ball's projected line, and the
  cue ball's tangent deflection. When off you get nothing but the stick — just
  like a real table.
- **Settings** (modal) — number of object balls (1–15, default full triangle),
  layout (racked triangle to break, or a random "already broken" spread), and
  the guide toggle.

## Physics & dimensions

Everything is simulated in real SI units and scaled to pixels only at draw time:

- 9 ft tournament table, playing surface **2.54 m × 1.27 m** (100″ × 50″)
- Regulation balls: **57.15 mm** diameter (2¼″), 170 g
- 4 corner pockets (mouth ≈ 11.7 cm) + 2 side pockets (≈ 13.5 cm)
- Equal-mass elastic ball–ball collisions (restitution 0.95, positional
  overlap correction)
- Full spin simulation: each ball carries an angular velocity. A slipping ball
  feels cloth sliding friction (μ ≈ 0.2) that torques it toward natural roll,
  so **stun, draw, follow and english emerge from the physics** — backspin
  genuinely pulls the cue ball back after contact
- Cue strike model: tip offset h from center gives ω = 5·v·h / (2R²)
- Cushion rebound (restitution 0.75) with Coulomb-limited rail friction acting
  on the tangential slip, so side spin changes the rebound angle
- Balls are rendered as real rotating spheres: every frame each moving ball's
  orientation matrix is integrated from its angular velocity and the texture
  (stripe band, number caps) is re-projected, so you can watch the roll,
  check your follow/draw, and see side spin on the cue ball's red dots
- Fixed 480 Hz physics substeps for stable high-speed collisions
- Max shot speed 10 m/s (a hard break); HUD shows live cue-ball speed,
  fastest ball speed, and last shot speed in m/s and km/h

Scratched cue balls are respotted at the head spot automatically.
