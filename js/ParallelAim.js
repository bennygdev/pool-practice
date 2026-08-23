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

// The optional "show me why" lines.
const TRACE_POCKET = 0x00ff88;  // object ball -> pocket: where the direction comes from
const TRACE_RADIUS = 0xff9a1f;  // the two parallel radii, centre out to each dot
const LINK         = 0xff2d95;  // dot to dot, same magenta as the dots themselves
// How far the pocket line's copy runs out of the cue ball. Long enough to read
// as parallel to the green line it was copied from, short enough to stay tidy.
const CARRY_LEN = 0.32;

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
        this.lines = {};        // the optional working, by name
        this.owned = [];

        // Both off by default: the plain two dots are the whole point, and the
        // working is there for when you want to see where they came from.
        this.showTrace = false;
        this.showLink = false;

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
            // Draw order: working lines (1), then the solid dot (2) so a line
            // crossing it can't paint over it, then the see-through dot (3) on
            // top of everything. The solid dot still depth-tests, so putting it
            // late does not stop a ball in front from hiding it.
            solid.renderOrder = 2;
            faint.renderOrder = 3;

            this.group.add(solid, faint);
            this.spots.push({ solid, faint });
            this.owned.push(solidMat, faintMat);
        }

        // The optional working. Every one of these is a single segment, so the
        // geometry is allocated once at two vertices and rewritten in place —
        // nothing is built or thrown away while you aim.
        this.lines = {
            pocket: this.buildLine(TRACE_POCKET, 0.55),
            carry: this.buildLine(TRACE_POCKET, 0.6, true),
            obRadius: this.buildLine(TRACE_RADIUS, 0.95),
            cbRadius: this.buildLine(TRACE_RADIUS, 0.95),
            link: this.buildLine(LINK, 0.85),
        };
    }

    /** One two-vertex segment, drawn over the balls. Frustum culling is off
        because the bounding sphere would go stale every time the endpoints
        move, and a one-segment line is not worth culling anyway. */
    buildLine(color, opacity, dashed = false){
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position',
            new THREE.BufferAttribute(new Float32Array(6), 3));
        const material = dashed
            ? new THREE.LineDashedMaterial({ color, transparent: true, opacity,
                                             depthTest: false, depthWrite: false,
                                             dashSize: 0.022, gapSize: 0.016 })
            : new THREE.LineBasicMaterial({ color, transparent: true,
                                            opacity, depthTest: false,
                                            depthWrite: false });
        if (dashed){
            // Dashes are measured along the line, so a dashed segment needs its
            // own running-length attribute kept in step with the endpoints.
            geometry.setAttribute('lineDistance',
                new THREE.BufferAttribute(new Float32Array(2), 1));
        }
        const line = new THREE.Line(geometry, material);
        line.renderOrder = 1;   // over the cloth, under the dots
        line.frustumCulled = false;
        line.visible = false;
        this.group.add(line);
        this.owned.push(geometry, material);
        return line;
    }

    /** Turn one of the working overlays on or off and redraw. */
    setOption(name, value){
        this[name] = value;
        this.signature = null;  // the drawing changed even if the shot didn't
        this.update();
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

    /** Switch the mode on. Always allowed — this is a live overlay that comes
        and goes with the shot by itself, so there is nothing to refuse: with no
        pot in front of you the dots simply wait, exactly as they do when you
        swing off one mid-session. Returns whether it found something to mark
        straight away, only so the caller can word its log. */
    enable(){
        this.enabled = true;
        const shot = this.findShot();
        if (shot) this.place(shot);
        return !!shot;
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
        const obDot = { x: C.x + nx * R, z: C.z + nz * R };
        const cbDot = { x: Q.x - nx * R, z: Q.z - nz * R };
        this.parkDot(0, obDot);
        this.parkDot(1, cbDot);

        // The working, if it was asked for — the two dots, derived. The pocket
        // line and the object ball's radius are collinear and point opposite
        // ways out of the same centre, so together they read as one straight
        // line from the pocket, through the ball, out the back to the dot:
        // that is the first dot found. The carry line below, plus the cue
        // ball's radius, is the same story told again at the cue ball.
        const P = shot.objectPath[shot.objectPath.length - 1];
        this.parkLine(this.lines.pocket, C, P, this.showTrace);
        this.parkLine(this.lines.obRadius, C, obDot, this.showTrace);
        // The parallel step itself: the object ball's line to the pocket,
        // carried across to the cue ball. Dashed and in the pocket line's own
        // green, so it reads as that line copied rather than a new one. The cue
        // ball's dot is one radius along it — which is where that dot comes
        // from, and the only reason the method is called parallel aiming.
        this.parkLine(this.lines.carry, Q,
            { x: Q.x - nx * CARRY_LEN, z: Q.z - nz * CARRY_LEN }, this.showTrace);
        this.parkLine(this.lines.cbRadius, Q, cbDot, this.showTrace);
        this.parkLine(this.lines.link, cbDot, obDot, this.showLink);

        this.group.visible = true;
    }

    parkDot(i, p){
        const spot = this.spots[i];
        spot.solid.position.set(p.x, R, p.z);
        spot.faint.position.copy(spot.solid.position);
    }

    /** Move one segment's two ends. Everything lives at ball-centre height,
        because that is the plane the whole method lives in. */
    parkLine(line, a, b, visible){
        line.visible = visible;
        if (!visible) return;
        const pos = line.geometry.attributes.position;
        pos.setXYZ(0, a.x, R, a.z);
        pos.setXYZ(1, b.x, R, b.z);
        pos.needsUpdate = true;

        const dist = line.geometry.attributes.lineDistance;
        if (dist){
            dist.setX(0, 0);
            dist.setX(1, Math.hypot(b.x - a.x, b.z - a.z));
            dist.needsUpdate = true;
        }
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
        this.lines = {};
    }
}

export { ParallelAim };
