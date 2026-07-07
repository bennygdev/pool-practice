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

class Game {
    constructor() {
        this.mode = 'snooker';

        this.initThree();
        this.initWorld();
        this.initScene();

        this.gameState = new GameState(this);

        if (this.helper) this.helper.wireframe = true;
    }

    /** Switch between snooker (tight pockets) and billiards (wide pockets, blue cloth). */
    setMode(mode) {
        if (this.mode === mode || !Table.MODES[mode]) return;
        this.mode = mode;

        this.table.setMode(mode);
        this.setClothColor(mode === 'billiards' ? 0x2166cc : null);
        this.gameState.aimAssist.setMode(mode);
    }

    /** Tint the cloth and cushions, or restore the original look (hex = null).
        The GLB uses vertex colors on a shared white material, so tinting means
        swapping in a dedicated flat-colored material for the cloth meshes. */
    setClothColor(hex) {
        if (!this.clothMeshes) return;
        for (const mesh of this.clothMeshes) {
            if (hex === null) {
                if (mesh.userData.originalMaterial) mesh.material = mesh.userData.originalMaterial;
            } else {
                if (!mesh.userData.originalMaterial) mesh.userData.originalMaterial = mesh.material;
                const material = mesh.userData.originalMaterial.clone();
                material.vertexColors = false;
                material.color.setHex(hex);
                material.needsUpdate = true;
                mesh.material = material;
            }
        }
    }

    initThree() {
        const container = document.createElement('div');
        document.body.appendChild(container);

        this.debug = false;

        this.loadingBar = new LoadingBar();

        this.clock = new THREE.Clock();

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

    strikeCueball(strength) {
        this.cueball.hit(strength);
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
        // so effective transfer lands around 0.85 at speed.
        world.defaultContactMaterial.friction = 0.06;
        world.defaultContactMaterial.restitution = 0.94;

        const ball_floor = new CANNON.ContactMaterial(
            Ball.MATERIAL,
            Table.FLOOR_MATERIAL,
            { friction: 0.7, restitution: 0.1 }
        );

        const ball_wall = new CANNON.ContactMaterial(
            Ball.MATERIAL,
            Table.WALL_MATERIAL,
            { friction: 0.4, restitution: 0.8 }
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
                this.clothMeshes = [];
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
                    // Only the green cloth (Felt node = playing bed + cushions)
                    // gets recoloured for billiards. The 'Edges' node is the
                    // brown wooden rail, which must stay natural.
                    if (child.name == 'Felt') {
                        this.clothMeshes.push(child);
                    }
                    if (child.isMesh) {
                        child.material.envMap = this.scene.environment;
                    }
                })
                this.scene.add(gltf.scene);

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
            this.controls.target.copy(this.cueball.mesh.position);
            this.controls.update();
        }
        if (this.helper) this.helper.update();
        this.gameState.update(dt);
        // Advance the simulation by real elapsed time using fixed substeps,
        // so physics speed is independent of the display refresh rate. At the
        // 1/480 step, 30 substeps keeps up with real time down to ~16fps.
        this.world.step(this.world.fixedTimeStep, dt, 30);
        this.balls.forEach(ball => ball.update());
        this.renderer.render(this.scene, this.camera);
    }
}

export { Game };