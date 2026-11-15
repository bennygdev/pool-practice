import { TABLES } from '../physics/tuning.js';
import { rackRows, rackSpacing } from './Rules.js';

/**
 * The snooker table's markings and ball set (WPBSA rules, Section 1) as
 * plain data, shared by the table drawing, the rack, the rules, the coach
 * and the AI. No THREE, cannon or DOM, so it runs under `node --test`.
 *
 * Table frame: x along the table, the baulk (bottom) cushion at -x and the
 * top cushion at +x; z across, +z on the right seen from the baulk end.
 * Sizes are the snooker table's own (TABLES.snooker12), whatever table is
 * in play.
 */

const { length: L, ballRadius: R } = TABLES.snooker12;

/** Baulk line: 737 mm from the face of the baulk cushion. */
export const BAULK_X = -L / 2 + 0.737;
/** The D: a half circle on the baulk side of the baulk line, centred on its
    middle. */
export const D_RADIUS = 0.292;

// Ball ids: the cue ball is 0 (and the lag ball -1, as on pool tables).
export const REDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
export const YELLOW = 16, GREEN = 17, BROWN = 18, BLUE = 19, PINK = 20, BLACK = 21;
/** The colours in the order they are potted once the reds are gone. */
export const COLOURS = [YELLOW, GREEN, BROWN, BLUE, PINK, BLACK];

/** Name, points and look of each object ball, by id. */
const COLOUR_INFO = {
    [YELLOW]: { name: 'yellow', value: 2, color: 0xf2c81e },
    [GREEN]:  { name: 'green',  value: 3, color: 0x13803a },
    [BROWN]:  { name: 'brown',  value: 4, color: 0x6b3a1c },
    [BLUE]:   { name: 'blue',   value: 5, color: 0x1b4fd1 },
    [PINK]:   { name: 'pink',   value: 6, color: 0xf28fb0 },
    [BLACK]:  { name: 'black',  value: 7, color: 0x111111 },
};
const RED_INFO = { name: 'red', value: 1, color: 0xb3141a };

export const isRed = id => id >= 1 && id <= 15;
export const isColour = id => id >= YELLOW && id <= BLACK;

/** { name, value, color } for an object ball id, or null. */
export function ballInfo(id){
    if (isRed(id)) return RED_INFO;
    return COLOUR_INFO[id] || null;
}

/** 'red', 'yellow' ... 'black' (and 'cue ball' for 0). */
export function ballName(id){
    if (id === 0) return 'cue ball';
    const info = ballInfo(id);
    return info ? info.name : `ball ${id}`;
}

/** Points for potting the ball. */
export function valueOf(id){
    const info = ballInfo(id);
    return info ? info.value : 0;
}

/** Each colour's own spot. Yellow and green sit at the corners of the D
    (yellow on the right seen from the baulk end), brown in the middle of
    the baulk line, blue in the centre of the table, pink midway between
    the blue and the top cushion, black 324 mm from the top cushion. */
export const SPOTS = {
    [YELLOW]: { x: BAULK_X, z:  D_RADIUS },
    [GREEN]:  { x: BAULK_X, z: -D_RADIUS },
    [BROWN]:  { x: BAULK_X, z: 0 },
    [BLUE]:   { x: 0, z: 0 },
    [PINK]:   { x: L / 4, z: 0 },
    [BLACK]:  { x: L / 2 - 0.324, z: 0 },
};

/** Is (x, z) on or inside the lines of the D? */
export function inD(x, z, eps = 1e-9){
    if (x > BAULK_X + eps) return false;
    const dx = x - BAULK_X;
    return dx * dx + z * z <= D_RADIUS * D_RADIUS + eps;
}

/** The frame's starting layout, in the { spots, ids } form Game.rack takes:
    the reds packed in a triangle (rows of 1 to 5, base parallel to the top
    cushion) with the apex red on the centre line as close behind the pink
    as it goes without touching it, and each colour on its own spot. */
export function snookerRack(radius = R){
    const { S } = rackSpacing(radius);
    const apexX = SPOTS[PINK].x + S;
    const spots = rackRows([1, 2, 3, 4, 5], radius, apexX);
    const ids = [...REDS];
    for (const id of COLOURS){
        spots.push({ ...SPOTS[id] });
        ids.push(id);
    }
    return { spots, ids };
}
