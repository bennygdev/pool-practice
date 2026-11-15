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

        const scene = game.scene;
        scene.add(new THREE.HemisphereLight(0x0d0d0d, 0x020202, 0.01));
        this.addLamp(Table.LENGTH / 4);
        this.addLamp(-Table.LENGTH / 4);
    }

    /** One of the two lamps over the table, pointing straight down at x. */
    addLamp(x){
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

        this.game.scene.add(spotlight);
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
                onReady();
            },
            xhr => { game.loadingBar.progress = xhr.loaded / xhr.total; },
            err => console.error(err)
        );
    }

    /** Close the GLB's body up to the table's size by moving each end, and
        each side, in by the difference: its long sides are single panels
        with no vertex within 1.05 m of the middle (0.6 m across), so they
        just get shorter, the way a shorter table has less rail between its
        diamonds. The GLB's frame has its origin at the head-left corner of
        the bed, x along the table and y across it (into -z once placed). */
    fitBody(base){
        const L0 = MODEL_LENGTH, W0 = MODEL_WIDTH;
        const dx = (L0 - Table.LENGTH) / 2, dy = (W0 - Table.WIDTH) / 2;
        if (!base || (dx === 0 && dy === 0)) return;
        const pos = base.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++){
            const cx = pos.getX(i) - L0 / 2, cy = pos.getY(i) + W0 / 2;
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

    /** Show the playing surface for `mode` (once built). */
    showPlayfield(mode){
        if (!this.playfields) return;
        for (const [name, field] of Object.entries(this.playfields)) field.visible = name === mode;
        this.edges = this.playfields[mode].userData.edges;
    }
}

export { TableScene };
