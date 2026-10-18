// Tuned constants shared by the physics, aim assist, coach and AI, kept in one
// place so the predictions always match the table.

/* ---------- Ball ---------- */

// A pool ball: 57.15 mm across, 170 g.
export const BALL_RADIUS = 0.05715 / 2;
export const BALL_MASS = 0.17;
// Gravity (m/s²) for the physics engine, the cloth model and the potted
// balls' drop alike.
export const GRAVITY = 9.81;

/* ---------- Stroke ---------- */

// Impulse (N·s) of a 100% shot: a centre ball leaves at ~5.5 m/s (the power
// bar maps it to a stroke, see STROKE_K below).
export const MAX_IMPULSE = 1.5;
// Extra power allowed on the break (150%: ~8.2 m/s).
export const BREAK_SCALE = 1.5;

/* ---------- Pot pace ---------- */

// Base pace of a pot: the object ball arrives with half a metre of roll to
// spare (~0.3 m/s at the hole). The aim assist, banks, coach, AI and position
// search all start from it.
export const POT_SPARE = 0.5;

/* ---------- Cloth, ball impacts and cue (Cloth.js) ---------- */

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
// Cue strike (TP A.30): tip offset at the spin pad's edge as a fraction of
// R (the miscue limit), tip efficiency, ball to cue mass (6 oz / 19 oz),
// ball to shaft end mass (2.5° squirt at R/2).
export const MAX_TIP = 0.5;
export const TIP_ETA = 0.87;
export const CUE_MASS_RATIO = 6 / 19;
export const END_MASS_RATIO = 22;
// Stick speed per N·s of shot impulse: a centre-ball hit would leave at
// strength / m. The power bar then scales it by STROKE_GAIN, plus a little
// more for touch shots (distance per % fitted from 5% to 70%, with rails).
// Harder shots run up to ~20% further, so a 200% break reaches a real 11 m/s.
export const STROKE_K = 1 / (BALL_MASS * 1.2737);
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

/* ---------- Table ---------- */

// Playing area, cushion nose to cushion nose: the 9-ft pool and Joy heyball
// size, 100 x 50 in. Pockets and balls are built at their own real sizes.
export const TABLE_LENGTH = 2.54;
export const TABLE_WIDTH = 1.27;
// Centre of a ball resting against a cushion: long rails at z = ±RAIL_Z,
// short rails at x = ±RAIL_X.
export const RAIL_X = TABLE_LENGTH / 2 - BALL_RADIUS;
export const RAIL_Z = TABLE_WIDTH / 2 - BALL_RADIUS;
// Placement bounds: a ball pressed flat against the walls.
export const WALL_X = RAIL_X - 0.0025;
export const WALL_Z = RAIL_Z;
// The wooden rail's flat top over the bed, and how far the body reaches out
// past the cushion noses all round (the GLB's Base).
export const RAIL_HEIGHT = 0.0444;
export const BODY_OUT = 0.1593;
// The cushion's top across the rail, measured off the same mesh: height over
// the bed at each distance back from the cushion nose. The rubber nose sits
// 36.5 mm up and rises to the rail's flat top 28.5 mm further back.
export const CUSHION_TOP = [[0, 0.0365], [0.005, 0.0388], [0.010, 0.0407], [0.015, 0.0422],
                            [0.020, 0.0434], [0.025, 0.0442], [0.0285, RAIL_HEIGHT]];
