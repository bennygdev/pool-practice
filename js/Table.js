import * as CANNON from '../../libs/cannon-es.js';
import { Ball } from './Ball.js';
 
function addCannonVisual(body, color=0xAAAAAA){
    if (!helper) return;
    helper.addVisual(body, color);
}

function createQuaternionFromAxisAngle(axis, angle) {
    const q = new CANNON.Quaternion();
    q.setFromAxisAngle(axis, angle);
    return q;
}

let scene, world, debug, helper;

class Arch{
    constructor(params) {
        this.body = new CANNON.Body({
            mass: 0, // mass == 0 makes the body static
            material: Table.FLOOR_MATERIAL
        });
  
        params = params || {};
        //default values
        this.position = params.position || { x: 0, y: 0, z: 0};
  
        //relative arch radius, (actual radius is of the arch is slightly larger..)
        this.radius = params.radius || Ball.RADIUS + 0.02;
  
        this.box_autowidth = params.box_autowidth || false;
        this.box_width = params.box_width || 2;
        this.box_height = params.box_height || 5;
        this.box_thickness = params.box_thickness || 2;
        this.no_of_boxes = params.no_of_boxes || 5;
  
        this.body.position.set(this.position.x, this.position.y, this.position.z);
        
        const y_axis = new CANNON.Vec3(0, 1, 0);
        
        this.body.quaternion.setFromAxisAngle(y_axis, Math.PI);
  
        const box_increment_angle = Math.PI / (2 * this.no_of_boxes); //base value for the angle of a boxes center to the center of the circle
        // Get box x-len according to radius so that there is no overlap
        let x_len = this.radius * Math.tan(box_increment_angle);
  
        if (!this.box_autowidth) x_len = this.box_width;
  
        // Use a box shape as child shape
        const shape = new CANNON.Box(new CANNON.Vec3(x_len, this.box_height, this.box_thickness));
  
        for (let i = 0; i < this.no_of_boxes; i++) {
            const angle = box_increment_angle + (i * Math.PI / this.no_of_boxes);
            let b_x = Math.cos(angle);
            let b_z = Math.sin(angle);
  
            b_x *= this.radius + this.box_thickness;
            b_z *= this.radius + this.box_thickness;
  
            this.body.addShape(shape,
                new CANNON.Vec3(b_x, 0, b_z),
                createQuaternionFromAxisAngle(y_axis, Math.PI / 2 - angle)
            );
        }
    }
}

/** This is the wall segment  that is parallel to the x-axis */
class LongWall{
    constructor(x, y, z, width) {
        const height = 0.02;
        const thickness = 0.025;
  
        this.body = new CANNON.Body({
            mass: 0, // mass == 0 makes the body static
            material: Table.WALL_MATERIAL
        });
  
        //adjust the x-coordinates to change the angle of the triangle shape
        const vertices1 = [
            0,     height, -2 * thickness, // vertex 0
            0,     height,  0,             // vertex 1
            -0.028,  height, -2 * thickness, // vertex 2
            0,    -height, -2 * thickness, // vertex 3
            0,    -height,  0,             // vertex 4
            -0.028, -height, -2 * thickness  // vertex 5
        ];
  
        //corner of table
        const vertices2 = [
            0,  height, -2 * thickness, // vertex 0
            0,  height,  0,             // vertex 1
            0.08,  height, -2 * thickness, // vertex 2
            0, -height, -2 * thickness, // vertex 3
            0, -height,  0,             // vertex 4
            0.08, -height, -2 * thickness  // vertex 5
        ];
  
        const indices = [
            0, 1, 2,
            3, 4, 5,
            5, 0, 2,
            5, 3, 0,
            3, 4, 1,
            3, 1, 0,
            4, 5, 1,
            5, 2, 1
        ];

        const trimeshShape1 = new CANNON.Trimesh(vertices1, indices);
        const trimeshShape2 = new CANNON.Trimesh(vertices2, indices);
  
        this.body.position.set(x,y,z);
        this.body.addShape(trimeshShape1, new CANNON.Vec3(-width, 0, 0));
        this.body.addShape(trimeshShape2, new CANNON.Vec3( width, 0, 0));
  
        const boxshape = new CANNON.Box(new CANNON.Vec3(width, height, thickness));
  
        this.body.addShape(boxshape, new CANNON.Vec3(0 ,0, -thickness));
    }
}

/** This is the wall segment  that is parallel to the z-axis */
class ShortWall{
    constructor(x, y, z, width) {
        const height = 0.02;
        const thickness = 0.04;

        this.body = new CANNON.Body({
            mass: 0, // mass == 0 makes the body static
            material: Table.WALL_MATERIAL
        });
  
        // How to make a mesh with a single triangle
        const vertices1 = [
            0,  height, -2 * thickness, // vertex 0
            0,  height,  0,             // vertex 1
            -0.125,  height, -2*thickness,   // vertex 2
            0, -height, -2*thickness,   // vertex 3
            0, -height,  0,             // vertex 4
            -0.125, -height, -2*thickness    // vertex 5
        ];
  
        // Corner of table
        const vertices2 = [
            0,  height, -2 * thickness,  // vertex 0
            0,  height,  0,              // vertex 1
            0.125,  height, -2 * thickness,  // vertex 2
            0, -height, -2 * thickness,  // vertex 3
            0, -height,  0,              // vertex 4
            0.125, -height, -2 * thickness   // vertex 5
        ];
  
        const indices = [
            0, 1, 2,
            3, 4, 5,
            5, 0, 2,
            5, 3, 0,
            3, 4, 1,
            3, 1, 0,
            4, 5, 1,
            5, 2, 1
        ];

        const trimeshShape1 = new CANNON.Trimesh(vertices1, indices);
        const trimeshShape2 = new CANNON.Trimesh(vertices2, indices);
  
        this.body.position.set(x,y,z);
        this.body.addShape(trimeshShape1, new CANNON.Vec3(-width, 0, 0));
        this.body.addShape(trimeshShape2, new CANNON.Vec3( width, 0, 0));
  
        const boxshape = new CANNON.Box(new CANNON.Vec3(width, height, thickness));
  
        this.body.addShape(boxshape, new CANNON.Vec3(0 ,0, -thickness));
  
        this.body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), -Math.PI / 2);
    }
}

class Hole{
    constructor(x, y, z, rotation, radius) {
       // The "wall" arch
        this.arch1 = new Arch({
            position: {x, y, z},
            radius,
            no_of_boxes: 6,
            box_height: 0.06,
            box_autowidth: true,
            box_thickness: 0.01
        });
        // the "floor" arch
        this.arch2 = new Arch({
            position: {x, y: y - 0.01, z},
            radius,
            no_of_boxes: 6,
            box_height: 0.01,
            box_width: 0.025,
            box_thickness: 0.03
        });

        this.arch1.body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), Math.PI - rotation);
        this.arch2.body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), -rotation);

        this.bodies = [this.arch1.body, this.arch2.body];

        world.addBody(this.arch1.body);
        world.addBody(this.arch2.body);

        if (debug) {
            addCannonVisual(this.arch1.body, scene);
            addCannonVisual(this.arch2.body, scene);
        }
    }
}

class Table{

    static LENGTH = 2.7432;
    static WIDTH = 1.3716;
    static HEIGHT = 0.06;
    static FLOOR_MATERIAL = new CANNON.Material('floorMaterial');
    static WALL_MATERIAL = new CANNON.Material('wallMaterial');

    // Snooker: tight pockets (as modelled). Billiards: wider, more forgiving
    // pockets, with the cushion segments shortened to match the wider mouths.
    static MODES = {
        snooker:   { pocketRadius: Ball.RADIUS + 0.02,  longWallHalf: 0.61,  shortWallHalf: 0.605 },
        billiards: { pocketRadius: Ball.RADIUS + 0.035, longWallHalf: 0.595, shortWallHalf: 0.59 },
    };

    constructor(game){
        world = game.world;
        scene = game.scene;
        debug = game.debug;
        helper = game.helper;

        this.createRigidBodies(Table.MODES.snooker);
    }

    createRigidBodies(params){
        // Shared by the hole rigid bodies and the pocket-capture test in Game.
        this.pocketRadius = params.pocketRadius;
        this.pocketCenters = this.pocketPositions();

        this.felt = this.createFelt();
        this.holes = this.createHoles(params.pocketRadius);
        this.walls = this.createWalls(params.longWallHalf, params.shortWallHalf);
    }

    /** Centres of the six pockets in the table plane (4 corners + 2 middles).
        The mouths sit just outside the playing surface, which is why the corner
        centres clear the rail corners and the middles clear the long rail. */
    pocketPositions(){
        const cx = Table.LENGTH / 2 + 0.015;
        const cz = Table.WIDTH / 2 + 0.015;
        const mz = Table.WIDTH / 2 + 0.048;
        return [
            { x:  cx, z: -cz }, { x: -cx, z: -cz },  // -z corners
            { x:   0, z: -mz }, { x:   0, z:  mz },   // middles
            { x:  cx, z:  cz }, { x: -cx, z:  cz },   // +z corners
        ];
    }

    /** Swap the pocket/cushion rigid bodies for the given mode's layout. */
    setMode(mode){
        world.removeBody(this.felt);
        this.holes.forEach(hole => hole.bodies.forEach(b => world.removeBody(b)));
        this.walls.forEach(wall => world.removeBody(wall.body));
        this.createRigidBodies(Table.MODES[mode]);
    }

    createFelt(){
        const narrowStripWidth = 0.02;
        const narrowStripLength = Table.WIDTH / 2 - 0.05;
        const floorThickness = 0.01;
        const mainAreaX = Table.LENGTH / 2 - 2 * narrowStripWidth;
      
        const floorBox = new CANNON.Box(new CANNON.Vec3(mainAreaX, floorThickness, Table.WIDTH / 2));
        const floorBoxSmall = new CANNON.Box(new CANNON.Vec3(narrowStripWidth, floorThickness, narrowStripLength));
      
        const body = new CANNON.Body({
          mass: 0, // mass == 0 makes the body static
          material: Table.FLOOR_MATERIAL
        });

        body.addShape(floorBox,      new CANNON.Vec3(0, -floorThickness, 0));
        body.addShape(floorBoxSmall, new CANNON.Vec3(-mainAreaX - narrowStripWidth, -floorThickness, 0));
        body.addShape(floorBoxSmall, new CANNON.Vec3( mainAreaX + narrowStripWidth, -floorThickness, 0));
      
        if (debug) {
          addCannonVisual(body, scene);
        }

        world.addBody(body);

        return body;
    }

    createHoles(radius){
        // One rotation per centre in pocketPositions() order: the two -z
        // corners, the two middles, then the two +z corners.
        const PIby4 = Math.PI / 4;
        const rotations = [PIby4, -PIby4, 0, Math.PI, 3 * PIby4, -3 * PIby4];

        return this.pocketCenters.map((c, i) => new Hole(c.x, 0, c.z, rotations[i], radius));
    }

    createWalls(longHalf, shortHalf){
        const pos = { x:Table.LENGTH/4 - 0.008, y:0.02, z:Table.WIDTH/2}
        //walls of -z
        const wall1 = new LongWall( pos.x, pos.y, -pos.z, longHalf);
        const wall2 = new LongWall(-pos.x, pos.y, -pos.z, longHalf);
        wall2.body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 0, 1), Math.PI);

        //walls of +z
        const wall3 = new LongWall( pos.x, pos.y, pos.z, longHalf);
        const wall4 = new LongWall(-pos.x, pos.y, pos.z, longHalf);
        wall3.body.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0),  Math.PI);
        wall4.body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), -Math.PI);

        //wall of +x
        pos.x = Table.LENGTH/2;
        const wall5 = new ShortWall(pos.x, pos.y, 0, shortHalf);

        //wall of -x
        const wall6 = new ShortWall(-pos.x, pos.y, 0, shortHalf);
        wall6.body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), -1.5 * Math.PI);

        // Which cushion is which, for the rules that care. The lag needs to
        // know: the ball must reach the foot cushion (+x, where the rack sits),
        // exactly once, and must never touch a side rail.
        [wall1, wall2, wall3, wall4].forEach(w => { w.body.rail = 'long'; });
        wall5.body.rail = 'foot';
        wall6.body.rail = 'head';

        const walls = [wall1, wall2, wall3, wall4, wall5, wall6];
        walls.forEach( wall => {
            world.addBody(wall.body);
            if (debug) {
                addCannonVisual(wall.body, scene);
            }
        });

        return walls;
    }
}

export { Table };