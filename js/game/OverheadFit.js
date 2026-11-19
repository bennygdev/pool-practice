/**
 * The overhead view's sums, kept apart from the page and three.js so they
 * run under `node --test`: where the table goes on the screen, and the aim
 * toward a point on the cloth.
 */

/** The aim, as Game.aimAngle() gives it (the shot runs along (-sin a,
    -cos a) on the table), that points from the cue ball at `cue` toward
    the table point `p`; null when `p` is no further than `minDist` from the
    cue ball, where there is no clear direction. */
export function aimToward(cue, p, minDist = 0){
    const dx = p.x - cue.x, dz = p.z - cue.z;
    if (Math.hypot(dx, dz) <= minDist) return null;
    return Math.atan2(-dx, -dz);
}

/** The biggest table, at its own shape, that fits inside rectangle `r`
    ({ x0, y0, x1, y1 } in pixels), centred in it: `tw` by `th` metres
    across and up the screen. Null if `r` is empty. */
function fitInto(r, tw, th){
    const w = r.x1 - r.x0, h = r.y1 - r.y0;
    if (w <= 0 || h <= 0) return null;
    return { scale: Math.min(w / tw, h / th), cx: (r.x0 + r.x1) / 2, cy: (r.y0 + r.y1) / 2 };
}

const overlaps = (o, r) => o.left < r.x1 && o.right > r.x0 && o.top < r.y1 && o.bottom > r.y0;

/**
 * Where the table goes on a `screen` ({ width, height } in pixels) seen from
 * straight above. `table` is its outside size, rails included ({ length,
 * width } in metres). On a landscape screen the length runs across, on an
 * upright one up and down (`portrait`).
 *
 * The table is made as big as it can be with `gap` pixels clear of the
 * screen's edges and of every rectangle in `obstacles` (the buttons, the
 * log and the spin pad: { left, top, right, bottom } in pixels). Each one
 * is kept clear by putting the table wholly to one side of it, and every
 * choice of sides is tried, skipping a rectangle the table can't reach
 * anyway. When the best of those is under `minShare` of the size the whole
 * screen allows, the table fills the whole screen instead and the HUD
 * overlaps it (`clear` false).
 *
 * Returns { portrait, clear, scale, cx, cy, frustum }: `scale` in pixels per
 * metre, (cx, cy) the pixel the table's centre lands on, and `frustum` the
 * overhead camera's left, right, top and bottom in metres for a camera over
 * the table's centre.
 */
export function fitTable(screen, table, obstacles = [], { gap = 8, minShare = 0.5 } = {}){
    const { width, height } = screen;
    const portrait = height > width;
    const tw = portrait ? table.width : table.length;
    const th = portrait ? table.length : table.width;
    const whole = { x0: gap, y0: gap, x1: width - gap, y1: height - gap };
    const full = fitInto(whole, tw, th);

    let best = null;
    const search = (r, i) => {
        const f = fitInto(r, tw, th);
        // Each further side only shrinks the room, so stop when it can't win.
        if (!f || (best && f.scale <= best.scale)) return;
        while (i < obstacles.length && !overlaps(obstacles[i], r)) i++;
        if (i === obstacles.length){ best = f; return; }
        const o = obstacles[i];
        search({ ...r, x0: Math.max(r.x0, o.right + gap) }, i + 1);   // right of it
        search({ ...r, x1: Math.min(r.x1, o.left - gap) }, i + 1);    // left of it
        search({ ...r, y0: Math.max(r.y0, o.bottom + gap) }, i + 1);  // below it
        search({ ...r, y1: Math.min(r.y1, o.top - gap) }, i + 1);     // above it
    };
    search(whole, 0);

    const clear = !!best && best.scale >= minShare * full.scale;
    const f = clear ? best : full;
    return {
        portrait, clear, scale: f.scale, cx: f.cx, cy: f.cy,
        frustum: {
            left: -f.cx / f.scale, right: (width - f.cx) / f.scale,
            top: f.cy / f.scale, bottom: -(height - f.cy) / f.scale,
        },
    };
}
