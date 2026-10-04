import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { RGBELoader } from '../../libs/three137/RGBELoader.js';
import { GLTFLoader } from '../../libs/three137/GLTFLoader.js';
import { OrbitControls } from '../../libs/three137/OrbitControls.js';
import { LoadingBar } from '../../libs/LoadingBar.js';
import { Ball } from '../physics/Ball.js';
import { WhiteBall } from '../physics/WhiteBall.js';
import { Table } from '../physics/Table.js';
import { GameState } from './GameState.js';
import { SoundManager } from '../audio/SoundManager.js';
import { WALL_X, WALL_Z } from '../physics/tuning.js';
import { EightBallRules } from '../match/Rules.js';

class Game {
    constructor() {
        this.mode = 'snooker';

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
        if (this.mode === mode || !Table.MODES[mode]) return;
        this.mode = mode;

        this.table.setMode(mode);
        this.gameState.aimAssist.setMode(mode);
        if (this.billiardsModel) this.swapTableModel(mode);
    }

    /** Clone the table model for billiards: blue cloth and widened pockets.
        Hidden until selected. */
    buildBilliardsModel() {
        const clone = this.tableModel.clone(true);
        const deformNames = ['Felt', 'Pockets', 'Edges', 'Bottoms'];

        clone.traverse(child => {
            if (!child.isMesh) return;
            // Own geometry for the reshaped meshes, own materials so the
            // recolour doesn't touch the original model.
            if (deformNames.includes(child.name)) child.geometry = child.geometry.clone();
            child.material = child.material.clone();
            if (child.name === 'Felt') {
                child.material.vertexColors = false;
                child.material.color.setHex(0x2166cc);
            }
            child.material.needsUpdate = true;
        });

        clone.visible = false;
        this.scene.add(clone);
        this.deformPockets(clone);

        this.snookerModel = this.tableModel;
        this.billiardsModel = clone;
    }

    /** Widen the pocket mouths by pushing nearby vertices outward from each
        pocket centre, tapering to zero at R_INF. */
    deformPockets(root) {
        const R_INF = 0.11;      // influence radius around each pocket
        const MAX_PUSH = 0.028;  // how far the rim is pushed outward (metres)
        const names = ['Felt', 'Pockets', 'Edges', 'Bottoms'];
        // Approximate pocket centres in world space.
        const approx = [
            [1.3866, 0.7008], [-1.3866, 0.7008], [1.3866, -0.7008],
            [-1.3866, -0.7008], [0, 0.7338], [0, -0.7338]
        ];

        const meshes = [];
        root.traverse(c => { if (c.isMesh && names.includes(c.name)) meshes.push(c); });
        root.updateWorldMatrix(true, true);

        const v = new THREE.Vector3();
        const felt = meshes.find(m => m.name === 'Felt');
        const fp = felt.geometry.getAttribute('position');
        const fm = felt.matrixWorld;

        // Refine each centre to the centroid of the felt's hole rim.
        const centers = approx.map(([cx, cz]) => {
            let sx = 0, sz = 0, n = 0;
            for (let i = 0; i < fp.count; i++) {
                v.set(fp.getX(i), fp.getY(i), fp.getZ(i)).applyMatrix4(fm);
                if (v.y > 0.02) continue;
                if (Math.hypot(v.x - cx, v.z - cz) < 0.06) { sx += v.x; sz += v.z; n++; }
            }
            return n ? { x: sx / n, z: sz / n } : { x: cx, z: cz };
        });

        for (const m of meshes) {
            const p = m.geometry.getAttribute('position');
            const mw = m.matrixWorld;
            const inv = mw.clone().invert();
            for (let i = 0; i < p.count; i++) {
                v.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(mw);
                let best = null, bestR = Infinity;
                for (const c of centers) {
                    const r = Math.hypot(v.x - c.x, v.z - c.z);
                    if (r < bestR) { bestR = r; best = c; }
                }
                if (bestR < R_INF && bestR > 1e-5) {
                    const f = 1 - bestR / R_INF;
                    const push = MAX_PUSH * f * f;
                    v.x += (v.x - best.x) / bestR * push;
                    v.z += (v.z - best.z) / bestR * push;
                }
                v.applyMatrix4(inv);
                p.setXYZ(i, v.x, v.y, v.z);
            }
            p.needsUpdate = true;
            m.geometry.computeVertexNormals();
        }
    }

    /** Show the table model for `mode`. A hard cut: blending two overlapping
        tables z-fights. */
    swapTableModel(mode) {
        const incoming = mode === 'billiards' ? this.billiardsModel : this.snookerModel;
        const outgoing = mode === 'billiards' ? this.snookerModel : this.billiardsModel;

        // The aim/target lines raycast against the active model's felt.
        this.edges = incoming.getObjectByName('Felt');

        incoming.visible = true;
        outgoing.visible = false;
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

        const ambient = new THREE.HemisphereLight(0x0d0d0d, 0x020202, 0.01);
        this.scene.add(ambient);

        this.createLight(Table.LENGTH / 4);
        this.createLight(-Table.LENGTH / 4);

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

    /** One of the two lamps over the table, pointing straight down at x. */
    createLight(x) {
        // color, intensity, distance, cone angle, penumbra, decay
        const spotlight = new THREE.SpotLight(0xffffe5, 2.5, 10, 0.8, 0.5, 2);

        spotlight.position.set(x, 1.5, 0);
        spotlight.target.position.set(x, 0, 0);
        spotlight.target.updateMatrixWorld();

        spotlight.castShadow = true;
        spotlight.shadow.camera.fov = 70;
        spotlight.shadow.camera.near = 1;
        spotlight.shadow.camera.far = 2.5;
        spotlight.shadow.mapSize.width = 2048;
        spotlight.shadow.mapSize.height = 2048;

        this.scene.add(spotlight);
    }

    /** Rack from a rules layout (Rules.js): `layout.ids[i]` goes on
        `layout.spots[i]`, which becomes that ball's reset position. Balls not
        in the layout come off the table; the cue ball goes to the head spot. */
    rack(layout) {
        const placed = new Set(layout.ids);
        layout.ids.forEach((id, i) => {
            const ball = this.balls.find(b => b.id === id);
            ball.startPosition.set(layout.spots[i].x, Ball.RADIUS, layout.spots[i].z);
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
        w.gravity.set(0, -9.82, 0); // m/s²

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
        // Ball-ball: restitution near the real ~0.94 (the solver bleeds a
        // little, ~0.85 effective at speed). Friction kept very low: 0.06
        // throws the object ball ~4° off the ghost-ball line.
        world.defaultContactMaterial.friction = 0.015;
        world.defaultContactMaterial.restitution = 0.94;

        // cannon's friction acts like a constraint at this step rate: a struck
        // ball settles to ~0.6 of launch speed, fully rolling, at any friction
        // value. Lower values only cut cushion retention (0.25: 74% → 54%).
        const ball_floor = new CANNON.ContactMaterial(
            Ball.MATERIAL,
            Table.FLOOR_MATERIAL,
            { friction: 0.7, restitution: 0.1 }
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
        this.setEnvironment();

        this.table = new Table(this);

        this.loadGLTF();

        this.createBalls();

        this.initPocketCapture();
    }

    /** Pocket capture on every physics substep (see Ball.pocketCapture). */
    initPocketCapture(){
        this.world.addEventListener('postStep', () => {
            const centers = this.table.pocketCenters;
            const radius = this.table.pocketRadius;
            for (const ball of this.balls) ball.pocketCapture(centers, radius);
            if (this.lagBall.onTable) this.lagBall.pocketCapture(centers, radius);
        });
    }

    setEnvironment() {
        const loader = new RGBELoader();
        const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
        pmremGenerator.compileEquirectangularShader();

        loader.load('assets/hdr/pool_table.hdr',
            texture => {
                const envMap = pmremGenerator.fromEquirectangular(texture).texture;
                pmremGenerator.dispose();
                this.scene.environment = envMap;
            },
            undefined,
            err => console.error(err)
        );
    }

    loadGLTF() {
        const loader = new GLTFLoader().setPath('assets/pool-table/');
        loader.load(
            'pool-table.glb',
            gltf => {
                this.tableModel = gltf.scene;
                this.tableModel.position.set(-Table.LENGTH / 2, 0, Table.WIDTH / 2);
                this.tableModel.traverse(child => {
                    if (child.name === 'Cue') {
                        this.cue = child;
                        child.visible = false;
                    }
                    if (child.name === 'Felt') {
                        this.edges = child;
                        child.receiveShadow = true;
                        child.castShadow = true;
                    }
                    if (child.isMesh) {
                        child.material.envMap = this.scene.environment;
                    }
                });
                this.scene.add(gltf.scene);

                this.buildBilliardsModel();

                this.loadingBar.visible = false;
                this.gameState.showMainMenu();
                this.renderer.setAnimationLoop(this.render.bind(this));
            },
            xhr => { this.loadingBar.progress = xhr.loaded / xhr.total; },
            err => console.error(err)
        );
    }

    createBalls() {
        this.balls = [new WhiteBall(this, -Table.LENGTH / 4, 0)];
        for (let id = 1; id <= 15; id++) this.balls.push(new Ball(this, 0, 0, id));
        this.cueball = this.balls[0];

        // The AI's lag ball. Kept out of `balls` so no assist, advisor or
        // rules code sees it; render() steps it by hand.
        this.lagBall = new Ball(this, 0, 0, -1);
        this.lagBall.removeFromTable();

        this.rack(new EightBallRules().layout(Ball.RADIUS, Table.LENGTH / 4));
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

    updateUI(evt) {
        if (this.simEvents) { this.simEvents.push(evt); return; } // shadow simulation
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
        this.renderer.render(this.scene, this.camera);
    }
}

export { Game };