/**
 * Practice templates: preset ball layouts for drilling specific shots. Each
 * template lists a cue-ball spot and a handful of object balls (by id) in table
 * coordinates (metres): x runs along the long axis (−1.37 … 1.37), z across the
 * short axis (−0.69 … 0.69). The same data drives both the live placement and
 * the little top-down SVG preview shown in the menu, so they can never drift.
 */

const HALF_L = 2.7432 / 2; // 1.3716
const HALF_W = 1.3716 / 2; // 0.6858

// Standard ball colours for the preview dots (solids 1–7, black 8, stripes
// 9–15 reuse the solid hue with a white centre pip).
const BALL_COLOR = {
  1: '#e6b422', 2: '#1f4fd8', 3: '#d32f2f', 4: '#7b1fa2',
  5: '#e8721f', 6: '#1a8f3c', 7: '#8a1f1f', 8: '#141414',
  9: '#e6b422', 10: '#1f4fd8', 11: '#d32f2f', 12: '#7b1fa2',
  13: '#e8721f', 14: '#1a8f3c', 15: '#8a1f1f'
};

// A line of ids evenly spaced along x at a fixed z.
function row(ids, x0, dx, z) {
  return ids.map((id, i) => ({ id, x: x0 + i * dx, z }));
}

export const TEMPLATES = [
  {
    id: 'center-line',
    name: 'Center line',
    desc: 'Balls straight down the middle — drill dead-straight cueing, stun, follow and draw.',
    cue: { x: -1.05, z: 0 },
    balls: row([1, 2, 3, 4, 5, 6], -0.45, 0.3, 0)
  },
  {
    id: 'angle-line',
    name: 'Angle line',
    desc: 'The same line, but the cue sits off to one side — every ball is a different cut into the far corners.',
    cue: { x: -1.05, z: 0.42 },
    balls: row([1, 2, 3, 4, 5, 6], -0.45, 0.3, 0)
  },
  {
    id: 'cut-fan',
    name: 'Cut angles',
    desc: 'A fan of cuts into the top-right pocket — thin to thick. Practise reading the angle.',
    cue: { x: -0.55, z: -0.34 },
    balls: [
      { id: 1, x: 0.05, z: -0.18 },
      { id: 2, x: 0.28, z: -0.02 },
      { id: 3, x: 0.45, z: 0.14 },
      { id: 4, x: 0.55, z: 0.30 },
      { id: 5, x: 0.58, z: 0.44 }
    ]
  },
  {
    id: 'long-pot',
    name: 'Long pot',
    desc: 'One long, straight pot the length of the table — the ultimate cueing test.',
    cue: { x: -1.0, z: -0.22 },
    balls: [{ id: 1, x: 0.6, z: 0.34 }]
  },
  {
    id: 'around-table',
    name: 'Around the table',
    desc: 'A ball waiting at every pocket — pot your way around from the centre spot.',
    cue: { x: 0, z: 0 },
    balls: [
      { id: 1, x: 1.02, z: 0.45 },
      { id: 2, x: -1.02, z: 0.45 },
      { id: 3, x: 1.02, z: -0.45 },
      { id: 4, x: -1.02, z: -0.45 },
      { id: 5, x: 0.0, z: 0.44 },
      { id: 6, x: 0.0, z: -0.44 }
    ]
  },
  {
    id: 'rail-cuts',
    name: 'Rail cuts',
    desc: 'Balls sat along the top rail — practise thin cuts down the cushion into the corners.',
    cue: { x: -0.95, z: 0.1 },
    balls: row([1, 2, 3, 4], -0.55, 0.42, 0.58)
  },
  {
    id: 'bank-shots',
    name: 'Bank shots',
    desc: 'No easy straight pot — bank the ball off a cushion and back into a pocket.',
    cue: { x: -0.85, z: 0.0 },
    balls: [
      { id: 1, x: 0.0, z: 0.32 },
      { id: 2, x: 0.0, z: -0.32 },
      { id: 3, x: 0.32, z: 0.0 }
    ]
  },
  {
    id: 'safety',
    name: 'Safety play',
    desc: 'Graze the red and roll the cue behind the black — practise leaving your opponent nothing.',
    cue: { x: -0.95, z: 0.05 },
    balls: [
      { id: 1, x: 0.55, z: 0.0 },   // the object ball to clip
      { id: 8, x: -0.12, z: -0.06 } // the blocker to hide the cue behind
    ]
  }
];

// ---- SVG preview (top-down schematic) ----

// viewBox and cloth rectangle (2:1, matching the real bed).
const VB_W = 260, VB_H = 139;
const X0 = 16, Y0 = 12.5, BW = 228, BH = 114;

const sx = x => (X0 + (x + HALF_L) / (2 * HALF_L) * BW).toFixed(1);
const sy = z => (Y0 + (HALF_W - z) / (2 * HALF_W) * BH).toFixed(1);

/** Build an inline SVG string for a template — wood frame, cloth, six pockets,
    then the object balls and the cue ball at their real positions. */
export function templateSVG(t) {
  const pockets = [
    [-HALF_L, HALF_W], [HALF_L, HALF_W], [-HALF_L, -HALF_W],
    [HALF_L, -HALF_W], [0, HALF_W], [0, -HALF_W]
  ];

  let s = `<svg viewBox="0 0 ${VB_W} ${VB_H}" xmlns="http://www.w3.org/2000/svg" role="img">`;
  s += `<rect x="5" y="3" width="250" height="133" rx="12" fill="#5a3b22"/>`;
  s += `<rect x="${X0}" y="${Y0}" width="${BW}" height="${BH}" rx="6" fill="#1f7a3d"/>`;

  for (const [x, z] of pockets) {
    s += `<circle cx="${sx(x)}" cy="${sy(z)}" r="5.2" fill="#0c0c0c"/>`;
  }

  for (const b of t.balls) {
    const c = BALL_COLOR[b.id] || '#d33';
    s += `<circle cx="${sx(b.x)}" cy="${sy(b.z)}" r="3.3" fill="${c}" stroke="rgba(0,0,0,0.55)" stroke-width="0.6"/>`;
    if (b.id >= 9) s += `<circle cx="${sx(b.x)}" cy="${sy(b.z)}" r="1.3" fill="#fff"/>`;
  }

  s += `<circle cx="${sx(t.cue.x)}" cy="${sy(t.cue.z)}" r="3.3" fill="#f7f2e2" stroke="rgba(0,0,0,0.6)" stroke-width="0.6"/>`;
  s += `</svg>`;
  return s;
}
