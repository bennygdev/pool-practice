import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { RGBELoader } from '../../libs/three137/RGBELoader.js';
import { GLTFLoader } from '../../libs/three137/GLTFLoader.js';
import { OrbitControls } from '../../libs/three137/OrbitControls.js';
import { CannonHelper } from '../../libs/CannonHelper.js';
import { LoadingBar } from '../../libs/LoadingBar.js';
import { Ball } from './Ball.js';
import { WhiteBall } from './WhiteBall.js';
import { Table } from './Table.js';
import { GameState } from './GameState.js';
import { SoundManager } from './SoundManager.js';
import { WALL_X, WALL_Z } from './AimAssist.js';

class Game {
    constructor() {
        this.mode = 'snooker';

        // Created before the balls so each ball can register its collision
        // sounds against it.
        this.sound = new SoundManager();

        this.initThree();
        this.initWorld();
        this.initScene();

        this.gameState = new GameState(this);

        if (this.helper) this.helper.wireframe = true;
    }

    /** Switch between snooker (tight pockets) and billiards (wide, rounded
        pockets + blue cloth). Each mode has its own table model; the physics
        cushions/pockets are swapped separately by Table.setMode. */
    setMode(mode) {
        if (this.mode === mode || !Table.MODES[mode]) return;
        this.mode = mode;

        this.table.setMode(mode);
        this.gameState.aimAssist.setMode(mode);
        if (this.billiardsModel) this.swapTableModel(mode);
    }

    /** Build the billiards table as a clone of the loaded model: same wood, blue
        cloth, and pocket openings widened/rounded by pushing the rim vertices
        outward. Kept hidden until billiards is selected. */
    buildBilliardsModel() {
        const clone = this.tableModel.clone(true);
        const deformNames = ['Felt', 'Pockets', 'Edges', 'Bottoms'];

        clone.traverse(child => {
            if (!child.isMesh) return;
            // Independent geometry for the meshes we reshape, and independent
            // materials so the two models can cross-fade without affecting each
            // other.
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

    /** Widen and round the six pocket mouths by displacing nearby cloth/rail
        vertices radially outward from each pocket centre, tapering to zero at
        the influence radius so the rest of the bed stays flat. */
    deformPockets(root) {
        const R_INF = 0.11;      // influence radius around each pocket
        const MAX_PUSH = 0.028;  // how far the rim is pushed outward (metres)
        const names = ['Felt', 'Pockets', 'Edges', 'Bottoms'];
        // Approximate pocket centres in world space (4 corners + 2 middles).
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

    /** Instantly swap to the table model for `mode`. A hard cut avoids the
        z-fighting you get from two overlapping tables blended together. */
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

        this.debug = false;

        this.loadingBar = new LoadingBar();

        this.clock = new THREE.Clock();

        // Fallback orbit focus when no cue ball is on the table (empty-table
        // and ball-setup practice) — frames the middle of the bed.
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

        // Don't let the camera go below the ground
        this.controls.maxPolarAngle = 0.49 * Math.PI;

        window.addEventListener('resize', this.resize.bind(this));
    }

    createLight(x, debug = false) {
        //SpotLight( color : Integer, intensity : Float, distance : Float, angle : Radians, penumbra : Float, decay : Float )
        const spotlight = new THREE.SpotLight(0xffffe5, 2.5, 10, 0.8, 0.5, 2);

        spotlight.position.set(x, 1.5, 0);
        spotlight.target.position.set(x, 0, 0); //the light points directly towards the xz plane
        spotlight.target.updateMatrixWorld();

        spotlight.castShadow = true;
        spotlight.shadow.camera.fov = 70;
        spotlight.shadow.camera.near = 1;
        spotlight.shadow.camera.far = 2.5;
        spotlight.shadow.mapSize.width = 2048;
        spotlight.shadow.mapSize.height = 2048;

        this.scene.add(spotlight);

        if (debug) {
            const spotLightHelper = new THREE.SpotLightHelper(spotlight);
            this.scene.add(spotLightHelper);
        }
    }

    reset() {
        this.balls.forEach(ball => ball.reset());
        //if camera is looking away from the table, reset the camera
        if (this.camera.position.x > 0) this.camera.position.set(-3, 1.5, 0);
    }

    /** The current aim direction as a yaw angle. Normally the orbit camera IS
        the aim; in manual-cue mode the stick is aimed by hand and the camera
        flies free, so the stick's own angle is the authority. */
    aimAngle() {
        const cs = this.gameState && this.gameState.cueStick;
        return cs && cs.manualActive ? cs.aimAngle : this.controls.getAzimuthalAngle();
    }

    strikeCueball(strength, elevation = 0) {
        this.cueball.hit(strength, elevation);
    }

    /** Every ball routes its cannon `collide` events here. The impact velocity
        along the contact normal is exactly how hard the two surfaces met, so it
        drives both which voice plays and how loud. The other body's material
        name tells cushions and the bed apart from ball-on-ball. */
    onBallCollide(ball, e) {
        if (!this.sound) return;

        const speed = Math.abs(e.contact.getImpactVelocityAlongNormal());
        const other = e.body;
        const name = other.material && other.material.name;

        if (name === 'wallMaterial') {
            this.sound.collision('cushion', speed);
        } else if (name === 'ballMaterial') {
            // Fires on both balls in the same step; the id pair de-dupes it.
            const a = ball.rigidBody.id, b = other.id;
            const key = a < b ? `${a}-${b}` : `${b}-${a}`;
            this.sound.collision('ball', speed, key);
        }
        // The pocket sound is played from Ball.onEnterHole, not off floor
        // contacts — every resting ball touches the bed, and the real "in the
        // hole" moment is a cleaner trigger than a hard bed landing.
    }

    initWorld() {
        const w = new CANNON.World();
        w.gravity.set(0, -9.82, 0); // m/s²

        w.solver.iterations = 10;
        w.solver.tolerance = 0; // Force solver to use all iterations

        // Allow sleeping
        w.allowSleep = true;

        // Small fixed step so a full-power cue ball (~11 m/s) moves less than one
        // ball radius per step — prevents tunnelling through balls and cushions.
        w.fixedTimeStep = 1.0 / 480.0; // seconds

        this.setCollisionBehaviour(w);

        if (this.debug) this.helper = new CannonHelper(this.scene, w);

        this.world = w;
    }

    setCollisionBehaviour(world) {
        // Ball-ball contact: phenolic balls are slick and very elastic.
        // Restitution set near the real ~0.94 COR; the solver bleeds a little,
        // so effective transfer lands around 0.85 at speed. Friction kept very
        // low: at 0.06 it threw the object ball ~4° off the ghost-ball line the
        // aiming guides promise, which rattled true-aimed pots out of tight
        // pockets.
        world.defaultContactMaterial.friction = 0.015;
        world.defaultContactMaterial.restitution = 0.94;

        // Note: cannon's friction solve acts like a constraint at this step
        // rate — a struck ball settles to ~0.6 of launch speed and full roll
        // within a frame or two, at ANY friction value. Lowering this to 0.25
        // was tried and only worsened cushion retention (74% → 54%); keep 0.7.
        const ball_floor = new CANNON.ContactMaterial(
            Ball.MATERIAL,
            Table.FLOOR_MATERIAL,
            { friction: 0.7, restitution: 0.1 }
        );

        // Cushion rebound. With the solver's own losses on top, these values
        // land at ~65% speed retained on a straight-in bounce, matching real
        // rail efficiency; the old 0.4/0.8 pairing measured only ~50%.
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
    }

    setEnvironment() {
        const loader = new RGBELoader();
        const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
        pmremGenerator.compileEquirectangularShader();

        loader.load('../../assets/hdr/pool_table.hdr',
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
        const loader = new GLTFLoader().setPath('../../assets/pool-table/');

        // Load a glTF resource
        loader.load(
            // resource URL
            'pool-table.glb',
            // called when the resource is loaded
            gltf => {

                this.tableModel = gltf.scene;
                this.tableModel.position.set(-Table.LENGTH / 2, 0, Table.WIDTH / 2)
                this.tableModel.traverse(child => {

                    if (child.name == 'Cue') {
                        this.cue = child;
                        child.visible = false;
                    }

                    if (child.name == 'Felt') {
                        this.edges = child;
                        child.receiveShadow = true;
                        child.castShadow = true;
                    }
                    if (child.isMesh) {
                        child.material.envMap = this.scene.environment;
                    }
                })
                this.scene.add(gltf.scene);

                // Build the billiards variant (blue cloth, wider/rounder pockets).
                this.buildBilliardsModel();

                this.loadingBar.visible = false;

                this.gameState.showPlayBtn();

                this.renderer.setAnimationLoop(this.render.bind(this));
            },
            // called while loading is progressing
            xhr => {

                this.loadingBar.progress = (xhr.loaded / xhr.total);

            },
            // called when loading has errors
            err => {

                console.error(err);

            }
        );
    }

    createBalls() {
        this.balls = [new WhiteBall(this, -Table.LENGTH / 4, 0)];

        const rowInc = 1.74 * Ball.RADIUS;
        let row = { x: Table.LENGTH / 4 + rowInc, count: 6, total: 6 };
        const ids = [4, 3, 14, 2, 15, 13, 7, 12, 5, 6, 8, 9, 10, 11, 1];

        for (let i = 0; i < 15; i++) {
            if (row.total == row.count) {
                //Initialize a new row
                row.total = 0;
                row.count--;
                row.x -= rowInc;
                row.z = (row.count - 1) * (Ball.RADIUS + 0.002);
            }
            this.balls.push(new Ball(this, row.x, row.z, ids[i]));
            row.z -= 2 * (Ball.RADIUS + 0.002);
            row.total++;
        }

        this.cueball = this.balls[0];
    }

    /** Empty the table — every ball off the bed (ball-setup / empty practice). */
    clearTable() {
        this.balls.forEach(ball => ball.removeFromTable());
        if (this.camera.position.x > 0) this.camera.position.set(-3, 1.5, 0);
    }

    /** A resting spot near the middle of the table that doesn't overlap any
        ball already in play — where a ball summoned from the catalogue lands
        before you drag it where you want it. */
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
        if (this.helper) this.helper.update();
        this.gameState.update(dt);
        // Advance the simulation by real elapsed time using fixed substeps,
        // so physics speed is independent of the display refresh rate. At the
        // 1/480 step, 30 substeps keeps up with real time down to ~16fps.
        this.world.step(this.world.fixedTimeStep, dt, 30);
        this.balls.forEach(ball => ball.update(dt));
        this.renderer.render(this.scene, this.camera);
    }
}

export { Game };