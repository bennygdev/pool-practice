import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from './Ball.js';
import { WALL_X, WALL_Z } from './AimAssist.js';

const UP = new THREE.Vector3(0, 1, 0);
const MAX_PITCH = Math.PI / 2 - 0.05;

/**
 * Free-fly camera, in four flavours.
 *
 * While enabled the OrbitControls are switched off and the camera is driven
 * directly: WASD / arrow keys (or the on-screen pad) fly it around and dragging
 * on empty space looks around. What the pointer can pick UP depends on `mode`:
 *
 *   'inspect' — free look. Nothing on the table can be touched, so this one is
 *               safe in any mode and on either player's turn.
 *   'place'   — ball in hand: drag the cue ball to a new spot.
 *   'setup'   — the ball-setup drawer: drag ANY ball on the bed.
 *   'manual'  — manual cue: the camera walks the shot, and the cue ball may be
 *               moved only when the rules would allow it anyway.
 *
 * Pointer events are used throughout so mouse, touch and pen all work the same
 * way. Whatever the mode, the orbit view you left is saved on the way in and
 * restored on the way out — fly off to study an angle, come back to your shot.
 */
class FreeCam {
    constructor(game) {
        this.game = game;
        this.camera = game.camera;
        this.dom = game.renderer.domElement;
        this.enabled = false;
        this.mode = 'inspect';

        // movement flags: forward/back/left/right/up/down
        this.move = { f: 0, b: 0, l: 0, r: 0, u: 0, d: 0 };
        this.speed = 1.1;        // metres / second
        this.lookSpeed = 0.0026; // radians / pixel

        this.lookPointer = null; // pointerId currently looking around
        this.ballPointer = null; // pointerId currently dragging a ball
        this.dragBall = null;    // the ball being dragged (cue ball by default)
        // The orbit view to hand back on the way out — see saveView/restoreView.
        this.savedView = null;
        this.lastX = 0;
        this.lastY = 0;

        this.raycaster = new THREE.Raycaster();
        // Horizontal plane through the ball centre, used to project the pointer
        // onto the table when repositioning the cue ball.
        this.plane = new THREE.Plane(UP.clone(), -Ball.RADIUS);
        this.hit = new THREE.Vector3();
        this.ndc = new THREE.Vector2();

        // Keep the ball centre inside the cushions — right up to the measured
        // wall-contact lines, so it can be frozen against any cushion. A
        // 9-ball break narrows this to the kitchen (see setBounds).
        this.setBounds(null);

        this._onDown = this.onPointerDown.bind(this);
        this._onMove = this.onPointerMove.bind(this);
        this._onUp = this.onPointerUp.bind(this);
        this._onWheel = this.onWheel.bind(this);
    }

    /** Where a dragged ball may go. Any side left out of `b` falls back to
        the cushion line; the match passes { xMax } to keep a 9-ball break
        behind the head string. */
    setBounds(b) {
        this.bounds = { xMin: -WALL_X, xMax: WALL_X, zMin: -WALL_Z, zMax: WALL_Z, ...(b || {}) };
    }

    clampToBounds(x, z) {
        const b = this.bounds;
        return { x: Math.max(b.xMin, Math.min(b.xMax, x)),
                 z: Math.max(b.zMin, Math.min(b.zMax, z)) };
    }

    enable(mode = 'inspect') {
        // Already flying: this is one camera mode handing over to another
        // (free look picking the cue ball up, say), so keep the view.
        if (this.enabled) { this.mode = mode; return; }
        this.enabled = true;
        this.mode = mode;
        this.saveView();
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
        this.restoreView();
    }

    /** Remember where the orbit camera was sitting relative to whatever it was
        looking at, so the same view can be handed back on the way out. */
    saveView() {
        this.savedView = this.camera.position.clone().sub(this.game.controls.target);
    }

    /** Hand control back to the orbit camera, re-centred on the cue ball and
        back at the angle and distance you flew away from. Storing the offset
        rather than the absolute position is what makes this work after ball in
        hand: the ball moved, the shot you were looking at didn't. */
    restoreView() {
        const c = this.game.controls;
        c.enabled = true;
        const focus = this.game.cueball.onTable
            ? this.game.cueball.mesh.position : this.game._tableCenter;
        c.target.copy(focus);
        if (this.savedView) {
            this.camera.position.copy(focus).add(this.savedView);
            this.savedView = null;
        }
        c.update(); // re-points the camera at the target
    }

    setNdc(e) {
        this.ndc.x = (e.clientX / window.innerWidth) * 2 - 1;
        this.ndc.y = -(e.clientY / window.innerHeight) * 2 + 1;
    }

    /** The ball under the pointer, or null. Free look picks up nothing at all;
        ball setup grabs any ball on the bed; the other two grab the cue ball,
        but only when the rules would let you move it anyway (free practice,
        ball in hand after a foul, or placing your own break). */
    pickBall(e) {
        if (this.mode === 'inspect') return null;
        const gs = this.game.gameState;
        if (this.mode !== 'setup' && gs && !gs.canPlaceCueBall()) return null;
        this.setNdc(e);
        this.raycaster.setFromCamera(this.ndc, this.camera);
        if (this.mode === 'setup') {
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

        const { x, z } = this.clampToBounds(this.hit.x, this.hit.z);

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
