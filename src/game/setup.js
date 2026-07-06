import { TABLE_W, TABLE_H, BALL_R } from './constants.js';
import { makeBall } from './physics.js';

const HEAD_SPOT = { x: TABLE_W * 0.25, y: TABLE_H / 2 };
const FOOT_SPOT = { x: TABLE_W * 0.75, y: TABLE_H / 2 };

// Standard 8-ball rack ordering read row by row from the apex:
// 8 in the center of row 3, corners of the back row are one solid + one stripe.
const RACK_ORDER = [1, 9, 2, 10, 8, 3, 11, 7, 14, 4, 5, 13, 15, 6, 12];

export function rackBalls(count) {
  const balls = [makeBall(0, HEAD_SPOT.x, HEAD_SPOT.y)]; // cue ball
  const gap = 2 * BALL_R + 0.0006; // tight rack with a hair of clearance
  const rowDx = gap * Math.sqrt(3) / 2;
  const ids = RACK_ORDER.slice(0, count);
  let i = 0;
  outer:
  for (let row = 0; row < 5; row++) {
    for (let k = 0; k <= row; k++) {
      if (i >= ids.length) break outer;
      const x = FOOT_SPOT.x + row * rowDx;
      const y = FOOT_SPOT.y + (k - row / 2) * gap;
      balls.push(makeBall(ids[i], x, y));
      i++;
    }
  }
  return balls;
}

export function randomSpread(count) {
  const balls = [makeBall(0, HEAD_SPOT.x, HEAD_SPOT.y)];
  const ids = RACK_ORDER.slice(0, count);
  const margin = BALL_R * 2.5;
  const minGap = 2 * BALL_R + 0.01;
  for (const id of ids) {
    for (let attempt = 0; attempt < 500; attempt++) {
      const x = margin + Math.random() * (TABLE_W - 2 * margin);
      const y = margin + Math.random() * (TABLE_H - 2 * margin);
      if (balls.every(b => Math.hypot(b.x - x, b.y - y) >= minGap)) {
        balls.push(makeBall(id, x, y));
        break;
      }
    }
  }
  return balls;
}

// Respot the cue ball after a scratch: head spot, nudged if occupied.
export function respotCue(cue, balls) {
  let x = HEAD_SPOT.x, y = HEAD_SPOT.y;
  const blocked = () => balls.some(b =>
    b !== cue && !b.pocketed && Math.hypot(b.x - x, b.y - y) < 2 * BALL_R + 0.002);
  let tries = 0;
  while (blocked() && tries < 200) {
    x = BALL_R * 2 + Math.random() * (TABLE_W / 2 - BALL_R * 4);
    y = BALL_R * 2 + Math.random() * (TABLE_H - BALL_R * 4);
    tries++;
  }
  cue.x = x; cue.y = y;
  cue.vx = 0; cue.vy = 0;
  cue.wx = 0; cue.wy = 0; cue.wz = 0;
  cue.pocketed = false;
}
