import { TABLE_LENGTH, TABLE_WIDTH } from '../physics/tuning.js';

/**
 * Practice templates: preset layouts for drilling specific shots, in table
 * coordinates (metres): x along the long axis (±1.27), z across (±0.635).
 * The same data drives the placement and the menu's SVG preview.
 */

const HALF_L = TABLE_LENGTH / 2;
const HALF_W = TABLE_WIDTH / 2;

// Preview colours; stripes reuse the solid's hue with a white pip.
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
        cue: { x: -0.97, z: 0 },
        balls: row([1, 2, 3, 4, 5, 6], -0.42, 0.28, 0)
    },
    {
        id: 'angle-line',
        name: 'Angle line',
        desc: 'The same line, but the cue sits off to one side — every ball is a different cut into the far corners.',
        cue: { x: -0.97, z: 0.39 },
        balls: row([1, 2, 3, 4, 5, 6], -0.42, 0.28, 0)
    },
    {
        id: 'cut-fan',
        name: 'Cut angles',
        desc: 'A fan of cuts into the top-right pocket — thin to thick. Practise reading the angle.',
        cue: { x: -0.51, z: -0.31 },
        balls: [
            { id: 1, x: 0.05, z: -0.17 },
            { id: 2, x: 0.26, z: -0.02 },
            { id: 3, x: 0.42, z: 0.13 },
            { id: 4, x: 0.51, z: 0.28 },
            { id: 5, x: 0.54, z: 0.41 }
        ]
    },
    {
        id: 'long-pot',
        name: 'Long pot',
        desc: 'One long, straight pot the length of the table — the ultimate cueing test.',
        cue: { x: -0.93, z: -0.2 },
        balls: [{ id: 1, x: 0.56, z: 0.31 }]
    },
    {
        id: 'around-table',
        name: 'Around the table',
        desc: 'A ball waiting at every pocket — pot your way around from the centre spot.',
        cue: { x: 0, z: 0 },
        balls: [
            { id: 1, x: 0.94, z: 0.42 },
            { id: 2, x: -0.94, z: 0.42 },
            { id: 3, x: 0.94, z: -0.42 },
            { id: 4, x: -0.94, z: -0.42 },
            { id: 5, x: 0.0, z: 0.41 },
            { id: 6, x: 0.0, z: -0.41 }
        ]
    },
    {
        id: 'rail-cuts',
        name: 'Rail cuts',
        desc: 'Balls sat along the top rail — practise thin cuts down the cushion into the corners.',
        cue: { x: -0.88, z: 0.09 },
        balls: row([1, 2, 3, 4], -0.51, 0.39, 0.54)
    },
    {
        id: 'bank-shots',
        name: 'Bank shots',
        desc: 'No easy straight pot — bank the ball off a cushion and back into a pocket.',
        cue: { x: -0.79, z: 0.0 },
        balls: [
            { id: 1, x: 0.0, z: 0.3 },
            { id: 2, x: 0.0, z: -0.3 },
            { id: 3, x: 0.3, z: 0.0 }
        ]
    },
    {
        id: 'safety',
        name: 'Safety play',
        desc: 'Graze the yellow and roll the cue behind the black — practise leaving your opponent nothing.',
        cue: { x: -0.88, z: 0.05 },
        balls: [
            { id: 1, x: 0.51, z: 0.0 },   // the object ball to clip
            { id: 8, x: -0.11, z: -0.06 } // the blocker to hide the cue behind
        ]
    }
];

/* ---------- SVG preview (top-down schematic) ---------- */

// viewBox and cloth rectangle (2:1, matching the real bed).
const VB_W = 260, VB_H = 139;
const X0 = 16, Y0 = 12.5, BW = 228, BH = 114;

const sx = x => (X0 + (x + HALF_L) / (2 * HALF_L) * BW).toFixed(1);
const sy = z => (Y0 + (HALF_W - z) / (2 * HALF_W) * BH).toFixed(1);

/** Inline SVG preview of a template: frame, cloth, pockets and balls. */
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
