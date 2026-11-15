import * as THREE from '../../libs/three137/three.module.js';
import { holeOutline, jawArc, add, sub, dot, cross, unit } from '../physics/Pockets.js';
import { RAIL_HEIGHT, BODY_OUT } from '../physics/tuning.js';
import { BAULK_X, D_RADIUS, SPOTS } from '../match/SnookerSpec.js';

// The playing surface (bed, cushions, rails, pockets), built from the same
// pocket layout as the physics. The GLB keeps only the table body.

const CLOTH_W = 0.045;   // cushion top, nose to rail
const RAIL_Y = RAIL_HEIGHT;   // rail top
// The rail sits a hair above the cushion top it meets, so cushion that runs
// on underneath it near a pocket stays hidden.
const RAIL_LIFT = 0.0002;

// Cushion cross-section as (depth behind the nose line, height), metres:
// the undercut from the bed, the rubber nose (63.5% of a ball up), the
// rubber's top rising over ~3 cm (measured off the original model), then
// flat cloth over the cushion's backing out to the rail.
const PROFILE = [
    [0.0060, 0], [0.0040, 0.012], [0.0020, 0.024], [0.0006, 0.0315], [0, 0.0345],
    [0.00025, 0.0358], [0.0009, 0.0365], [0.0021, 0.0369], [0.0062, 0.0387], [0.0102, 0.0403],
    [0.0142, 0.0416], [0.0182, 0.0427], [0.0222, 0.0435], [0.0262, 0.0442], [0.030, 0.0444],
    [CLOTH_W, RAIL_Y],
];
const TIP = PROFILE.findIndex(([d]) => d === 0);

// Leather round each hole: a ring RIM_W wide on the rail, standing LEATHER
// proud, rolled down LIP over the hole's edge and down onto the surface at
// its other edges. The cushions run on into the hole in front of it, and
// where a facing reaches past the cushions' back line the leather keeps
// NOSE_GAP back from it. Rolls as (offset in from the edge, height over the
// surface).
const RIM_W = 0.036;
const LEATHER = 0.003;
const LIP = 0.006;
const NOSE_GAP = 0.006;
const ROLL_IN = [[0.0004, 0.0006], [0.0015, 0.0022], [0.0035, LEATHER]];
const ROLL_OUT = [[0.0035, LEATHER], [0.0012, 0.0018]];

// Outer edge of the body (BODY_OUT past the cushion noses all round, set by
// buildPlayfield for the table it builds) and the rail's rounded outer edge
// as (inset from that edge, height).
let TABLE_X, TABLE_Z;
const TABLE_CORNER = 0.05;
const EDGE = [
    [0.0451, 0.0444], [0.0411, 0.0442], [0.0371, 0.0438], [0.0331, 0.0430], [0.0291, 0.0416],
    [0.0251, 0.0399], [0.0211, 0.0378], [0.0171, 0.0350], [0.0131, 0.0315], [0.0091, 0.0270],
    [0.0051, 0.0206], [0.0011, 0.0096], [0, 0],
];
const FLAT_IN = EDGE[0][0];

const FALL_ROUND = 0.006;   // the cloth rolls over the slate at the fall

/** Roll-over radius at point i of n along a fall arc: full across the
    throat, easing to nothing at the facings. */
function fallRound(i, n){
    return FALL_ROUND * Math.min(1, 4 * Math.min(i, n - 1 - i) / (n - 1));
}

// Heyball: cream leather, cloth down the hole's wall, a net below.
// Billiards: black leather and drop pocket.
// Snooker: Heyball's look, with no diamonds (snooker rails have none) and
// the baulk line, the D and the spots drawn on the cloth.
const HEYBALL = { cloth: [0.008, 0.0908, 0.0133], leather: [0.62, 0.55, 0.42], clothLiner: true, net: true };
const COLORS = {
    snooker:   HEYBALL,
    billiards: { cloth: 0x2166cc, leather: [0.014, 0.014, 0.015], clothLiner: false, net: false },
    snooker12: { ...HEYBALL, diamonds: false, markings: true, bag: 'deepNet' },
};

// Snooker markings: chalk-thin lines a shade lighter than the cloth, and
// small round spots (estimates: real lines are drawn about 2-3 mm wide).
const LINE_W = 0.0025;
const SPOT_R = 0.004;
const MARK_LIFT = 0.0001;   // a hair over the cloth; polygon offset does the rest

// The bag under each hole as (radius as a share of the hole's, height),
// from the rim down: a drop cup on billiards, a net on Heyball. Shallow
// enough that a lone potted ball shows through the hole, bulging out under
// the cloth so five to seven fit (PottedBalls piles them in it); the side
// pockets' bulge is as wide as the rail allows. Both hang inside the table
// body.
// Snooker's net is the same with 7 cm more straight side, so about ten
// balls fit: a frame puts 21 object balls in six pockets, and potted balls
// stay down in free practice.
const BAGS = {
    cup: [[1, 0], [1.05, -0.035], [1.22, -0.07], [1.3, -0.1], [1.25, -0.12], [1.15, -0.132], [0, -0.135]],
    net: [[1, 0], [1.08, -0.03], [1.3, -0.06], [1.42, -0.09], [1.42, -0.115], [1.25, -0.135],
          [0.85, -0.147], [0, -0.15]],
    deepNet: [[1, 0], [1.08, -0.03], [1.3, -0.06], [1.42, -0.09], [1.42, -0.185], [1.25, -0.205],
              [0.85, -0.217], [0, -0.22]],
};

/** The bag profile for a table mode (see BAGS). */
export function pocketBag(mode){
    return bagOf(COLORS[mode] || COLORS.snooker);
}

function bagOf(look){
    return look.bag ? BAGS[look.bag] : look.net ? BAGS.net : BAGS.cup;
}
const WOOD = [0.0513, 0.01445, 0.0044];
const DEG = Math.PI / 180;

/** Indexed triangles with smooth normals. */
class Builder {
    constructor(){ this.pos = []; this.uv = []; this.idx = []; }
    vertex(p, y, u = 0, v = 0){
        this.pos.push(p.x, y, p.z);
        this.uv.push(u, v);
        return this.pos.length / 3 - 1;
    }
    /** Quads between consecutive rows of {x, z, y} (equal lengths), wound
        so the faces between rows `probe` and probe + 1, from column `col`
        on, face toward `up`. `keep(k, i)` can leave quads out. */
    strips(rows, up, { uv = null, probe = 0, col = 0, keep = null } = {}){
        const ids = rows.map((row, k) => row.map((p, i) =>
            this.vertex(p, p.y, uv ? uv(k, i)[0] : 0, uv ? uv(k, i)[1] : 0)));
        let flip = false;
        for (let i = col; i + 1 < rows[probe].length; i++){
            const a = ids[probe][i], b = ids[probe][i + 1], c = ids[probe + 1][i + 1], d = ids[probe + 1][i];
            const n = this.normal(a, b, c) || this.normal(a, c, d);
            if (n){ flip = n.dot(up) < 0; break; }
        }
        for (let k = 0; k + 1 < rows.length; k++){
            for (let i = 0; i + 1 < rows[k].length; i++){
                if (keep && !keep(k, i)) continue;
                const a = ids[k][i], b = ids[k][i + 1], c = ids[k + 1][i + 1], d = ids[k + 1][i];
                if (flip) this.idx.push(a, c, b, a, d, c);
                else this.idx.push(a, b, c, a, c, d);
            }
        }
    }
    normal(a, b, c){
        const P = i => new THREE.Vector3(this.pos[3 * i], this.pos[3 * i + 1], this.pos[3 * i + 2]);
        const n = P(b).sub(P(a)).cross(P(c).sub(P(a)));
        return n.lengthSq() > 1e-14 ? n : null;
    }
    /** A flat region at height y (outer ring with holes), facing up or down. */
    flat(outer, holes, y, facingUp = true){
        const v2 = ring => ring.map(p => new THREE.Vector2(p.x, p.z));
        const faces = THREE.ShapeUtils.triangulateShape(v2(outer), holes.map(v2));
        const all = [...outer, ...holes.flat()];
        const ids = all.map(p => this.vertex(p, y));
        for (const [a, b, c] of faces){
            const ccw = cross(sub(all[b], all[a]), sub(all[c], all[a])) > 0;
            // Counter-clockwise in (x, z) faces down.
            if (ccw === facingUp) this.idx.push(ids[a], ids[c], ids[b]);
            else this.idx.push(ids[a], ids[b], ids[c]);
        }
    }
    mesh(material, { cast = true, receive = true } = {}){
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
        g.setIndex(this.idx);
        g.computeVertexNormals();
        const m = new THREE.Mesh(g, material);
        m.castShadow = cast;
        m.receiveShadow = receive;
        return m;
    }
}

/** Inset of p from the table's outer edge (negative outside it). */
function insetOf(p){
    const qx = Math.abs(p.x) - (TABLE_X - TABLE_CORNER), qz = Math.abs(p.z) - (TABLE_Z - TABLE_CORNER);
    return TABLE_CORNER - Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) - Math.min(Math.max(qx, qz), 0);
}

/** Rail top height at inset e from the outer edge. */
function railAt(e){
    if (e >= FLAT_IN) return RAIL_Y;
    for (let i = 0; i + 1 < EDGE.length; i++){
        const [e0, y0] = EDGE[i], [e1, y1] = EDGE[i + 1];
        if (e >= e1) return y1 + (y0 - y1) * (e - e1) / (e0 - e1);
    }
    return 0;
}

/** Cushion top height d behind the nose line. */
function cushionAt(d){
    for (let i = TIP; i + 1 < PROFILE.length; i++){
        const [d0, y0] = PROFILE[i], [d1, y1] = PROFILE[i + 1];
        if (d <= d1) return y0 + (y1 - y0) * (Math.max(d, d0) - d0) / (d1 - d0);
    }
    return RAIL_Y;
}

/** Unit normal of a jaw's facing, pointing into its cushion. */
function facingNormal(jw){
    return unit(sub(jw.p, { x: jw.dir.x * dot(jw.p, jw.dir), z: jw.dir.z * dot(jw.p, jw.dir) }));
}

function arcSteps(jw){
    return Math.max(2, Math.ceil(jw.radius * jw.turn / 0.004));
}

/** Jaw `jw`'s fillet moved `d` into its cushion, from T to E. A fillet
    tighter than d closes up into the corner where the moved rail and facing
    lines meet. */
function jawLine(jw, d){
    const arc = jawArc(jw, arcSteps(jw));
    if (d < jw.radius){
        const k = (jw.radius - d) / jw.radius;
        return arc.map(q => add(jw.centre, sub(q, jw.centre), k));
    }
    // Rail line T + n·d + s·t meets facing line E + m·d + u·dir.
    const rail = add(jw.T, jw.n, d);
    const corner = add(rail, jw.t, cross(sub(add(jw.E, facingNormal(jw), d), rail), jw.dir) / cross(jw.t, jw.dir));
    return arc.map(() => corner);
}

/** Direction at angle psi round a pocket (0 straight back along its axis,
    positive toward jaw 0). */
function dirAt(pocket, psi){
    return add({ x: pocket.axis.x * Math.cos(psi), z: pocket.axis.z * Math.cos(psi) }, pocket.jaws[0].p, Math.sin(psi));
}

/** Angle of q round the pocket's hole centre (see dirAt). */
function angleOf(pocket, q){
    const d = sub(q, pocket.holeCentre);
    return Math.atan2(dot(d, pocket.jaws[0].p), dot(d, pocket.axis));
}

/** `path` up to where it first reaches the hole (its circle, or out past
    its widest, the line across the axis level with its centre); the points
    after that are moved onto that point, so the count stays the same. */
function clipToHole(path, pocket){
    const c = pocket.holeCentre, r = pocket.holeRadius;
    const depth = q => dot(sub(q, pocket.origin), pocket.axis);
    const w = depth(c);
    for (let i = 0; i + 1 < path.length; i++){
        const p = path[i], q = path[i + 1];
        const d = sub(q, p), f = sub(p, c);
        const A = dot(d, d), B = 2 * dot(f, d), C = dot(f, f) - r * r;
        let t = Infinity;
        if (C <= 0 || depth(p) >= w) t = 0;
        else {
            const disc = B * B - 4 * A * C;
            if (disc >= 0 && A > 0){
                const t0 = (-B - Math.sqrt(disc)) / (2 * A);
                if (t0 >= 0 && t0 <= 1) t = t0;
            }
            const dp = depth(p), dq = depth(q);
            if (dq >= w && dq > dp) t = Math.min(t, (w - dp) / (dq - dp));
        }
        if (t === Infinity) continue;
        const cut = add(p, d, t);
        return [...path.slice(0, i + 1), ...path.slice(i + 1).map(() => cut)];
    }
    return path;
}

/** A jaw's end of a cushion line at depth d: its fillet, then on along the
    facing until the hole cuts it. */
function jawPath(jw, pocket, d){
    const pts = jawLine(jw, d);
    return clipToHole([...pts, add(pts[pts.length - 1], jw.dir, 0.3)], pocket);
}

/** A cushion's nose line moved `d` into the cushion: from jaw a's end, along
    the rail, to jaw b's. Same point count at every depth. */
function cushionLine(cushion, pocketOf, d){
    const [a, b] = cushion.ends;
    return [...jawPath(a, pocketOf.get(a), d).reverse(), ...jawPath(b, pocketOf.get(b), d)];
}

function buildCushion(cushion, pocketOf, cloth){
    const rows = PROFILE.map(([d, y]) => cushionLine(cushion, pocketOf, d).map(p => ({ ...p, y })));
    // Probe the top (the undercut nose face leans downward).
    cloth.strips(rows, new THREE.Vector3(0, 1, 0), { probe: rows.length - 2 });
}

/**
 * What surrounds one pocket, for shaping its leather, its hole's wall and
 * the rail's cut-out: the hole, the cushions' footprint (the table side of
 * the rail's back line) and each jaw's nose line (rail, jaw curve, facing up
 * to the hole), with the side its cushion lies on.
 */
function pocketSite(pocket, halfL, halfW){
    const C = pocket.holeCentre, R = pocket.holeRadius;
    const noses = pocket.jaws.map(jw => ({
        line: [add(jw.T, jw.t, -0.4), ...jawArc(jw, arcSteps(jw)), jw.fallEnd],
        side: Math.sign(cross(jw.t, jw.n)),
    }));
    const inCushions = p => Math.abs(p.x) < halfL + CLOTH_W && Math.abs(p.z) < halfW + CLOTH_W;

    /** How far p is behind the nose line of the jaw on its side: negative
        on the bed or in the throat, positive in the cushion or past the
        end of the facing. */
    const depth = p => {
        const { line, side } = noses[dot(sub(p, pocket.origin), pocket.jaws[0].p) >= 0 ? 0 : 1];
        let best = Infinity, sign = 1;
        for (let i = 0; i + 1 < line.length; i++){
            const a = line[i], d = sub(line[i + 1], a);
            const t = Math.max(0, Math.min(1, dot(sub(p, a), d) / dot(d, d)));
            const q = add(a, d, t), dist = Math.hypot(p.x - q.x, p.z - q.z);
            if (dist < best){
                best = dist;
                sign = i === line.length - 2 && t === 1 ? 1 : Math.sign(side * cross(d, sub(p, q))) || 1;
            }
        }
        return sign * best;
    };
    const fromHole = p => Math.hypot(p.x - C.x, p.z - C.z);

    return {
        pocket, C, R, depth,
        near: p => fromHole(p) < R + RIM_W + 0.03,
        /** Open to the bed or the hole: no rail top here. */
        open: p => fromHole(p) < R + 0.0005 || depth(p) < NOSE_GAP,
        leather: p => {
            const r = fromHole(p);
            return r >= R - 1e-9 && r <= R + RIM_W + 1e-9 && insetOf(p) >= 0 &&
                   depth(p) >= NOSE_GAP && !inCushions(p);
        },
        /** Height of what the leather lies over at p. */
        under: p => {
            const d = depth(p);
            if (d >= 0 && (d < NOSE_GAP || inCushions(p))) return cushionAt(d);
            return railAt(insetOf(p)) + RAIL_LIFT;
        },
    };
}

/** The leather round a pocket as rays out from the hole's centre, from jaw
    1's side round the back to jaw 0's, each with the stretch of leather it
    crosses (`from` to `to`, distances from the centre). Each end tapers to
    the point where the leather runs out. */
function leatherRays(site){
    const { pocket, C, R } = site;
    const OUT = R + RIM_W, STEP = 0.001;
    const ray = psi => {
        const u = dirAt(pocket, psi);
        const at = s => site.leather(add(C, u, s));
        let from = null, to = null;
        for (let s = R; s <= OUT + 1e-9; s += STEP){
            if (at(s)){ if (from === null) from = s; to = s; }
        }
        if (from === null) return null;
        const edge = (inside, outside) => {
            for (let k = 0; k < 12; k++){
                const m = (inside + outside) / 2;
                if (at(m)) inside = m; else outside = m;
            }
            return inside;
        };
        if (from > R) from = edge(from, from - STEP);
        if (to < OUT - 1e-9) to = edge(to, to + STEP);
        return { psi, u, from, to };
    };
    const sweep = dir => {
        const out = [];
        let last = ray(0);
        for (let k = 1; k < 720; k++){
            const next = ray(dir * k * 0.5 * DEG);
            if (next){ out.push(next); last = next; continue; }
            // Close in on where it runs out, and end in a point there.
            let lo = last.psi, hi = dir * k * 0.5 * DEG, tip = null;
            for (let i = 0; i < 12; i++){
                const m = ray((lo + hi) / 2);
                if (m){ lo = m.psi; tip = m; } else hi = (lo + hi) / 2;
            }
            if (tip){
                const s = (tip.from + tip.to) / 2;
                out.push({ ...tip, from: s, to: s });
            }
            break;
        }
        return out;
    };
    return [...sweep(-1).reverse(), ray(0), ...sweep(1)];
}

/** The leather across one ray: rolled over the hole's edge, or where it
    meets the cushion top, down onto it (with a skirt where the rail it lies
    on stands higher); flat over the rail and round its edge; rolled down
    onto whatever it ends on. A narrow stretch thins out. */
function leatherSection(site, { u, from, to }){
    const N = 12;
    const L = to - from, k = Math.min(1, L / 0.008);
    const at = e => add(site.C, u, from + e);
    const on = (e, h) => { const q = at(e); return { ...q, y: railAt(insetOf(q)) + h * k }; };
    const edge = (e, outside, inside) => {
        const q = at(e), low = site.under(at(outside));
        return [{ ...q, y: low }, { ...q, y: Math.max(low, site.under(at(inside))) }];
    };
    const start = at(0);
    const pts = from <= site.R + 1e-6
        ? [0, 1].map(() => ({ ...start, y: railAt(insetOf(start)) - LIP }))
        : edge(0, -0.0003, 0.0003);
    for (const [e, h] of ROLL_IN) pts.push(on(e * k, h));
    for (let i = 1; i <= N; i++) pts.push(on(0.0035 * k + (L - 0.007 * k) * i / (N + 1), LEATHER));
    for (const [e, h] of ROLL_OUT) pts.push(on(L - e * k, h));
    pts.push(...edge(L, L + 0.0003, L - 0.0003).reverse());
    return pts;
}

function buildLeather(site, builder){
    const sections = leatherRays(site).map(r => leatherSection(site, r));
    const rows = sections[0].map((_, j) => sections.map(s => s[j]));
    builder.strips(rows, new THREE.Vector3(0, 1, 0), { probe: rows.length >> 1, col: sections.length >> 1 });
}

/** The hole's wall behind the facings, from the bed up to the leather's
    lip, or to the cushion top where a cushion runs on into the hole. */
function buildLiner(site, builder){
    const { pocket, C, R } = site;
    const from = angleOf(pocket, pocket.jaws[1].fallEnd), to = angleOf(pocket, pocket.jaws[0].fallEnd);
    const steps = Math.ceil((to - from) / (0.5 * DEG));
    const top = [], bottom = [];
    for (let i = 0; i <= steps; i++){
        const u = dirAt(pocket, from + (to - from) * i / steps);
        const q = add(C, u, R), out = add(C, u, R + 0.0003);
        const y = site.leather(out) ? railAt(insetOf(q)) - LIP : site.under(out);
        top.push({ ...q, y });
        bottom.push({ ...q, y: 0 });
    }
    const mid = top[steps >> 1];
    builder.strips([bottom, top], new THREE.Vector3(C.x - mid.x, 0, C.z - mid.z), { col: steps >> 1 });
}

/** Distances along a straight side of length len where the rail is cut
    into columns: fine within `near` of the given spots (pockets), coarse
    elsewhere. */
function sideStops(len, spots, near = 0.27){
    const stops = [];
    for (let s = 0; s < len; ){
        stops.push(s);
        s += spots.some(c => Math.abs(s - c) < near) ? 0.004 : 0.04;
    }
    stops.push(len);
    return stops.map(s => s / len);
}

/** A rounded rectangle `inset` in from the table's outer edge, its sides cut
    at the given fractions, so rings at different insets line up. */
function tableRing(inset, cuts, steps = 8){
    const r = Math.max(0.0005, TABLE_CORNER - inset);
    const hx = TABLE_X - inset - r, hz = TABLE_Z - inset - r;
    const pts = [];
    const corners = [[hx, hz], [-hx, hz], [-hx, -hz], [hx, -hz]];
    corners.forEach(([cx, cz], q) => {
        for (let i = 0; i <= steps; i++){
            const t = (q + i / steps) * Math.PI / 2;
            pts.push({ x: cx + r * Math.cos(t), z: cz + r * Math.sin(t) });
        }
        // The side to the next corner, without its ends.
        const [nx, nz] = corners[(q + 1) % 4];
        const from = add({ x: cx, z: cz }, { x: Math.cos((q + 1) * Math.PI / 2), z: Math.sin((q + 1) * Math.PI / 2) }, r);
        const to = add({ x: nx, z: nz }, { x: Math.cos((q + 1) * Math.PI / 2), z: Math.sin((q + 1) * Math.PI / 2) }, r);
        for (const f of (q % 2 ? cuts.short : cuts.long).slice(1, -1)) pts.push(add(from, sub(to, from), f));
    });
    pts.push(pts[0]);
    return pts;
}

/** The rail top, from the cushions' back edge out over the rounded outer
    edge, cut away where a pocket opens through it (the leather covers the
    ragged edge). */
function buildRails(sites, halfL, builder){
    const cuts = {
        long: sideStops(2 * (TABLE_X - TABLE_CORNER), [0, TABLE_X - TABLE_CORNER, 2 * (TABLE_X - TABLE_CORNER)]),
        short: sideStops(2 * (TABLE_Z - TABLE_CORNER), [0, 2 * (TABLE_Z - TABLE_CORNER)]),
    };
    const inner = TABLE_X - halfL - CLOTH_W;
    const insets = [inner, 0.1, 0.085, 0.07, 0.0575, ...EDGE.map(([e]) => e)];
    const rows = insets.map(e => tableRing(e, cuts).map(p => ({ ...p, y: railAt(e) + RAIL_LIFT })));
    const open = rows.map(row => row.map(p => sites.some(s => s.near(p) && s.open(p))));
    const keep = (k, i) => !(open[k][i] || open[k][i + 1] || open[k + 1][i] || open[k + 1][i + 1]);
    builder.strips(rows, new THREE.Vector3(0, 1, 0), { keep });
}

/** The pearl sights: three per half of each long rail, three on each short
    rail, a quarter of the width apart. */
function buildDiamonds(builder, halfL, halfW){
    const spots = [];
    for (const sz of [-1, 1]) for (const k of [-3, -2, -1, 1, 2, 3]){
        spots.push({ x: k * halfL / 4, z: sz * (halfW + 0.0825), along: { x: 1, z: 0 } });
    }
    for (const sx of [-1, 1]) for (const k of [-1, 0, 1]){
        spots.push({ x: sx * (halfL + 0.0835), z: k * halfW / 2, along: { x: 0, z: 1 } });
    }
    for (const s of spots){
        const across = { x: s.along.z, z: s.along.x };
        const ring = [add(s, s.along, 0.0134), add(s, across, 0.0227), add(s, s.along, -0.0134), add(s, across, -0.0227)];
        builder.flat(ring, [], RAIL_Y + RAIL_LIFT + 0.0003);
    }
}

/** The snooker table's markings (SnookerSpec): the baulk line from cushion
    to cushion, the D (a half circle on the baulk side of it, round the
    brown spot) and the six colour spots. Flat on the cloth. */
function buildMarkings(builder, halfW){
    const y = MARK_LIFT, h = LINE_W / 2;
    // Run the line on under the cushions' undercut, to where the rubber
    // meets the cloth.
    const zEnd = halfW + PROFILE[0][0];
    builder.flat([{ x: BAULK_X - h, z: -zEnd }, { x: BAULK_X + h, z: -zEnd },
                  { x: BAULK_X + h, z: zEnd }, { x: BAULK_X - h, z: zEnd }], [], y);

    // The D, from the green spot round through the baulk side to the yellow.
    const steps = 96, inner = [], outer = [];
    for (let i = 0; i <= steps; i++){
        const a = -Math.PI / 2 + Math.PI * i / steps;
        const c = Math.cos(a), s = Math.sin(a);
        inner.push({ x: BAULK_X - (D_RADIUS - h) * c, z: (D_RADIUS - h) * s, y });
        outer.push({ x: BAULK_X - (D_RADIUS + h) * c, z: (D_RADIUS + h) * s, y });
    }
    builder.strips([inner, outer], new THREE.Vector3(0, 1, 0));

    for (const spot of Object.values(SPOTS)){
        const ring = [];
        for (let i = 0; i < 24; i++){
            const a = 2 * Math.PI * i / 24;
            ring.push({ x: spot.x + SPOT_R * Math.cos(a), z: spot.z + SPOT_R * Math.sin(a) });
        }
        builder.flat(ring, [], y);
    }
}

/** The bed, cut out at each hole, in six cells of one hole each (a single
    sheet with six holes triangulated into slivers across the side holes). */
function buildBed(layout, builder){
    const X = TABLE_X - 0.01, Z = TABLE_Z - 0.01, M = 0.7;
    // The flat cloth stops short of the fall arc; the roll-over over the
    // slate edge finishes it (fallRound tapers it out where the arc meets
    // the facings).
    const outward = (p, q, s) => add(q, unit(sub(q, p.holeCentre)), s);
    for (const [x0, x1] of [[-X, -M], [-M, M], [M, X]]){
        for (const [z0, z1] of [[-Z, 0], [0, Z]]){
            const holes = layout.pockets.filter(p => p.holeCentre.x > x0 && p.holeCentre.x < x1 &&
                                                     p.holeCentre.z > z0 && p.holeCentre.z < z1).map(p => {
                const o = holeOutline(p, 14);
                return [...o.front.map((q, i) => outward(p, q, fallRound(i, o.front.length))), ...o.back.slice(1, -1)];
            });
            const cell = [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];
            builder.flat(cell, holes, 0);
        }
    }

    for (const p of layout.pockets){
        const front = holeOutline(p, 14).front;
        const rows = [];
        for (let k = 0; k <= 6; k++){
            const t = (k / 6) * Math.PI / 2;
            rows.push(front.map((q, i) => {
                const r = fallRound(i, front.length);
                return { ...outward(p, q, r * (1 - Math.sin(t))), y: -r + r * Math.cos(t) };
            }));
        }
        builder.strips(rows, new THREE.Vector3(-p.axis.x, 1, -p.axis.z), { probe: 3 });
    }
}

/** The pocket below the bed: a cup (or a net bag) hanging from the hole's
    rim, its front starting under the roll-over at the fall. `shape` is
    its profile (see BAGS). */
function buildCup(pocket, builder, shape){
    const o = holeOutline(pocket, 14);
    const rim = [...o.back, ...o.front.slice(1)];
    const drop = new Map(o.front.map((q, i) => [q, fallRound(i, o.front.length)]));
    const centre = pocket.holeCentre;
    // Perimeter for net texture coordinates (2 cm cells).
    const along = [0];
    for (let i = 1; i < rim.length; i++) along.push(along[i - 1] + Math.hypot(rim[i].x - rim[i - 1].x, rim[i].z - rim[i - 1].z));
    const rows = shape.map(([s, y], k) => rim.map(q => ({
        ...add(centre, sub(q, centre), s),
        y: k === 0 && drop.has(q) ? -drop.get(q) : y,
    })));
    builder.strips(rows, new THREE.Vector3(0, 1, 0), {
        uv: (k, i) => [along[i] / 0.02, -shape[k][1] / 0.02],
        probe: rows.length - 2,
    });
}

function netTexture(){
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.strokeStyle = '#fff';
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(64, 64);
    g.moveTo(64, 0); g.lineTo(0, 64);
    g.stroke();
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
}

const color = c => Array.isArray(c) ? new THREE.Color().setRGB(...c) : new THREE.Color(c);

/**
 * The playing surface for a table mode as one group: `userData.edges` holds
 * the cushions and hole walls the aim lines are cast against.
 */
export function buildPlayfield(layout, mode, halfL, halfW){
    TABLE_X = halfL + BODY_OUT;
    TABLE_Z = halfW + BODY_OUT;
    const look = COLORS[mode] || COLORS.snooker;
    const cloth = new THREE.MeshStandardMaterial({ color: color(look.cloth), roughness: 1, metalness: 0 });
    const wood = new THREE.MeshStandardMaterial({ color: color(WOOD), roughness: 0.7, metalness: 0 });
    const leather = new THREE.MeshStandardMaterial({ color: color(look.leather), roughness: 0.55, metalness: 0 });
    const pearl = new THREE.MeshStandardMaterial({ color: color([0.8, 0.77, 0.68]), roughness: 0.35, metalness: 0 });
    const dark = new THREE.MeshStandardMaterial({ color: color([0.01, 0.01, 0.01]), roughness: 0.6, metalness: 0 });

    const group = new THREE.Group();
    group.name = 'Playfield';

    const pocketOf = new Map();
    layout.pockets.forEach(p => p.jaws.forEach(j => pocketOf.set(j, p)));
    const sites = layout.pockets.map(p => pocketSite(p, halfL, halfW));

    const bed = new Builder();
    buildBed(layout, bed);
    const bedMesh = bed.mesh(cloth, { cast: false });
    bedMesh.name = 'Bed';

    const cushions = new Builder();
    layout.cushions.forEach(c => buildCushion(c, pocketOf, cushions));
    const cushionMesh = cushions.mesh(cloth);
    cushionMesh.name = 'Cushions';

    const rails = new Builder();
    buildRails(sites, halfL, rails);
    const railMesh = rails.mesh(wood);

    const sights = new Builder();
    if (look.diamonds !== false) buildDiamonds(sights, halfL, halfW);

    const rims = new Builder(), liners = new Builder(), cups = new Builder();
    for (const site of sites){
        buildLeather(site, rims);
        buildLiner(site, liners);
        buildCup(site.pocket, cups, bagOf(look));
    }
    const linerMesh = liners.mesh(look.clothLiner ? cloth : leather);
    let cupMesh;
    if (look.net){
        const net = new THREE.MeshStandardMaterial({
            color: color([0.85, 0.85, 0.85]), roughness: 0.9, metalness: 0,
            map: netTexture(), alphaTest: 0.5, side: THREE.DoubleSide,
        });
        cupMesh = cups.mesh(net, { cast: false });
    } else {
        // Self-shadowing streaks the cup's floor; it is near black anyway.
        cupMesh = cups.mesh(dark, { cast: false, receive: false });
    }

    const sightMeshes = look.diamonds === false ? [] : [sights.mesh(pearl, { cast: false })];
    group.add(bedMesh, cushionMesh, railMesh, ...sightMeshes, rims.mesh(leather), linerMesh, cupMesh);

    if (look.markings){
        // A shade lighter than the cloth, drawn over it (not an aim edge).
        const c = color(look.cloth);
        const chalk = new THREE.MeshStandardMaterial({
            color: c.lerp(new THREE.Color(1, 1, 1), 0.05), roughness: 1, metalness: 0,
            polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        });
        const marks = new Builder();
        buildMarkings(marks, halfW);
        const markMesh = marks.mesh(chalk, { cast: false });
        markMesh.name = 'Markings';
        group.add(markMesh);
    }

    const edges = new THREE.Group();
    edges.add(cushionMesh.clone(), linerMesh.clone());
    edges.children.forEach(m => { m.visible = false; });
    group.add(edges);
    group.userData.edges = edges;
    return group;
}
