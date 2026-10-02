import { Ball } from './Ball.js';

import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';

class WhiteBall extends Ball{
    constructor(game, x, z){
        super(game, x, z);

        this.forward = new THREE.Vector3();

        this.guideLine = this.createLine(0xffffff);
        game.scene.add(this.guideLine);

        // Projected path of the object ball after impact (toggle with T)
        this.targetLine = this.createLine(0x66ff88);
        this.showTargetLine = true;

        // Line from the cue ball to first contact (independently toggleable
        // in cue-stick mode, where the stick itself is the primary aim).
        this.showGuideLine = true;

        game.scene.add(this.targetLine);

        this.dot = this.createIntersectionDot();
        game.scene.add(this.dot);

        this.raycaster = new THREE.Raycaster();

        this.tmpVec = new THREE.Vector3();
        this.tmpQuat = new THREE.Quaternion();
        this.spinOverlay = new THREE.Quaternion();

        // Contact point for the next strike, as a fraction (-1..1) of the ball
        // radius. y = vertical (follow / draw), x = horizontal (side english).
        // (0,0) is a dead-centre hit and behaves exactly as before.
        this.spin = { x: 0, y: 0 };

        // Follow / draw model. cannon-es can't carry real top/back spin through
        // a shot (its friction solver kills backspin in a few cm and wipes spin
        // on contact), so the vertical tip contact is modelled by hand the way
        // the real thing works:
        //
        //   1. At the strike, the tip offset sets the surface slip u = ωR − v.
        //      Centre ball starts sliding (u = −v); above centre less so or
        //      overspinning; below centre with backspin.
        //   2. While the cue travels, cloth sliding friction erodes u toward 0
        //      (natural roll) at a constant rate — so draw dies with distance,
        //      and a long centre-ball shot arrives *rolling*, not sliding.
        //   3. At first object-ball contact, the cue keeps what a real impact
        //      leaves it — the tangent-line velocity (all but (1−e)/2 of the
        //      closing speed goes to the object ball) — and its spin, which
        //      the impact doesn't touch at any cut angle. Once the cloth grips,
        //      that velocity rolls on at 5/7 and the spin, less what the rub
        //      against the object ball takes, adds 2/7·ωR along the travel
        //      line (the standard sliding-to-rolling result). Stun
        //      = dead stop straight in, square off the tangent line on a cut;
        //      centre far = follow; max draw ≈ half the impact speed.
        this.shotDir = new CANNON.Vec3(1, 0, 0); // travel dir at impact (follow/draw axis)
        this.spinArmed = false;        // waiting for this shot's first object contact
        this.followDrawActive = false; // currently easing the cue toward its target
        this.fdTangent = 0;            // m/s along shotDir surviving the cut (stun part)
        this.fdPerp = 0;               // m/s across shotDir — the tangent line's sideways part
        this.fdSpin = 0;               // m/s along shotDir added by spin (+follow, -draw)
        this.contactOut = null;        // stun velocity to set once the impact has been solved
        this.followDrawDelay = 0;      // grab delay: stun shows first, then spin bites
        this.spinRatio = 1;            // ωR / v along the shot line (1 = natural roll)

        this.SPIN_RATIO = 2.5;         // ωR per unit v per unit tip offset (solid sphere)
        this.MAX_TIP = 0.7;            // max vertical tip offset as a fraction of R
        this.ROLL_GAIN = 2 / 7;        // spin-to-velocity conversion once the cloth grips
        this.SLIDE_GRIP = 5 / 7;       // a spinless sliding ball rolls on at 5/7 of its speed
        this.SPIN_CAP = 1.2;           // m/s ceiling on the spin contribution — keeps hard
                                       // shots from slingshotting the cue around the table
        this.SLIP_DECEL = 5.0;         // m/s² sliding friction eroding spin toward natural roll
        this.SLIP_ACCEL = 4.0;         // m/s² the cloth accelerates the cue after contact
        this.SLIP_TIME = 0.7;          // max seconds — the grab finishes near the contact
                                       // point instead of steering the cue downstream
        this.GRAB_DELAY = 0.12;        // s of pure stun before the spin term kicks in

        this.rigidBody.addEventListener('collide', (e) => this.onCollide(e));

        // First object ball touched since the last strike — the foul judge
        // (wrong ball first / hit nothing) reads this after the table settles.
        this.firstContactId = null;

        this.game = game;
    }

    onCollide(e){
        const other = e.body;
        const hitBall = this.game.balls.find(b => b.rigidBody === other && b !== this);
        const isObjectBall = !!hitBall;

        if (hitBall && this.firstContactId === null) this.firstContactId = hitBall.id;

        if (this.spinArmed && isObjectBall){
            // Read now — the event fires before the solver, so velocity is the
            // true incoming speed (the energy budget for everything after).
            const v = this.rigidBody.velocity;
            const speed = Math.hypot(v.x, v.z);
            if (speed < 0.02) return;

            this.spinArmed = false; // only the first object ball sets the outcome

            // Travel direction at impact (not the original aim — the cue may
            // have clipped a cushion first). This is the axis follow/draw and
            // the surviving tangential motion act along.
            const dirX = v.x / speed, dirZ = v.z / speed;
            this.shotDir.set(dirX, 0, dirZ);

            // Hit fullness from the line of centres: cosθ = 1 full ball,
            // -> 0 the thinnest of cuts.
            const p = this.rigidBody.position;
            let nx = other.position.x - p.x, nz = other.position.z - p.z;
            const nLen = Math.hypot(nx, nz) || 1;
            nx /= nLen; nz /= nLen;
            const cosT = Math.max(0, nx * dirX + nz * dirZ);

            // What a real impact leaves the cue with: the object ball takes
            // (1+e)/2 of the closing speed along the line of centres, the
            // tangential part passes straight through. Once the cloth grips,
            // that rolls on at SLIDE_GRIP — across the shot line as well as
            // along it, so a stun on a cut leaves square along the tangent line.
            const ov = other.velocity;
            const rest = this.game.world.defaultContactMaterial.restitution;
            const closing = Math.max(0, (v.x - ov.x) * nx + (v.z - ov.z) * nz);
            const j = 0.5 * (1 + rest) * closing;
            const outX = (v.x - j * nx) * this.SLIDE_GRIP;
            const outZ = (v.z - j * nz) * this.SLIDE_GRIP;
            this.contactOut = { x: outX, z: outZ };

            // Spin at impact: the ratio the stroke set, eroded toward natural
            // roll during travel, less what the rub against the object ball
            // takes (Ball.impactSpin). What's left converts in full at any cut
            // angle. Capped so follow and draw stay a positional tool at any
            // power — it can never exceed half the impact speed (energy sanity)
            // nor the flat SPIN_CAP.
            const wR = Ball.impactSpin(this.spinRatio, speed, cosT, rest) * speed;
            const spinTerm = this.ROLL_GAIN * wR;

            // The stun part (instant, it's just the collision geometry) + the
            // spin term, which bites after a short grab delay.
            this.fdTangent = outX * dirX + outZ * dirZ;
            this.fdPerp = outZ * dirX - outX * dirZ;
            this.fdSpin = Math.max(-this.SPIN_CAP, Math.min(this.SPIN_CAP, spinTerm));
            this.followDrawDelay = this.GRAB_DELAY;
            this.followDrawTimer = this.SLIP_TIME;
            this.followDrawActive = true;

            // Our model owns the cue's follow/draw from here. Wipe the engine's
            // own rolling spin (keep side english about y) — otherwise the floor
            // friction converts it back into forward speed after the brake ends
            // and every hard stun turns into a phantom follow. This runs before
            // the solve, which the object ball's pace is calibrated on; the
            // cue's own result is then set after it (contactOut, stepPhysics).
            const av = this.rigidBody.angularVelocity;
            av.x = 0;
            av.z = 0;
        } else if (this.followDrawActive &&
                   (isObjectBall || (other.material && other.material.name === 'wallMaterial'))){
            // Hit a cushion or a second ball mid-screw — hand back to normal
            // physics; easing back to the old target after another collision
            // would inject energy the shot no longer has. (The floor also fires
            // collide events; those must NOT cancel the screw.)
            this.followDrawActive = false;
        }
    }

    /** Ease the cue's velocity toward the follow/draw target at a fixed
        acceleration, so it builds up smoothly instead of snapping. Runs only
        for the slip duration set at contact. For the first GRAB_DELAY seconds
        only the stun (tangent-line) part is chased, so a screw shot visibly
        checks up before the spin takes it back — like the real thing. The
        sideways part is held too, so the spin bends the cue off the tangent
        line instead of the engine's own grip deciding the angle. */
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

        // A stop (target ~0) keeps braking for the full slip time so the cue
        // can't creep forward; follow/draw hand back to natural rolling as soon
        // as they've built up to their target. The hand-back tolerance is
        // tight: at 0.05 m/s a soft screw from close in (target ~0.07 m/s)
        // was handed back before it had drawn at all.
        const isStop = Math.hypot(finalTarget, this.fdPerp) < 0.05;
        if (this.followDrawTimer <= 0 ||
            (!isStop && this.followDrawDelay <= 0 && diff < 0.01)){
            this.followDrawActive = false;
            return;
        }
        if (diff < 1e-6) return;

        // Back from (along, across) to table axes; across is (-dz, dx).
        const k = Math.min(diff, this.SLIP_ACCEL * dt) / diff;
        v.x += (diffA * dx - diffP * dz) * k;
        v.z += (diffA * dz + diffP * dx) * k;
        this.rigidBody.wakeUp();
    }

    setSpin(x, y){
        this.spin.x = Math.max(-1, Math.min(1, x));
        this.spin.y = Math.max(-1, Math.min(1, y));
    }

    /** The physics body can't carry the modelled top/back spin, so the mesh
        would slide dead-faced and then reverse — which reads as fake. Overlay
        the slip spin on the mesh only: before contact, the difference between
        the modelled spin and natural roll; after contact, the spin still
        waiting to be converted into follow/draw, unwinding as it converts.
        The overlay accumulates in its own quaternion because super.update()
        rewrites the mesh orientation from the body every frame. */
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
            // Remaining slip: 7/2 is the inverse of the 2/7 conversion gain.
            omega = (this.fdTangent + this.fdSpin - along) * 3.5 / Ball.RADIUS;
        }

        if (omega !== 0){
            // Cap so the texture doesn't strobe at render rates.
            omega = Math.max(-40, Math.min(40, omega));
            // Forward roll for travel along (dirX, dirZ) is about (dirZ, 0, -dirX).
            this.tmpVec.set(dirZ, 0, -dirX);
            this.tmpQuat.setFromAxisAngle(this.tmpVec, omega * dt);
            this.spinOverlay.premultiply(this.tmpQuat);
        }

        this.mesh.quaternion.premultiply(this.spinOverlay);
    }

    createLine(color) {
        const points = [];
        points.push( new THREE.Vector3( 0, 0, 0 ) );
        points.push( new THREE.Vector3( 0, 0, -1 ) );

        const geometry = new THREE.BufferGeometry().setFromPoints( points );

        const material = new THREE.LineDashedMaterial( { color, dashSize: 0.05, gapSize: 0.05, linewidth: 1 } )

        const line = new THREE.Line(geometry, material);

        line.scale.z = 3;
        line.visible = false;

        line.computeLineDistances();

        return line;
    }

    createIntersectionDot() {
        const geometry = new THREE.SphereBufferGeometry(0.005, 8, 8);
        const material = new THREE.MeshBasicMaterial({opacity: 0.8, transparent: true, color: 0xcccc00});
        return new THREE.Mesh(geometry, material);
    }

    /** Physics-model advance for the cue ball. Runs once per FIXED physics
        substep (from Game's step loop) alongside the base cloth braking, so
        spin erosion and follow/draw play out on simulated time — identical at
        any frame rate, unaffected by lag. dt is always the fixed step. */
    stepPhysics(dt){
        // The first object contact was just solved: replace the cue's result
        // with the real one (see onCollide). cannon resolves the impact and its
        // near-rigid cloth grip in the same solve, and depending on how deep
        // the balls overlap when the contact is found it throws a stunned cue
        // ball BACK at up to 0.8 m/s and loses a third of the momentum. Set it
        // already rolling at the gripped velocity so the cloth has nothing left
        // to correct.
        if (this.contactOut){
            const v = this.rigidBody.velocity, av = this.rigidBody.angularVelocity;
            v.x = this.contactOut.x;
            v.z = this.contactOut.z;
            av.x = v.z / Ball.RADIUS;
            av.z = -v.x / Ball.RADIUS;
            this.contactOut = null;
        }

        super.stepPhysics(dt);

        // Cloth sliding friction pulls the spin ratio toward natural roll (1)
        // while the cue travels — this is what makes draw fade with distance
        // (and with soft shots) and long centre-ball shots arrive rolling.
        // The erosion is a fixed surface-speed rate, so it takes longer to eat
        // through the slip of a hard shot (draw carries further with power).
        if (this.spinArmed && this.spinRatio !== 1){
            const v = this.rigidBody.velocity;
            const speed = Math.hypot(v.x, v.z);
            if (speed > 0.05){
                const erode = this.SLIP_DECEL * dt / speed;
                this.spinRatio = this.spinRatio < 1
                    ? Math.min(1, this.spinRatio + erode)
                    : Math.max(1, this.spinRatio - erode);
            }
        }

        this.updateFollowDraw(dt);
    }

    update(dt) {
        super.update(dt);

        // Visual-only spin overlay, kept per rendered frame (clamped like before
        // so a long-hidden tab doesn't strobe the texture on return).
        this.applyVisualSpin(Math.min(dt || 1 / 60, 0.05));

        //update the aiming guides if we're not moving
        if (this.rigidBody.sleepState == CANNON.Body.SLEEPING) {
            this.updateGuideLine();
        } else {
            this.guideLine.visible = false;
            this.targetLine.visible = false;
            this.dot.visible = false;
        }
    }

    setLineDashScale(line){
        line.material.gapSize = 0.05 / line.scale.z;
        line.material.dashSize = 0.05 / line.scale.z;
    }

    /** The first ball a full-width cue ball would meet travelling along
        (dx, dz) from where it sits, and how far its centre travels to get
        there — the ghost-ball distance. Null with nothing in the way. */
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

    updateGuideLine() {
        // canShoot also covers the tail of a match shot: the cue ball can be
        // asleep while the referee waits for the rest of the table to settle,
        // and the aim guides must not flash back on before the turn is decided.
        if (!this.game.gameState.canShoot){
            this.guideLine.visible = false;
            this.targetLine.visible = false;
            this.dot.visible = false;
            return;
        }

        const angle = this.game.aimAngle();

        this.guideLine.position.copy(this.mesh.position);
        this.guideLine.rotation.y = angle;
        this.guideLine.visible = this.showGuideLine;

        this.guideLine.getWorldDirection(this.forward);
        this.forward.negate();
        this.forward.y = 0;
        this.forward.normalize();

        // Ghost-ball sweep: find the first ball the (full-width) cue ball
        // would contact travelling along this.forward. A plain center-line
        // raycast misses glancing hits and puts the dot in the wrong place.
        const origin = this.mesh.position;
        const dx = this.forward.x, dz = this.forward.z;
        const D = Ball.RADIUS * 2;

        const hit = this.sweepFirst(dx, dz);
        const bestT = hit ? hit.t : Infinity;
        const hitBall = hit ? hit.ball : null;

        if (hitBall){
            this.guideLine.scale.z = bestT;

            // Ghost ball center at the moment of contact
            const gx = origin.x + dx * bestT;
            const gz = origin.z + dz * bestT;
            const cx = hitBall.mesh.position.x;
            const cz = hitBall.mesh.position.z;

            // Contact point is midway between ghost center and ball center
            this.dot.position.set((gx + cx) / 2, Ball.RADIUS, (gz + cz) / 2);
            this.dot.visible = this.showGuideLine;

            if (this.showTargetLine){
                // The object ball departs along the line ghost-center -> ball-center,
                // rotated by the engine's collision throw so the line shows where
                // it will actually go (AimAssist compensates with the same curve).
                let ux = (cx - gx) / D;
                let uz = (cz - gz) / D;
                const cutCos = Math.max(-1, Math.min(1, dx * ux + dz * uz));
                const side = -Math.sign(dx * uz - dz * ux) || 0;
                // Strength isn't known while aiming; assume typical pot pace.
                const phi = side * Ball.throwDeg(Math.acos(cutCos) * 180 / Math.PI, 1.5) * Math.PI / 180;
                const cp = Math.cos(phi), sp = Math.sin(phi);
                const twx = ux * cp - uz * sp;
                uz = ux * sp + uz * cp;
                ux = twx;

                this.targetLine.position.set(cx, Ball.RADIUS, cz);
                this.targetLine.rotation.y = Math.atan2(-ux, -uz);

                // Extend the line until it reaches a cushion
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
            // Nothing in the way — run the guide out to the cushion
            if (this.game.edges){
                this.raycaster.set(origin, this.forward);
                const hits = this.raycaster.intersectObject(this.game.edges);
                if (hits.length > 0) this.guideLine.scale.z = hits[0].distance;
            }
            this.dot.visible = false;
            this.targetLine.visible = false;
        }

        this.setLineDashScale(this.guideLine);
    }

    hit(strength, elevation = 0) {
        this.rigidBody.wakeUp();

        // Shot direction, flattened to the table plane.
        const dir = new CANNON.Vec3(this.forward.x, 0, this.forward.z);
        dir.normalize();

        // An elevated (jacked-up) cue drives part of the stroke down into the
        // cloth instead of forward, so the useful impulse shrinks.
        const impulse = new CANNON.Vec3();
        dir.scale(strength * Math.cos(elevation), impulse);

        // Only side english is applied as real spin at strike (a horizontal tip
        // offset), because that spin about the vertical axis survives to affect
        // cushion rebounds. Vertical (follow/draw) spin is NOT applied here — the
        // engine would just destroy it during travel — it is modelled at contact
        // instead (see onCollide / updateFollowDraw).
        const R = Ball.RADIUS;
        const MAX_OFFSET = 0.7 * R; // past this a real cue would miscue
        const right = new CANNON.Vec3(-dir.z, 0, dir.x); // shot dir rotated +90°
        const offset = new CANNON.Vec3(
            right.x * this.spin.x * MAX_OFFSET,
            0,
            right.z * this.spin.x * MAX_OFFSET
        );

        this.rigidBody.applyImpulse(impulse, offset);

        // Arm the follow/stop/draw for this shot's first object-ball contact.
        // The vertical tip offset sets the initial ωR/v ratio: centre = 0
        // (sliding, no spin), top = up to +1.75 (overspin), bottom = backspin.
        this.firstContactId = null;
        this.shotDir.copy(dir);
        this.spinRatio = this.SPIN_RATIO * this.MAX_TIP * this.spin.y;
        this.spinArmed = true;
        this.followDrawActive = false;
        this.contactOut = null;
    }

    /** Strike along an explicit table-plane direction (the AI's stroke),
        instead of the camera-derived forward vector the player aims with. */
    hitDir(dir, strength, elevation = 0){
        this.forward.set(dir.x, 0, dir.z).normalize();
        this.hit(strength, elevation);
    }

    //Resets the position to this.startPosition
    onEnterHole() {
        const v = this.rigidBody.velocity;
        if (this.game.sound && !this.game.simEvents) this.game.sound.pocket(Math.hypot(v.x, v.y, v.z));

        this.rigidBody.velocity = new CANNON.Vec3(0);
        this.rigidBody.angularVelocity = new CANNON.Vec3(0);
        this.rigidBody.position.copy(this.startPosition);
        this.spinArmed = false;
        this.followDrawActive = false;
        this.contactOut = null;
        this.spinRatio = 1;
        this.game.updateUI({ event:'whitedrop' });
    }
}

export { WhiteBall };
