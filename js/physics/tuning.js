// Tuned constants shared by the physics, aim assist, coach and AI, kept in one
// place so the predictions always match the table.

/* ---------- Stroke ---------- */

// Impulse (N·s) of a 100% shot: ~8.8 m/s off the tip, ~5.3 m/s once the cloth
// grips. Tuned together with Ball.ROLL_DECEL.
export const MAX_IMPULSE = 1.5;
// Extra power allowed on the break (~8 m/s after the grip).
export const BREAK_SCALE = 1.5;

/* ---------- Pace model used by the advisor and aim assist ---------- */

// A struck ball settles to this fraction of its launch speed within a few
// steps: cannon's floor friction acts like a constraint at the 1/480 s step.
export const SETTLE = 0.6;
export const ROLL_LOSS = 0.65;   // v² lost per metre of roll at pot pace
export const SLIDE_KEEP = 0.69;  // share of the contact speed the object ball keeps through its slide

/* ---------- Cue-ball spin model (WhiteBall) ---------- */

export const SPIN_RATIO = 2.5;   // ωR per unit v per unit tip offset (solid sphere)
export const MAX_TIP = 0.7;      // tip offset limit as a fraction of R
export const TIP_K = SPIN_RATIO * MAX_TIP;  // ωR/v per unit of spin-pad height
export const ROLL_GAIN = 2 / 7;  // spin converted to speed once the cloth grips
export const SLIDE_GRIP = 5 / 7; // a spinless sliding ball rolls on at this share of its speed
export const SPIN_CAP = 1.2;     // m/s cap on the spin's contribution
export const SLIP_DECEL = 5.0;   // m/s² at which the cloth erodes spin toward natural roll

/* ---------- Cushions (Cushion.js) ---------- */

// Restitution rises from E0 for a ball creeping in toward E1 at pace
// (scale E_SPEED m/s of normal approach).
export const CUSHION_E0 = 0.73;
export const CUSHION_E1 = 0.90;
export const CUSHION_E_SPEED = 0.9;
export const CUSHION_MU = 0.2;     // ball-cushion sliding friction
export const CUSHION_NOSE = 1.27;  // nose height over R (WPA: 63.5% of the ball)

/* ---------- Table lines (ball centres) ---------- */

// Centre of a ball resting against a cushion: long rails at z = ±RAIL_Z,
// short rails at x = ±RAIL_X.
export const RAIL_X = 1.3430;
export const RAIL_Z = 0.6572;
// Placement bounds: a ball pressed flat against the walls.
export const WALL_X = 1.3405;
export const WALL_Z = 0.6572;
