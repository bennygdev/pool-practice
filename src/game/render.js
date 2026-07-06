import {
  TABLE_W, TABLE_H, BALL_R, PX_PER_M, RAIL_M, BALL_COLORS,
  CORNER_MOUTH, SIDE_MOUTH,
} from './constants.js';
import { POCKETS, firstBallHit, cushionHit } from './physics.js';

export const CANVAS_W = Math.round((TABLE_W + 2 * RAIL_M) * PX_PER_M);
export const CANVAS_H = Math.round((TABLE_H + 2 * RAIL_M) * PX_PER_M);

export function toPx(m) { return m * PX_PER_M; }
export function xPx(x) { return (x + RAIL_M) * PX_PER_M; }
export function yPx(y) { return (y + RAIL_M) * PX_PER_M; }
export function pxToMeters(px, py) {
  return { x: px / PX_PER_M - RAIL_M, y: py / PX_PER_M - RAIL_M };
}

function drawTable(ctx) {
  // Wooden frame
  ctx.fillStyle = '#4a2c17';
  ctx.beginPath();
  ctx.roundRect(0, 0, CANVAS_W, CANVAS_H, 18);
  ctx.fill();

  // Cloth (rail bed + playing surface)
  const railPx = toPx(RAIL_M) * 0.45;
  ctx.fillStyle = '#0f6e3f';
  ctx.beginPath();
  ctx.roundRect(toPx(RAIL_M) - railPx, toPx(RAIL_M) - railPx,
    toPx(TABLE_W) + 2 * railPx, toPx(TABLE_H) + 2 * railPx, 10);
  ctx.fill();

  // Playing surface, slightly brighter
  ctx.fillStyle = '#12854c';
  ctx.fillRect(xPx(0), yPx(0), toPx(TABLE_W), toPx(TABLE_H));

  // Cushions: draw as darker strips with pocket mouths cut out
  ctx.fillStyle = '#0b5c34';
  const c = toPx(CORNER_MOUTH / 2), s = toPx(SIDE_MOUTH / 2);
  const cw = railPx;
  // top & bottom rails (two segments each, skipping side pocket)
  for (const y of [yPx(0) - cw, yPx(TABLE_H)]) {
    ctx.fillRect(xPx(0) + c, y, toPx(TABLE_W) / 2 - c - s, cw);
    ctx.fillRect(xPx(TABLE_W / 2) + s, y, toPx(TABLE_W) / 2 - c - s, cw);
  }
  // left & right rails
  for (const x of [xPx(0) - cw, xPx(TABLE_W)]) {
    ctx.fillRect(x, yPx(0) + c, cw, toPx(TABLE_H) - 2 * c);
  }

  // Diamond sights on the frame
  ctx.fillStyle = '#e8dcc8';
  const inset = toPx(RAIL_M) / 2;
  for (let i = 1; i < 8; i++) {
    if (i === 4) continue; // side pocket position
    const x = xPx(TABLE_W * i / 8);
    diamond(ctx, x, inset); diamond(ctx, x, CANVAS_H - inset);
  }
  for (let i = 1; i < 4; i++) {
    const y = yPx(TABLE_H * i / 4);
    diamond(ctx, inset, y); diamond(ctx, CANVAS_W - inset, y);
  }

  // Pockets
  for (const p of POCKETS) {
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(xPx(p.x), yPx(p.y), toPx(p.r), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#2a1608';
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  // Head string + head spot / foot spot markers
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(xPx(TABLE_W * 0.25), yPx(0));
  ctx.lineTo(xPx(TABLE_W * 0.25), yPx(TABLE_H));
  ctx.stroke();
  for (const fx of [0.25, 0.75]) {
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.beginPath();
    ctx.arc(xPx(TABLE_W * fx), yPx(TABLE_H / 2), 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

function diamond(ctx, x, y) {
  ctx.beginPath();
  ctx.moveTo(x, y - 5); ctx.lineTo(x + 3.5, y);
  ctx.lineTo(x, y + 5); ctx.lineTo(x - 3.5, y);
  ctx.closePath(); ctx.fill();
}

// ---- 3D ball sprites ----
// Each ball is rendered as an orthographically projected sphere: every pixel
// of the disc is mapped to a point on the sphere, rotated into the ball's
// body frame by its orientation matrix, and textured there (solid color,
// stripe band, number caps). This is what makes the balls visibly roll and
// makes spin readable. Sprites are supersampled and cached while a ball is
// not rotating.

const SS = 3; // supersampling factor
const LIGHT = (() => {
  const l = { x: -0.35, y: -0.45, z: 0.83 };
  const n = Math.hypot(l.x, l.y, l.z);
  return { x: l.x / n, y: l.y / n, z: l.z / n };
})();

function hexToRgb(hex) {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}
const WHITE = hexToRgb('#f5f1e6');
const RED_DOT = hexToRgb('#c22b2b');
const RGB = Object.fromEntries(
  Object.entries(BALL_COLORS).map(([id, c]) => [id, hexToRgb(c)]));

const spriteCache = new Map(); // ball id -> {cv, ctx, img, size, fresh}

function getSprite(id) {
  let s = spriteCache.get(id);
  if (!s) {
    const size = Math.ceil(toPx(BALL_R) * 2 * SS);
    const cv = document.createElement('canvas');
    cv.width = size; cv.height = size;
    const c = cv.getContext('2d');
    s = { cv, ctx: c, img: c.createImageData(size, size), size, fresh: false };
    spriteCache.set(id, s);
  }
  return s;
}

// Texture lookup in the ball's body frame (q = unit vector on the sphere).
function texel(id, qx, qy, qz) {
  if (id === 0) {
    // training cue ball: two small red dots so spin is visible
    return Math.abs(qz) > 0.94 ? RED_DOT : WHITE;
  }
  const color = RGB[id];
  if (id <= 8) {
    // solid: white number caps at the body-z poles
    return Math.abs(qz) > 0.8 ? WHITE : color;
  }
  // stripe: colored band around the body-z equator, white caps,
  // number circles on the band at the body-x poles
  if (Math.abs(qx) > 0.82) return WHITE;
  return Math.abs(qz) < 0.48 ? color : WHITE;
}

function renderSprite(b) {
  const s = getSprite(b.id);
  const { size, img } = s;
  const data = img.data;
  const c = size / 2;
  const m = b.o;
  let p = 0;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++, p += 4) {
      const dx = (px + 0.5 - c) / c;
      const dy = (py + 0.5 - c) / c;
      const rr = dx * dx + dy * dy;
      if (rr > 1) { data[p + 3] = 0; continue; }
      const dz = Math.sqrt(1 - rr);
      // world -> body frame
      const qx = dx * m[0] + dy * m[1] + dz * m[2];
      const qy = dx * m[3] + dy * m[4] + dz * m[5];
      const qz = dx * m[6] + dy * m[7] + dz * m[8];
      const col = texel(b.id, qx, qy, qz);
      const lam = Math.max(0, dx * LIGHT.x + dy * LIGHT.y + dz * LIGHT.z);
      const shade = 0.55 + 0.55 * lam;
      data[p] = Math.min(255, col[0] * shade);
      data[p + 1] = Math.min(255, col[1] * shade);
      data[p + 2] = Math.min(255, col[2] * shade);
      // antialias the rim: fade alpha over the outermost pixel
      const edge = (1 - Math.sqrt(rr)) * c;
      data[p + 3] = Math.max(0, Math.min(1, edge)) * 255;
    }
  }
  s.ctx.putImageData(img, 0, 0);

  // number overlays at the cap poles (body z for solids, body x for stripes)
  if (b.id > 0) {
    const axis = b.id <= 8 ? [m[6], m[7], m[8]] : [m[0], m[1], m[2]];
    const cx = s.ctx;
    cx.textAlign = 'center';
    cx.textBaseline = 'middle';
    for (const sign of [1, -1]) {
      const nx = axis[0] * sign, ny = axis[1] * sign, nz = axis[2] * sign;
      if (nz < 0.45) continue;
      const bx = c + nx * c * 0.98;
      const by = c + ny * c * 0.98;
      const fs = c * 0.62 * Math.pow(nz, 0.8);
      cx.fillStyle = `rgba(17,17,17,${Math.min(1, (nz - 0.45) / 0.25)})`;
      cx.font = `bold ${fs.toFixed(1)}px system-ui, sans-serif`;
      cx.fillText(String(b.id), bx, by + fs * 0.05);
    }
  }
  return s;
}

function drawBall(ctx, b) {
  const x = xPx(b.x), y = yPx(b.y), r = toPx(BALL_R);
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath(); ctx.arc(x + 1.5, y + 2, r, 0, Math.PI * 2); ctx.fill();

  const rotating = b.wx !== 0 || b.wy !== 0 || b.wz !== 0;
  let s = spriteCache.get(b.id);
  if (!s || !s.fresh || rotating) {
    s = renderSprite(b);
    s.fresh = !rotating;
  }
  ctx.drawImage(s.cv, x - r, y - r, 2 * r, 2 * r);

  // gloss highlight
  const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r);
  g.addColorStop(0, 'rgba(255,255,255,0.45)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.05)');
  g.addColorStop(1, 'rgba(0,0,0,0.08)');
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = g; ctx.fill();
}

function dashedLine(ctx, x1, y1, x2, y2, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([7, 6]);
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  ctx.setLineDash([]);
}

function drawGuide(ctx, cue, dirX, dirY, balls) {
  const hit = firstBallHit(cue, dirX, dirY, balls);
  if (hit) {
    dashedLine(ctx, xPx(cue.x), yPx(cue.y), xPx(hit.ghostX), yPx(hit.ghostY),
      'rgba(255,255,255,0.85)');
    // ghost ball at contact
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(xPx(hit.ghostX), yPx(hit.ghostY), toPx(BALL_R), 0, Math.PI * 2);
    ctx.stroke();
    // object ball projected path (through-centers direction)
    const ox = hit.ball.x - hit.ghostX, oy = hit.ball.y - hit.ghostY;
    const od = Math.hypot(ox, oy) || 1;
    const L = 0.5;
    dashedLine(ctx, xPx(hit.ball.x), yPx(hit.ball.y),
      xPx(hit.ball.x + (ox / od) * L), yPx(hit.ball.y + (oy / od) * L),
      'rgba(255,235,120,0.9)');
    // cue ball tangent deflection
    const dot = dirX * (ox / od) + dirY * (oy / od);
    let tx = dirX - dot * (ox / od), ty = dirY - dot * (oy / od);
    const td = Math.hypot(tx, ty);
    if (td > 0.05) {
      tx /= td; ty /= td;
      dashedLine(ctx, xPx(hit.ghostX), yPx(hit.ghostY),
        xPx(hit.ghostX + tx * 0.3), yPx(hit.ghostY + ty * 0.3),
        'rgba(150,210,255,0.9)');
    }
  } else {
    const ch = cushionHit(cue, dirX, dirY);
    if (ch) {
      dashedLine(ctx, xPx(cue.x), yPx(cue.y), xPx(ch.x), yPx(ch.y),
        'rgba(255,255,255,0.85)');
      // one reflection
      const rx = Math.abs(ch.x - BALL_R) < 1e-6 || Math.abs(ch.x - (TABLE_W - BALL_R)) < 1e-6;
      const ndx = rx ? -dirX : dirX, ndy = rx ? dirY : -dirY;
      dashedLine(ctx, xPx(ch.x), yPx(ch.y),
        xPx(ch.x + ndx * 0.4), yPx(ch.y + ndy * 0.4),
        'rgba(255,255,255,0.45)');
    }
  }
}

function drawCueStick(ctx, cue, dirX, dirY, pullback) {
  // Stick sits on the opposite side of the aim direction; pullback moves it away.
  const r = toPx(BALL_R);
  const gap = r * 1.4 + toPx(pullback);
  const len = toPx(0.9);
  const bx = xPx(cue.x) - dirX * gap, by = yPx(cue.y) - dirY * gap;
  const ex = bx - dirX * len, ey = by - dirY * len;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#c89a5b';
  ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(ex, ey); ctx.stroke();
  ctx.strokeStyle = '#5a3a1a';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(bx - dirX * len * 0.55, by - dirY * len * 0.55);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  // tip
  ctx.fillStyle = '#3aa0ff';
  ctx.beginPath(); ctx.arc(bx, by, 3.2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

export function render(ctx, state) {
  const { balls, aim, guideOn } = state;
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  drawTable(ctx);

  for (const b of balls) {
    if (!b.pocketed) drawBall(ctx, b);
  }

  const cue = balls.find(b => b.id === 0);
  if (cue && !cue.pocketed && aim && aim.active) {
    if (guideOn) drawGuide(ctx, cue, aim.dirX, aim.dirY, balls);
    drawCueStick(ctx, cue, aim.dirX, aim.dirY, aim.pullback);
  }
}
