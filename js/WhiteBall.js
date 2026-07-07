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

        game.scene.add(this.targetLine);

        this.dot = this.createIntersectionDot();
        game.scene.add(this.dot);

        this.raycaster = new THREE.Raycaster();

        this.tmpVec = new THREE.Vector3();

        this.game = game;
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

    update(dt) {
        super.update(dt);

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

    updateGuideLine() {
        if (this.game.gameState.state !== 'playing' || (this.game.freeCam && this.game.freeCam.enabled)){
            this.guideLine.visible = false;
            this.targetLine.visible = false;
            this.dot.visible = false;
            return;
        }

        const angle = this.game.controls.getAzimuthalAngle();

        this.guideLine.position.copy(this.mesh.position);
        this.guideLine.rotation.y = angle;
        this.guideLine.visible = true;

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

        let bestT = Infinity;
        let hitBall = null;

        for (const ball of this.game.balls){
            if (ball === this || ball.fallen) continue;
            const wx = ball.mesh.position.x - origin.x;
            const wz = ball.mesh.position.z - origin.z;
            const proj = wx * dx + wz * dz;
            if (proj <= 0) continue;
            const perpSq = wx * wx + wz * wz - proj * proj;
            if (perpSq >= D * D) continue;
            const t = proj - Math.sqrt(D * D - perpSq);
            if (t < bestT){
                bestT = t;
                hitBall = ball;
            }
        }

        if (hitBall){
            this.guideLine.scale.z = bestT;

            // Ghost ball center at the moment of contact
            const gx = origin.x + dx * bestT;
            const gz = origin.z + dz * bestT;
            const cx = hitBall.mesh.position.x;
            const cz = hitBall.mesh.position.z;

            // Contact point is midway between ghost center and ball center
            this.dot.position.set((gx + cx) / 2, Ball.RADIUS, (gz + cz) / 2);
            this.dot.visible = true;

            if (this.showTargetLine){
                // The object ball departs along the line ghost-center -> ball-center
                const ux = (cx - gx) / D;
                const uz = (cz - gz) / D;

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

    hit(strength) {
        this.rigidBody.wakeUp();

        const impulse = new CANNON.Vec3();
        impulse.copy(this.forward);
        impulse.y = 0;
        impulse.normalize();
        impulse.scale(strength, impulse);
        this.rigidBody.applyImpulse(impulse, new CANNON.Vec3());
    }

    //Resets the position to this.startPosition
    onEnterHole() {
        this.rigidBody.velocity = new CANNON.Vec3(0);
        this.rigidBody.angularVelocity = new CANNON.Vec3(0);
        this.rigidBody.position.copy(this.startPosition);
        this.game.updateUI({ event:'whitedrop' });
    }
}

export { WhiteBall };
