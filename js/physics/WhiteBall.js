import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { Ball } from './Ball.js';
import { MAX_TIP } from './tuning.js';
import { strike, squirtAngle, throwDeg } from './Cloth.js';

// A ball the cue ball meets again more than this many physics substeps
// (about 10 ms) after it last met it is a fresh contact (off a cushion, say)
// and is logged again; closer than that it is the same impact chattering.
const RECONTACT_STEPS = 5;

/**
 * The cue ball: a Ball that can be struck (Cloth.strike: the tip's contact
 * point sets its speed and spin) and draws the aiming guides while it waits
 * for a shot.
 */
class WhiteBall extends Ball {
    constructor(game, x, z){
        super(game, x, z);

        // Aim direction for the next strike, flattened to the table.
        this.forward = new THREE.Vector3();

        // Guides: cue-ball line, object-ball line (T) and the contact dot.
        this.guideLine = this.createLine(0xffffff);
        this.targetLine = this.createLine(0x66ff88);
        this.dot = this.createIntersectionDot();
        game.scene.add(this.guideLine, this.targetLine, this.dot);
        this.showGuideLine = true;
        this.showTargetLine = true;

        this.raycaster = new THREE.Raycaster();
        this.tmpVec = new THREE.Vector3();

        // Tip contact for the next strike, -1..1 of the reachable radius:
        // y = height (follow/draw), x = side english.
        this.spin = { x: 0, y: 0 };

        this.shotDir = new CANNON.Vec3(1, 0, 0); // cue line of the last strike

        // First object ball touched since the strike, for the foul rules.
        this.firstContactId = null;
        // Every ball touched since the last real strike (never a shadow
        // simulation's): { id, step }, `step` counting physics substeps from
        // the strike (0 = the first), a ball listed again each time it is met
        // afresh. The snooker referee wants every ball of the first impact,
        // and to tell a ball the cue ball was resting against from one it
        // went on to hit (or came back to).
        this.touched = [];
        this.lastMet = new Map();   // id -> the last substep it was met
        this.strikeStep = 0;

        this.rigidBody.addEventListener('collide', (e) => this.onCollide(e));
    }

    onCollide(e){
        if (this.firstContactId !== null && this.game.simEvents) return;
        const hitBall = this.game.balls.find(b => b.rigidBody === e.body && b !== this);
        if (!hitBall) return;
        if (this.firstContactId === null) this.firstContactId = hitBall.id;
        this.noteContact(hitBall.id);
    }

    /** Log a ball touched in a real stroke (see `touched`). Also told of the
        contacts that happen inside a cluster burst (BallContacts). */
    noteContact(id){
        if (this.game.simEvents) return;
        const step = this.game.world.stepnumber - this.strikeStep;
        const last = this.lastMet.get(id);
        this.lastMet.set(id, step);
        if (last === undefined || step - last > RECONTACT_STEPS) this.touched.push({ id, step });
    }

    setSpin(x, y){
        this.spin.x = Math.max(-1, Math.min(1, x));
        this.spin.y = Math.max(-1, Math.min(1, y));
    }

    createLine(color){
        const geometry = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1),
        ]);
        const material = new THREE.LineDashedMaterial({ color, dashSize: 0.05, gapSize: 0.05, linewidth: 1 });
        const line = new THREE.Line(geometry, material);
        line.scale.z = 3;
        line.visible = false;
        line.computeLineDistances();
        return line;
    }

    createIntersectionDot(){
        return new THREE.Mesh(
            new THREE.SphereGeometry(0.005, 8, 8),
            new THREE.MeshBasicMaterial({ opacity: 0.8, transparent: true, color: 0xcccc00 }));
    }

    update(dt){
        super.update(dt);

        if (this.rigidBody.sleepState === CANNON.Body.SLEEPING) this.updateGuideLine();
        else this.hideGuides();
    }

    /** Gone for good: the ball and its aiming guides. */
    dispose(){
        super.dispose();
        for (const part of [this.guideLine, this.targetLine, this.dot]){
            part.removeFromParent();
            part.geometry.dispose();
            part.material.dispose();
        }
    }

    hideGuides(){
        this.guideLine.visible = false;
        this.targetLine.visible = false;
        this.dot.visible = false;
    }

    setLineDashScale(line){
        line.material.gapSize = 0.05 / line.scale.z;
        line.material.dashSize = 0.05 / line.scale.z;
    }

    /** The first ball a full-width cue ball would meet travelling along
        (dx, dz), and how far its centre travels to get there. Null if none. */
    sweepFirst(dx, dz){
        const origin = this.mesh.position;
        const D = Ball.RADIUS * 2;
        let bestT = Infinity, hitBall = null;
        for (const ball of this.game.balls){
            if (ball === this || ball.fallen) continue;
            const wx = ball.mesh.position.x - origin.x;
            const wz = ball.mesh.position.z - origin.z;
            const proj = wx * dx + wz * dz;
            if (proj <= 0) continue;
            const perpSq = wx * wx + wz * wz - proj * proj;
            if (perpSq >= D * D) continue;
            const t = proj - Math.sqrt(D * D - perpSq);
            if (t < bestT){ bestT = t; hitBall = ball; }
        }
        return hitBall ? { ball: hitBall, t: bestT } : null;
    }

    updateGuideLine(){
        // Also hidden while a match shot is still being judged.
        if (!this.game.gameState.canShoot) return this.hideGuides();

        this.guideLine.position.copy(this.mesh.position);
        this.guideLine.rotation.y = this.game.aimAngle();
        this.guideLine.visible = this.showGuideLine;

        this.guideLine.getWorldDirection(this.forward);
        this.forward.negate();
        this.forward.y = 0;
        this.forward.normalize();

        // Sweep the full ball width: a centre-line raycast misses glancing hits.
        const origin = this.mesh.position;
        let dx = this.forward.x, dz = this.forward.z;
        if (this.spin.x){
            // Side spin squirts the ball off the cue line (to the left of the
            // aim for right spin); the guide shows where the ball goes.
            const al = squirtAngle(this.spin.x * MAX_TIP), c = Math.cos(al), s = Math.sin(al);
            [dx, dz] = [dx * c + dz * s, dz * c - dx * s];
            this.guideLine.rotation.y = Math.atan2(-dx, -dz);
        }
        const D = Ball.RADIUS * 2;
        const hit = this.sweepFirst(dx, dz);
        // Cushions and hole walls, once the table is built.
        const edges = this.game.tableScene.edges;

        if (hit){
            this.guideLine.scale.z = hit.t;

            const gx = origin.x + dx * hit.t;   // ghost-ball centre at contact
            const gz = origin.z + dz * hit.t;
            const cx = hit.ball.mesh.position.x;
            const cz = hit.ball.mesh.position.z;

            this.dot.position.set((gx + cx) / 2, Ball.RADIUS, (gz + cz) / 2);
            this.dot.visible = this.showGuideLine;

            if (this.showTargetLine){
                // Object ball departs ghost -> centre, turned by collision throw
                // at a typical pot pace (the real pace isn't known while aiming).
                let ux = (cx - gx) / D;
                let uz = (cz - gz) / D;
                const cutCos = Math.max(-1, Math.min(1, dx * ux + dz * uz));
                const side = -Math.sign(dx * uz - dz * ux) || 0;
                const phi = side * throwDeg(Math.acos(cutCos) * 180 / Math.PI, 1.5) * Math.PI / 180;
                const cp = Math.cos(phi), sp = Math.sin(phi);
                const twx = ux * cp - uz * sp;
                uz = ux * sp + uz * cp;
                ux = twx;

                this.targetLine.position.set(cx, Ball.RADIUS, cz);
                this.targetLine.rotation.y = Math.atan2(-ux, -uz);

                let len = 1.0;
                if (edges){
                    this.tmpVec.set(ux, 0, uz);
                    this.raycaster.set(this.targetLine.position, this.tmpVec);
                    const hits = this.raycaster.intersectObject(edges);
                    if (hits.length > 0) len = hits[0].distance;
                }
                this.targetLine.scale.z = len;
                this.setLineDashScale(this.targetLine);
                this.targetLine.visible = true;
            } else {
                this.targetLine.visible = false;
            }
        } else {
            if (edges){
                this.raycaster.set(origin, this.tmpVec.set(dx, 0, dz));
                const hits = this.raycaster.intersectObject(edges);
                if (hits.length > 0) this.guideLine.scale.z = hits[0].distance;
            }
            this.dot.visible = false;
            this.targetLine.visible = false;
        }

        this.setLineDashScale(this.guideLine);
    }

    hit(strength, elevation = 0){
        this.rigidBody.wakeUp();

        const dir = new CANNON.Vec3(this.forward.x, 0, this.forward.z);
        dir.normalize();

        // The tip's real contact point sets speed and spin, and side spin
        // squirts the ball off the cue line (Cloth.strike).
        const { v, w } = strike(dir, strength, this.spin.x, this.spin.y, elevation);
        this.rigidBody.velocity.set(v.x, 0, v.z);
        this.rigidBody.angularVelocity.set(w.x, w.y, w.z);
        this.firstContactId = null;
        if (!this.game.simEvents){
            this.touched = [];
            this.lastMet = new Map();
            this.strikeStep = this.game.world.stepnumber;
        }
        this.shotDir.copy(dir);
    }

    /** Strike along an explicit table-plane direction (AI, shadow simulation). */
    hitDir(dir, strength, elevation = 0){
        this.forward.set(dir.x, 0, dir.z).normalize();
        this.hit(strength, elevation);
    }

    /** Scratched: the cue ball went into a pocket (on the snooker table,
        an in-off). In real play it drops into the pocket like any ball and
        stays there, out of play, until every ball has stopped, so the balls
        still rolling can't run into it. It then comes back: on a pool table on the head spot
        (GameState.updatePoolScratch in practice, MatchManager.resolveShot
        in a match), on the snooker table in hand in the D. A shadow
        simulation puts it straight back on its start, at rest, and so does
        the pool lag, where a lag ball in a pocket just loses the lag. */
    onEnterHole(){
        if (!this.game.simEvents && !this.inPoolLag()){
            // Ball.onEnterHole shows it in the pocket (its 'balldrop' for
            // the cue ball is ignored); the rules hear of the scratch.
            super.onEnterHole();
            this.game.onPocketed({ event: 'whitedrop' });
            return;
        }
        const v = this.rigidBody.velocity;
        if (this.game.sound && !this.game.simEvents) this.game.sound.pocket(Math.hypot(v.x, v.y, v.z));
        this.rigidBody.velocity = new CANNON.Vec3(0);
        this.rigidBody.angularVelocity = new CANNON.Vec3(0);
        this.rigidBody.position.copy(this.startPosition);
        this.game.onPocketed({ event: 'whitedrop' });
    }

    /** A pool match's lag is being played (Lag.js). */
    inPoolLag(){
        const mm = this.game.gameState.matchManager;
        return !this.game.onSnooker && mm.active && mm.phase === 'lag';
    }
}

export { WhiteBall };
