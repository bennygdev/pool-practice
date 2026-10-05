import * as CANNON from '../../libs/cannon-es.js';
import { Ball } from './Ball.js';

const Y_AXIS = new CANNON.Vec3(0, 1, 0);

/** A curved pocket wall: `boxes` box shapes standing on a half circle of
    `radius` round the pocket centre, all on one static body. */
function archBody({ x, y, z, radius, boxes, boxHeight, boxThickness, boxWidth = null }){
    const body = new CANNON.Body({ mass: 0, material: Table.FLOOR_MATERIAL });
    body.position.set(x, y, z);
    body.quaternion.setFromAxisAngle(Y_AXIS, Math.PI);

    // Angle from one box centre to the next; without a fixed width each box
    // is sized to its slice of the circle so neighbours don't overlap.
    const step = Math.PI / (2 * boxes);
    const halfWidth = boxWidth ?? radius * Math.tan(step);
    const shape = new CANNON.Box(new CANNON.Vec3(halfWidth, boxHeight, boxThickness));

    for (let i = 0; i < boxes; i++){
        const angle = step + i * Math.PI / boxes;
        const r = radius + boxThickness;
        const q = new CANNON.Quaternion();
        q.setFromAxisAngle(Y_AXIS, Math.PI / 2 - angle);
        body.addShape(shape, new CANNON.Vec3(Math.cos(angle) * r, 0, Math.sin(angle) * r), q);
    }
    return body;
}

/** The two arches that make a pocket: the wall the ball drops past, and a
    lower ring that catches it. Both bodies are added to `world`. */
function pocketBodies(world, x, y, z, rotation, radius){
    const wall = archBody({ x, y, z, radius, boxes: 6, boxHeight: 0.06, boxThickness: 0.01 });
    const floor = archBody({ x, y: y - 0.01, z, radius, boxes: 6, boxHeight: 0.01,
                             boxThickness: 0.03, boxWidth: 0.025 });
    wall.quaternion.setFromAxisAngle(Y_AXIS, Math.PI - rotation);
    floor.quaternion.setFromAxisAngle(Y_AXIS, -rotation);
    world.addBody(wall);
    world.addBody(floor);
    return [wall, floor];
}

// Two triangular prisms closing the ends of a cushion: the vertices of one
// wedge reaching `dx` along x from the cushion end.
const WEDGE_INDICES = [0, 1, 2, 3, 4, 5, 5, 0, 2, 5, 3, 0, 3, 4, 1, 3, 1, 0, 4, 5, 1, 5, 2, 1];
function wedge(dx, height, thickness){
    return [
        0,  height, -2 * thickness,
        0,  height,  0,
        dx, height, -2 * thickness,
        0, -height, -2 * thickness,
        0, -height,  0,
        dx, -height, -2 * thickness,
    ];
}

/** One cushion: a box `halfWidth` either side of its centre with a wedge at
    each end, built along x. The long cushions angle their ends into the
    corner pockets (`ends` = how far each wedge reaches); the short ones are
    turned to run along z. */
function cushionBody(x, y, z, halfWidth, { thickness, ends, yaw = 0 }){
    const height = 0.02;
    const body = new CANNON.Body({ mass: 0, material: Table.WALL_MATERIAL });
    body.position.set(x, y, z);
    body.addShape(new CANNON.Trimesh(wedge(ends[0], height, thickness), WEDGE_INDICES), new CANNON.Vec3(-halfWidth, 0, 0));
    body.addShape(new CANNON.Trimesh(wedge(ends[1], height, thickness), WEDGE_INDICES), new CANNON.Vec3(halfWidth, 0, 0));
    body.addShape(new CANNON.Box(new CANNON.Vec3(halfWidth, height, thickness)), new CANNON.Vec3(0, 0, -thickness));
    if (yaw) body.quaternion.setFromAxisAngle(Y_AXIS, yaw);
    return body;
}

const LONG_CUSHION = { thickness: 0.025, ends: [-0.028, 0.08] };
const SHORT_CUSHION = { thickness: 0.04, ends: [-0.125, 0.125], yaw: -Math.PI / 2 };

/**
 * The physics table: bed, six pockets and six cushions as static cannon
 * bodies, in two layouts: tight pockets (snooker/Heyball) and wider billiards
 * pockets with shorter cushions.
 */
class Table {
    static LENGTH = 2.7432;
    static WIDTH = 1.3716;
    static FLOOR_MATERIAL = new CANNON.Material('floorMaterial');
    static WALL_MATERIAL = new CANNON.Material('wallMaterial');

    static MODES = {
        snooker:   { pocketRadius: Ball.RADIUS + 0.02,  longWallHalf: 0.61,  shortWallHalf: 0.605 },
        billiards: { pocketRadius: Ball.RADIUS + 0.035, longWallHalf: 0.595, shortWallHalf: 0.59 },
    };

    // Centre of each long cushion along x.
    static LONG_CUSHION_X = Table.LENGTH / 4 - 0.008;

    /** Where the cushions stop, for planning: a ball centre reaching a long
        rail line at |x| under `side` or over `corner`, or a short rail line
        at |z| over `short`, is in a pocket mouth. */
    static mouths(mode){
        const m = Table.MODES[mode] || Table.MODES.snooker;
        const x = Table.LONG_CUSHION_X;
        return { side: x - m.longWallHalf, corner: x + m.longWallHalf, short: m.shortWallHalf };
    }

    constructor(game){
        this.world = game.world;
        this.createBodies(Table.MODES.snooker);
    }

    createBodies(params){
        // Shared by the pocket bodies and the pocket-capture test in Game.
        this.pocketRadius = params.pocketRadius;
        this.pocketCenters = Table.pocketPositions();

        this.felt = this.createFelt();
        this.holes = this.createHoles(params.pocketRadius);
        this.walls = this.createWalls(params.longWallHalf, params.shortWallHalf);
    }

    /** Centres of the six pockets in the table plane, just outside the
        playing surface. */
    static pocketPositions(){
        const cx = Table.LENGTH / 2 + 0.015;
        const cz = Table.WIDTH / 2 + 0.015;
        const mz = Table.WIDTH / 2 + 0.048;
        return [
            { x:  cx, z: -cz }, { x: -cx, z: -cz },  // -z corners
            { x:   0, z: -mz }, { x:   0, z:  mz },   // middles
            { x:  cx, z:  cz }, { x: -cx, z:  cz },   // +z corners
        ];
    }

    /** Swap the pocket and cushion bodies for the given mode's layout. */
    setMode(mode){
        this.world.removeBody(this.felt);
        this.holes.forEach(bodies => bodies.forEach(b => this.world.removeBody(b)));
        this.walls.forEach(body => this.world.removeBody(body));
        this.createBodies(Table.MODES[mode]);
    }

    /** The bed: the main slab plus a narrow strip at each end between the
        corner pockets. */
    createFelt(){
        const stripWidth = 0.02;
        const stripLength = Table.WIDTH / 2 - 0.05;
        const thickness = 0.01;
        const mainX = Table.LENGTH / 2 - 2 * stripWidth;

        const main = new CANNON.Box(new CANNON.Vec3(mainX, thickness, Table.WIDTH / 2));
        const strip = new CANNON.Box(new CANNON.Vec3(stripWidth, thickness, stripLength));

        const body = new CANNON.Body({ mass: 0, material: Table.FLOOR_MATERIAL });
        body.addShape(main,  new CANNON.Vec3(0, -thickness, 0));
        body.addShape(strip, new CANNON.Vec3(-mainX - stripWidth, -thickness, 0));
        body.addShape(strip, new CANNON.Vec3( mainX + stripWidth, -thickness, 0));
        this.world.addBody(body);
        return body;
    }

    createHoles(radius){
        // One rotation per centre in pocketPositions() order: the two -z
        // corners, the two middles, then the two +z corners.
        const q = Math.PI / 4;
        const rotations = [q, -q, 0, Math.PI, 3 * q, -3 * q];
        return this.pocketCenters.map((c, i) => pocketBodies(this.world, c.x, 0, c.z, rotations[i], radius));
    }

    createWalls(longHalf, shortHalf){
        const x = Table.LONG_CUSHION_X, y = 0.02, z = Table.WIDTH / 2;
        const walls = [
            cushionBody( x, y, -z, longHalf, LONG_CUSHION),
            cushionBody(-x, y, -z, longHalf, LONG_CUSHION),
            cushionBody( x, y,  z, longHalf, LONG_CUSHION),
            cushionBody(-x, y,  z, longHalf, LONG_CUSHION),
            cushionBody( Table.LENGTH / 2, y, 0, shortHalf, SHORT_CUSHION),
            cushionBody(-Table.LENGTH / 2, y, 0, shortHalf, SHORT_CUSHION),
        ];
        // Turn each copy to face the bed from its side.
        walls[1].quaternion.setFromAxisAngle(new CANNON.Vec3(0, 0, 1), Math.PI);
        walls[2].quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), Math.PI);
        walls[3].quaternion.setFromAxisAngle(Y_AXIS, -Math.PI);
        walls[5].quaternion.setFromAxisAngle(Y_AXIS, -1.5 * Math.PI);

        // Cushion identity for the lag rules (foot = +x, where the rack sits).
        for (const w of walls.slice(0, 4)) w.rail = 'long';
        walls[4].rail = 'foot';
        walls[5].rail = 'head';

        walls.forEach(body => this.world.addBody(body));
        return walls;
    }
}

export { Table };
