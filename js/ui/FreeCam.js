import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';
import { WALL_X, WALL_Z, onTableChange } from '../physics/tuning.js';
import { clampToD } from '../match/SnookerStroke.js';

const UP = new THREE.Vector3(0, 1, 0);
const MAX_PITCH = Math.PI / 2 - 0.05;

// Scratch objects, reused every frame.
const forward = new THREE.Vector3();
const right = new THREE.Vector3();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');

/**
 * Free-fly camera. While enabled, OrbitControls are off: WASD/arrows (or the
 * on-screen pad) fly, and dragging empty space looks around. What a drag can
 * pick up depends on `mode`:
 *
 *   'inspect'  nothing (free look)
 *   'place'    the cue ball (ball in hand)
 *   'setup'    any ball (ball setup)
 *   'manual'   the cue ball, when the rules allow (manual cue)
 *
 * The orbit view is saved on the way in and restored on the way out.
 */
class FreeCam {
    constructor(game) {
        this.game = game;
        this.camera = game.camera;
        this.dom = game.renderer.domElement;
        this.enabled = false;
        this.mode = 'inspect';

        // Movement flags: forward/back/left/right/up/down.
        this.move = { f: 0, b: 0, l: 0, r: 0, u: 0, d: 0 };
        this.speed = 1.1;        // metres / second
        this.lookSpeed = 0.0026; // radians / pixel

        this.lookPointer = null; // pointerId currently looking around
        this.ballPointer = null; // pointerId currently dragging a ball
        this.dragBall = null;    // the ball being dragged (cue ball by default)
        // The orbit view to restore on the way out.
        this.savedView = null;
        this.lastX = 0;
        this.lastY = 0;

        this.raycaster = new THREE.Raycaster();
        // Plane at ball-centre height, for dragging balls.
        this.plane = new THREE.Plane(UP.clone(), -Ball.RADIUS);
        this.hit = new THREE.Vector3();
        this.ndc = new THREE.Vector2();

        // Dragged balls stay inside the cushions (narrowed for a 9-ball break).
        this.setBounds(null);
        // Both follow the table in play's size and ball height.
        onTableChange(() => {
            this.plane.constant = -Ball.RADIUS;
            this.setBounds(null);
        });

        this._onDown = this.onPointerDown.bind(this);
        this._onMove = this.onPointerMove.bind(this);
        this._onUp = this.onPointerUp.bind(this);
        this._onWheel = this.onWheel.bind(this);
    }

    /** Where a dragged ball may go. Any side left out of `b` falls back to
        the cushion line; the match passes { xMax } to keep a 9-ball break
        behind the head string, and on the snooker table { d: { x, z, r } }
        for the cue ball in hand: the D, the half circle of radius r on the
        baulk side of the baulk line (x), centred on (x, z). */
    setBounds(b) {
        this.bounds = { xMin: -WALL_X, xMax: WALL_X, zMin: -WALL_Z, zMax: WALL_Z, ...(b || {}) };
    }

    clampToBounds(x, z) {
        const b = this.bounds;
        x = Math.max(b.xMin, Math.min(b.xMax, x));
        z = Math.max(b.zMin, Math.min(b.zMax, z));
        // Back over the baulk line, then in onto the curve of the D.
        if (b.d) return clampToD(x, z, b.d);
        return { x, z };
    }

    enable(mode = 'inspect') {
        // Already flying: switch mode and keep the view.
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

    /** Remember the orbit camera's offset from its target. */
    saveView() {
        this.savedView = this.camera.position.clone().sub(this.game.controls.target);
    }

    /** Hand control back to the orbit camera, re-centred on the cue ball at
        the saved offset (so it still works after the ball has moved). */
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

    /** The ball under the pointer, or null (see the modes above; the
        overhead view, which drags balls without flying, passes its own
        `mode`). Seen through the camera drawn (Game.viewCamera). */
    pickBall(e, mode = this.mode) {
        if (mode === 'inspect') return null;
        const gs = this.game.gameState;
        if (mode !== 'setup' && gs && !gs.cameras.canPlaceCueBall()) return null;
        this.setNdc(e);
        this.raycaster.setFromCamera(this.ndc, this.game.viewCamera);
        if (mode === 'setup') {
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

            euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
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
        table (through the camera drawn, the overhead one included). Spots
        inside another ball are skipped so it can't be wedged. */
    moveBallTo(e) {
        this.setNdc(e);
        this.raycaster.setFromCamera(this.ndc, this.game.viewCamera);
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
        this.camera.getWorldDirection(forward);
        this.camera.position.addScaledVector(forward, -e.deltaY * 0.0015);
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

        this.camera.getWorldDirection(forward);
        forward.y = 0;
        if (forward.lengthSq() < 1e-6) return;
        forward.normalize();

        // right = forward × up: the camera's right on the xz plane.
        right.crossVectors(forward, UP).normalize();

        this.camera.position.addScaledVector(forward, (this.move.f - this.move.b) * step);
        this.camera.position.addScaledVector(right, (this.move.r - this.move.l) * step);
        this.camera.position.y += (this.move.u - this.move.d) * step;
        this.camera.position.y = Math.max(0.08, this.camera.position.y);
    }
}

export { FreeCam };
