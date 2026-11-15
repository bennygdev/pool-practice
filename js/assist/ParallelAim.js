import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';
import { onTableChange } from '../physics/tuning.js';

let R;
onTableChange(() => { R = Ball.RADIUS; });
const DOT_R = 0.009;
// The one strong colour no ball wears, so the mark never blends in.
const DOT_COLOR = 0xff2d95;
// Opacity of a dot seen through its own ball.
const HIDDEN_ALPHA = 0.55;

// The optional overlay lines.
const TRACE_POCKET = 0x00ff88;  // object ball to pocket
const TRACE_RADIUS = 0xff9a1f;  // the two parallel radii, centre out to each dot
const LINK         = 0xff2d95;  // dot to dot
const CARRY_LEN = 0.32;         // length of the pocket line's copy at the cue ball

/**
 * Parallel aiming: one dot on each ball. With p the object ball's unit
 * direction to the pocket, the dots are C - Rp and Q + Rp; their difference
 * is the cue ball's aim line to the ghost. Bring the dots together and the
 * ball drops. Both come off the object ball's line to the pocket, not the
 * cue ball's.
 *
 * Unlike the ghost ball it stays up, and the dots only move when the shot
 * being lined up changes.
 */
class ParallelAim {
    constructor(game){
        this.game = game;

        // Own scene group, so the aim assist's clear() leaves it alone.
        this.group = new THREE.Group();
        this.group.visible = false;
        game.scene.add(this.group);

        this.enabled = false;
        this.signature = null;  // identity of the shot the dots describe
        this.spots = [];        // [object ball, cue ball]
        this.lines = {};        // the optional overlays, by name

        this.showTrace = false;
        this.showLink = false;

        this.build();
    }

    /** Both dots and the overlay lines, built once and moved afterwards. */
    build(){
        const geometry = new THREE.SphereGeometry(DOT_R, 12, 12);

        for (let i = 0; i < 2; i++){
            // Two copies of each dot: the solid one depth-tests, the faint one
            // ignores depth so a dot on the far side shows through the ball.
            const solidMat = new THREE.MeshBasicMaterial({ color: DOT_COLOR });
            const faintMat = new THREE.MeshBasicMaterial({ color: DOT_COLOR,
                                                           transparent: true,
                                                           opacity: HIDDEN_ALPHA,
                                                           depthTest: false,
                                                           depthWrite: false });
            const solid = new THREE.Mesh(geometry, solidMat);
            const faint = new THREE.Mesh(geometry, faintMat);
            // Draw order: lines (1), solid dot (2), see-through dot (3).
            solid.renderOrder = 2;
            faint.renderOrder = 3;

            this.group.add(solid, faint);
            this.spots.push({ solid, faint });
        }

        // Single segments, rewritten in place as the shot changes.
        this.lines = {
            pocket: this.buildLine(TRACE_POCKET, 0.55),
            carry: this.buildLine(TRACE_POCKET, 0.6, true),
            obRadius: this.buildLine(TRACE_RADIUS, 0.95),
            cbRadius: this.buildLine(TRACE_RADIUS, 0.95),
            link: this.buildLine(LINK, 0.85),
        };
    }

    /** One two-vertex segment drawn over the balls. Frustum culling is off
        because the bounding sphere goes stale as the endpoints move. */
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
            // Dashes need a running-length attribute kept in step with the ends.
            geometry.setAttribute('lineDistance',
                new THREE.BufferAttribute(new Float32Array(2), 1));
        }
        const line = new THREE.Line(geometry, material);
        line.renderOrder = 1;   // over the cloth, under the dots
        line.frustumCulled = false;
        line.visible = false;
        this.group.add(line);
        return line;
    }

    /** Turn one of the overlays on or off and redraw. */
    setOption(name, value){
        this[name] = value;
        this.signature = null;  // the drawing changed even if the shot didn't
        this.update();
    }

    /** The pot being lined up, read the same way as for the ghost ball. */
    findShot(){
        const gs = this.game.gameState;
        if (!gs || !gs.canShoot) return null;

        const ball = gs.aim.aimedBall();
        if (!ball) return null;

        const angle = this.game.aimAngle();
        return gs.aimAssist.findIntended(
            ball, { x: -Math.sin(angle), z: -Math.cos(angle) });
    }

    /** Switch the mode on. Always allowed: with no pot in front of you the
        dots simply wait for one. Returns whether it found something to mark
        straight away, so the caller can word its log. */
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

    /** Hide the dots but leave the mode on. */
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

        // n: from the object ball's centre to its contact point.
        let nx = G.x - C.x, nz = G.z - C.z;
        const len = Math.hypot(nx, nz) || 1;
        nx /= len; nz /= len;

        // Dots sit exactly on the surface: standing them off the skin would
        // tilt the dot-to-dot line off the true aim line.
        const obDot = { x: C.x + nx * R, z: C.z + nz * R };
        const cbDot = { x: Q.x - nx * R, z: Q.z - nz * R };
        this.parkDot(0, obDot);
        this.parkDot(1, cbDot);

        // Optional overlays: the pocket line through the ball to the first dot,
        // then the same line carried across to the cue ball's dot.
        const P = shot.objectPath[shot.objectPath.length - 1];
        this.parkLine(this.lines.pocket, C, P, this.showTrace);
        this.parkLine(this.lines.obRadius, C, obDot, this.showTrace);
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

    /** Move one segment's two ends, at ball-centre height. */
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

    /** What the dots depend on: ball, pocket and both positions, in
        half-millimetre buckets. */
    signatureFor(shot){
        const q = this.game.cueball.mesh.position;
        const c = shot.ball.mesh.position;
        const mm = v => Math.round(v * 2000);
        return `${shot.ball.id}|${mm(shot.pocket.x)},${mm(shot.pocket.z)}|` +
               `${mm(q.x)},${mm(q.z)}|${mm(c.x)},${mm(c.z)}`;
    }
}

export { ParallelAim };
