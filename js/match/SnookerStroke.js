import { COLOURS, isColour, isRed } from './SnookerSpec.js';

/**
 * The pure parts of the match code's work on a snooker stroke: which ball
 * the aim is on (and so what is nominated), every ball of the cue ball's
 * first impact, the balls on for the good-attempt test, balls forced off
 * the table, and the D that the cue ball in hand is kept in. No THREE,
 * cannon or DOM, so it runs under `node --test`. Positions are in the
 * table frame of SnookerSpec.js; ball lists are [{ id, x, z }].
 */

// A ball the cue ball was resting against that it touches within this many
// physics substeps (about 2 ms each) of the strike is the cue ball setting
// off from it, not a ball it went on to hit: it counts only as a push if it
// moved (rule 8). A cue ball within the rules' 0.1 mm of a ball reaches it
// in under a substep at the softest pace that still moves anything.
export const SET_OFF_STEPS = 3;

/** The first ball a cue ball (radius `radius`) running straight from
    `from` along the unit vector `dir` would meet, the full width of the
    ball swept, and how far its centre travels to get there: { id, t }, or
    null when it meets none. The ball the guide line ends on. */
export function firstOnPath(from, dir, balls, radius){
    const D = 2 * radius;
    let best = null;
    for (const b of balls){
        const wx = b.x - from.x, wz = b.z - from.z;
        const proj = wx * dir.x + wz * dir.z;
        if (proj <= 0) continue;
        const perpSq = wx * wx + wz * wz - proj * proj;
        if (perpSq >= D * D) continue;
        const t = proj - Math.sqrt(D * D - perpSq);
        if (!best || t < best.t) best = { id: b.id, t };
    }
    return best;
}

/** What playing at ball `id` nominates, given `on` (the rules' ballOn for
    the striker: { phase, ids, freeBall }): after a red, the colour aimed
    at, or a red (the rules then call playing at a red after a red, a foul
    of 7); with a free ball, a ball that is not on (it becomes the ball on).
    null when nothing needs naming. */
export function nomineeFor(id, on){
    if (id === null || id === undefined || id <= 0) return null;
    if (on.phase === 'colour') return isColour(id) || isRed(id) ? id : null;
    if (on.freeBall && !on.ids.includes(id)) return id;
    return null;
}

/** Every ball of the cue ball's first impact, from its contact log
    `touched` ([{ id, step }], a ball logged again each time it is met
    afresh; WhiteBall). A ball in `touching` (resting against the cue ball
    before the stroke) met at the strike is left out when `moved(id)` says
    it stayed put (played away from it), else it is a push. Returns
    { firstContacts (ids met in the first impact's substep), pushed,
      rehit (touching balls the cue ball left and later came back to hit) }. */
export function firstImpact(touched, touching, moved, setOff = SET_OFF_STEPS){
    const near = new Set(touching);
    const pushed = [], rehit = [], real = [];
    for (const c of touched){
        if (c.id <= 0) continue;
        if (near.has(c.id)){
            if (c.step <= setOff){
                if (!moved(c.id)) continue;
                if (!pushed.includes(c.id)) pushed.push(c.id);
            } else if (!rehit.includes(c.id)){
                rehit.push(c.id);
            }
        }
        real.push(c);
    }
    if (!real.length) return { firstContacts: [], pushed, rehit };
    const first = Math.min(...real.map(c => c.step));
    const firstContacts = [...new Set(real.filter(c => c.step === first).map(c => c.id))];
    return { firstContacts, pushed, rehit };
}

/** The balls on for a stroke (`snap` from SnookerRules.beforeShot), for the
    good-attempt test: a nominated free ball; else the reds, the nominated
    colour (every colour when none is), or the colour on in the sequence. */
export function ballsOn(snap, nominated){
    const up = new Set(snap.onTable);
    if (snap.freeBall && nominated !== null && nominated !== undefined) return [nominated];
    if (snap.phase === 'red') return [...up].filter(isRed);
    if (snap.phase === 'colour') return isColour(nominated) ? [nominated] : COLOURS.filter(id => up.has(id));
    return [COLOURS[snap.cleared]];
}

/** Balls forced off the table (rule 11(b)(x)) in `positions` (id ->
    { x, z }): more than a ball's width outside the cushions of a table
    `length` by `width`. */
export function offTableIds(positions, length, width, radius){
    const xMax = length / 2 + 2 * radius, zMax = width / 2 + 2 * radius;
    return Object.entries(positions)
        .filter(([, p]) => Math.abs(p.x) > xMax || Math.abs(p.z) > zMax)
        .map(([id]) => Number(id));
}

/** (x, z) brought into the D `d` = { x, z, r } (the half circle of radius r
    on the baulk side of the baulk line at x, centred on (x, z)): back over
    the baulk line, then in onto the curve. */
export function clampToD(x, z, d){
    x = Math.min(x, d.x);
    const r = Math.hypot(x - d.x, z - d.z);
    if (r > d.r){
        x = d.x + (x - d.x) * d.r / r;
        z = d.z + (z - d.z) * d.r / r;
    }
    return { x, z };
}
