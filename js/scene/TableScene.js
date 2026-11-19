import * as THREE from '../../libs/three137/three.module.js';
import { RGBELoader } from '../../libs/three137/RGBELoader.js';
import { GLTFLoader } from '../../libs/three137/GLTFLoader.js';
import { Table } from '../physics/Table.js';
import { buildPlayfield } from './TableModel.js';
import { TABLES } from '../physics/tuning.js';

// The GLB's body was modelled round a bed this size.
const MODEL_LENGTH = 2.7432, MODEL_WIDTH = 1.3716;

/**
 * The table as it is seen: the lamps over it, the room's reflections, the
 * table body from the GLB (closed up to the playing area) and the playing
 * surface for each table mode, built from the physics pocket layout.
 */
class TableScene {
    constructor(game){
        this.game = game;
        this.model = null;       // the GLB, once loaded
        this.playfields = null;  // mode → playing surface
        // Cushions and hole walls the aim and target lines are cast against.
        this.edges = null;
        this.keep = null;        // keeps the ball sets' shaders (warmUp)

        const scene = game.scene;
        scene.add(new THREE.HemisphereLight(0x0d0d0d, 0x020202, 0.01));
        // The lamps over the table in play (see placeLamps).
        this.lamps = [];
        this.placeLamps();
    }

    /** Hang the lamps for the table in play (or `mode`'s), about 1.2-1.3 m
        apart so every table gets the same light per metre of cloth: two over
        the pool tables, a quarter of the length either side of the middle,
        and three over the snooker table, in the middle and a third of the
        length either side (measured: as bright and as even as Heyball's
        cloth). */
    placeLamps(mode = this.game.mode){
        const L = TABLES[mode].length;
        const xs = Table.isSnooker(mode) ? [-L / 3, 0, L / 3] : [L / 4, -L / 4];
        while (this.lamps.length < xs.length) this.lamps.push(this.addLamp());
        this.lamps.forEach((lamp, i) => {
            lamp.visible = i < xs.length;
            if (lamp.visible) this.aimLamp(lamp, xs[i]);
        });
    }

    /** Hang a lamp over x, pointing straight down. */
    aimLamp(spotlight, x){
        spotlight.position.set(x, 1.5, 0);
        spotlight.target.position.set(x, 0, 0);
        spotlight.target.updateMatrixWorld();
    }

    /** One lamp over the table (placed by placeLamps). */
    addLamp(){
        // color, intensity, distance, cone angle, penumbra, decay
        const spotlight = new THREE.SpotLight(0xffffe5, 2.5, 10, 0.8, 0.5, 2);

        spotlight.castShadow = true;
        spotlight.shadow.camera.fov = 70;
        spotlight.shadow.camera.near = 1;
        spotlight.shadow.camera.far = 2.5;
        spotlight.shadow.mapSize.width = 2048;
        spotlight.shadow.mapSize.height = 2048;

        this.game.scene.add(spotlight);
        return spotlight;
    }

    /** The table in play changed size: refit the body round it and move the
        model and the lamps. */
    fitTable(){
        this.placeLamps();
        if (!this.model) return;
        this.fitBody(this.model.getObjectByName('Base'));
        this.model.position.set(-Table.LENGTH / 2, 0, Table.WIDTH / 2);
    }

    /** The room's reflections on the balls and rails. */
    loadEnvironment(){
        const game = this.game;
        const loader = new RGBELoader();
        const pmremGenerator = new THREE.PMREMGenerator(game.renderer);
        pmremGenerator.compileEquirectangularShader();

        loader.load('assets/hdr/pool_table.hdr',
            texture => {
                const envMap = pmremGenerator.fromEquirectangular(texture).texture;
                pmremGenerator.dispose();
                game.scene.environment = envMap;
                this.warmUp();
            },
            undefined,
            err => console.error(err)
        );
    }

    /** Load the table body, then build the playing surfaces; `onReady` runs
        once it is all in the scene. */
    loadModel(onReady){
        const game = this.game;
        const loader = new GLTFLoader().setPath('assets/pool-table/');
        loader.load(
            'pool-table.glb',
            gltf => {
                this.model = gltf.scene;
                this.fitBody(this.model.getObjectByName('Base'));
                this.model.position.set(-Table.LENGTH / 2, 0, Table.WIDTH / 2);
                this.model.traverse(child => {
                    if (child.name === 'Cue') child.visible = false;
                    if (child.isMesh) child.material.envMap = game.scene.environment;
                });
                game.scene.add(gltf.scene);
                this.buildPlayfields();
                this.warmUp();
                onReady();
            },
            xhr => { game.loadingBar.progress = xhr.loaded / xhr.total; },
            err => console.error(err)
        );
    }

    /** Fit the GLB's body to the table in play by moving each end, and each
        side, in (or out) by the difference: its long sides are single panels
        with no vertex within 1.05 m of the middle (0.6 m across), so they
        just get shorter or longer, the way a shorter table has less rail
        between its diamonds. Always from the model's own vertices, kept on
        the first fit, so any number of switches lands on the same shape.
        The GLB's frame has its origin at the head-left corner of the bed, x
        along the table and y across it (into -z once placed). */
    fitBody(base){
        if (!base) return;
        const pos = base.geometry.attributes.position;
        if (!this.basePositions){
            this.basePositions = new Float32Array(2 * pos.count);
            for (let i = 0; i < pos.count; i++){
                this.basePositions[2 * i] = pos.getX(i);
                this.basePositions[2 * i + 1] = pos.getY(i);
            }
        }
        const src = this.basePositions;
        const L0 = MODEL_LENGTH, W0 = MODEL_WIDTH;
        const dx = (L0 - Table.LENGTH) / 2, dy = (W0 - Table.WIDTH) / 2;
        for (let i = 0; i < pos.count; i++){
            const x = src[2 * i], y = src[2 * i + 1];
            if (dx === 0 && dy === 0){ pos.setXY(i, x, y); continue; }
            const cx = x - L0 / 2, cy = y + W0 / 2;
            pos.setXY(i, Table.LENGTH / 2 + cx - Math.sign(cx) * dx,
                         -Table.WIDTH / 2 + cy - Math.sign(cy) * dy);
        }
        pos.needsUpdate = true;
        base.geometry.computeBoundingBox();
        base.geometry.computeBoundingSphere();
    }

    /** Both playing surfaces (bed, cushions, rails, pockets), built from the
        physics pocket layouts. The GLB's own are hidden; only its body is
        kept. */
    buildPlayfields(){
        for (const name of ['Felt', 'Edges', 'Pockets', 'Bottoms']){
            const mesh = this.model.getObjectByName(name);
            if (mesh) mesh.visible = false;
        }
        this.playfields = {};
        for (const mode of Table.MODES){
            const { length, width } = TABLES[mode];
            const field = buildPlayfield(Table.layout(mode), mode, length / 2, width / 2);
            field.visible = false;
            this.game.scene.add(field);
            this.playfields[mode] = field;
        }
        this.showPlayfield(this.game.mode);
    }

    /** Build the shader programs every table needs while the game loads,
        so no table's first frame stalls on them. A shader program is the
        small program the graphics card runs to draw a kind of surface; it
        is built for the number of lamps (two over the pool tables, three
        over the snooker table), and building a lit one can take about a
        quarter of a second (measured: the snooker table's first frame froze
        1.0-1.3 s on a desktop graphics card with none saved by the browser
        yet). So each table's lamps are hung in turn and everything in the
        scene compiled for them (renderer.compile covers hidden things too,
        such as the other tables' playing surfaces). It runs when the room's
        reflections come in (the programs depend on them), for what is in
        the scene by then while the table model still loads, and again with
        the table model, for the rest. The balls and the cue ball's aiming
        lines are made again with each ball set (Game.replaceBalls), and
        three.js throws a program away with the last material that uses it,
        so a hidden copy of each kind of their materials keeps those
        programs for the next set. */
    warmUp(){
        const game = this.game;
        if (!game.scene.environment) return;
        if (!this.keep){
            const cue = game.cueball;
            this.keep = new THREE.Group();
            this.keep.name = 'ShaderKeep';
            this.keep.visible = false;
            const dot = new THREE.BufferGeometry();
            for (const m of [cue.mesh.material, cue.guideLine.material, cue.dot.material]){
                this.keep.add(new THREE.Mesh(dot, m.clone()));
            }
            game.scene.add(this.keep);
        }
        for (const mode of Table.MODES){
            this.placeLamps(mode);
            game.renderer.compile(game.scene, game.camera);
        }
        this.placeLamps();
    }

    /** Show the playing surface for `mode` (once built). */
    showPlayfield(mode){
        if (!this.playfields) return;
        for (const [name, field] of Object.entries(this.playfields)) field.visible = name === mode;
        this.edges = this.playfields[mode].userData.edges;
    }
}

export { TableScene };
