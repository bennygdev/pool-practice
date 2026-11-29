import * as CANNON from '../../libs/cannon-es.js';
import { tableLayout, holeOutline, jawArc, noseContact, runsIntoCushion, add, sub, dot, cross } from './Pockets.js';
import { TABLE_LENGTH, TABLE_WIDTH, TABLES } from './tuning.js';

const Y_AXIS = new CANNON.Vec3(0, 1, 0);
// A planned line passing this close to a jaw counts as meeting it: a
// degree of aim error moves the cue ball under 2 mm in the few centimetres
// it takes to clear the jaws, and a player wouldn't trust a line that
// shaves one.
const JAW_GRAZE = 0.002;

const CUSHION_HEIGHT = 0.04;  // physics cushion top (the nose contact is modelled in Cushion.js)
const CUSHION_DEPTH = 0.05;   // nose to back of the straight cushion boxes
const BED_THICKNESS = 0.02;
const TUCK = 0.003;           // how far bed pieces reach under a facing

/** Convex hull of 2D points {x, z}, counter-clockwise in (x, z), with
    near-duplicate and collinear points dropped. */
function hull(points){
    const pts = points.slice().sort((p, q) => p.x - q.x || p.z - q.z);
    const half = list => {
        const out = [];
        for (const p of list){
            while (out.length >= 2 &&
                   cross(sub(out[out.length - 1], out[out.length - 2]), sub(p, out[out.length - 2])) <= 1e-9) out.pop();
            out.push(p);
        }
        out.pop();
        return out;
    };
    return [...half(pts), ...half(pts.slice().reverse())];
}

/** A vertical prism over a convex outline, from y0 to y1, as a shape and the
    offset to add it at (its own centroid, so cannon's per-shape bounding
    sphere stays tight). */
function prism(outline, y0, y1){
    const ring = hull(outline);
    const c = ring.reduce((s, p) => ({ x: s.x + p.x / ring.length, z: s.z + p.z / ring.length }), { x: 0, z: 0 });
    const cy = (y0 + y1) / 2;
    const n = ring.length;
    const vertices = [];
    for (const p of ring) vertices.push(new CANNON.Vec3(p.x - c.x, y1 - cy, p.z - c.z));
    for (const p of ring) vertices.push(new CANNON.Vec3(p.x - c.x, y0 - cy, p.z - c.z));
    // Faces wound so their normals point out: the ring runs counter-clockwise
    // in (x, z), which is clockwise seen from above.
    const top = [], bottom = [];
    for (let i = 0; i < n; i++){ top.push(n - 1 - i); bottom.push(n + i); }
    const faces = [top, bottom];
    for (let i = 0; i < n; i++){
        const j = (i + 1) % n;
        faces.push([i, j, n + j, n + i]);
    }
    const shape = new CANNON.ConvexPolyhedron({ vertices, faces });
    return { shape, offset: new CANNON.Vec3(c.x, cy, c.z) };
}

/** Keep the part of a convex polygon where dot(p, normal) <= limit. */
function clip(poly, normal, limit){
    const out = [];
    for (let i = 0; i < poly.length; i++){
        const p = poly[i], q = poly[(i + 1) % poly.length];
        const dp = dot(p, normal) - limit, dq = dot(q, normal) - limit;
        if (dp <= 0) out.push(p);
        if (dp * dq < 0) out.push(add(p, sub(q, p), dp / (dp - dq)));
    }
    return out;
}

/**
 * The physics table: bed, six pockets and six cushions as static cannon
 * bodies, built from the shared pocket layout (Pockets.js) for the table
 * mode: rounded snooker-style jaws for Heyball and the 12 ft snooker
 * table, WPA pockets for billiards.
 */
class Table {
    // The playing area of the table in play.
    static get LENGTH(){ return TABLE_LENGTH; }
    static get WIDTH(){ return TABLE_WIDTH; }
    static FLOOR_MATERIAL = new CANNON.Material('floorMaterial');
    static WALL_MATERIAL = new CANNON.Material('wallMaterial');
    // 'snooker' is the Heyball table; 'snooker12' the 12 ft snooker table.
    static MODES = ['snooker', 'billiards', 'snooker12'];

    /** Is `mode` the 12 ft snooker table? The one test for it: its own
        balls, view, lamps and markings, and which game buttons apply
        (Game.onSnooker, GameState.syncTableButtons). */
    static isSnooker(mode){
        return mode === 'snooker12';
    }

    static layouts = {};

    /** The shared pocket and cushion layout for a mode, at its own size. */
    static layout(mode){
        const { length, width } = TABLES[mode];
        if (!Table.layouts[mode]) Table.layouts[mode] = tableLayout(mode, length, width);
        return Table.layouts[mode];
    }

    /** Where the straight cushions stop, for planning: a ball centre reaching
        a long rail line at |x| under `side` or over `corner`, or a short rail
        line at |z| over `short`, is in a pocket mouth. */
    static mouths(mode){
        return Table.layout(mode).mouths;
    }

    /** For planning: does a ball sent from `from` (its centre) along the
        unit `dir` meet a pocket's jaw before it has gone `len`, or pass
        within JAW_GRAZE of one? Only from a pocket mouth, past a cushion
        line: from anywhere else on the bed every cushion lies beyond the
        lines a ball centre can roll on. A ball resting against a jaw may
        still roll away from it. */
    static jawInTheWay(mode, from, dir, len){
        const { length, width, ballRadius } = TABLES[mode];
        if (Math.abs(from.x) <= length / 2 - ballRadius && Math.abs(from.z) <= width / 2 - ballRadius) return false;
        return runsIntoCushion(Table.layout(mode), from, dir, len, ballRadius, JAW_GRAZE);
    }

    constructor(game){
        this.world = game.world;
        this.createBodies('snooker');
    }

    createBodies(mode){
        this.layout = Table.layout(mode);
        // Pocket capture zones (Ball.pocketCapture): the hole's circle
        // (centre cx/cz, radius r). x/z is the aim assist's pocket point.
        this.pocketCenters = this.layout.pockets.map(p => ({
            x: p.hole.x, z: p.hole.z,
            cx: p.holeCentre.x, cz: p.holeCentre.z, r: p.holeRadius,
        }));

        this.felt = this.createFelt();
        this.shelves = this.layout.pockets.map(p => this.createShelf(p));
        this.holes = this.layout.pockets.map(p => this.createHole(p));
        this.walls = this.createWalls();
    }

    /** Swap the pocket and cushion bodies for the given mode's layout. */
    setMode(mode){
        this.world.removeBody(this.felt);
        this.shelves.forEach(b => this.world.removeBody(b));
        this.holes.forEach(bodies => bodies.forEach(b => this.world.removeBody(b)));
        this.walls.forEach(body => this.world.removeBody(body));
        this.createBodies(mode);
    }

    /** The bed: a main slab plus convex pieces for the ends, chamfered off
        level with each corner pocket's fall. */
    createFelt(){
        const halfL = Table.LENGTH / 2, halfW = Table.WIDTH / 2;
        const t = BED_THICKNESS / 2;
        const mainX = halfL - 0.04;
        const body = new CANNON.Body({ mass: 0, material: Table.FLOOR_MATERIAL });
        body.addShape(new CANNON.Box(new CANNON.Vec3(mainX, t, halfW)), new CANNON.Vec3(0, -t, 0));

        const add2 = ({ shape, offset }) => body.addShape(shape, offset);
        const corners = this.layout.pockets.filter(p => p.kind === 'corner');
        for (const sx of [1, -1]){
            let end = [
                { x: sx * mainX, z: -halfW - 0.04 }, { x: sx * (halfL + 0.06), z: -halfW - 0.04 },
                { x: sx * (halfL + 0.06), z: halfW + 0.04 }, { x: sx * mainX, z: halfW + 0.04 },
            ];
            for (const p of corners.filter(p => p.sx === sx)) end = clip(end, p.axis, dot(p.fall, p.axis));
            add2(prism(end, -BED_THICKNESS, 0));
        }

        this.world.addBody(body);
        return body;
    }

    /** A pocket's shelf, its own small body: the bed between the jaws up to
        the fall's front point, then strips out to the fall arc, one per arc
        segment (the arc curves away from the table, so no single convex
        piece fits it). */
    createShelf(pocket){
        const body = new CANNON.Body({ mass: 0, material: Table.FLOOR_MATERIAL });
        const add2 = ({ shape, offset }) => body.addShape(shape, offset);
        const a = pocket.axis;

        const pts = [];
        for (const jw of pocket.jaws){
            const out = q => add(q, jw.p, TUCK);
            pts.push(out(add(jw.T, a, -0.005)), out(jw.E), out(jw.fall));
        }
        add2(prism(pts, -BED_THICKNESS, 0));

        // Each strip runs from just inside the piece above out to a chord of
        // the arc (16 segments: the chords sit < 0.5 mm inside the curve).
        const arc = holeOutline(pocket, 16 / Math.PI).front;
        const level = q => add(q, a, pocket.wFall - 0.001 - dot(sub(q, pocket.origin), a));
        for (let i = 0; i + 1 < arc.length; i++){
            const q0 = arc[i], q1 = arc[i + 1];
            if (Math.abs(cross(sub(q1, q0), a)) < 0.001) continue;  // a sliver along a facing
            add2(prism([level(q0), q0, q1, level(q1)], -BED_THICKNESS, 0));
        }
        this.world.addBody(body);
        return body;
    }

    /** A pocket's wall round the back of the hole, between the facings, and
        a lower ring that catches the ball. */
    createHole(pocket){
        const H = pocket.holeCentre, a = pocket.axis, p0 = pocket.jaws[0].p, r = pocket.holeRadius;
        const angle = q => { const d = sub(q, H); return Math.atan2(dot(d, p0), dot(d, a)); };
        // From where jaw 1's facing meets the hole round through ψ = 0 to
        // jaw 0's. The circle crosses the facings steeply, so this already
        // sits behind them; running on past would stand in the throat.
        const from = angle(pocket.jaws[1].fallEnd);
        const to = angle(pocket.jaws[0].fallEnd);

        const ring = ({ y, boxes, boxHeight, boxThickness, boxWidth = null }) => {
            const body = new CANNON.Body({ mass: 0, material: Table.FLOOR_MATERIAL });
            const step = (to - from) / boxes;
            const halfWidth = boxWidth ?? r * Math.tan(step / 2);
            const shape = new CANNON.Box(new CANNON.Vec3(halfWidth, boxHeight, boxThickness));
            for (let i = 0; i < boxes; i++){
                const psi = from + (i + 0.5) * step;
                const radial = add({ x: a.x * Math.cos(psi), z: a.z * Math.cos(psi) }, p0, Math.sin(psi));
                const c = add(H, radial, r + boxThickness);
                const q = new CANNON.Quaternion();
                // Box x along the tangent, z along the radius.
                q.setFromAxisAngle(Y_AXIS, Math.atan2(radial.x, radial.z));
                body.addShape(shape, new CANNON.Vec3(c.x, y, c.z), q);
            }
            this.world.addBody(body);
            return body;
        };
        const boxes = Math.max(3, Math.ceil((to - from) / (25 * Math.PI / 180)));
        return [
            ring({ y: 0, boxes, boxHeight: 0.06, boxThickness: 0.01 }),
            ring({ y: -0.01, boxes, boxHeight: 0.01, boxThickness: 0.03, boxWidth: 0.025 }),
        ];
    }

    /** One body per cushion: a box along the straight nose between the two
        jaws, and at each end a prism over the jaw (fillet, then the facing
        to where the hole takes over). */
    createWalls(){
        const walls = this.layout.cushions.map(cushion => {
            const body = new CANNON.Body({ mass: 0, material: Table.WALL_MATERIAL });
            const [ja, jb] = cushion.ends;
            const n = cushion.n;
            const len = Math.hypot(jb.T.x - ja.T.x, jb.T.z - ja.T.z);
            const mid = add({ x: (ja.T.x + jb.T.x) / 2, z: (ja.T.z + jb.T.z) / 2 }, n, CUSHION_DEPTH / 2);
            const q = new CANNON.Quaternion();
            if (n.x !== 0) q.setFromAxisAngle(Y_AXIS, Math.PI / 2);
            body.addShape(new CANNON.Box(new CANNON.Vec3(len / 2, CUSHION_HEIGHT / 2, CUSHION_DEPTH / 2)),
                          new CANNON.Vec3(mid.x, CUSHION_HEIGHT / 2, mid.z), q);

            for (const jw of cushion.ends){
                // Out from the facing's end level with it, so the hole opening
                // out behind stays clear.
                const end = jw.fallEnd;
                const depth = Math.max(CUSHION_DEPTH, dot(sub(end, jw.T), jw.n));
                const pts = [...jawArc(jw, 6), end, add(end, jw.p, 0.06), add(jw.T, jw.n, depth)];
                const { shape, offset } = prism(pts, 0, CUSHION_HEIGHT);
                body.addShape(shape, offset);
            }
            // Cushion identity for the lag rules (foot = +x, where the rack sits).
            body.rail = cushion.rail;
            // The true outline a ball bounces off (Ball.recordCushionHit).
            body.nose = p => noseContact(cushion, p);
            this.world.addBody(body);
            return body;
        });
        return walls;
    }
}

export { Table };
