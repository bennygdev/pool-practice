import { TABLES } from '../physics/tuning.js';
import { Table } from '../physics/Table.js';
import { BAULK_X, D_RADIUS, SPOTS, REDS, COLOURS, GREEN, BLUE, PINK, BLACK,
         ballInfo, snookerRack } from '../match/SnookerSpec.js';

/**
 * Practice templates: preset layouts for drilling specific shots, in table
 * coordinates (metres): x along the long axis, z across. The pool list is
 * for the 9 ft tables (±1.27, ±0.635); the snooker drills for the 12 ft
 * snooker table (±1.7845, ±0.889), offered only there. The same data drives
 * the placement and the menu's SVG preview.
 */

const POOL = TABLES.snooker;
const HALF_L = POOL.length / 2;
const HALF_W = POOL.width / 2;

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

/* ---------- Snooker drills (the 12 ft table) ----------
   Positions come from the snooker markings (SnookerSpec): the baulk line
   and the D at the bottom (-x) end, each colour's spot on the centre line
   or the corners of the D, the top cushion at +x. "Spotted" means a colour
   on its own spot. The cue ball is placed for the first shot; after that
   it plays from where it stops. */

const SNOOKER = TABLES.snooker12;
const S_HALF_L = SNOOKER.length / 2;
const S_HALF_W = SNOOKER.width / 2;
const S_RAIL_Z = S_HALF_W - SNOOKER.ballRadius; // a ball touching a long cushion

const spot = id => ({ id, x: SPOTS[id].x, z: SPOTS[id].z });
const colours = (ids = COLOURS) => ids.map(spot);
// The reds `ids` evenly spaced from x0 to x1 (both ends left out) on the line z.
const between = (ids, x0, x1, z = 0) =>
    ids.map((id, i) => ({ id, x: x0 + (x1 - x0) * (i + 1) / (ids.length + 1), z }));

const blue = SPOTS[BLUE].x, pink = SPOTS[PINK].x, black = SPOTS[BLACK].x;

export const SNOOKER_TEMPLATES = [
    {
        // Cuestars Practice Challenge (Gold, John Hunter 2021), routine 8
        // "Standard Line Up": colours spotted, the reds evenly in line up the
        // middle with the blue, pink and black in the line, and the cue ball
        // just short of the pink on the green's side. Measured off its
        // diagram: 7 reds between blue and pink, 5 between pink and black,
        // 3 above the black about 90 mm apart.
        id: 'snooker-line-up',
        name: 'The line-up',
        desc: 'The classic snooker drill: the colours on their spots and the 15 reds in a line up the middle.',
        goal: 'Goal: clear the table, a red then a colour each time, then the colours in order.',
        cue: { x: blue + 0.972 * (pink - blue), z: -D_RADIUS },
        balls: [
            ...between(REDS.slice(0, 7), blue, pink),
            ...between(REDS.slice(7, 12), pink, black),
            ...REDS.slice(12).map((id, i) => ({ id, x: black + 0.09 * (i + 1), z: 0 })),
            ...colours(),
        ]
    },
    {
        // Cuestars Practice Challenge (Bronze), routine 4 "Clearing the
        // Colours": colours spotted, the cue ball about halfway from the
        // baulk line to the blue, a little to the green's side, for a nearly
        // straight yellow into its own corner, the bottom right pocket
        // (measured off its diagram).
        id: 'snooker-colours',
        name: 'Clearing the colours',
        desc: 'Just the six colours on their spots.',
        goal: 'Goal: pot them in order, yellow, green, brown, blue, pink, black, starting with the yellow ' +
              'into the bottom right pocket and playing on from where the cue ball stops.',
        cue: { x: BAULK_X + 0.461 * (blue - BAULK_X), z: -0.07 },
        balls: colours()
    },
    {
        // Cuestars Practice Challenge (Gold), routine 4 "Long Pots": colours
        // spotted, five reds in a line across the table each side of the
        // pink spot (0.30 to 0.60 m off the centre line, 75 mm apart,
        // measured off its diagram), each one potted into its nearest top
        // pocket with the cue ball played from the D.
        id: 'snooker-long-reds',
        name: 'Long pots',
        desc: 'Five reds each side of the pink, the colours on their spots. Long pots win frames: pros make about six in ten.',
        goal: 'Goal: from the D each time, pot every red into its nearest top pocket, outside ones first.',
        cue: { x: BAULK_X - 0.05, z: -0.15 },
        balls: [
            ...REDS.slice(0, 5).map((id, i) => ({ id, x: pink, z: 0.3 + 0.075 * i })),
            ...REDS.slice(5, 10).map((id, i) => ({ id, x: pink, z: -0.3 - 0.075 * i })),
            ...colours(),
        ]
    },
    {
        // The long blue: the blue on its spot from the D into a top pocket,
        // the cue ball at the edge of the D nearest the line (a 12° cut).
        // A red 25 mm (half a ball) off the left cushion is the long pot down
        // the cushion into the top left pocket.
        id: 'snooker-long-blue',
        name: 'Long blue',
        desc: 'The blue on its spot and a red near the left cushion, the cue ball in the D.',
        goal: 'Goal: pot the long blue into the top right pocket, then the red down the cushion into the top left.',
        cue: { x: BAULK_X - 0.06, z: -0.28 },
        balls: [spot(BLUE), { id: 1, x: 0.3, z: -(S_RAIL_Z - 0.025) }]
    },
    {
        // The black off its spot, the ball most breaks are built on: a 20°
        // cut into the top right pocket, with a red by the pink and one by
        // the top cushion to come back to.
        id: 'snooker-black',
        name: 'Black off its spot',
        desc: 'The black on its spot with a slight angle into the top right pocket and two reds near it.',
        goal: 'Goal: pot the black and hold the cue ball for a red, again and again.',
        cue: { x: black - 0.16, z: -0.22 },
        balls: [spot(BLACK), { id: 1, x: pink + 0.16, z: 0.25 }, { id: 2, x: black + 0.19, z: -0.35 }]
    },
    {
        // The break-off, the frame's first shot: the cue ball in the D about
        // 2 in from the brown (Pro Snooker Blog, "how to break off"), here
        // on the yellow side, hitting the end red of the pack with right-hand
        // side so the cue ball runs off the top and side cushions to baulk.
        // The cue ball starts there in hand, as at a frame's start, so it
        // can be moved anywhere in the D.
        id: 'snooker-break-off',
        name: 'Break-off',
        desc: 'A full rack, the cue ball in hand in the D just to the yellow side of the brown.',
        goal: 'Goal: clip the end red of the pack thinly with right side and bring the cue ball back ' +
              'to baulk, near the bottom cushion.',
        cue: { x: BAULK_X, z: SNOOKER.ballRadius * 2 + 0.051 },
        inHand: true,
        balls: (() => {
            const { spots, ids } = snookerRack();
            return ids.map((id, i) => ({ id, x: spots[i].x, z: spots[i].z }));
        })()
    }
];

// Every drill is for the snooker table: the preview draws it in snooker
// proportions and BallSetup lays it out with the snooker practice rules.
for (const t of SNOOKER_TEMPLATES) t.table = 'snooker12';

/** The templates offered on table `mode`. */
export function templatesFor(mode) {
    return Table.isSnooker(mode) ? SNOOKER_TEMPLATES : TEMPLATES;
}

/* ---------- SVG preview (top-down schematic) ---------- */

// viewBox and cloth rectangle (2:1, matching the real bed).
const VB_W = 260, VB_H = 139;
const X0 = 16, Y0 = 12.5, BW = 228, BH = 114;

const sx = x => (X0 + (x + HALF_L) / (2 * HALF_L) * BW).toFixed(1);
const sy = z => (Y0 + (HALF_W - z) / (2 * HALF_W) * BH).toFixed(1);

/** Inline SVG preview of a template: frame, cloth, pockets and balls. */
export function templateSVG(t) {
    if (Table.isSnooker(t.table)) return snookerSVG(t);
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

// The snooker table in the same box: its bed is 2.007:1, so the 228-wide
// cloth is 113.6 high, centred in the 114 slot. Seen from above with the
// baulk end on the left, as coaching diagrams draw it: the yellow (+z, on
// the right seen from the baulk end) is at the bottom. Balls are drawn 1.6
// times their size so the smaller snooker balls read at card size.
const S_BH = BW * SNOOKER.width / SNOOKER.length;
const S_Y0 = Y0 + (BH - S_BH) / 2;
const S_SCALE = BW / SNOOKER.length;
const ssx = x => (X0 + (x + S_HALF_L) * S_SCALE).toFixed(1);
const ssy = z => (S_Y0 + (S_HALF_W + z) * S_SCALE).toFixed(1);
const hex = id => '#' + ballInfo(id).color.toString(16).padStart(6, '0');

/** The snooker preview: cloth, baulk line and D, the colours' spots,
    pockets and plain coloured balls, the baulk end on the left. */
function snookerSVG(t) {
    const r = (SNOOKER.ballRadius * S_SCALE * 1.6).toFixed(2);
    let s = `<svg viewBox="0 0 ${VB_W} ${VB_H}" xmlns="http://www.w3.org/2000/svg" role="img">`;
    s += `<rect x="5" y="3" width="250" height="133" rx="12" fill="#5a3b22"/>`;
    s += `<rect x="${X0}" y="${S_Y0.toFixed(1)}" width="${BW}" height="${S_BH.toFixed(1)}" rx="5" fill="#1f7a3d"/>`;

    // Baulk line across the table and the D on its baulk side.
    const bx = ssx(BAULK_X), dTop = ssy(-D_RADIUS), dBottom = ssy(D_RADIUS);
    const dr = (D_RADIUS * S_SCALE).toFixed(1);
    const line = 'stroke="rgba(255,255,255,0.55)" stroke-width="0.6" fill="none"';
    s += `<line x1="${bx}" y1="${ssy(S_HALF_W)}" x2="${bx}" y2="${ssy(-S_HALF_W)}" ${line}/>`;
    s += `<path d="M ${bx} ${dTop} A ${dr} ${dr} 0 0 0 ${bx} ${dBottom}" ${line}/>`;
    for (const id of COLOURS) {
        s += `<circle cx="${ssx(SPOTS[id].x)}" cy="${ssy(SPOTS[id].z)}" r="0.7" fill="rgba(255,255,255,0.7)"/>`;
    }

    const pockets = [
        [-S_HALF_L, S_HALF_W], [S_HALF_L, S_HALF_W], [-S_HALF_L, -S_HALF_W],
        [S_HALF_L, -S_HALF_W], [0, S_HALF_W], [0, -S_HALF_W]
    ];
    for (const [x, z] of pockets) {
        s += `<circle cx="${ssx(x)}" cy="${ssy(z)}" r="4.2" fill="#0c0c0c"/>`;
    }

    for (const b of t.balls) {
        // The green ball is the cloth's colour: a light rim picks it out.
        const rim = b.id === GREEN ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.55)';
        s += `<circle cx="${ssx(b.x)}" cy="${ssy(b.z)}" r="${r}" fill="${hex(b.id)}" stroke="${rim}" stroke-width="0.5"/>`;
    }
    s += `<circle cx="${ssx(t.cue.x)}" cy="${ssy(t.cue.z)}" r="${r}" fill="#f7f2e2" stroke="rgba(0,0,0,0.6)" stroke-width="0.4"/>`;
    s += `</svg>`;
    return s;
}
