// Pocket and cushion outlines in the table plane, shared by the physics
// (Table.js), the table mesh (TableModel.js) and the aim assist, so a ball
// meets exactly the jaws that are drawn.
//
// Each pocket has its own frame: origin where its cushion nose lines meet
// (the table corner, or the middle of a long rail), unit axis `a` pointing
// into the pocket and depth `w` along it. A jaw's facing runs at lateral
// offset l(w) = l0 - w·tan(converge) from the axis and is joined to its rail
// by a fillet of radius `jawRadius`. The hole is round, with its front at
// depth wFall (the fall, where the bed ends) and its centre `holeRadius`
// behind that. It is wider than the throat, so the facings end where they
// first meet it.

const DEG = Math.PI / 180;

// Billiards: WPA tournament specs. `mouth` is measured between the jaw
// points, `facingAngle` through the rubber between nose and facing, `shelf`
// from the middle of the mouth line to the fall.
// Heyball: rounded snooker-style jaws, `fall` = the gap at the fall (Joy
// tables quote 85 mm). `lip` is the bed left past the end of the jaw curve.
// `aim` is how far behind the fall the aim assist's pocket point sits.
export const POCKET_SPECS = {
    billiards: {
        corner: { mouth: 0.116, facingAngle: 142, jawRadius: 0.005, shelf: 0.038, holeRadius: 0.066, aim: 0.055 },
        side:   { mouth: 0.129, facingAngle: 104, jawRadius: 0.005, shelf: 0.006, holeRadius: 0.062, aim: 0.040 },
    },
    snooker: {
        corner: { fall: 0.086, converge: 0, jawRadius: 0.050, lip: 0.005, holeRadius: 0.050, aim: 0.0475 },
        side:   { fall: 0.092, converge: 5, jawRadius: 0.032, lip: 0.003, holeRadius: 0.051, aim: 0.035 },
    },
    // Snooker (12 ft): built like Heyball's. The rulebook only says pockets
    // must match the governing body's templates, which are not published.
    // Corner: 85 mm across the jaw points (tournament tables 84-86 mm,
    // Wikipedia ~86, pooltool 83), the facings closing in 2 degrees to
    // 83.3 mm at the fall, with Heyball's 50 mm jaw curve. Measured in play
    // (snooker cushions): a ball run along the cushion drops at 0.75-4 m/s,
    // one 10 mm off it catches the jaw and rattles out at 1 m/s and up, and
    // straight in it takes about 1.1 times Heyball's corner in ball widths,
    // as the mouths compare (1.62 balls against 1.50). pooltool's 4 in jaw
    // curve set the fall 21 mm further back, and run along the cushion the
    // ball bounced out of the jaws at 1-4 m/s.
    // Middle: the facings close in 10 degrees from 104 mm across the
    // cushion noses (dealer range 103-110 mm, WSA template 102) to 88 mm at
    // the fall (pooltool 87), so the middles turn away balls that come in
    // at a shallow angle. Its jaw curve, 50 mm, is the largest that keeps
    // the hole and its net inside the rail (pooltool has 64 mm).
    // The closing angles and jaw curves are estimates. The lips are
    // Heyball's (5 mm, 3 mm); the holes and aim points are Heyball's scaled
    // to the smaller ball.
    snooker12: {
        corner: { fall: 0.0833, converge: 2, jawRadius: 0.050, lip: 0.005, holeRadius: 0.046, aim: 0.044 },
        side:   { fall: 0.088, converge: 10, jawRadius: 0.050, lip: 0.003, holeRadius: 0.047, aim: 0.032 },
    },
};

const add = (p, q, s = 1) => ({ x: p.x + q.x * s, z: p.z + q.z * s });
const sub = (p, q) => ({ x: p.x - q.x, z: p.z - q.z });
const dot = (p, q) => p.x * q.x + p.z * q.z;
const cross = (p, q) => p.x * q.z - p.z * q.x;
const unit = p => { const l = Math.hypot(p.x, p.z); return { x: p.x / l, z: p.z / l }; };
const rotate = (p, ang) => {
    const c = Math.cos(ang), s = Math.sin(ang);
    return { x: p.x * c - p.z * s, z: p.x * s + p.z * c };
};

/** The six pocket frames, in Table's order: the two -z corners, the two
    middles, then the two +z corners. Each jaw names the
    rail it ends, its nose direction `t` (toward the pocket), the nose
    normal `n` (into the cushion) and `p`, the lateral unit from the axis
    toward that jaw. */
function frames(halfL, halfW){
    const r = Math.SQRT1_2;
    const corner = (sx, sz) => ({
        kind: 'corner', sx, sz,
        origin: { x: sx * halfL, z: sz * halfW },
        axis: { x: sx * r, z: sz * r },
        jaws: [
            { rail: 'long',  t: { x: sx, z: 0 }, n: { x: 0, z: sz }, p: { x: -sx * r, z:  sz * r } },
            { rail: 'short', t: { x: 0, z: sz }, n: { x: sx, z: 0 }, p: { x:  sx * r, z: -sz * r } },
        ],
    });
    const side = sz => ({
        kind: 'side', sx: 0, sz,
        origin: { x: 0, z: sz * halfW },
        axis: { x: 0, z: sz },
        jaws: [
            { rail: 'long', t: { x: -1, z: 0 }, n: { x: 0, z: sz }, p: { x:  1, z: 0 } },
            { rail: 'long', t: { x:  1, z: 0 }, n: { x: 0, z: sz }, p: { x: -1, z: 0 } },
        ],
    });
    return [corner(1, -1), corner(-1, -1), side(-1), side(1), corner(1, 1), corner(-1, 1)];
}

/** One jaw for facing offset l0 and convergence tanB: the virtual point J
    where nose and facing lines cross, the fillet from T (on the nose) to E
    (on the facing) round `centre`, and the facing direction `dir`. */
function jaw(frame, j, l0, tanB, radius){
    const a = frame.axis, O = frame.origin;
    const s = l0 / (dot(j.t, j.p) + dot(j.t, a) * tanB);
    const J = add(O, j.t, s);
    const dir = unit(add(a, j.p, -tanB));
    const turn = Math.acos(Math.max(-1, Math.min(1, dot(j.t, dir))));
    const k = radius * Math.tan(turn / 2);
    const T = add(J, j.t, -k);
    const E = add(J, dir, k);
    return { ...j, J, T, E, dir, turn, radius, centre: add(T, j.n, radius) };
}

/** Points along a jaw's fillet from T to E (inclusive), `n` segments. */
export function jawArc(jw, n){
    if (jw.radius < 1e-6 || n < 1) return [jw.T, jw.E];
    const c = jw.centre;
    const from = sub(jw.T, c);
    const sign = Math.sign(cross(from, sub(jw.E, c))) || 1;
    const pts = [];
    for (let i = 0; i <= n; i++) pts.push(add(c, rotate(from, sign * jw.turn * i / n)));
    return pts;
}

function buildPocket(frame, spec){
    const a = frame.axis, O = frame.origin;
    const axisDeg = frame.kind === 'corner' ? 45 : 90;
    const j0 = frame.jaws[0];
    let tanB, l0, wFall, jaws;

    if (spec.mouth !== undefined){
        tanB = Math.tan((spec.facingAngle - 180 + axisDeg) * DEG);
        // Jaw point at lateral mouth/2 on the nose line.
        const s = spec.mouth / 2 / dot(j0.t, j0.p);
        const wJ = s * dot(j0.t, a);
        l0 = spec.mouth / 2 + wJ * tanB;
        wFall = wJ + spec.shelf;
        jaws = frame.jaws.map(j => jaw(frame, j, l0, tanB, spec.jawRadius));
    } else {
        // The fall sits just past the end of the jaw curve, which itself
        // depends on where the facing is: settle the two together.
        tanB = Math.tan(spec.converge * DEG);
        wFall = 0;
        for (let i = 0; i < 8; i++){
            l0 = spec.fall / 2 + wFall * tanB;
            jaws = frame.jaws.map(j => jaw(frame, j, l0, tanB, spec.jawRadius));
            wFall = dot(sub(jaws[0].E, O), a) + spec.lip;
        }
    }

    // The facings end where they first meet the hole's circle.
    const lateral = w => l0 - w * tanB;
    const r = spec.holeRadius, wC = wFall + r;
    const A = 1 + tanB * tanB, B = -2 * (l0 * tanB + wC), C = l0 * l0 + wC * wC - r * r;
    const disc = B * B - 4 * A * C;
    if (disc <= 0) throw new Error('holeRadius too small to reach the facings');
    const wMeet = (-B - Math.sqrt(disc)) / (2 * A);

    // Along each facing, from the jaw curve's end E: `fall` level with the
    // hole's front point, `fallEnd` where the facing meets the hole.
    for (const jw of jaws){
        jw.fall = add(add(O, a, wFall), jw.p, lateral(wFall));
        jw.fallEnd = add(add(O, a, wMeet), jw.p, lateral(wMeet));
    }

    return {
        kind: frame.kind, sx: frame.sx, sz: frame.sz,
        origin: O, axis: a, jaws,
        wFall, fall: add(O, a, wFall),
        holeCentre: add(O, a, wC), holeRadius: r,
        // The aim assist's pocket point (also a point in the hole).
        hole: add(O, a, wFall + spec.aim),
    };
}

/** Whether p (in the table plane) is over a pocket's opening, where there is
    neither cushion nor rail top under a cue: the hole, or the throat in
    front of the jaws' noses (their rails, fillets and facings). */
export function overOpening(pocket, p){
    const K = pocket.holeCentre;
    if (Math.hypot(p.x - K.x, p.z - K.z) < pocket.holeRadius) return true;
    if (Math.hypot(p.x - K.x, p.z - K.z) > pocket.holeRadius + 0.3) return false;
    return insidePolygon(throatOf(pocket), p);
}

const throats = new WeakMap();

/** A pocket's throat as a polygon: from the bed in front of jaw 0's rail,
    round its fillet and down its facing to where the hole meets it, across
    to jaw 1's and back out the same way. */
function throatOf(pocket){
    let poly = throats.get(pocket);
    if (!poly){
        const side = jw => [add(jw.T, jw.n, -0.05), ...jawArc(jw, 8), jw.fallEnd];
        poly = [...side(pocket.jaws[0]), ...side(pocket.jaws[1]).reverse()];
        throats.set(pocket, poly);
    }
    return poly;
}

/** Even-odd point-in-polygon. */
function insidePolygon(poly, p){
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++){
        const a = poly[i], b = poly[j];
        if ((a.z > p.z) !== (b.z > p.z) && p.x < a.x + (b.x - a.x) * (p.z - a.z) / (b.z - a.z)) inside = !inside;
    }
    return inside;
}

/** The hole's circle as two arcs: `front`, the fall, from jaw 0's facing
    round to jaw 1's, and `back`, the rest, from jaw 1's facing round to jaw
    0's. Arcs get `n` segments per radian. */
export function holeOutline(pocket, n = 10){
    const a = pocket.axis, p = pocket.jaws[0].p;
    const [jw0, jw1] = pocket.jaws;
    const K = pocket.holeCentre, r = pocket.holeRadius;
    const arc = (from, to) => {
        const angle = q => { const d = sub(q, K); return Math.atan2(dot(d, p), dot(d, a)); };
        let f = angle(from), t = angle(to);
        if (t < f) t += 2 * Math.PI;
        const steps = Math.max(2, Math.ceil((t - f) * n));
        const pts = [];
        for (let i = 0; i <= steps; i++){
            const psi = f + (t - f) * i / steps;
            pts.push(add(add(K, a, r * Math.cos(psi)), p, r * Math.sin(psi)));
        }
        return pts;
    };
    return {
        front: arc(jw0.fallEnd, jw1.fallEnd),   // through ψ = π
        back: arc(jw1.fallEnd, jw0.fallEnd),    // through ψ = 0
    };
}

/** Where a point (a ball's centre) is closest to a cushion's nose outline:
    the straight nose between its two jaws, each jaw's fillet and its facing
    up to the hole. Returns the distance and the unit normal from the
    outline toward the point. */
export function noseContact(cushion, p){
    let best = Infinity, q = null;
    const segment = (a, b) => {
        const d = sub(b, a), len2 = dot(d, d);
        const t = len2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), d) / len2)) : 0;
        const c = add(a, d, t), dist = Math.hypot(p.x - c.x, p.z - c.z);
        if (dist < best){ best = dist; q = c; }
    };
    const [ja, jb] = cushion.ends;
    segment(ja.T, jb.T);
    for (const jw of cushion.ends){
        segment(jw.E, jw.fallEnd);
        if (jw.radius < 1e-6) continue;
        // On the fillet if p lies within its sweep, seen from its centre.
        const from = sub(jw.T, jw.centre), d = sub(p, jw.centre), r = Math.hypot(d.x, d.z);
        const sign = Math.sign(cross(from, sub(jw.E, jw.centre))) || 1;
        const ang = sign * Math.atan2(cross(from, d), dot(from, d));
        if (ang >= 0 && ang <= jw.turn && Math.abs(r - jw.radius) < best){
            best = Math.abs(r - jw.radius);
            q = add(jw.centre, d, jw.radius / r);
        }
    }
    const n = best > 1e-9 ? { x: (p.x - q.x) / best, z: (p.z - q.z) / best } : { x: 0, z: 0 };
    return { dist: best, n };
}

const outlines = new WeakMap();

/** Every cushion's nose outline as straight pieces: the nose between its
    jaws, each jaw's fillet (12 pieces, well under 0.1 mm inside the curve)
    and its facing up to the hole. */
function outlinePieces(layout){
    let pieces = outlines.get(layout);
    if (!pieces){
        pieces = [];
        for (const cushion of layout.cushions){
            const [ja, jb] = cushion.ends;
            pieces.push([ja.T, jb.T]);
            for (const jw of cushion.ends){
                const arc = jawArc(jw, 12);
                for (let i = 0; i + 1 < arc.length; i++) pieces.push([arc[i], arc[i + 1]]);
                pieces.push([jw.E, jw.fallEnd]);
            }
        }
        outlines.set(layout, pieces);
    }
    return pieces;
}

/** Distance from p to the piece a-b. */
function toPiece(p, a, b){
    const d = sub(b, a), len2 = dot(d, d);
    const t = len2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), d) / len2)) : 0;
    return Math.hypot(p.x - a.x - d.x * t, p.z - a.z - d.z * t);
}

/** Closest the pieces p-q and a-b come to each other (0 if they cross). */
function betweenPieces(p, q, a, b){
    const r = sub(q, p), s = sub(b, a), den = cross(r, s);
    if (Math.abs(den) > 1e-12){
        const t = cross(sub(a, p), s) / den, u = cross(sub(a, p), r) / den;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
    }
    return Math.min(toPiece(p, a, b), toPiece(q, a, b), toPiece(a, p, q), toPiece(b, p, q));
}

/** Does a ball of `radius` rolled from `from` (its centre) along the unit
    `dir` for `len` run into a cushion of `layout`, coming within `margin` of
    touching its nose, a jaw's curve or a facing? Only coming closer than it
    starts counts, so a ball resting against a jaw is free to roll away
    from it. */
export function runsIntoCushion(layout, from, dir, len, radius, margin = 0){
    const to = add(from, dir, len), near = radius + margin;
    for (const [a, b] of outlinePieces(layout)){
        const start = toPiece(from, a, b);
        if (start > near + len) continue;
        const closest = betweenPieces(from, to, a, b);
        if (closest < near && closest < start - 1e-5) return true;
    }
    return false;
}

/** The whole layout for a table mode: pockets, and each cushion as a rail
    tag plus the two jaws that end it. Cushion order matches Table's bodies:
    the four long cushions (+x -z, -x -z, +x +z, -x +z), then foot (+x) and
    head (-x). */
export function tableLayout(mode, length, width){
    const specs = POCKET_SPECS[mode] || POCKET_SPECS.snooker;
    const pockets = frames(length / 2, width / 2).map(f => buildPocket(f, specs[f.kind]));
    const find = (kind, sx, sz) => pockets.find(p => p.kind === kind && p.sx === sx && p.sz === sz);
    const sideJaw = (sz, sx) => find('side', 0, sz).jaws.find(j => Math.sign(j.p.x) === sx);

    const cushions = [];
    for (const sz of [-1, 1]){
        for (const sx of [1, -1]){
            cushions.push({ rail: 'long', n: { x: 0, z: sz },
                            ends: [sideJaw(sz, sx), find('corner', sx, sz).jaws[0]] });
        }
    }
    for (const sx of [1, -1]){
        cushions.push({ rail: sx > 0 ? 'foot' : 'head', n: { x: sx, z: 0 },
                        ends: [find('corner', sx, -1).jaws[1], find('corner', sx, 1).jaws[1]] });
    }

    // Planning bounds (ShotAdvisor): a ball on a rail line past these is in
    // a pocket mouth rather than against a straight cushion.
    const mouths = {
        side: Math.abs(sideJaw(1, 1).T.x),
        corner: Math.abs(find('corner', 1, 1).jaws[0].T.x),
        short: Math.abs(find('corner', 1, 1).jaws[1].T.z),
    };
    return { mode, pockets, cushions, mouths };
}

export { add, sub, dot, cross, unit };
