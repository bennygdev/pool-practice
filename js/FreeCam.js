import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from './Ball.js';
import { WALL_X, WALL_Z } from './AimAssist.js';

const UP = new THREE.Vector3(0, 1, 0);
const MAX_PITCH = Math.PI / 2 - 0.05;

/**
 * Free-fly camera + ball-in-hand placement.
 *
 * While enabled the OrbitControls are switched off and the camera is driven
 * directly: WASD / arrow keys (or the on-screen pad) fly it around, dragging on
 * empty space looks around, and pressing-and-dragging the cue ball slides it to
 * a new spot on the table. Pointer events are used throughout so mouse, touch
 * and pen all work the same way.
 */
class FreeCam {
    constructor(game) {
        this.game = game;
        this.camera = game.camera;
        this.dom = game.renderer.domElement;
        this.enabled = false;

        // movement flags: forward/back/left/right/up/down
        this.move = { f: 0, b: 0, l: 0, r: 0, u: 0, d: 0 };
        this.speed = 1.1;        // metres / second
        this.lookSpeed = 0.0026; // radians / pixel

        this.lookPointer = null; // pointerId currently looking around
        this.ballPointer = null; // pointerId currently dragging a ball
        this.dragBall = null;    // the ball being dragged (cue ball by default)
        // Ball-setup mode: drag ANY ball on the table, not just the cue ball.
        this.placeAnyBall = false;
        // Manual-cue mode: the cam is for walking the shot, and repositioning
        // the cue ball is only legal when it would be anyway (practice, or
        // ball in hand after a foul).
        this.manualCue = false;
        this.lastX = 0;
        this.lastY = 0;

        this.raycaster = new THREE.Raycaster();
        // Horizontal plane through the ball centre, used to project the pointer
        // onto the table when repositioning the cue ball.
        this.plane = new THREE.Plane(UP.clone(), -Ball.RADIUS);
        this.hit = new THREE.Vector3();
        this.ndc = new THREE.Vector2();

        // Keep the ball centre inside the cushions — right up to the measured
        // wall-contact lines, so it can be frozen against any cushion.
        this.xLimit = WALL_X;
        this.zLimit = WALL_Z;

        this._onDown = this.onPointerDown.bind(this);
        this._onMove = this.onPointerMove.bind(this);
        this._onUp = this.onPointerUp.bind(this);
        this._onWheel = this.onWheel.bind(this);
    }

    enable() {
        if (this.enabled) return;
        this.enabled = true;
        this.game.controls.enabled = false;
        this.dom.addEventListener('pointerdown', this._onDown);
        window.addEventListener('pointermove', this._onMove);
        window.addEventListener('pointerup', this._onUp);
        this.dom.addEventListener('wheel', this._onWheel, { passive: false });
    }

    disable() {
        if (!this.enabled) return;
        this.enabled = false;
        this.move = { f: 0, b: 0, l: 0, r: 0, u: 0, d: 0 };
        this.lookPointer = this.ballPointer = null;
        this.dragBall = null;
        this.dom.removeEventListener('pointerdown', this._onDown);
        window.removeEventListener('pointermove', this._onMove);
        window.removeEventListener('pointerup', this._onUp);
        this.dom.removeEventListener('wheel', this._onWheel);

        // Hand control back to the orbit camera, re-centred on the cue ball.
        const c = this.game.controls;
        c.enabled = true;
        c.target.copy(this.game.cueball.mesh.position);
        c.update();
    }

    setNdc(e) {
        this.ndc.x = (e.clientX / window.innerWidth) * 2 - 1;
        this.ndc.y = -(e.clientY / window.innerHeight) * 2 + 1;
    }

    /** The ball under the pointer, or null. In ball-setup mode any on-table
        ball can be grabbed; otherwise only the cue ball (ball in hand). */
    pickBall(e) {
        if (this.manualCue && !this.placeAnyBall) {
            const mm = this.game.gameState && this.game.gameState.matchManager;
            if (mm && mm.active && !mm.playerPlacing) return null;
        }
        this.setNdc(e);
        this.raycaster.setFromCamera(this.ndc, this.camera);
        if (this.placeAnyBall) {
            const meshes = this.game.balls.filter(b => b.onTable && !b.fallen).map(b => b.mesh);
            const hits = this.raycaster.intersectObjects(meshes);
            if (!hits.length) return null;
            return this.game.balls.find(b => b.mesh === hits[0].object) || null;
        }
        return this.raycaster.intersectObject(this.game.cueball.mesh).length > 0
            ? this.game.cueball : null;
    }

    onPointerDown(e) {
        if (e.target.closest('button')) return; // let UI buttons work
        const ball = this.ballPointer === null ? this.pickBall(e) : null;
        if (ball) {
            this.ballPointer = e.pointerId;
            this.dragBall = ball;
            this.moveBallTo(e);
        } else if (this.lookPointer === null) {
            this.lookPointer = e.pointerId;
            this.lastX = e.clientX;
            this.lastY = e.clientY;
        }
    }

    onPointerMove(e) {
        if (e.pointerId === this.ballPointer) {
            this.moveBallTo(e);
        } else if (e.pointerId === this.lookPointer) {
            const dx = e.clientX - this.lastX;
            const dy = e.clientY - this.lastY;
            this.lastX = e.clientX;
            this.lastY = e.clientY;

            const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
            euler.y -= dx * this.lookSpeed;
            euler.x -= dy * this.lookSpeed;
            euler.x = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, euler.x));
            euler.z = 0;
            this.camera.quaternion.setFromEuler(euler);
        }
    }

    onPointerUp(e) {
        if (e.pointerId === this.ballPointer) { this.ballPointer = null; this.dragBall = null; }
        if (e.pointerId === this.lookPointer) this.lookPointer = null;
    }

    /** Slide the ball being dragged to wherever the pointer projects onto the
        table. Spots inside another ball are skipped so it can't be wedged. */
    moveBallTo(e) {
        this.setNdc(e);
        this.raycaster.setFromCamera(this.ndc, this.camera);
        if (!this.raycaster.ray.intersectPlane(this.plane, this.hit)) return;

        const x = Math.max(-this.xLimit, Math.min(this.xLimit, this.hit.x));
        const z = Math.max(-this.zLimit, Math.min(this.zLimit, this.hit.z));

        const ball = this.dragBall || this.game.cueball;
        for (const b of this.game.balls) {
            if (b === ball || b.fallen) continue;
            if (Math.hypot(b.mesh.position.x - x, b.mesh.position.z - z)
                < 2 * Ball.RADIUS + 0.002) return;
        }
        ball.rigidBody.velocity.set(0, 0, 0);
        ball.rigidBody.angularVelocity.set(0, 0, 0);
        ball.rigidBody.position.set(x, Ball.RADIUS, z);
        ball.rigidBody.sleep();
        ball.mesh.position.set(x, Ball.RADIUS, z);
    }

    onWheel(e) {
        e.preventDefault();
        const dir = new THREE.Vector3();
        this.camera.getWorldDirection(dir);
        this.camera.position.addScaledVector(dir, -e.deltaY * 0.0015);
    }

    setMoveKey(code, val) {
        switch (code) {
            case 'KeyW': case 'ArrowUp': this.move.f = val; return true;
            case 'KeyS': case 'ArrowDown': this.move.b = val; return true;
            case 'KeyA': case 'ArrowLeft': this.move.l = val; return true;
            case 'KeyD': case 'ArrowRight': this.move.r = val; return true;
            case 'KeyE': case 'Space': this.move.u = val; return true;
            case 'KeyQ': case 'ShiftLeft': this.move.d = val; return true;
        }
        return false;
    }

    onKeyDown(e) { if (this.setMoveKey(e.code, 1)) e.preventDefault(); }
    onKeyUp(e) { this.setMoveKey(e.code, 0); }

    update(dt) {
        if (!this.enabled) return;
        const step = this.speed * Math.min(dt, 0.05);

        const forward = new THREE.Vector3();
        this.camera.getWorldDirection(forward);
        forward.y = 0;
        if (forward.lengthSq() < 1e-6) return;
        forward.normalize();

        // right = forward x up  (points to the camera's right on the xz plane)
        const right = new THREE.Vector3().crossVectors(forward, UP).normalize();

        this.camera.position.addScaledVector(forward, (this.move.f - this.move.b) * step);
        this.camera.position.addScaledVector(right, (this.move.r - this.move.l) * step);
        this.camera.position.y += (this.move.u - this.move.d) * step;
        this.camera.position.y = Math.max(0.08, this.camera.position.y);
    }
}

export { FreeCam };
