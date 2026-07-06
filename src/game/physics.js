import {
  TABLE_W, TABLE_H, BALL_R, G,
  CORNER_POCKET_R, SIDE_POCKET_R, CORNER_MOUTH, SIDE_MOUTH,
  BALL_RESTITUTION, CUSHION_RESTITUTION, MU_SLIDE, ROLL_DECEL,
  SPIN_DECAY, RAIL_GRIP, RAIL_SPIN_KEEP, STOP_SPEED, SLIP_EPS, PHYSICS_DT,
  MAX_TIP_OFFSET,
} from './constants.js';

// Strike the cue ball with the tip contacting at (tipX, tipY), each in
// [-1, 1] of the maximum safe offset. tipY > 0 = above center (follow),
// tipY < 0 = draw, tipX = side english. Standard result for a cue impact at
// offset h from center: w = (5/2) v h / R^2.
export function strikeCueBall(cue, dirX, dirY, speed, tipX, tipY) {
  const h = MAX_TIP_OFFSET * tipY; // fraction of R above center
  const a = MAX_TIP_OFFSET * tipX;
  cue.vx = dirX * speed;
  cue.vy = dirY * speed;
  const k = (5 / 2) * (speed / BALL_R);
  cue.wx = -k * h * dirY; // top/back spin about the axis perpendicular to travel
  cue.wy = k * h * dirX;
  cue.wz = k * a; // side spin about the vertical axis
}

// Pocket centers sit just outside the playing surface so a ball has to
// genuinely reach the mouth before it drops.
export const POCKETS = [
  { x: -0.015, y: -0.015, r: CORNER_POCKET_R }, // top-left
  { x: TABLE_W / 2, y: -0.03, r: SIDE_POCKET_R }, // top-side
  { x: TABLE_W + 0.015, y: -0.015, r: CORNER_POCKET_R }, // top-right
  { x: -0.015, y: TABLE_H + 0.015, r: CORNER_POCKET_R }, // bottom-left
  { x: TABLE_W / 2, y: TABLE_H + 0.03, r: SIDE_POCKET_R }, // bottom-side
  { x: TABLE_W + 0.015, y: TABLE_H + 0.015, r: CORNER_POCKET_R }, // bottom-right
];

const HALF_CORNER = CORNER_MOUTH / 2;
const HALF_SIDE = SIDE_MOUTH / 2;

// Is position `t` along a horizontal rail (0..TABLE_W) inside a pocket mouth?
function inMouthX(t) {
  return t < HALF_CORNER || t > TABLE_W - HALF_CORNER ||
    Math.abs(t - TABLE_W / 2) < HALF_SIDE;
}
// Vertical rails only have corner mouths.
function inMouthY(t) {
  return t < HALF_CORNER || t > TABLE_H - HALF_CORNER;
}

// Random orientation matrix stored as three body-axis vectors in world
// coordinates: [ex, ey, ez] flattened to 9 numbers.
function randomOrientation() {
  // random unit quaternion -> rotation matrix columns
  let w = Math.random() - 0.5, x = Math.random() - 0.5;
  let y = Math.random() - 0.5, z = Math.random() - 0.5;
  const n = Math.hypot(w, x, y, z) || 1;
  w /= n; x /= n; y /= n; z /= n;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y), // ex
    2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x), // ey
    2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y), // ez
  ];
}

export function makeBall(id, x, y) {
  return {
    id, x, y,
    vx: 0, vy: 0,
    // angular velocity, rad/s: wx/wy = roll axes, wz = side spin (vertical axis)
    wx: 0, wy: 0, wz: 0,
    o: randomOrientation(),
    pocketed: false,
  };
}

export function ballSpeed(b) {
  return Math.hypot(b.vx, b.vy);
}

// Surface slip velocity at the cloth contact point (bottom of the ball).
// Zero when the ball is in natural roll.
function slipVelocity(b) {
  return {
    x: b.vx - BALL_R * b.wy,
    y: b.vy + BALL_R * b.wx,
  };
}

export function anyMoving(balls) {
  return balls.some(b => {
    if (b.pocketed) return false;
    if (b.vx !== 0 || b.vy !== 0) return true;
    const u = slipVelocity(b);
    return Math.hypot(u.x, u.y) > SLIP_EPS * 2; // stationary ball about to draw back
  });
}

// Rotate the orientation matrix by the ball's angular velocity (Rodrigues,
// exact for the substep angle so fast spin doesn't blow up the matrix).
function rotateOrientation(b, dt) {
  const { wx, wy, wz } = b;
  const w = Math.hypot(wx, wy, wz);
  if (w < 1e-9) return;
  const theta = w * dt;
  const kx = wx / w, ky = wy / w, kz = wz / w;
  const c = Math.cos(theta), s = Math.sin(theta), t = 1 - c;
  const m = b.o;
  for (let i = 0; i < 9; i += 3) {
    const x = m[i], y = m[i + 1], z = m[i + 2];
    const dot = kx * x + ky * y + kz * z;
    m[i] = x * c + (ky * z - kz * y) * s + kx * dot * t;
    m[i + 1] = y * c + (kz * x - kx * z) * s + ky * dot * t;
    m[i + 2] = z * c + (kx * y - ky * x) * s + kz * dot * t;
  }
}

// Cloth dynamics: a slipping ball feels sliding friction that both slows it
// and torques it toward natural roll; a rolling ball just feels rolling
// resistance. Draw/follow/stun all emerge from this.
function updateBallDynamics(b, dt, frictionScale) {
  const u = slipVelocity(b);
  const slip = Math.hypot(u.x, u.y);
  const speed = Math.hypot(b.vx, b.vy);

  if (slip > SLIP_EPS) {
    const ax = -MU_SLIDE * G * frictionScale * (u.x / slip);
    const ay = -MU_SLIDE * G * frictionScale * (u.y / slip);
    b.vx += ax * dt;
    b.vy += ay * dt;
    // torque of the same friction force about the center (I = 2/5 m R^2)
    const k = 5 / (2 * BALL_R);
    b.wx += k * ay * dt;
    b.wy -= k * ax * dt;
  } else if (speed > 0) {
    const newSpeed = speed - ROLL_DECEL * frictionScale * dt;
    if (newSpeed <= STOP_SPEED) {
      b.vx = 0; b.vy = 0;
    } else {
      const s = newSpeed / speed;
      b.vx *= s; b.vy *= s;
    }
    // lock roll axes to the velocity (natural roll)
    b.wx = -b.vy / BALL_R;
    b.wy = b.vx / BALL_R;
  } else {
    b.wx = 0; b.wy = 0;
  }

  // side spin decays on the cloth
  b.wz *= Math.exp(-SPIN_DECAY * frictionScale * dt);
  if (Math.abs(b.wz) < 0.2) b.wz = 0;

  rotateOrientation(b, dt);
}

function collideBalls(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  const minD = 2 * BALL_R;
  if (d === 0 || d >= minD) return;
  const nx = dx / d, ny = dy / d;
  // Separate overlap symmetrically so balls never sink into each other.
  const overlap = (minD - d) / 2;
  a.x -= nx * overlap; a.y -= ny * overlap;
  b.x += nx * overlap; b.y += ny * overlap;
  // Equal-mass elastic collision along the contact normal.
  const vn = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (vn <= 0) return; // already separating
  const j = ((1 + BALL_RESTITUTION) / 2) * vn;
  a.vx -= j * nx; a.vy -= j * ny;
  b.vx += j * nx; b.vy += j * ny;
}

// Rail contact: reflect the normal component, then let rail friction act on
// the tangential slip (tangential velocity + side-spin surface speed). This is
// what makes english change the rebound angle. `sSign` encodes which way the
// spinning surface moves at the contact point for this rail.
function railBounce(b, axis, sSign) {
  const vnPre = axis === 'x' ? Math.abs(b.vx) : Math.abs(b.vy);
  if (axis === 'x') b.vx = -b.vx * CUSHION_RESTITUTION;
  else b.vy = -b.vy * CUSHION_RESTITUTION;

  const vt = axis === 'x' ? b.vy : b.vx;
  const s = vt + sSign * BALL_R * b.wz; // tangential surface slip on the rail
  // friction impulse is limited by the normal impulse (Coulomb)
  const maxDv = 0.4 * vnPre;
  const dv = Math.max(-maxDv, Math.min(maxDv, RAIL_GRIP * s));
  if (axis === 'x') b.vy -= dv;
  else b.vx -= dv;
  b.wz *= RAIL_SPIN_KEEP;
}

function collideCushions(b) {
  // Top rail
  if (b.y < BALL_R && b.vy < 0 && !inMouthX(b.x)) {
    b.y = BALL_R; railBounce(b, 'y', 1);
  }
  // Bottom rail
  if (b.y > TABLE_H - BALL_R && b.vy > 0 && !inMouthX(b.x)) {
    b.y = TABLE_H - BALL_R; railBounce(b, 'y', -1);
  }
  // Left rail
  if (b.x < BALL_R && b.vx < 0 && !inMouthY(b.y)) {
    b.x = BALL_R; railBounce(b, 'x', -1);
  }
  // Right rail
  if (b.x > TABLE_W - BALL_R && b.vx > 0 && !inMouthY(b.y)) {
    b.x = TABLE_W - BALL_R; railBounce(b, 'x', 1);
  }
}

function checkPockets(b, onPocket) {
  for (const p of POCKETS) {
    if (Math.hypot(b.x - p.x, b.y - p.y) < p.r) {
      b.pocketed = true;
      b.vx = 0; b.vy = 0;
      b.wx = 0; b.wy = 0; b.wz = 0;
      b.pocketX = p.x; b.pocketY = p.y;
      onPocket(b);
      return;
    }
  }
  // Safety net: a ball that slipped past a mouth without capture falls into
  // the nearest pocket instead of escaping the table.
  const margin = 0.09;
  if (b.x < -margin || b.x > TABLE_W + margin || b.y < -margin || b.y > TABLE_H + margin) {
    let best = POCKETS[0], bestD = Infinity;
    for (const p of POCKETS) {
      const d = Math.hypot(b.x - p.x, b.y - p.y);
      if (d < bestD) { bestD = d; best = p; }
    }
    b.pocketed = true;
    b.vx = 0; b.vy = 0;
    b.wx = 0; b.wy = 0; b.wz = 0;
    b.pocketX = best.x; b.pocketY = best.y;
    onPocket(b);
  }
}

// Advance the world by `elapsed` seconds using fixed substeps.
export function step(balls, elapsed, frictionScale, onPocket) {
  let remaining = Math.min(elapsed, 0.1); // clamp huge frame gaps
  while (remaining > 0) {
    const dt = Math.min(PHYSICS_DT, remaining);
    remaining -= dt;
    for (const b of balls) {
      if (b.pocketed) continue;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      updateBallDynamics(b, dt, frictionScale);
    }
    for (let i = 0; i < balls.length; i++) {
      if (balls[i].pocketed) continue;
      for (let j = i + 1; j < balls.length; j++) {
        if (balls[j].pocketed) continue;
        collideBalls(balls[i], balls[j]);
      }
    }
    for (const b of balls) {
      if (b.pocketed) continue;
      collideCushions(b);
      checkPockets(b, onPocket);
    }
  }
}

// ---- Aim guide geometry (used only for the optional overlay) ----

// First object ball hit by the cue ball travelling along (dx, dy).
// Returns { t, ball, ghostX, ghostY } or null.
export function firstBallHit(cue, dx, dy, balls) {
  let best = null;
  for (const b of balls) {
    if (b === cue || b.pocketed) continue;
    const rx = b.x - cue.x, ry = b.y - cue.y;
    const proj = rx * dx + ry * dy;
    if (proj <= 0) continue;
    const perp2 = rx * rx + ry * ry - proj * proj;
    const R2 = (2 * BALL_R) ** 2;
    if (perp2 >= R2) continue;
    const t = proj - Math.sqrt(R2 - perp2);
    if (t < 0) continue;
    if (!best || t < best.t) {
      best = { t, ball: b, ghostX: cue.x + dx * t, ghostY: cue.y + dy * t };
    }
  }
  return best;
}

// Where the cue ball center meets a cushion travelling along (dx, dy).
export function cushionHit(cue, dx, dy) {
  let bestT = Infinity;
  const cand = [];
  if (dx < 0) cand.push((BALL_R - cue.x) / dx);
  if (dx > 0) cand.push((TABLE_W - BALL_R - cue.x) / dx);
  if (dy < 0) cand.push((BALL_R - cue.y) / dy);
  if (dy > 0) cand.push((TABLE_H - BALL_R - cue.y) / dy);
  for (const t of cand) if (t > 0 && t < bestT) bestT = t;
  if (!isFinite(bestT)) return null;
  return { t: bestT, x: cue.x + dx * bestT, y: cue.y + dy * bestT };
}
