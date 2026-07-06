// All physics is done in real-world SI units (meters, seconds, m/s).
// Rendering scales meters -> pixels at draw time.

// 9-foot tournament table: playing surface 100" x 50" (WPA spec)
export const TABLE_W = 2.54; // m (100 in)
export const TABLE_H = 1.27; // m (50 in)

// Regulation ball: 2 1/4" diameter, 170 g
export const BALL_R = 0.028575; // m (57.15 mm diameter)
export const BALL_MASS = 0.17; // kg

// Pocket geometry (WPA corner mouth 4.5"-4.625", side mouth ~5")
export const CORNER_POCKET_R = 0.062; // capture radius, m
export const SIDE_POCKET_R = 0.067;
export const CORNER_MOUTH = 0.117; // gap in the cushion at each corner, m
export const SIDE_MOUTH = 0.135;

// Physics coefficients
export const G = 9.81;
export const BALL_RESTITUTION = 0.95; // ball-ball, phenolic resin ~0.92-0.96
export const CUSHION_RESTITUTION = 0.75; // rail rebound
export const MU_SLIDE = 0.2; // cloth sliding friction (ball slipping on cloth)
export const ROLL_DECEL = 0.45; // m/s^2 rolling resistance once in natural roll
export const SPIN_DECAY = 0.6; // 1/s exponential decay of vertical-axis (side) spin
export const RAIL_GRIP = 0.15; // fraction of tangential slip removed by a cushion
export const RAIL_SPIN_KEEP = 0.7; // side spin surviving a cushion contact
export const STOP_SPEED = 0.015; // m/s, below this a ball is considered at rest
export const SLIP_EPS = 0.02; // m/s surface slip below which the ball is rolling
export const MAX_TIP_OFFSET = 0.5; // max cue tip contact offset, fraction of R (miscue limit)

export const MAX_SHOT_SPEED = 10; // m/s (a hard break is ~10-12 m/s)
export const PHYSICS_DT = 1 / 480; // fixed physics substep, s

// Rendering
export const PX_PER_M = 340; // playing surface -> ~864 x 432 px
export const RAIL_M = 0.14; // visual rail + frame width in meters

// Standard ball colours (1-7 solids, 8 black, 9-15 stripes of same hues)
export const BALL_COLORS = {
  1: '#f8c300', 2: '#1560bd', 3: '#e03a3e', 4: '#5d3a9b',
  5: '#f77f00', 6: '#0a7e4a', 7: '#8b1a1a', 8: '#1a1a1a',
  9: '#f8c300', 10: '#1560bd', 11: '#e03a3e', 12: '#5d3a9b',
  13: '#f77f00', 14: '#0a7e4a', 15: '#8b1a1a',
};
