import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from './Ball.js';

// One press holds the mark at full strength while it pulses, then fades it out
// over the last stretch. Long enough to get down on the shot, short enough that
// you can't line the whole stroke up against it.
const HOLD = 2.4;
const FADE = 1.2;
const PULSE = 0.6;    // seconds per pulse cycle
const GHOST_ALPHA = 0.5;
const SPOT_ALPHA = 0.95;

/**
 * The ghost cue ball: a see-through copy of the real cue ball — same measled
 * skin, same orientation — parked exactly where it has to be at the moment of
 * contact, with a dot on the object ball marking the patch of surface the two
 * meet on. "Put the ball there, hit that part of the object ball."
 *
 * Deliberately a snapshot, not a live overlay. It is computed once, from the
 * cue ball's current position, and never follows your aim afterwards: the
 * whole point is to have a fixed mark to sight ONTO. It owns its own scene
 * group so the aim assist's many clear() call sites can't wipe it, and it
 * can't wipe them.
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
        this.parts = [];     // { material, opacity } — the fade drives these
        this.owned = [];     // only what this class allocated, for disposal
    }

    /** Build the marker once and keep it. Cloning a standard material on every
        press would drop and recompile its shader program each time, which
        shows up as a hitch on the frame you most want to be smooth. Rebuilds
        only if the cue ball itself was replaced (re-rack, ball setup). */
    build(){
        const cue = this.game.cueball;
        if (this.ghostMesh && this.ghostMesh.geometry === cue.mesh.geometry) return;

        this.dispose();

        // The real cue ball, made see-through. Geometry is SHARED with the live
        // ball and must never be disposed here; the material is cloned so the
        // opacity we animate is ours alone. depthWrite off keeps the shell from
        // hiding the contact spot that sits just inside it — and since back
        // faces are culled by default, what's drawn is a single clean layer of
        // tint rather than two stacked hemispheres.
        const ghostMat = cue.mesh.material.clone();
        ghostMat.transparent = true;
        ghostMat.depthWrite = false;
        this.ghostMesh = new THREE.Mesh(cue.mesh.geometry, ghostMat);

        const spotGeo = new THREE.SphereGeometry(0.0075, 12, 12);
        const spotMat = new THREE.MeshBasicMaterial({ color: 0xffe14d,
                                                      transparent: true,
                                                      depthWrite: false });
        this.spotMesh = new THREE.Mesh(spotGeo, spotMat);
        // Drawn after the shell it sits inside, so the contact patch stays
        // crisp. It still depth-tests against the real balls, so it hides
        // properly when the shot is on the far side of the table.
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
        // Match the real ball's roll so the measle dots sit where they sit now
        // — it should read as the same ball, moved, not a second one.
        this.ghostMesh.quaternion.copy(cue.mesh.quaternion);

        // The two centres sit exactly one diameter apart at contact, so the
        // point where the surfaces touch is the midpoint — i.e. one radius from
        // the object ball's centre along the line between them. Nudged a hair
        // proud of the surface so it doesn't z-fight with the ball's skin.
        let nx = G.x - C.x, nz = G.z - C.z;
        const len = Math.hypot(nx, nz) || 1;
        nx /= len; nz /= len;
        this.spotMesh.position.set(C.x + nx * (Ball.RADIUS + 0.0015), Ball.RADIUS,
                                   C.z + nz * (Ball.RADIUS + 0.0015));

        // Seed the opacities now: the first update() is a frame away, and a
        // stale value from the last fade would show for that frame.
        for (const p of this.parts) p.material.opacity = p.opacity;

        this.life = HOLD + FADE;
        this.anchor = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        this.group.visible = true;
    }

    update(dt){
        if (this.life <= 0) return;

        // The mark is only true for the cue ball it was measured from — both
        // the cut angle and the throw compensation come off that position. Once
        // the cue ball moves (ball in hand, a re-rack, the shot itself) the
        // ghost is pointing at a pot that no longer exists, so drop it.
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

    /** Take the mark down. The meshes are kept for the next press — hiding the
        group is enough, and it costs nothing while idle. */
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
