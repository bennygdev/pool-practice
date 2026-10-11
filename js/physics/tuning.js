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
// Tip offset limit as a fraction of R, at the edge of the spin pad. The new
// physics puts the edge at the miscue limit (setTipLimit).
export let MAX_TIP = 0.7;
export let TIP_K = SPIN_RATIO * MAX_TIP;  // ωR/v per unit of spin-pad height
export function setTipLimit(limit){
    MAX_TIP = limit;
    TIP_K = SPIN_RATIO * limit;
}
export const ROLL_GAIN = 2 / 7;  // spin converted to speed once the cloth grips
export const SLIDE_GRIP = 5 / 7; // a spinless sliding ball rolls on at this share of its speed
export const SPIN_CAP = 1.2;     // m/s cap on the spin's contribution
export const SLIP_DECEL = 5.0;   // m/s² at which the cloth erodes spin toward natural roll

/* ---------- New physics (Cloth.js; physics.mode 'cloth') ---------- */

// Ball on cloth (Dr. Dave's typical values; pooltool's defaults).
export const CLOTH_MU_S = 0.2;     // sliding friction
export const CLOTH_MU_R = 0.01;    // rolling resistance
export const CLOTH_SPIN_DECEL = 10.9; // rad/s², spin about the vertical (μsp = 0.444 R)
// Ball on ball: restitution, and friction from Alciatore's fit to Marlow's
// data, μ = A + B·exp(-C·slip speed).
export const BALL_E = 0.95;
export const BALL_MU_A = 9.951e-3;
export const BALL_MU_B = 0.108;
export const BALL_MU_C = 1.088;
// How long two balls stay in contact in a 2 m/s impact (Sorokin, via Dr.
// Dave: 250-300 µs). Sets the springiness of packed balls (Cluster.js).
export const BALL_CONTACT_TIME = 2.7e-4;
// Cue strike (TP A.30): miscue limit at the pad's edge, tip efficiency, ball
// to cue mass (6 oz / 19 oz), ball to shaft end mass (2.5° squirt at R/2).
export const CLOTH_TIP = 0.5;
export const TIP_ETA = 0.87;
export const CUE_MASS_RATIO = 6 / 19;
export const END_MASS_RATIO = 22;
// Stick speed per N·s of shot impulse: a centre-ball hit would leave at
// strength / m. The power bar then scales it by STROKE_GAIN, plus a little
// more for touch shots, so a centre ball travels as far per % as with the
// classic physics from 5% to 70% (measured with rails). Harder shots run up
// to ~20% further, so a 200% break reaches a real 11 m/s.
export const STROKE_K = 1 / (0.17 * 1.2737);
export const STROKE_GAIN = 0.62;
export const STROKE_SOFT = 0.15;
export const STROKE_SOFT_P = 0.08;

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
