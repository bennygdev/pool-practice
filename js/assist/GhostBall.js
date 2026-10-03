import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';

// One press shows the mark for HOLD seconds, then fades it over FADE.
const HOLD = 2.4;
const FADE = 1.2;
const PULSE = 0.6;    // seconds per pulse cycle
const GHOST_ALPHA = 0.5;
const SPOT_ALPHA = 0.95;

/**
 * The ghost cue ball: a see-through copy of the cue ball where it must be at
 * contact, plus a dot on the object ball where they meet. A snapshot, not a
 * live overlay: it never follows the aim, so there is a fixed mark to sight
 * onto.
 */
class GhostBall {
    constructor(game){
        this.game = game;

        this.group = new THREE.Group();
        this.group.visible = false;
        game.scene.add(this.group);

        this.life = 0;       // seconds of display left, 0 = nothing shown
        this.anchor = null;  // cue-ball position the mark was computed from
        this.ghostMesh = null;
        this.spotMesh = null;
        this.parts = [];     // { material, opacity }, driven by the fade
        this.owned = [];     // only what this class allocated, for disposal
    }

    /** Build the marker once: cloning a material on every press recompiles
        its shader and hitches the frame. Rebuilt only if the cue ball mesh
        changes. */
    build(){
        const cue = this.game.cueball;
        if (this.ghostMesh && this.ghostMesh.geometry === cue.mesh.geometry) return;

        this.dispose();

        // Geometry is shared with the live ball (never dispose it); the
        // material is cloned for its own opacity. depthWrite off keeps the
        // shell from hiding the contact spot inside it.
        const ghostMat = cue.mesh.material.clone();
        ghostMat.transparent = true;
        ghostMat.depthWrite = false;
        this.ghostMesh = new THREE.Mesh(cue.mesh.geometry, ghostMat);

        const spotGeo = new THREE.SphereGeometry(0.0075, 12, 12);
        const spotMat = new THREE.MeshBasicMaterial({ color: 0xffe14d,
                                                      transparent: true,
                                                      depthWrite: false });
        this.spotMesh = new THREE.Mesh(spotGeo, spotMat);
        // Drawn after the shell; still depth-tested against the real balls.
        this.spotMesh.renderOrder = 1;

        this.group.add(this.ghostMesh, this.spotMesh);
        this.owned = [ghostMat, spotGeo, spotMat];
        this.parts = [
            { material: ghostMat, opacity: GHOST_ALPHA },
            { material: spotMat,  opacity: SPOT_ALPHA },
        ];
    }

    /** Flash the mark for a worked-out shot (anything with cuePath + ball). */
    show(shot){
        this.build();

        const cue = this.game.cueball;
        const G = shot.cuePath[1]; // ghost cue-ball centre, throw-compensated
        const C = { x: shot.ball.mesh.position.x, z: shot.ball.mesh.position.z };

        this.ghostMesh.position.set(G.x, Ball.RADIUS, G.z);
        // Same orientation, so it reads as the same ball, moved.
        this.ghostMesh.quaternion.copy(cue.mesh.quaternion);

        // The contact point: one radius from the object ball's centre toward
        // the ghost, nudged out a hair against z-fighting.
        let nx = G.x - C.x, nz = G.z - C.z;
        const len = Math.hypot(nx, nz) || 1;
        nx /= len; nz /= len;
        this.spotMesh.position.set(C.x + nx * (Ball.RADIUS + 0.0015), Ball.RADIUS,
                                   C.z + nz * (Ball.RADIUS + 0.0015));

        // Reset opacities now, or the last fade's values show for a frame.
        for (const p of this.parts) p.material.opacity = p.opacity;

        this.life = HOLD + FADE;
        this.anchor = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        this.group.visible = true;
    }

    update(dt){
        if (this.life <= 0) return;

        // The mark only holds for the cue-ball position it was measured from.
        const q = this.game.cueball.mesh.position;
        if (!this.anchor ||
            Math.hypot(q.x - this.anchor.x, q.z - this.anchor.z) > 0.002){
            this.clear();
            return;
        }

        this.life -= dt;
        if (this.life <= 0){ this.clear(); return; }

        // Pulse throughout; fade only over the last FADE seconds.
        const fade = Math.min(1, this.life / FADE);
        const age = HOLD + FADE - this.life;
        const pulse = 0.78 + 0.22 * Math.cos((age / PULSE) * Math.PI * 2);
        for (const p of this.parts) p.material.opacity = p.opacity * fade * pulse;
    }

    /** Take the mark down; the meshes are kept for the next press. */

    clear(){
        this.group.visible = false;
        this.anchor = null;
        this.life = 0;
    }

    dispose(){
        this.clear();
        while (this.group.children.length) this.group.remove(this.group.children[0]);
        for (const res of this.owned) res.dispose();
        this.owned = [];
        this.parts = [];
        this.ghostMesh = null;
        this.spotMesh = null;
    }
}

export { GhostBall };
