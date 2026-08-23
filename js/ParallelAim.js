import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from './Ball.js';

const R = Ball.RADIUS;
const DOT_R = 0.009;
// Hot magenta on purpose: it is the one strong colour no ball on the table
// wears, so the mark never blends into the ball it is painted on — a yellow
// dot on the yellow ball is invisible, which is exactly no use.
const DOT_COLOR = 0xff2d95;
// How the dot reads when its own ball is between you and it. High enough to
// survive being blended over a white cue ball, low enough to still say
// "this one's round the back".
const HIDDEN_ALPHA = 0.55;

/**
 * Parallel aiming, cut down to the two dots it is actually about.
 *
 * The object ball can only leave along its centre-to-pocket line, so the patch
 * it has to be struck on sits one radius from its centre pointing straight AWAY
 * from the pocket. The patch of the cue ball that must arrive there is that
 * same radius laid the opposite way round the cue ball's own centre — parallel,
 * reversed. Bring those two dots together and the ball drops.
 *
 * (Why "parallel": with p the object ball's unit direction to the pocket, the
 * dots are C - Rp and Q + Rp, and their difference is exactly G - Q — the cue
 * ball's own centre-to-ghost-centre aim line, translated sideways by one
 * radius. Note BOTH dots are measured off the OBJECT ball's line to the pocket.
 * The cue ball's own line to the pocket is a different direction, and using it
 * puts the second dot in the wrong place.)
 *
 * Unlike the ghost mark this does not fade: it is a mode you leave switched on
 * and shoot underneath. It re-reads the table every frame but only moves the
 * dots when the shot being lined up actually changes — a different ball, a
 * different pocket, a ball that moved — so they sit dead still while you swing
 * the cue onto them.
 */
class ParallelAim {
    constructor(game){
        this.game = game;

        // Its own scene group, so the aim assist's many clear() call sites
        // can't wipe it, and it can't wipe them.
        this.group = new THREE.Group();
        this.group.visible = false;
        game.scene.add(this.group);

        this.enabled = false;
        this.signature = null;  // identity of the shot the dots describe
        this.spots = [];        // [object ball, cue ball]
        this.owned = [];

        this.build();
    }

    /** Both dots, built once and re-parked afterwards. Nothing here is
        allocated again while the mode runs. */
    build(){
        const geometry = new THREE.SphereGeometry(DOT_R, 12, 12);
        this.owned = [geometry];

        for (let i = 0; i < 2; i++){
            // Two copies of the same dot. The solid one depth-tests normally,
            // so it shows only while that patch of ball faces you. The faint
            // one ignores depth, so when the dot is round the far side — which
            // the cue ball's is on anything near a straight shot — it still
            // reads, dimly, through the ball. Together they say "the mark is
            // there, and it's behind the ball".
            const solidMat = new THREE.MeshBasicMaterial({ color: DOT_COLOR });
            const faintMat = new THREE.MeshBasicMaterial({ color: DOT_COLOR,
                                                           transparent: true,
                                                           opacity: HIDDEN_ALPHA,
                                                           depthTest: false,
                                                           depthWrite: false });
            const solid = new THREE.Mesh(geometry, solidMat);
            const faint = new THREE.Mesh(geometry, faintMat);
            faint.renderOrder = 3;

            this.group.add(solid, faint);
            this.spots.push({ solid, faint });
            this.owned.push(solidMat, faintMat);
        }
    }

    /** The pot currently being lined up, or null. Exactly the ghost mark's
        read: which ball you're facing, and which pocket your aim says you
        mean — so both features always talk about the same shot. */
    findShot(){
        const gs = this.game.gameState;
        if (!gs || !gs.canShoot) return null;

        const ball = gs.aimedBall();
        if (!ball) return null;

        const angle = this.game.aimAngle();
        return gs.aimAssist.findIntended(
            ball, { x: -Math.sin(angle), z: -Math.cos(angle) });
    }

    /** Switch the mode on, but only if there is a pot to mark right now.
        Returns false if there isn't, so the caller can flash the button
        rather than turning on a mode that would show nothing. */
    enable(){
        const shot = this.findShot();
        if (!shot) return false;
        this.enabled = true;
        this.place(shot);
        return true;
    }

    disable(){
        this.enabled = false;
        this.hide();
    }

    /** Marks down, mode left on — they come back by themselves once the table
        settles or the aim finds a pot again. */
    hide(){
        this.group.visible = false;
        this.signature = null;
    }

    update(){
        if (!this.enabled) return;
        const shot = this.findShot();
        if (!shot) return this.hide();
        this.place(shot);
    }

    /** Park both dots for `shot`, skipping the work when nothing moved. */
    place(shot){
        const signature = this.signatureFor(shot);
        if (signature === this.signature) return;
        this.signature = signature;

        const Q = this.game.cueball.mesh.position;
        const C = shot.ball.mesh.position;
        const G = shot.cuePath[1];  // ghost centre, already throw-compensated

        // n runs from the object ball's centre out to its contact point, i.e.
        // straight away from the pocket. The cue ball's dot is the same radius
        // the other way round its own centre.
        let nx = G.x - C.x, nz = G.z - C.z;
        const len = Math.hypot(nx, nz) || 1;
        nx /= len; nz /= len;

        // Dot centres sit at exactly one radius — ON the surface, so half the
        // sphere is buried and the visible cap reads as a mark painted on the
        // ball. Standing them off the skin instead would tilt the dot-to-dot
        // line off the true aim line by the stand-off, which is the one error
        // this overlay must not have.
        this.parkDot(0, C.x + nx * R, C.z + nz * R);
        this.parkDot(1, Q.x - nx * R, Q.z - nz * R);
        this.group.visible = true;
    }

    parkDot(i, x, z){
        const spot = this.spots[i];
        spot.solid.position.set(x, R, z);
        spot.faint.position.copy(spot.solid.position);
    }

    /** What the dots depend on: which ball, into which pocket, from where.
        Positions go into half-millimetre buckets — finer than that is under
        the size of the dot, and the balls are asleep while you aim anyway. */
    signatureFor(shot){
        const q = this.game.cueball.mesh.position;
        const c = shot.ball.mesh.position;
        const mm = v => Math.round(v * 2000);
        return `${shot.ball.id}|${mm(shot.pocket.x)},${mm(shot.pocket.z)}|` +
               `${mm(q.x)},${mm(q.z)}|${mm(c.x)},${mm(c.z)}`;
    }

    dispose(){
        this.disable();
        while (this.group.children.length) this.group.remove(this.group.children[0]);
        for (const res of this.owned) res.dispose();
        this.owned = [];
        this.spots = [];
    }
}

export { ParallelAim };
