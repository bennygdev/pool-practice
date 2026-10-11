import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { Ball } from './Ball.js';
import { MAX_TIP, TIP_K, ROLL_GAIN, SLIDE_GRIP, SPIN_CAP, SLIP_DECEL, CLOTH_TIP } from './tuning.js';
import { strike, squirtAngle } from './Cloth.js';
import { isCloth } from './mode.js';

// How the cloth hands the modelled spin back to the engine after contact.
const SLIP_ACCEL = 4.0;   // m/s² the cue is eased toward its follow/draw speed
const SLIP_TIME = 0.7;    // s at most, so the grab ends near the contact point
const GRAB_DELAY = 0.12;  // s of pure stun before the spin bites

/**
 * The cue ball: a Ball that can be struck, carries the follow/draw model and
 * draws the aiming guides while it waits for a shot.
 *
 * cannon can't carry top or back spin through a shot (its friction solve
 * kills backspin within a few cm and wipes spin on contact), so the vertical
 * tip contact is modelled by hand:
 *
 *   1. At the strike, tip height sets ωR/v (`spinRatio`): 0 for centre ball,
 *      up to +1.75 with top, negative with draw.
 *   2. In travel, cloth friction erodes it toward natural roll (1) at a
 *      constant surface rate, so draw dies with distance.
 *   3. At the first object-ball contact the cue keeps what a real impact
 *      leaves: its tangent-line velocity gripped to 5/7, plus 2/7·ωR of spin
 *      along its travel line after the impact friction takes its share.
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
        this.tmpQuat = new THREE.Quaternion();
        this.spinOverlay = new THREE.Quaternion();

        // Tip contact for the next strike, -1..1 of the reachable radius:
        // y = height (follow/draw), x = side english.
        this.spin = { x: 0, y: 0 };

        this.shotDir = new CANNON.Vec3(1, 0, 0); // travel direction at impact
        this.spinArmed = false;        // waiting for this shot's first object contact
        this.spinRatio = 1;            // ωR / v along the shot line (1 = natural roll)
        this.followDrawActive = false; // easing the cue toward its post-contact target
        this.fdTangent = 0;            // m/s along shotDir from the impact itself (stun)
        this.fdPerp = 0;               // m/s across shotDir
        this.fdSpin = 0;               // m/s along shotDir added by spin (+follow, -draw)
        this.followDrawDelay = 0;
        this.followDrawTimer = 0;
        this.contactOut = null;        // stun velocity to apply once the impact is solved

        // First object ball touched since the strike, for the foul rules.
        this.firstContactId = null;

        this.rigidBody.addEventListener('collide', (e) => this.onCollide(e));
    }

    onCollide(e){
        const other = e.body;
        const hitBall = this.game.balls.find(b => b.rigidBody === other && b !== this);

        if (hitBall && this.firstContactId === null) this.firstContactId = hitBall.id;

        if (this.spinArmed && hitBall){
            // The event fires before the solve, so this is the true incoming velocity.
            const v = this.rigidBody.velocity;
            const speed = Math.hypot(v.x, v.z);
            if (speed < 0.02) return;
            this.spinArmed = false; // only the first object ball sets the outcome

            const dirX = v.x / speed, dirZ = v.z / speed;
            this.shotDir.set(dirX, 0, dirZ);
            const p = this.rigidBody.position;
            let nx = other.position.x - p.x, nz = other.position.z - p.z;
            const nLen = Math.hypot(nx, nz) || 1;
            nx /= nLen; nz /= nLen;
            const cosT = Math.max(0, nx * dirX + nz * dirZ);

            // The object ball takes (1+e)/2 of the closing speed along the line
            // of centres; the rest passes through and grips to SLIDE_GRIP.
            const ov = other.velocity;
            const rest = this.game.world.defaultContactMaterial.restitution;
            const closing = Math.max(0, (v.x - ov.x) * nx + (v.z - ov.z) * nz);
            const j = 0.5 * (1 + rest) * closing;
            const outX = (v.x - j * nx) * SLIDE_GRIP;
            const outZ = (v.z - j * nz) * SLIDE_GRIP;
            this.contactOut = { x: outX, z: outZ };

            // Spin survives the impact at any cut, less the rub, and converts at
            // ROLL_GAIN, capped so follow and draw don't grow with power.
            const wR = Ball.impactSpin(this.spinRatio, speed, cosT, rest) * speed;
            this.fdTangent = outX * dirX + outZ * dirZ;
            this.fdPerp = outZ * dirX - outX * dirZ;
            this.fdSpin = Math.max(-SPIN_CAP, Math.min(SPIN_CAP, ROLL_GAIN * wR));
            this.followDrawDelay = GRAB_DELAY;
            this.followDrawTimer = SLIP_TIME;
            this.followDrawActive = true;

            // The model owns the cue's spin from here. Wipe the engine's rolling
            // spin (keep side english), or floor friction turns it back into
            // forward speed and hard stuns follow. Done before the solve, which
            // the object ball's pace is calibrated on.
            const av = this.rigidBody.angularVelocity;
            av.x = 0;
            av.z = 0;
        } else if (this.followDrawActive &&
                   (hitBall || (other.material && other.material.name === 'wallMaterial'))){
            // A cushion or a second ball mid-screw: back to plain physics.
            this.followDrawActive = false;
        }
    }

    /** Ease the cue's velocity toward the post-contact target at SLIP_ACCEL,
        so follow and draw build up instead of snapping. For the first
        GRAB_DELAY only the stun part is chased, so a screw shot visibly checks
        up first. The sideways part is held too, so spin bends the cue off the
        tangent line instead of the engine's grip deciding the angle. */
    updateFollowDraw(dt){
        if (!this.followDrawActive) return;
        this.followDrawTimer -= dt;
        this.followDrawDelay -= dt;

        const dx = this.shotDir.x, dz = this.shotDir.z;
        const target = this.fdTangent + (this.followDrawDelay <= 0 ? this.fdSpin : 0);
        const finalTarget = this.fdTangent + this.fdSpin;

        const v = this.rigidBody.velocity;
        const diffA = target - (v.x * dx + v.z * dz);
        const diffP = this.fdPerp - (v.z * dx - v.x * dz);
        const diff = Math.hypot(diffA, diffP);

        // A stop keeps braking for the whole slip time so the cue can't creep;
        // follow and draw hand back once they reach their target. The tolerance
        // is tight because a soft screw from close in only wants ~0.07 m/s.
        const isStop = Math.hypot(finalTarget, this.fdPerp) < 0.05;
        if (this.followDrawTimer <= 0 ||
            (!isStop && this.followDrawDelay <= 0 && diff < 0.01)){
            this.followDrawActive = false;
            return;
        }
        if (diff < 1e-6) return;

        // (along, across) back to table axes; across is (-dz, dx).
        const k = Math.min(diff, SLIP_ACCEL * dt) / diff;
        v.x += (diffA * dx - diffP * dz) * k;
        v.z += (diffA * dz + diffP * dx) * k;
        this.rigidBody.wakeUp();
    }

    setSpin(x, y){
        this.spin.x = Math.max(-1, Math.min(1, x));
        this.spin.y = Math.max(-1, Math.min(1, y));
    }

    /** The body can't carry the modelled top/back spin, so overlay it on the
        mesh: before contact the spin's difference from natural roll, after it
        the spin still waiting to convert. Kept in its own quaternion because
        Ball.update rewrites the mesh pose every frame. */
    applyVisualSpin(dt){
        const v = this.rigidBody.velocity;
        const speed = Math.hypot(v.x, v.z);
        let omega = 0, dirX = 0, dirZ = 0;

        if (this.spinArmed && speed > 0.05){
            dirX = v.x / speed; dirZ = v.z / speed;
            omega = (this.spinRatio - 1) * speed / Ball.RADIUS;
        } else if (this.followDrawActive){
            dirX = this.shotDir.x; dirZ = this.shotDir.z;
            const along = v.x * dirX + v.z * dirZ;
            // Remaining slip; 3.5 undoes the 2/7 conversion.
            omega = (this.fdTangent + this.fdSpin - along) * 3.5 / Ball.RADIUS;
        }

        if (omega !== 0){
            omega = Math.max(-40, Math.min(40, omega)); // no strobing at render rates
            // Forward roll for travel along (dirX, dirZ) is about (dirZ, 0, -dirX).
            this.tmpVec.set(dirZ, 0, -dirX);
            this.tmpQuat.setFromAxisAngle(this.tmpVec, omega * dt);
            this.spinOverlay.premultiply(this.tmpQuat);
        }

        this.mesh.quaternion.premultiply(this.spinOverlay);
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

    /** One fixed physics substep: settle the impact, brake on the cloth, erode
        the travelling spin and ease the follow/draw. */
    stepPhysics(dt){
        // The first object contact was just solved. cannon resolves the impact
        // and the near-rigid cloth grip in one solve, and depending on overlap
        // depth throws a stunned cue ball BACK at up to 0.8 m/s, so replace the
        // cue's result with the real one, rolling at the gripped velocity.
        if (this.contactOut){
            const v = this.rigidBody.velocity, av = this.rigidBody.angularVelocity;
            v.x = this.contactOut.x;
            v.z = this.contactOut.z;
            av.x = v.z / Ball.RADIUS;
            av.z = -v.x / Ball.RADIUS;
            this.contactOut = null;
        }

        super.stepPhysics(dt);

        // Travelling spin erodes toward natural roll at a fixed surface rate,
        // so it lasts longer on a hard shot.
        if (this.spinArmed && this.spinRatio !== 1){
            const v = this.rigidBody.velocity;
            const speed = Math.hypot(v.x, v.z);
            if (speed > 0.05){
                const erode = SLIP_DECEL * dt / speed;
                this.spinRatio = this.spinRatio < 1
                    ? Math.min(1, this.spinRatio + erode)
                    : Math.max(1, this.spinRatio - erode);
            }
        }

        this.updateFollowDraw(dt);
    }

    update(dt){
        super.update(dt);

        // Clamped so a long-hidden tab doesn't strobe the texture on return.
        this.applyVisualSpin(Math.min(dt || 1 / 60, 0.05));

        if (this.rigidBody.sleepState === CANNON.Body.SLEEPING) this.updateGuideLine();
        else this.hideGuides();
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
        if (isCloth() && this.spin.x){
            // Side spin squirts the ball off the cue line (to the left of the
            // aim for right spin); the guide shows where the ball goes.
            const al = squirtAngle(this.spin.x * CLOTH_TIP), c = Math.cos(al), s = Math.sin(al);
            [dx, dz] = [dx * c + dz * s, dz * c - dx * s];
            this.guideLine.rotation.y = Math.atan2(-dx, -dz);
        }
        const D = Ball.RADIUS * 2;
        const hit = this.sweepFirst(dx, dz);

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
                const phi = side * Ball.throwDeg(Math.acos(cutCos) * 180 / Math.PI, 1.5) * Math.PI / 180;
                const cp = Math.cos(phi), sp = Math.sin(phi);
                const twx = ux * cp - uz * sp;
                uz = ux * sp + uz * cp;
                ux = twx;

                this.targetLine.position.set(cx, Ball.RADIUS, cz);
                this.targetLine.rotation.y = Math.atan2(-ux, -uz);

                let len = 1.0;
                if (this.game.edges){
                    this.tmpVec.set(ux, 0, uz);
                    this.raycaster.set(this.targetLine.position, this.tmpVec);
                    const hits = this.raycaster.intersectObject(this.game.edges);
                    if (hits.length > 0) len = hits[0].distance;
                }
                this.targetLine.scale.z = len;
                this.setLineDashScale(this.targetLine);
                this.targetLine.visible = true;
            } else {
                this.targetLine.visible = false;
            }
        } else {
            if (this.game.edges){
                this.raycaster.set(origin, this.tmpVec.set(dx, 0, dz));
                const hits = this.raycaster.intersectObject(this.game.edges);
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

        if (isCloth()){
            // New physics: the tip's real contact point sets speed and spin,
            // and side spin squirts the ball off the cue line (Cloth.strike).
            const { v, w } = strike(dir, strength, this.spin.x, this.spin.y, elevation);
            this.rigidBody.velocity.set(v.x, 0, v.z);
            this.rigidBody.angularVelocity.set(w.x, w.y, w.z);
            this.firstContactId = null;
            this.shotDir.copy(dir);
            this.spinRatio = 1;
            this.spinArmed = false;
            this.followDrawActive = false;
            this.contactOut = null;
            return;
        }

        // A jacked-up cue drives part of the stroke down into the cloth.
        const impulse = new CANNON.Vec3();
        dir.scale(strength * Math.cos(elevation), impulse);

        // Only side english goes in as real spin (a horizontal tip offset);
        // follow and draw are modelled at contact instead.
        const offsetR = MAX_TIP * Ball.RADIUS;
        const right = new CANNON.Vec3(-dir.z, 0, dir.x); // shot direction turned +90°
        const offset = new CANNON.Vec3(right.x * this.spin.x * offsetR, 0, right.z * this.spin.x * offsetR);
        this.rigidBody.applyImpulse(impulse, offset);

        this.firstContactId = null;
        this.shotDir.copy(dir);
        this.spinRatio = TIP_K * this.spin.y;
        this.spinArmed = true;
        this.followDrawActive = false;
        this.contactOut = null;
    }

    /** Strike along an explicit table-plane direction (AI, shadow simulation). */
    hitDir(dir, strength, elevation = 0){
        this.forward.set(dir.x, 0, dir.z).normalize();
        this.hit(strength, elevation);
    }

    /** Scratched: back to the head spot, at rest. */
    onEnterHole(){
        const v = this.rigidBody.velocity;
        if (this.game.sound && !this.game.simEvents) this.game.sound.pocket(Math.hypot(v.x, v.y, v.z));

        this.rigidBody.velocity = new CANNON.Vec3(0);
        this.rigidBody.angularVelocity = new CANNON.Vec3(0);
        this.rigidBody.position.copy(this.startPosition);
        this.spinArmed = false;
        this.followDrawActive = false;
        this.contactOut = null;
        this.spinRatio = 1;
        this.game.updateUI({ event: 'whitedrop' });
    }
}

export { WhiteBall };
