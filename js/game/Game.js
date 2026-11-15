import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { OrbitControls } from '../../libs/three137/OrbitControls.js';
import { LoadingBar } from '../../libs/LoadingBar.js';
import { Ball } from '../physics/Ball.js';
import { WhiteBall } from '../physics/WhiteBall.js';
import { Table } from '../physics/Table.js';
import { BallContacts } from '../physics/BallContacts.js';
import { WALL_X, WALL_Z, GRAVITY, useTable } from '../physics/tuning.js';
import { TableScene } from '../scene/TableScene.js';
import { PottedBalls } from '../scene/PottedBalls.js';
import { GameState } from './GameState.js';
import { SoundManager } from '../audio/SoundManager.js';
import { EightBallRules, looseSpots } from '../match/Rules.js';

/**
 * The app: renderer, camera and scene, the physics world with the table and
 * balls, and the frame loop that steps it. GameState runs the game on top.
 */
class Game {
    constructor() {
        this.mode = 'snooker';
        // Random rack: every rack a hair off perfect (looseSpots).
        this.randomRack = false;

        // Before the balls, which play their sounds through it.
        this.sound = new SoundManager();

        this.initThree();
        this.initWorld();
        this.initScene();

        this.gameState = new GameState(this);
    }

    /** Switch table layout: snooker (Heyball, tight pockets) or billiards
        (wide pockets, blue cloth). */
    setMode(mode) {
        if (this.mode === mode || !Table.MODES.includes(mode)) return;
        this.mode = mode;

        useTable(mode);
        this.table.setMode(mode);
        this.gameState.aimAssist.setMode(mode);
        this.pottedBalls.relayout();
        this.tableScene.showPlayfield(mode);
    }

    initThree() {
        const container = document.createElement('div');
        document.body.appendChild(container);

        this.loadingBar = new LoadingBar();

        this.clock = new THREE.Clock();

        // Orbit focus when no cue ball is on the table.
        this._tableCenter = new THREE.Vector3(0, Ball.RADIUS, 0);

        this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 20);
        this.camera.position.set(-3, 1.5, 0);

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

        this.controls.minDistance = 0.35;
        this.controls.maxDistance = 1.65;

        // Keep the camera above the table.
        this.controls.maxPolarAngle = 0.49 * Math.PI;

        window.addEventListener('resize', this.resize.bind(this));
    }

    /** Rack from a rules layout (Rules.js): `layout.ids[i]` goes on
        `layout.spots[i]`, which becomes that ball's reset position. Balls not
        in the layout come off the table; the cue ball goes to the head spot. */
    rack(layout) {
        const spots = this.randomRack ? looseSpots(layout.spots, Ball.RADIUS) : layout.spots;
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
        if (this.camera.position.x > 0) this.camera.position.set(-3, 1.5, 0);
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

    /** Aim direction as a yaw angle: the orbit camera's azimuth, or the
        stick's own angle in manual-cue mode. */
    aimAngle() {
        const cs = this.gameState && this.gameState.cueStick;
        return cs && cs.manualActive ? cs.aimAngle : this.controls.getAzimuthalAngle();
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
        // with another ball.
        const ball_wall = new CANNON.ContactMaterial(
            Ball.MATERIAL,
            Table.WALL_MATERIAL,
            { friction: 0.25, restitution: 0.85 }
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

    createBalls() {
        this.balls = [new WhiteBall(this, -Table.LENGTH / 4, 0)];
        for (let id = 1; id <= 15; id++) this.balls.push(new Ball(this, 0, 0, id));
        this.cueball = this.balls[0];

        // The AI's lag ball. Kept out of `balls` so no assist, advisor or
        // rules code sees it; render() steps it by hand.
        this.lagBall = new Ball(this, 0, 0, -1);
        this.lagBall.removeFromTable();

        this.rack(new EightBallRules().layout(Ball.RADIUS, Table.LENGTH / 4, this.mode === 'snooker'));
    }

    /** Take every ball off the table. */
    clearTable() {
        this.balls.forEach(ball => ball.removeFromTable());
        this.lagBall.removeFromTable();
        if (this.camera.position.x > 0) this.camera.position.set(-3, 1.5, 0);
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
            this.physicsAccumulator -= FIXED;
        }
        // Visual sync only.
        this.balls.forEach(ball => ball.update(dt));
        if (this.lagBall.onTable) this.lagBall.update(dt);
        this.pottedBalls.update(dt);
        this.renderer.render(this.scene, this.camera);
    }
}

export { Game };
