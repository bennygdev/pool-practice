import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { OrbitControls } from '../../libs/three137/OrbitControls.js';
import { LoadingBar } from '../../libs/LoadingBar.js';
import { Ball } from '../physics/Ball.js';
import { WhiteBall } from '../physics/WhiteBall.js';
import { Table } from '../physics/Table.js';
import { BallContacts } from '../physics/BallContacts.js';
import { WALL_X, WALL_Z, GRAVITY, TABLES, useTable } from '../physics/tuning.js';
import { TableScene } from '../scene/TableScene.js';
import { PottedBalls } from '../scene/PottedBalls.js';
import { GameState } from './GameState.js';
import { SoundManager } from '../audio/SoundManager.js';
import { EightBallRules, looseSpots, nearestFreeSpot } from '../match/Rules.js';
import { BAULK_X, D_RADIUS, REDS, COLOURS, ballInfo, isRed, snookerRack, inD } from '../match/SnookerSpec.js';

// The orbit camera on each table: where it starts (behind the head or baulk
// end, then pulled in to maxDistance from the cue ball) and how close and
// how far it may zoom. The snooker table's are the pool table's scaled up
// with its length; the close-up stays, the balls being nearly the same size.
const POOL_VIEW = { camera: [-3, 1.5, 0], minDistance: 0.35, maxDistance: 1.65 };
const SCALE = TABLES.snooker12.length / TABLES.snooker.length;
const SNOOKER_VIEW = {
    camera: [-3 * SCALE, 1.5 * SCALE, 0], minDistance: 0.35, maxDistance: 1.65 * SCALE,
};
const VIEWS = { snooker: POOL_VIEW, billiards: POOL_VIEW, snooker12: SNOOKER_VIEW };

// Where the cue ball starts on the snooker table: in the D, on the baulk
// line halfway between the brown and yellow spots, where most players break
// off from.
const CUE_START_IN_D = { x: BAULK_X, z: D_RADIUS / 2 };
// The orbit camera's lowest, just above the table's level.
const ORBIT_MAX_POLAR = 0.49 * Math.PI;
// When the cue stick comes up under a low camera, the camera rides up with
// it at once if it is a small step (the elevation slider moving), and over
// about LIFT_TIME rather than in one jump if it is bigger (the stick
// appearing behind the ball after a shot).
const LIFT_SNAP = 0.02; // radians, about 1°
const LIFT_TIME = 0.08;
// Spots tried, nearest that start first, when the cue ball goes in hand in
// the D and the start is taken: a grid this fine (a quarter of a snooker
// ball) across the D.
const D_GRID = 0.0066;

/**
 * The app: renderer, camera and scene, the physics world with the table and
 * balls, and the frame loop that steps it. GameState runs the game on top.
 */
class Game {
    constructor() {
        this.mode = 'snooker';
        // Random rack: every rack a hair off perfect (looseSpots).
        this.randomRack = false;
        // Called after every real physics substep while set (render).
        this.stepWatch = null;

        // Before the balls, which play their sounds through it.
        this.sound = new SoundManager();

        this.initThree();
        this.initWorld();
        this.initScene();

        this.gameState = new GameState(this);
    }

    /** On the 12 ft snooker table (Table.isSnooker): the snooker balls (the
        cue ball, 15 reds and six colours) rather than the pool set (the cue
        ball and 1-15). */
    get onSnooker() {
        return Table.isSnooker(this.mode);
    }

    /** Switch table layout: snooker (Heyball, tight pockets), billiards
        (wide pockets, blue cloth) or snooker12 (the 12 ft snooker table).
        Going to or from the snooker table also swaps the table body, the
        lamps, the camera and the balls (racked with the new view in place). */
    setMode(mode) {
        if (this.mode === mode || !Table.MODES.includes(mode)) return;
        const newSet = Table.isSnooker(mode) !== this.onSnooker;
        this.mode = mode;

        const resized = useTable(mode);
        this.table.setMode(mode);
        if (resized) {
            this.tableScene.fitTable();
            this.fitView();
        }
        if (newSet) this.replaceBalls();
        this.gameState.aimAssist.setMode(mode);
        this.pottedBalls.relayout();
        this.tableScene.showPlayfield(mode);
    }

    /** The orbit camera for the table in play (see VIEWS): its zoom range,
        the point it circles with no cue ball on the table, and where it
        stands: back where it was when that table was last in play, or at
        its start the first time. */
    fitView() {
        const view = VIEWS[this.mode];
        this.savedCameras.set(this.view, this.camera.position.clone());
        this.view = view;
        const saved = this.savedCameras.get(view);
        if (saved) this.camera.position.copy(saved);
        else this.camera.position.set(...view.camera);
        this.controls.minDistance = view.minDistance;
        this.controls.maxDistance = view.maxDistance;
        this._tableCenter.set(0, Ball.RADIUS, 0);
        // A flying camera doesn't orbit: point it at the new table.
        if (this.freeCam && this.freeCam.enabled) this.camera.lookAt(this._tableCenter);
    }

    /** Swap the balls for the table in play's set, at its ball size (a ball
        keeps the size it was made with): everything holding the old balls
        lets go, their meshes, bodies and cue-ball guides go, and the new set
        is made and racked. */
    replaceBalls() {
        const old = [...this.balls, this.lagBall];
        const { showGuideLine, showTargetLine } = this.cueball;
        this.gameState.forgetBalls();
        this.pottedBalls.clear();
        this.contacts.reset();
        old.forEach(ball => ball.dispose());
        this.createBalls();
        Object.assign(this.cueball, { showGuideLine, showTargetLine });
    }

    initThree() {
        const container = document.createElement('div');
        document.body.appendChild(container);

        this.loadingBar = new LoadingBar();

        this.clock = new THREE.Clock();

        // Orbit focus when no cue ball is on the table.
        this._tableCenter = new THREE.Vector3(0, Ball.RADIUS, 0);
        this._camOffset = new THREE.Vector3();
        this.view = VIEWS[this.mode];
        // Each table size's camera position while another is in play.
        this.savedCameras = new Map();

        // Drawn from 2 cm out, so a camera brought right down onto the cue
        // stick still shows the stick under it instead of cutting it off.
        this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.02, 20);
        this.camera.position.set(...this.view.camera);

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x000000);

        this.tableScene = new TableScene(this);

        this.renderer = new THREE.WebGLRenderer({ antialias: true });
        this.renderer.shadowMap.enabled = true;
        this.renderer.setPixelRatio(window.devicePixelRatio);
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.renderer.outputEncoding = THREE.sRGBEncoding;
        this.renderer.physicallyCorrectLights = true;
        container.appendChild(this.renderer.domElement);

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableZoom = true;
        this.controls.enablePan = true;

        this.controls.minDistance = this.view.minDistance;
        this.controls.maxDistance = this.view.maxDistance;

        // Keep the camera above the table (and above the cue stick: keepCameraOffStick).
        this.controls.maxPolarAngle = ORBIT_MAX_POLAR;

        window.addEventListener('resize', this.resize.bind(this));
    }

    /** Rack from a rules layout (Rules.js): `layout.ids[i]` goes on
        `layout.spots[i]`, which becomes that ball's reset position. Balls not
        in the layout come off the table; the cue ball goes to its start (the
        head spot, or the D on the snooker table). */
    rack(layout) {
        const spots = this.randomRack ? this.looseRack(layout) : layout.spots;
        const placed = new Set(layout.ids);
        layout.ids.forEach((id, i) => {
            const ball = this.balls.find(b => b.id === id);
            ball.startPosition.set(spots[i].x, Ball.RADIUS, spots[i].z);
            ball.reset();
        });
        for (const ball of this.balls) {
            if (ball.id > 0 && !placed.has(ball.id)) ball.removeFromTable();
        }
        this.cueball.reset();
        if (this.lagBall) this.lagBall.removeFromTable();

        // Camera at the foot end? Put it back behind the head rail.
        if (this.camera.position.x > 0) this.camera.position.set(...this.view.camera);
    }

    /** A random rack's spots (looseSpots): every ball a hair off its spot,
        except the snooker colours, which always sit exactly on their own. */
    looseRack(layout) {
        if (!this.onSnooker) return looseSpots(layout.spots, Ball.RADIUS);
        const reds = layout.ids.flatMap((id, i) => isRed(id) ? [i] : []);
        const loose = looseSpots(reds.map(i => layout.spots[i]), Ball.RADIUS);
        const spots = layout.spots.slice();
        reds.forEach((i, k) => { spots[i] = loose[k]; });
        return spots;
    }

    /** Respot a ball on the foot spot (9-ball, after a foul). If it's taken,
        the nearest free point on the long string, toward the foot rail first
        (WPA 1.5). */
    spotBall(id) {
        const ball = this.balls.find(b => b.id === id);
        const R = Ball.RADIUS;
        const footX = Table.LENGTH / 4;
        const clear = x => this.balls.every(b => b === ball || !b.onTable ||
            Math.hypot(b.mesh.position.x - x, b.mesh.position.z) >= 2 * R + 0.002);
        let x = footX;
        while (!clear(x) && x + R / 2 <= WALL_X) x += R / 2;
        if (!clear(x)) {
            x = footX;
            while (!clear(x) && x - R / 2 >= -WALL_X) x -= R / 2;
        }
        ball.placeAt(x, 0);
        return { x, z: 0 };
    }

    /** Where the cue ball goes in hand on the snooker table (placed by hand
        on or inside the D): its start spot if no ball is in the way, else
        the nearest free spot in the D. */
    dSpot() {
        const R = Ball.RADIUS;
        const clear = (x, z) => this.balls.every(b => b === this.cueball || b.fallen || !b.onTable ||
            Math.hypot(b.mesh.position.x - x, b.mesh.position.z - z) >= 2 * R + 0.002);
        if (clear(CUE_START_IN_D.x, CUE_START_IN_D.z)) return { ...CUE_START_IN_D };
        const spots = [];
        for (let x = BAULK_X; x >= BAULK_X - D_RADIUS; x -= D_GRID) {
            for (let z = -D_RADIUS; z <= D_RADIUS; z += D_GRID) {
                if (inD(x, z)) spots.push({ x, z, d: Math.hypot(x - CUE_START_IN_D.x, z - CUE_START_IN_D.z) });
            }
        }
        spots.sort((a, b) => a.d - b.d);
        const free = spots.find(p => clear(p.x, p.z));
        return free ? { x: free.x, z: free.z } : { ...CUE_START_IN_D };
    }

    /** The cue ball in hand on the snooker table: at rest on dSpot(). */
    cueInD() {
        const p = this.dSpot();
        this.cueball.placeAt(p.x, p.z);
        return p;
    }

    /** Where a scratched cue ball comes back on a pool table: its start on
        the head spot if no ball is in the way, else the nearest free spot to
        it (nearestFreeSpot). */
    headSpot() {
        const cue = this.cueball, s = cue.startPosition;
        const others = this.balls.filter(b => b !== cue && b.onTable && !b.fallen)
            .map(b => ({ x: b.mesh.position.x, z: b.mesh.position.z }));
        return nearestFreeSpot({ x: s.x, z: s.z }, others, Ball.RADIUS, WALL_X, WALL_Z) || { x: s.x, z: s.z };
    }

    /** A scratched cue ball back in play on a pool table: at rest on
        headSpot(), out of its pocket. */
    cueOnHeadSpot() {
        const p = this.headSpot();
        this.cueball.placeAt(p.x, p.z);
        return p;
    }

    /** Every ball on the table (the cue ball included) as id -> { x, z }. */
    positions() {
        const out = {};
        for (const b of this.balls) {
            if (b.onTable && !b.fallen) out[b.id] = { x: b.rigidBody.position.x, z: b.rigidBody.position.z };
        }
        return out;
    }

    /** Put the balls exactly where `positions` (id -> { x, z }) has them,
        at rest, potted ones back out of the pockets; a ball it leaves out
        comes off the table. For putting the balls back after a foul and a
        miss on the snooker table. */
    placeBalls(positions) {
        for (const b of this.balls) {
            const p = positions[b.id];
            if (p) b.placeAt(p.x, p.z);
            else b.removeFromTable();
        }
        this.contacts.clear();
    }

    /** Aim direction as a yaw angle: the orbit camera's azimuth, the
        stick's own angle in manual-cue mode, or the overhead view's own
        while that view is on. */
    aimAngle() {
        const gs = this.gameState;
        const cs = gs && gs.cueStick;
        if (cs && cs.manualActive) return cs.aimAngle;
        if (gs && gs.overhead && gs.overhead.enabled) return gs.overhead.aimAngle;
        return this.controls.getAzimuthalAngle();
    }

    /** The camera the table is drawn with: the overhead view's while it is
        on and the free camera isn't flying, else the perspective one. */
    get viewCamera() {
        const overhead = this.gameState && this.gameState.overhead;
        return overhead && overhead.viewing ? overhead.camera : this.camera;
    }

    strikeCueball(strength, elevation = 0) {
        this.cueball.hit(strength, elevation);
    }

    /** Every ball's cannon `collide` events: sounds (loudness from the impact
        speed), cushion contacts for the match rules, and event capture during
        shadow simulations. */
    onBallCollide(ball, e) {
        const other = e.body;
        // Shadow simulation: record cushion contacts for the rail rule only.
        if (this.simEvents) {
            if (other.rail) {
                this.simEvents.push({ event: 'rail', id: ball.id,
                                      after: this.cueball.firstContactId !== null });
            }
            return;
        }
        const speed = Math.abs(e.contact.getImpactVelocityAlongNormal());
        const name = other.material && other.material.name;

        if (other.rail && this.gameState && this.gameState.matchManager.active) {
            this.gameState.matchManager.onRailContact(ball, other.rail);
        }

        if (!this.sound) return;

        if (name === 'wallMaterial') {
            this.sound.collision('cushion', speed);
        } else if (name === 'ballMaterial') {
            // Fires on both balls; the id pair de-dupes it.
            const a = ball.rigidBody.id, b = other.id;
            const key = a < b ? `${a}-${b}` : `${b}-${a}`;
            this.sound.collision('ball', speed, key);
        }
    }

    initWorld() {
        const w = new CANNON.World();
        w.gravity.set(0, -GRAVITY, 0);

        w.solver.iterations = 10;
        w.solver.tolerance = 0; // always run every iteration
        w.allowSleep = true;

        // At this step even the hardest break (~8 m/s) moves ~17 mm, well
        // under a ball radius, so nothing tunnels.
        w.fixedTimeStep = 1.0 / 480.0; // seconds
        this.physicsAccumulator = 0;   // leftover real time between fixed steps

        this.setCollisionBehaviour(w);

        this.world = w;
    }

    setCollisionBehaviour(world) {
        // The cloth (Ball.stepPhysics) and ball-on-ball impacts (BallContacts)
        // are done by hand, so the engine only holds the balls on the bed and
        // solves what is left: no friction anywhere. Ball-ball restitution
        // stays near the real ~0.94 for the contacts it still solves (a ball
        // pressed between two others).
        world.defaultContactMaterial.friction = 0;
        world.defaultContactMaterial.restitution = 0.94;

        const ball_floor = new CANNON.ContactMaterial(
            Ball.MATERIAL,
            Table.FLOOR_MATERIAL,
            { friction: 0, restitution: 0.1 }
        );

        // Cushions: impacts are rebounded by Cushion.js (Ball.resolveCushion);
        // this only covers resting contact and a ball sharing the contact
        // with another ball. No friction: cannon caps its friction at
        // μ·m·g per substep as a push, not a force, about 480 times a real
        // one, so any value makes a ball brushing the cushion grip it (a
        // frozen ball struck along the rail would lose about a third of its
        // speed and take heavy side spin in one substep). The rub on the
        // rubber is Cushion.js's and Cluster.js's.
        const ball_wall = new CANNON.ContactMaterial(
            Ball.MATERIAL,
            Table.WALL_MATERIAL,
            { friction: 0, restitution: 0.85 }
        );

        world.addContactMaterial(ball_floor);
        world.addContactMaterial(ball_wall);
    }

    initScene() {
        this.tableScene.loadEnvironment();

        this.table = new Table(this);

        this.tableScene.loadModel(() => {
            this.loadingBar.visible = false;
            this.gameState.showMainMenu();
            this.renderer.setAnimationLoop(this.render.bind(this));
        });

        this.createBalls();
        this.pottedBalls = new PottedBalls(this);

        this.initStepHooks();
    }

    /** Round every physics substep: the ball-on-ball impacts, then pocket
        capture (see Ball.pocketCapture). */
    initStepHooks(){
        this.contacts = new BallContacts(this);
        this.world.addEventListener('postStep', () => {
            this.contacts.resolvePairs();
            const pockets = this.table.pocketCenters;
            for (const ball of this.balls) ball.pocketCapture(pockets);
            if (this.lagBall.onTable) this.lagBall.pocketCapture(pockets);
        });
    }

    /** The ball set for the table in play (see onSnooker), racked: pool
        balls in an 8-ball rack with the cue ball on the head spot, snooker
        balls as a frame starts with the cue ball in the D. */
    createBalls() {
        if (this.onSnooker) {
            this.balls = [new WhiteBall(this, CUE_START_IN_D.x, CUE_START_IN_D.z)];
            for (const id of [...REDS, ...COLOURS]) this.balls.push(new Ball(this, 0, 0, id, ballInfo(id).color));
        } else {
            this.balls = [new WhiteBall(this, -Table.LENGTH / 4, 0)];
            for (let id = 1; id <= 15; id++) this.balls.push(new Ball(this, 0, 0, id));
        }
        this.cueball = this.balls[0];

        // The AI's lag ball. Kept out of `balls` so no assist, advisor or
        // rules code sees it; render() steps it by hand.
        this.lagBall = new Ball(this, 0, 0, -1);
        this.lagBall.removeFromTable();

        this.rack(this.onSnooker ? snookerRack(Ball.RADIUS)
            : new EightBallRules().layout(Ball.RADIUS, Table.LENGTH / 4, this.mode === 'snooker'));
    }

    /** Take every ball off the table. */
    clearTable() {
        this.balls.forEach(ball => ball.removeFromTable());
        this.lagBall.removeFromTable();
        if (this.camera.position.x > 0) this.camera.position.set(...this.view.camera);
    }

    /** A free spot near the middle of the table, for a ball added from the
        drawer. */
    freeSpot() {
        const R = Ball.RADIUS;
        const clearance = 2.2 * R;
        const candidates = [[0, 0]];
        for (let ring = 1; ring < 10; ring++) {
            for (let a = 0; a < 8; a++) {
                const ang = (a / 8) * Math.PI * 2;
                candidates.push([Math.cos(ang) * 3 * R * ring, Math.sin(ang) * 3 * R * ring]);
            }
        }
        for (const [x, z] of candidates) {
            if (Math.abs(x) > WALL_X || Math.abs(z) > WALL_Z) continue;
            const clash = this.balls.some(b =>
                b.onTable && Math.hypot(b.mesh.position.x - x, b.mesh.position.z - z) < clearance);
            if (!clash) return { x, z };
        }
        return { x: 0, z: 0 };
    }

    /** A ball went down: 'balldrop' (with its id) or 'whitedrop'. Collected
        instead during a shadow simulation. */
    onPocketed(evt) {
        if (this.simEvents) { this.simEvents.push(evt); return; }
        switch (evt.event) {
            case 'balldrop':
                this.gameState.coloredBallEnteredHole(evt.id);
                break;
            case 'whitedrop':
                this.gameState.whiteBallEnteredHole();
                break;
        }
    }

    resize() {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        // Refitted before the next frame is drawn.
        if (this.gameState) this.gameState.overhead.needsFit = true;
    }

    /** The orbit camera stops just above the cue stick, as a player's chin
        rests on the cue, instead of going into it: the lowest it may go is
        set from where the stick is this frame. If the stick comes up under
        it, the camera is lifted clear (see LIFT_SNAP). */
    keepCameraOffStick(dt) {
        const controls = this.controls;
        const overhead = this.gameState.overhead;
        const floor = overhead && overhead.viewing ? null
            : this.gameState.cueStick.orbitFloor(this.camera, controls.target, ORBIT_MAX_POLAR);
        const want = floor === null ? ORBIT_MAX_POLAR : floor;
        const offset = this._camOffset.copy(this.camera.position).sub(controls.target);
        const r = offset.length();
        const phi = r > 1e-9 ? Math.acos(Math.max(-1, Math.min(1, offset.y / r))) : 0;
        if (phi <= want + 1e-6) {
            controls.maxPolarAngle = want;
            return;
        }
        controls.maxPolarAngle = phi - want <= LIFT_SNAP ? want
            : phi - (phi - want) * (1 - Math.exp(-dt / LIFT_TIME));
        controls.update();
    }

    render() {
        const dt = this.clock.getDelta();

        if (this.freeCam && this.freeCam.enabled) {
            this.freeCam.update(dt);
        } else {
            const focus = this.cueball.onTable ? this.cueball.mesh.position : this._tableCenter;
            this.controls.target.copy(focus);
            this.controls.update();
        }
        this.gameState.update(dt);
        if (!(this.freeCam && this.freeCam.enabled)) this.keepCameraOffStick(dt);
        // Fixed substeps from our own accumulator, so a shot plays out the
        // same at any frame rate (cannon's variable-dt stepping drops
        // un-simulated time on slow frames). dt is clamped so a long-hidden
        // tab doesn't simulate seconds in one frame.
        const FIXED = this.world.fixedTimeStep;
        this.physicsAccumulator += Math.min(dt, 0.1);
        while (this.physicsAccumulator >= FIXED) {
            this.world.step(FIXED);
            for (const ball of this.balls) ball.stepPhysics(FIXED);
            if (this.lagBall.onTable) this.lagBall.stepPhysics(FIXED);
            // Reads the balls after each real substep (the snooker referee's
            // watch on a stroke); never a shadow simulation's.
            if (this.stepWatch) this.stepWatch();
            this.physicsAccumulator -= FIXED;
        }
        // Visual sync only.
        this.balls.forEach(ball => ball.update(dt));
        if (this.lagBall.onTable) this.lagBall.update(dt);
        this.pottedBalls.update(dt);
        this.renderer.render(this.scene, this.viewCamera);
    }
}

export { Game };
