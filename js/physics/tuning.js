// Tuned constants shared by the physics, aim assist, coach and AI, kept in one
// place so the predictions always match the table.

/* ---------- Tables ---------- */

// Each table mode's own sizes and physics: the playing area cushion nose to
// cushion nose, the balls, the cloth, the cushions, the cue and what 100%
// power means. The table in play sets the live values further down
// (useTable), where each one's meaning is given.
// Pockets are built per mode in Pockets.js.
// Billiards and Heyball share the 9-ft pool table, 100 x 50 in, with pool
// balls (57.15 mm, 170 g), WPA cushions (nose 63.5% of the ball up) and
// cloth at Dr. Dave's typical values, pooltool's defaults (spin about the
// vertical wears off at μsp = 0.444 R).
const POOL = {
    length: 2.54, width: 1.27,
    ballRadius: 0.05715 / 2, ballMass: 0.17,
    cushionNose: 1.27,
    clothMuS: 0.2, clothMuR: 0.01, clothSpinDecel: 10.9,
    // Cushions. A ball rolled straight into the cushion at 1.55 m/s travels
    // 2.04 table lengths (Dr. Dave's TP B.6: 2.0), and a firm stun shot
    // from the head spot through the foot spot 4.4 lengths at 6.7 m/s (the
    // WPA's "4 to 4.5"). The cushion's grip on the ball's up-and-down rub
    // is at least 0.7 of its full grip (see Cushion.js): real rubber squashes
    // over a strip and takes a rolling ball's roll off (Dr. Dave: a rolling
    // ball leaves a rail stunned, HSV B.15 via TP B.6; kept topspin sends a
    // ball back to the rail, Billiards Digest Oct 2025). That floor and the
    // restitution curve are a fitted estimate, not a published model: fitted
    // to Dr. Dave and Bob Jewett's measured angles off the rail for a slow
    // rolling ball (TP B.11, 2009: 10° in settles at 3.5° out, 20° at 8.4°,
    // 30° at 16.9°, 40° at 25.2°; this model 3.9, 8.9, 15.3, 23.5) while
    // keeping the straight-in lengths above.
    cushionE0: 0.70, cushionE1: 0.89, cushionESpeed: 0.6, cushionMu: 0.2, cushionGripFloor: 0.7,
    maxImpulse: 1.5, breakScale: 1.5,
    tipEta: 0.87, cueMassRatio: 6 / 19,
    contactTime: 2.7e-4,
};
// Snooker (WPBSA rules): 3569 x 1778 mm inside the cushion faces, 52.5 mm
// balls of about 142 g (Aramith tournament sets).
// The snooker ball to cue mass (a 17.5 oz cue; snooker cues weigh 16-19 oz),
// and pool's tip-ball restitution squared, worked back from its tip
// efficiency (TP A.30: η = (1 + r·e²) / (1 + r), r the ball to cue mass).
const SNOOKER_CUE = 0.142 / (17.5 * 0.02835);
const TIP_E2 = (POOL.tipEta * (1 + POOL.cueMassRatio) - 1) / POOL.cueMassRatio;
const SNOOKER = {
    length: 3.569, width: 1.778,
    ballRadius: 0.0525 / 2, ballMass: 0.142,
    // The cushion nose 36 mm up (Mathavan, Jackson & Parkin 2009, on a Riley
    // match table).
    cushionNose: 0.036 / (0.0525 / 2),
    // Cloth measured on that table by high-speed camera (Mathavan 2009): a
    // rolling ball slows at 0.124-0.126 m/s² (0.01274 gives the middle,
    // 0.125), sliding friction 0.178-0.245 (0.212, the average their 2010
    // cushion paper uses). Spin about the vertical: pool's rate scaled by
    // R_pool / R, 11.9 rad/s² (the cloth grips over a contact patch that
    // shrinks with the ball, while the ball's inertia shrinks with R²). An
    // estimate: no measurement found for snooker cloth.
    clothMuS: 0.212, clothMuR: 0.01274, clothSpinDecel: 10.9 * 0.05715 / 0.0525,
    // Cushions fitted for the 36 mm nose. A rolling ball with no side
    // straight in comes back at 0.95 of its speed when slow, 0.84 at
    // 3.5 m/s (measured: about 0.91, falling to 0.80 as the rubber gives,
    // Mathavan 2009, which measured only rolling balls with no side). Plain
    // rolling banks at 1 m/s, 15-75° in, come off within 2.5° of their 2010
    // cushion model (restitution 0.98, cushion friction 0.14, rigid bed).
    // Known gaps against that model: a stun ball straight in comes off
    // livelier (0.66 of its speed once rolling again, model 0.58), a stun
    // ball at 45° leaves at 56.9° (model 53.4°), and a rolling ball with
    // heavy side straight in is off by about 8°. MU 0.23 is a fitted stand-in
    // for the cushion's and the bed's friction together, not the paper's
    // 0.14. E0 above 1 adds no energy: the single impulse lets the bed soak
    // up the downward part of the bounce, more so under this higher nose,
    // and across the bed the ball keeps (1 + e)·cos²θ − 1, 0.82 at e = 1.11
    // (θ: how far the nose sits above the ball's centre, as an angle seen
    // from the centre).
    // No grip floor: without one the rolling banks above already come off
    // within 2.5° of Mathavan's model.
    cushionE0: 1.11, cushionE1: 0.80, cushionESpeed: 5, cushionMu: 0.23, cushionGripFloor: 0,
    // 100% is the same stroke as on pool (the player's arm), so the impulse
    // follows the ball's mass: a centre ball leaves at 5.6 m/s. Snooker
    // shots run 0.28-3.5 m/s (Mathavan 2009) and the break-off (the opening
    // shot) is a positional one, about 2-2.5 m/s by this model's own
    // estimate (a cue ball run off the top and side cushions back to baulk,
    // not a measurement), so no extra power.
    maxImpulse: 1.5 * 0.142 / 0.17, breakScale: 1,
    // The same tip as pool (tip-ball restitution 0.68) on the snooker ball
    // and cue.
    tipEta: (1 + SNOOKER_CUE * TIP_E2) / (1 + SNOOKER_CUE), cueMassRatio: SNOOKER_CUE,
    // Pool's contact time scaled by Hertz for the same resin: t ∝ (m²/R)^⅕.
    contactTime: 2.56e-4,
};
export const TABLES = { snooker: POOL, billiards: POOL, snooker12: SNOOKER };

/* ---------- Ball ---------- */

// The balls on the table in play (see useTable).
export let BALL_RADIUS, BALL_MASS;
// Gravity (m/s²) for the physics engine, the cloth model and the potted
// balls' drop alike.
export const GRAVITY = 9.81;

/* ---------- Stroke ---------- */

// Impulse (N·s) of a 100% shot on the table in play: a centre ball leaves at
// ~5.5 m/s on pool, 5.6 m/s on snooker (the power bar maps it to a stroke,
// see STROKE_K below). The aim assist, coach and AI count power in it, so
// they read it when they plan, never once at load.
export let MAX_IMPULSE;
// Extra power allowed on the break (pool 150%: ~8.2 m/s; snooker none).
export let BREAK_SCALE;

/* ---------- Pot pace ---------- */

// Base pace of a pot: the object ball arrives with half a metre of roll to
// spare (~0.3 m/s at the hole). The aim assist, banks, coach, AI and position
// search all start from it.
export const POT_SPARE = 0.5;

/* ---------- Cloth, ball impacts and cue (Cloth.js) ---------- */

// Ball on the cloth in play: sliding friction, rolling resistance, and how
// fast spin about the vertical wears off (rad/s²).
export let CLOTH_MU_S, CLOTH_MU_R, CLOTH_SPIN_DECEL;
// Ball on ball: restitution, and friction from Alciatore's fit to Marlow's
// data, μ = A + B·exp(-C·slip speed). Pool and snooker balls are the same
// phenolic resin, so these hold for both.
export const BALL_E = 0.95;
export const BALL_MU_A = 9.951e-3;
export const BALL_MU_B = 0.108;
export const BALL_MU_C = 1.088;
// How long two balls stay in contact in a 2 m/s impact (pool balls: Sorokin,
// via Dr. Dave, 250-300 µs). Sets the springiness of packed balls
// (Cluster.js).
export let BALL_CONTACT_TIME;
// Cue strike (TP A.30): tip offset at the spin pad's edge as a fraction of
// R (the miscue limit, set by the tip's grip, so the same for any ball),
// tip efficiency and ball to cue mass (pool: 6 oz / 19 oz), set with the
// table, and ball to shaft end mass (2.5° squirt at R/2). Snooker keeps 22,
// an estimate with no measurement found: the thinner snooker shaft and tip
// should carry less end mass in about the proportion the ball is lighter,
// and the brass ferrule adds some back. Pool's end mass behind the lighter
// snooker ball would give 18.4 instead (2.91° at R/2).
export const MAX_TIP = 0.5;
export let TIP_ETA, CUE_MASS_RATIO;
export const END_MASS_RATIO = 22;
// Stick speed per N·s of shot impulse: a centre-ball hit would leave at
// strength / m. The power bar then scales it by STROKE_GAIN, plus a little
// more for touch shots (distance per % fitted from 5% to 70%, with rails).
// Harder shots run up to ~20% further, so a 200% break reaches a real 11 m/s.
// STROKE_K = 1 / (BALL_MASS · 1.2737), set with the table.
export let STROKE_K;
export const STROKE_GAIN = 0.62;
export const STROKE_SOFT = 0.15;
export const STROKE_SOFT_P = 0.08;

/* ---------- Cushions (Cushion.js) ---------- */

// Restitution runs from E0 for a ball creeping in toward E1 at pace (scale
// E_SPEED m/s of normal approach): on pool it rises (a slow ball sinks into
// the rubber), on snooker it falls (the rubber gives at pace). Set with the
// table, with the ball-cushion sliding friction, the nose height over R and
// the grip floor: the least share of the full grip (MU times the push) the
// cushion puts on the ball's up-and-down rub (0: none, see Cushion.js).
export let CUSHION_E0, CUSHION_E1, CUSHION_E_SPEED, CUSHION_MU, CUSHION_GRIP_FLOOR;
export let CUSHION_NOSE;

/* ---------- Table ---------- */

// Playing area of the table in play, cushion nose to cushion nose.
export let TABLE_LENGTH, TABLE_WIDTH;
// Centre of a ball resting against a cushion: long rails at z = ±RAIL_Z,
// short rails at x = ±RAIL_X.
export let RAIL_X, RAIL_Z;
// Placement bounds: a ball pressed flat against the walls.
export let WALL_X, WALL_Z;
// The wooden rail's flat top over the bed, and how far the body reaches out
// past the cushion noses all round (the GLB's Base).
export const RAIL_HEIGHT = 0.0444;
export const BODY_OUT = 0.1593;
// The cushion's top across the rail, measured off the same mesh: height over
// the bed at each distance back from the cushion nose. The rubber nose sits
// 36.5 mm up and rises to the rail's flat top 28.5 mm further back.
export const CUSHION_TOP = [[0, 0.0365], [0.005, 0.0388], [0.010, 0.0407], [0.015, 0.0422],
                            [0.020, 0.0434], [0.025, 0.0442], [0.0285, RAIL_HEIGHT]];

/* ---------- The table in play ---------- */

let active = null;
const hooks = [];

/** Put the table for `mode` in play: every live value above takes its
    sizes, then each onTableChange hook runs. False if that table is already
    in play (Billiards and Heyball share one). */
export function useTable(mode){
    const t = TABLES[mode];
    if (!t || t === active) return false;
    active = t;
    BALL_RADIUS = t.ballRadius;
    BALL_MASS = t.ballMass;
    STROKE_K = 1 / (BALL_MASS * 1.2737);
    MAX_IMPULSE = t.maxImpulse;
    BREAK_SCALE = t.breakScale;
    TIP_ETA = t.tipEta;
    CUE_MASS_RATIO = t.cueMassRatio;
    BALL_CONTACT_TIME = t.contactTime;
    CUSHION_NOSE = t.cushionNose;
    CUSHION_E0 = t.cushionE0;
    CUSHION_E1 = t.cushionE1;
    CUSHION_E_SPEED = t.cushionESpeed;
    CUSHION_MU = t.cushionMu;
    CUSHION_GRIP_FLOOR = t.cushionGripFloor;
    CLOTH_MU_S = t.clothMuS;
    CLOTH_MU_R = t.clothMuR;
    CLOTH_SPIN_DECEL = t.clothSpinDecel;
    TABLE_LENGTH = t.length;
    TABLE_WIDTH = t.width;
    RAIL_X = TABLE_LENGTH / 2 - BALL_RADIUS;
    RAIL_Z = TABLE_WIDTH / 2 - BALL_RADIUS;
    WALL_X = RAIL_X - 0.0025;
    WALL_Z = RAIL_Z;
    hooks.forEach(fn => fn());
    return true;
}

/** Run `fn` now and again whenever the table in play changes size: for
    modules that work their own values out from the sizes above. */
export function onTableChange(fn){
    hooks.push(fn);
    fn();
}

// The game opens on the Heyball table.
useTable('snooker');
