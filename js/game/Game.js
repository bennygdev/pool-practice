import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { RGBELoader } from '../../libs/three137/RGBELoader.js';
import { GLTFLoader } from '../../libs/three137/GLTFLoader.js';
import { OrbitControls } from '../../libs/three137/OrbitControls.js';
import { LoadingBar } from '../../libs/LoadingBar.js';
import { Ball } from '../physics/Ball.js';
import { WhiteBall } from '../physics/WhiteBall.js';
import { Table } from '../physics/Table.js';
import { buildPlayfield } from './TableModel.js';
import { PottedBalls } from './PottedBalls.js';
import { GameState } from './GameState.js';
import { SoundManager } from '../audio/SoundManager.js';
import { WALL_X, WALL_Z, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { ballCollision } from '../physics/Cloth.js';
import { burst } from '../physics/Cluster.js';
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
        if (this.mode === mode || !Table.MODES.includes(mode)) return;
        this.mode = mode;

        this.table.setMode(mode);
        this.gameState.aimAssist.setMode(mode);
        this.pottedBalls.relayout();
        if (this.playfields) this.showPlayfield(mode);
    }

    /** A first contact between two balls, seen before the
        solve. Kept once per pair with both balls' incoming state, for
        resolveBallHits to replace the engine's answer. */
    recordBallHit(ball, e) {
        const other = this.balls.find(b => b.rigidBody === e.body) ||
                      (this.lagBall.rigidBody === e.body ? this.lagBall : null);
        if (!other || ball.rigidBody.id > other.rigidBody.id) return;
        const state = (b) => {
            const p = b.rigidBody.position, v = b.rigidBody.velocity, w = b.rigidBody.angularVelocity;
            return { p: { x: p.x, y: p.y, z: p.z }, v: { x: v.x, y: v.y, z: v.z }, w: { x: w.x, y: w.y, z: w.z } };
        };
        this.ballHits.push({ a: ball, b: other, sa: state(ball), sb: state(other) });
    }

    /** After each substep: two balls that met this step get
        the measured impact (Cloth.ballCollision) instead of the engine's,
        and are placed continuously in time like a cushion bounce. A ball
        touching two others at once (a rack, a frozen pair) keeps the
        engine's answer. */
    resolveBallHits() {
        const hits = this.ballHits;
        if (!hits.length) return;
        this.ballHits = [];
        const touches = new Map();
        for (const c of this.world.contacts) {
            if (c.bi.material !== Ball.MATERIAL || c.bj.material !== Ball.MATERIAL) continue;
            touches.set(c.bi, (touches.get(c.bi) || 0) + 1);
            touches.set(c.bj, (touches.get(c.bj) || 0) + 1);
        }
        const dt = this.world.dt;
        const R = Ball.RADIUS;
        for (const { a, b, sa, sb } of hits) {
            if (a.fallen || b.fallen) continue;
            if (touches.get(a.rigidBody) > 1 || touches.get(b.rigidBody) > 1) continue;
            const burst = this.burstBodies;
            if (burst && (burst.has(a.rigidBody) || burst.has(b.rigidBody))) continue; // a cluster
            if (Math.abs(sa.p.y - R) > 0.002 || Math.abs(sb.p.y - R) > 0.002) continue;
            // Back to the instant they touched: the line of centres there
            // sets the cut, not the overlapped one seen a fraction later.
            const dx = sb.p.x - sa.p.x, dz = sb.p.z - sa.p.z;
            const wx = sb.v.x - sa.v.x, wz = sb.v.z - sa.v.z;
            const ww = wx * wx + wz * wz, dw = dx * wx + dz * wz;
            const disc = dw * dw - ww * (dx * dx + dz * dz - 4 * R * R);
            if (ww < 1e-12 || disc < 0) continue;
            const tau = Math.min(dt, Math.max(0, (dw + Math.sqrt(disc)) / ww));
            const touch = (s) => ({ x: s.p.x - s.v.x * tau, y: s.p.y, z: s.p.z - s.v.z * tau });
            const pa = touch(sa), pb = touch(sb);
            const out = ballCollision(pa, sa.v, sa.w, pb, sb.v, sb.w);
            if (!out) continue;
            // Then on at the new velocities for the rest of the step.
            for (const [ball, p, v, w] of [[a, pa, out.v1, out.w1], [b, pb, out.v2, out.w2]]) {
                const body = ball.rigidBody;
                body.position.set(p.x + v.x * (tau + dt), p.y, p.z + v.z * (tau + dt));
                body.velocity.set(v.x, 0, v.z);
                body.angularVelocity.set(w.x, w.y, w.z);
                body.wakeUp();
            }
        }
    }

    /** Build both playing surfaces (bed, cushions, rails, pockets) from the
        physics pocket layouts. The GLB keeps only the table body. */
    buildPlayfields() {
        for (const name of ['Felt', 'Edges', 'Pockets', 'Bottoms']) {
            const mesh = this.tableModel.getObjectByName(name);
            if (mesh) mesh.visible = false;
        }
        this.playfields = {};
        for (const mode of Table.MODES) {
            const field = buildPlayfield(Table.layout(mode), mode, Table.LENGTH / 2, Table.WIDTH / 2);
            field.visible = false;
            this.scene.add(field);
            this.playfields[mode] = field;
        }
        this.showPlayfield(this.mode);
    }

    /** Show the playing surface for `mode`; the aim and target lines
        raycast against its cushions. */
    showPlayfield(mode) {
        for (const [name, field] of Object.entries(this.playfields)) field.visible = name === mode;
        this.edges = this.playfields[mode].userData.edges;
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
        // The cloth (Ball.stepPhysics) and two-ball impacts (resolveBallHits,
        // resolveClusters) are done by hand, so the engine only holds the
        // balls on the bed and solves what is left: no friction anywhere.
        // Ball-ball restitution stays near the real ~0.94 for the contacts it
        // still solves (a ball pressed between two others).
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
        this.setEnvironment();

        this.table = new Table(this);

        this.loadGLTF();

        this.createBalls();
        this.pottedBalls = new PottedBalls(this);

        this.initPocketCapture();
    }

    /** Every ball's state as the engine starts its solve
        (contacts found, nothing applied yet), and once it has solved but
        before it moves anything, packed groups are replayed by Cluster.js. */
    initClusterHooks(){
        this.preSolve = null;
        this.burstBodies = null;
        const solver = this.world.solver;
        const solve = solver.solve.bind(solver);
        solver.solve = (dt, world) => {
            this.preSolve = this.ballStates();
            return solve(dt, world);
        };
        this.world.addEventListener('preStep', () => this.resolveClusters());
    }

    /** Position, velocity and spin of each ball on the bed, by body. */
    ballStates() {
        const states = new Map();
        for (const ball of [...this.balls, this.lagBall]) {
            if (ball.fallen || !ball.onTable) continue;
            const b = ball.rigidBody, p = b.position, v = b.velocity, w = b.angularVelocity;
            states.set(b, { p: { x: p.x, y: p.y, z: p.z }, v: { x: v.x, z: v.z }, w: { x: w.x, y: w.y, z: w.z } });
        }
        return states;
    }

    /** Three or more balls that can meet within this step (a
        moving ball reaching a rack or a frozen cluster, or the pack still
        pressed together) play the whole step out through Cluster.burst from
        their state before the solve, in place of the engine's single rigid
        solve. Caught a step ahead, so the contacts start inside the
        microsteps rather than from an overlap the engine already let happen.
        A group touching a cushion or off the bed keeps the engine's answer;
        two balls on their own are resolveBallHits'. */
    resolveClusters() {
        this.burstBodies = null;
        const pre = this.preSolve;
        this.preSolve = null;
        if (!pre) return;

        const dt = this.world.dt;
        const R = Ball.RADIUS;
        const bodies = [...pre.keys()];
        const speed = b => Math.hypot(pre.get(b).v.x, pre.get(b).v.z);
        const moving = bodies.filter(b => speed(b) > 0.01);
        if (!moving.length) return;
        const gap = (a, b) => {
            const A = pre.get(a).p, B = pre.get(b).p;
            return Math.hypot(A.x - B.x, A.z - B.z) - 2 * R;
        };
        const seen = new Set();
        for (const start of moving) {
            if (seen.has(start)) continue;
            // Any ball the group's fastest pace could reach within the step
            // belongs to it: a struck ball passes that pace on to the next.
            const group = [start];
            seen.add(start);
            let vmax = speed(start);
            for (let grew = true; grew;) {
                grew = false;
                const reach = 2 * vmax * dt + 0.0005;
                for (const m of group) {
                    for (const b of bodies) {
                        if (seen.has(b) || gap(m, b) >= reach) continue;
                        seen.add(b);
                        group.push(b);
                        vmax = Math.max(vmax, speed(b));
                        grew = true;
                    }
                }
            }
            if (group.length < 3) continue;
            const off = group.some(b => {
                const s = pre.get(b);
                return Math.abs(s.p.y - R) > 0.002 ||
                       Math.abs(s.p.x) > RAIL_X - 0.002 || Math.abs(s.p.z) > RAIL_Z - 0.002;
            });
            if (off) continue;

            const states = group.map(b => {
                const s = pre.get(b);
                return { p: { x: s.p.x, z: s.p.z }, v: { ...s.v }, w: { ...s.w } };
            });
            const began = burst(states, dt);
            this.reportContacts(group, began);
            this.burstBodies = this.burstBodies || new Set();
            group.forEach((body, i) => {
                const s = states[i];
                // The integrator adds v·dt next, so start it that far back.
                body.position.x = s.p.x - s.v.x * dt;
                body.position.z = s.p.z - s.v.z * dt;
                body.velocity.x = s.v.x;
                body.velocity.z = s.v.z;
                body.angularVelocity.set(s.w.x, s.w.y, s.w.z);
                body.wakeUp();
                this.burstBodies.add(body);
            });
        }
    }

    /** Ball contacts that began inside a cluster burst never reach the
        engine's collide events, so pass them on here: the cue ball's first
        contact for the referee, and the click of each impact. */
    reportContacts(group, began) {
        if (!began.length) return;
        const ballOf = body => this.balls.find(b => b.rigidBody === body) ||
                               (this.lagBall.rigidBody === body ? this.lagBall : null);
        const cue = this.cueball;
        for (const { i, j, speed } of began) {
            const a = ballOf(group[i]), b = ballOf(group[j]);
            if (!a || !b) continue;
            if (cue.firstContactId === null && (a === cue || b === cue)) {
                cue.firstContactId = (a === cue ? b : a).id;
            }
            if (this.simEvents || !this.sound) continue;
            const ka = group[i].id, kb = group[j].id;
            this.sound.collision('ball', speed, ka < kb ? `${ka}-${kb}` : `${kb}-${ka}`);
        }
    }

    /** After every physics substep: the two-ball impacts, then
        pocket capture (see Ball.pocketCapture). */
    initPocketCapture(){
        this.ballHits = [];
        this.initClusterHooks();
        this.world.addEventListener('postStep', () => {
            this.resolveBallHits();
            const pockets = this.table.pocketCenters;
            for (const ball of this.balls) ball.pocketCapture(pockets);
            if (this.lagBall.onTable) this.lagBall.pocketCapture(pockets);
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

    /** The GLB's body was modelled round a 2.7432 x 1.3716 m bed. Close it
        up to the table's size by moving each end, and each side, in by the
        difference: its long sides are single panels with no vertex within
        1.05 m of the middle (0.6 m across), so they just get shorter, the
        way a shorter table has less rail between its diamonds. The GLB's
        frame has its origin at the head-left corner of the bed, x along the
        table and y across it (into -z once placed). */
    fitBody(base) {
        const L0 = 2.7432, W0 = 1.3716;
        const dx = (L0 - Table.LENGTH) / 2, dy = (W0 - Table.WIDTH) / 2;
        if (!base || (dx === 0 && dy === 0)) return;
        const pos = base.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
            const cx = pos.getX(i) - L0 / 2, cy = pos.getY(i) + W0 / 2;
            pos.setXY(i, Table.LENGTH / 2 + cx - Math.sign(cx) * dx,
                         -Table.WIDTH / 2 + cy - Math.sign(cy) * dy);
        }
        pos.needsUpdate = true;
        base.geometry.computeBoundingBox();
        base.geometry.computeBoundingSphere();
    }

    loadGLTF() {
        const loader = new GLTFLoader().setPath('assets/pool-table/');
        loader.load(
            'pool-table.glb',
            gltf => {
                this.tableModel = gltf.scene;
                this.fitBody(this.tableModel.getObjectByName('Base'));
                this.tableModel.position.set(-Table.LENGTH / 2, 0, Table.WIDTH / 2);
                this.tableModel.traverse(child => {
                    if (child.name === 'Cue') {
                        this.cue = child;
                        child.visible = false;
                    }
                    if (child.isMesh) {
                        child.material.envMap = this.scene.environment;
                    }
                });
                this.scene.add(gltf.scene);

                this.buildPlayfields();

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
        this.pottedBalls.update(dt);
        this.renderer.render(this.scene, this.camera);
    }
}

export { Game };