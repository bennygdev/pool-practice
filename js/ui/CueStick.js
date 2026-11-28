import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE, MAX_TIP, onTableChange } from '../physics/tuning.js';
import { STICK_LEN, TIP_R, BUTT_R, MAX_ELEV, MAX_PULL, gatherStickConstraints, reachableYMin,
         elevationFor, stickRadiusAt } from '../physics/CueReach.js';

const DEG = Math.PI / 180;

const TIP_GAP = 0.012;      // default resting gap between tip and ball surface
const MIN_GAP = 0.01;       // closest the tip can address the ball (slider min)
const MAX_GAP = 0.30;       // farthest address distance (slider max)
// A release fires unless the grab never became a drag: the pull must clear a
// ±2 mm dead band and the pointer must actually have moved.
const MIN_FIRE_PULL = 0.002;
const MIN_FIRE_PX = 4;
// Shift held at the grab gears the stroke down: the whole drag spans 0-20%.
const FINE_SCALE = 0.2;
// From straight above the stick follows the pointer one to one, but never
// with less than this many pixels of drag for a full backswing, so a small
// table on a phone still gives about 1% of power per 1.6 pixels.
const OVERHEAD_FULL_PULL_PX = 160;
// A press grabs the stick when it lands on the stick as drawn, or this many
// pixels beside it: a little slack for a mouse, and on touch a fingertip's
// worth (about a 44 px target across the thin end).
const GRAB_MARGIN_PX = 6;
const GRAB_MARGIN_TOUCH_PX = 22;
// The margin is checked on rings of points round the pointer: this many
// rings, each of this many points.
const GRAB_RINGS = 3;
const GRAB_RING_POINTS = 16;
// Drawn over the cloth, rails and balls in the overhead view, as the 2D
// games draw their cue.
const ON_TOP_ORDER = 10;
// The orbit camera stays at least this far above the top of the stick, so
// it can come right down onto the cue but never into it (Game.keepCameraOffStick).
const CAMERA_GAP = 0.015;

/** Build the cue's tapered segments into `stick`, tip face at local z = 0,
    butt toward +Z. Shared by the player's stick and the AI opponent's. */
function buildStickMeshes(stick) {
    const add = (rNear, rFar, zNear, zFar, color, roughness) => {
        const geo = new THREE.CylinderGeometry(rFar, rNear, zFar - zNear, 20);
        geo.rotateX(Math.PI / 2); // cylinder +Y (rFar end) -> +Z
        const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 }));
        mesh.position.z = (zNear + zFar) / 2;
        mesh.castShadow = true;
        stick.add(mesh);
    };

    add(TIP_R, TIP_R, 0, 0.012, 0x2f5f9e, 0.9);               // chalked leather tip
    add(TIP_R, TIP_R + 0.0006, 0.012, 0.034, 0xf3ecdc, 0.35); // ferrule
    add(TIP_R + 0.0006, 0.0115, 0.034, 0.80, 0xd9b57e, 0.45); // maple shaft
    add(0.0115, 0.0125, 0.80, 0.83, 0xc9a24a, 0.4);           // brass joint ring
    add(0.0125, BUTT_R, 0.83, STICK_LEN, 0x2c1a12, 0.55);     // wrapped butt
}

/**
 * The cue stick: hangs behind the cue ball along the aim, tip at the contact
 * point set on the spin pad. Drag it back and release to shoot; power is the
 * pull. A Space/tap charge works too, with the stick mirroring it.
 *
 * Obstructions behind the cue ball (a ball, a rail) force a minimum
 * elevation, and a jacked-up cue can only strike the top of the ball, so the
 * spin pad's reachable area shrinks to match.
 *
 * In the overhead view (Overhead.js) the stick always shows, because it is
 * the control you pull. With the cue stick mode off it is only a picture
 * and a handle (`handleOnly`): drawn flat behind the ball, it never touches
 * the spin pad or the elevation, and letting go shoots the plain way, as a
 * Space or tap shot at the power bar's reading.
 */
class CueStick {
    constructor(game, gameState) {
        this.game = game;
        this.gameState = gameState;
        this.enabled = false;

        this.state = 'aim';   // 'aim' | 'striking'
        this.pull = 0;        // current backswing (metres, briefly negative while re-planting)
        this.tipGap = TIP_GAP; // resting tip-to-ball distance (the "bridge length")

        // Manual-cue mode: one grab aims the stick (slide sideways to swing
        // it, pull away for power, release to shoot); aimAngle is the aim.
        this.manualAim = false;
        this.aimAngle = 0;
        this.gesture = 'pull'; // 'pull' (camera-aimed) | 'polar' (manual)
        this.rotOffset = 0;    // grab-point angle relative to the aim
        this.grabR = 0;        // grab-point distance from the ball
        this.aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -Ball.RADIUS);
        // At ball-centre height on whichever table is in play.
        onTableChange(() => { this.aimPlane.constant = -Ball.RADIUS; });
        this.userElev = 0;    // elevation asked for on the slider
        this.minElev = 0;     // elevation forced by obstructions
        this.effElev = 0;     // the one actually used
        this.strikeStrength = 0;
        this.strikeVel = 0;

        this.pulling = false;
        this.pointerId = null;
        this.startX = 0;
        this.startY = 0;
        this.screenDir = { x: 0, y: 1 }; // screen direction that increases pull
        this.metersPerPx = 0.001;
        this.fine = 1;    // stroke scale, sampled from Shift at the grab
        this.movedPx = 0; // furthest the pointer has been from the grab point

        this.raycaster = new THREE.Raycaster();
        this.ndc = new THREE.Vector2();
        this.tmp = new THREE.Vector3();
        this.toStick = new THREE.Matrix4(); // world -> the stick's own frame
        // Drawn over everything (the overhead view).
        this.onTop = false;

        this.buildStick();

        this.elevSlider = document.getElementById('elevSlider');
        this.elevLabel = document.getElementById('elevLabel');
        this.elevSlider.addEventListener('input', () => {
            this.userElev = Number(this.elevSlider.value) * DEG;
        });
        this._labelText = '';

        this.gapSlider = document.getElementById('gapSlider');
        this.gapLabel = document.getElementById('gapLabel');
        this.gapSlider.addEventListener('input', () => {
            this.setGap(Number(this.gapSlider.value) / 100);
        });

        // Capture phase, so grabbing the stick wins over OrbitControls.
        window.addEventListener('pointerdown', this.onPointerDown.bind(this), true);
        window.addEventListener('pointermove', this.onPointerMove.bind(this));
        window.addEventListener('pointerup', this.onPointerUp.bind(this));
        // A touch the browser takes away (a system gesture on a phone)
        // abandons the pull, as Esc does, so the stick is free again.
        window.addEventListener('pointercancel', (e) => {
            if (!this.pulling || e.pointerId !== this.pointerId) return;
            this.endPull();
            this.pull = 0;
        });
        // Esc abandons a pull. Capture phase, because Input hands Esc to the
        // camera while manual-cue mode is flying.
        window.addEventListener('keydown', (e) => {
            if (e.code === 'Escape' && this.pulling) {
                e.stopPropagation();
                this.endPull();
                this.pull = 0;
            }
        }, true);
    }

    buildStick() {
        this.group = new THREE.Group();   // at the ball centre, yawed to the aim
        this.pitch = new THREE.Group();   // elevation
        this.stick = new THREE.Group();   // tip-contact offset + backswing
        this.group.add(this.pitch);
        this.pitch.add(this.stick);
        this.group.visible = false;
        this.game.scene.add(this.group);

        buildStickMeshes(this.stick);
    }

    setGap(m) {
        this.tipGap = Math.min(MAX_GAP, Math.max(MIN_GAP, m));
        this.gapLabel.textContent = `Cue distance: ${(this.tipGap * 100).toFixed(1)} cm`;
    }

    /** Whether a shot can be lined up: the game's own test for every way of
        shooting (GameState.canShoot), so the stick can never strike while the
        aim line is frozen, e.g. in snooker practice before the last stroke
        has been judged. The stroke never asks this mid-strike. */
    get aiming() {
        return this.gameState.canShoot;
    }

    /** Manual-cue mode is on and actually driving the aim. */
    get manualActive() {
        return this.enabled && this.manualAim;
    }

    /** The stick as a picture and handle only: the overhead view is drawn
        and the cue stick mode is off. */
    get handleOnly() {
        const overhead = this.gameState.overhead;
        return !this.enabled && !!overhead && overhead.viewing;
    }

    /** Draw the stick over everything (the overhead view) or as a solid
        thing among the others. */
    setOnTop(on) {
        this.onTop = on;
        this.stick.traverse(o => {
            if (!o.isMesh) return;
            o.material.depthTest = !on;
            o.renderOrder = on ? ON_TOP_ORDER : 0;
        });
    }

    /** A full backswing's impulse, on the strength bar's current scale. */
    get maxImpulse() {
        return this.gameState.ui.strengthBar.max * MAX_IMPULSE;
    }

    setEnabled(value) {
        this.enabled = value;
        if (!value) {
            if (this.pulling) this.endPull();
            this.pull = 0;
            this.state = 'aim';
            this.group.visible = false;
            this.gameState.spinControl.setYMin(-1);
        }
    }

    onPointerDown(e) {
        if (!(this.enabled || this.handleOnly) || this.pulling || this.state !== 'aim') return;
        if (e.target !== this.game.renderer.domElement) return;
        if (!this.aiming || this.gameState.charging) return;
        // On a timed break the meter sets the power, not the backswing.
        if (this.gameState.timedBreakArmed) return;

        const margin = e.pointerType === 'touch' ? GRAB_MARGIN_TOUCH_PX : GRAB_MARGIN_PX;
        if (!this.onStick(e.clientX, e.clientY, margin)) return;

        e.stopPropagation(); // keep OrbitControls from orbiting during the pull
        e.preventDefault();

        this.pulling = true;
        this.pointerId = e.pointerId;
        this.startX = e.clientX;
        this.startY = e.clientY;
        this.gesture = 'pull';
        this.movedPx = 0;
        // Sampled once, so Shift changing mid-stroke can't make the power jump.
        this.fine = e.shiftKey ? FINE_SCALE : 1;
        this.computePullMapping();

        // Manual mode: track the grab in polar coordinates round the cue ball,
        // falling back to the screen-space pull if the pointer misses the table.
        if (this.manualActive) {
            const ball = this.game.cueball.mesh.position;
            const p = this.planePoint(e);
            if (p) {
                const dx = p.x - ball.x, dz = p.z - ball.z;
                this.gesture = 'polar';
                this.rotOffset = this.aimAngle - Math.atan2(dx, dz);
                this.grabR = Math.hypot(dx, dz);
            }
        }

        const bar = this.gameState.ui.strengthBar;
        bar.auto = false; // the pull drives the bar, not the ping-pong charge
        bar.visible = true;
        bar.strength = 0;
        bar.fine = this.fine !== 1;
    }

    /** Whether the screen point (x, y) is on the stick as last drawn, or
        within `margin` pixels of it (checked on rings of points round it),
        so the grab matches what is seen from any camera angle. */
    onStick(x, y, margin) {
        if (!this.group.visible) return false;
        if (this.drawnAt(x, y)) return true;
        for (let ring = 1; ring <= GRAB_RINGS; ring++) {
            const r = margin * ring / GRAB_RINGS;
            for (let i = 0; i < GRAB_RING_POINTS; i++) {
                const a = (i / GRAB_RING_POINTS) * 2 * Math.PI;
                if (this.drawnAt(x + r * Math.cos(a), y + r * Math.sin(a))) return true;
            }
        }
        return false;
    }

    /** Whether the stick is drawn at the screen point (x, y): the ray
        there meets its outside between the camera's near and far planes.
        A camera right beside the stick does not draw the stick's nearest
        part (closer than its near plane), and sees through the gap. */
    drawnAt(x, y) {
        const camera = this.game.viewCamera;
        this.ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
        this.raycaster.setFromCamera(this.ndc, camera);
        for (const hit of this.raycaster.intersectObjects(this.stick.children, false)) {
            const depth = -this.tmp.copy(hit.point).applyMatrix4(camera.matrixWorldInverse).z;
            if (depth >= camera.near && depth <= camera.far) return true;
        }
        return false;
    }

    /** The lowest the orbit camera may sit to stay CAMERA_GAP above the
        stick: its largest polar angle round `target`, at its present
        distance and heading, or null when the stick isn't in the way (not
        shown, or off to one side). The stick counts all the way back along
        its line, past the butt too: a full backswing never runs it into the
        camera, and the camera never sits behind the butt looking straight
        down the stick, with the butt's end covering the cue ball. */
    orbitFloor(camera, target, maxPolar) {
        if (!this.enabled || !this.group.visible) return null;
        this.group.updateMatrixWorld(true);
        const toStick = this.toStick.copy(this.stick.matrixWorld).invert();
        const p = this.tmp;
        const dx = camera.position.x - target.x, dz = camera.position.z - target.z;
        const dist = camera.position.distanceTo(target);
        const theta = Math.atan2(dx, dz);
        // In the stick's own frame: x across it, y up off it, z back from the tip.
        const clear = phi => {
            const s = Math.sin(phi);
            p.set(target.x + dist * s * Math.sin(theta), target.y + dist * Math.cos(phi),
                  target.z + dist * s * Math.cos(theta)).applyMatrix4(toStick);
            if (p.z < 0) return true;
            const room = stickRadiusAt(Math.min(p.z, STICK_LEN)) + CAMERA_GAP;
            return Math.abs(p.x) >= room || p.y >= room;
        };
        if (clear(maxPolar)) return null;
        let hi = maxPolar, lo = 0.02;
        if (!clear(lo)) return lo;
        for (let i = 0; i < 24; i++) {
            const mid = (lo + hi) / 2;
            if (clear(mid)) lo = mid; else hi = mid;
        }
        return lo;
    }

    /** Map screen-space dragging onto metres of backswing: project the stick
        axis into screen space so pulling along the visible stick feels 1:1.
        Looking straight down the cue the projection collapses, so fall back to
        "drag down = pull back". From straight above (the overhead view) it
        is 1:1 too, with at least OVERHEAD_FULL_PULL_PX for a full pull. */
    computePullMapping() {
        const ball = this.game.cueball.mesh.position;
        const angle = this.game.aimAngle();
        const bx = Math.sin(angle), bz = Math.cos(angle); // backwards, away from the shot
        const elev = this.handleOnly ? 0 : this.effElev;
        const cosE = Math.cos(elev), sinE = Math.sin(elev);
        const camera = this.game.viewCamera;

        const toScreen = (x, y, z) => {
            this.tmp.set(x, y, z).project(camera);
            return {
                x: (this.tmp.x + 1) / 2 * window.innerWidth,
                y: (1 - this.tmp.y) / 2 * window.innerHeight
            };
        };
        const p0 = toScreen(ball.x, Ball.RADIUS, ball.z);
        const p1 = toScreen(
            ball.x + bx * 0.3 * cosE,
            Ball.RADIUS + 0.3 * sinE,
            ball.z + bz * 0.3 * cosE
        );

        const dx = p1.x - p0.x, dy = p1.y - p0.y;
        const len = Math.hypot(dx, dy);
        if (len > 30) {
            this.screenDir = { x: dx / len, y: dy / len };
            this.metersPerPx = 0.3 / len;
        } else {
            this.screenDir = { x: 0, y: 1 };
            this.metersPerPx = MAX_PULL / (window.innerHeight * 0.3);
        }
        if (camera.isOrthographicCamera) {
            this.metersPerPx = Math.min(this.metersPerPx, MAX_PULL / OVERHEAD_FULL_PULL_PX);
        }
    }

    /** Project the pointer onto the table plane at ball height, or null. */
    planePoint(e) {
        this.ndc.set(
            (e.clientX / window.innerWidth) * 2 - 1,
            -(e.clientY / window.innerHeight) * 2 + 1
        );
        this.raycaster.setFromCamera(this.ndc, this.game.viewCamera);
        return this.raycaster.ray.intersectPlane(this.aimPlane, this.tmp) ? this.tmp : null;
    }

    onPointerMove(e) {
        if (!this.pulling || e.pointerId !== this.pointerId) return;

        this.movedPx = Math.max(
            this.movedPx,
            Math.hypot(e.clientX - this.startX, e.clientY - this.startY)
        );

        // Manual mode: sideways swings the stick round the cue ball; away pulls
        // back, toward eases off (past rest it slides the stick closer).
        if (this.gesture === 'polar') {
            const ball = this.game.cueball.mesh.position;
            const p = this.planePoint(e);
            if (!p) return;
            const dx = p.x - ball.x, dz = p.z - ball.z;
            const r = Math.hypot(dx, dz);
            if (r > 0.05) this.aimAngle = Math.atan2(dx, dz) + this.rotOffset;
            const fwdMax = Math.max(0, this.tipGap - MIN_GAP);
            this.pull = Math.max(-fwdMax, Math.min(MAX_PULL, (r - this.grabR) * this.fine));
            this.showPull();
            return;
        }

        const d = (e.clientX - this.startX) * this.screenDir.x
                + (e.clientY - this.startY) * this.screenDir.y;
        // Past the rest position the stick slides closer; releasing there
        // re-plants the bridge.
        const fwdMax = Math.max(0, this.tipGap - MIN_GAP);
        this.pull = Math.max(-fwdMax, Math.min(MAX_PULL, d * this.metersPerPx * this.fine));
        this.showPull();
    }

    /** Mirror the backswing on the strength bar, as a fraction of whatever
        the bar's top end is (100%, or 150% on a break). */
    showPull() {
        const bar = this.gameState.ui.strengthBar;
        bar.strength = (Math.max(0, this.pull) / MAX_PULL) * bar.max;
    }

    onPointerUp(e) {
        if (!this.pulling || e.pointerId !== this.pointerId) return;
        const fire = this.pull >= MIN_FIRE_PULL && this.movedPx >= MIN_FIRE_PX && this.aiming;
        this.endPull();
        if (fire && !this.enabled) {
            // The handle: the plain shot, exactly as Space or a tap plays it
            // (GameState.releaseShot) at the power bar's reading.
            this.pull = 0;
            this.gameState.fireShot(this.gameState.ui.strengthBar.strength, 0);
        } else if (fire) {
            this.beginStrike((this.pull / MAX_PULL) * this.maxImpulse);
        } else {
            // Pushed past rest: a closer bridge, for the real stick.
            if (this.enabled && this.pull < -0.002) {
                this.setGap(this.tipGap + this.pull);
                this.gapSlider.value = (this.tipGap * 100).toFixed(1);
            }
            this.pull = 0;
        }
    }

    endPull() {
        this.pulling = false;
        this.pointerId = null;
        const bar = this.gameState.ui.strengthBar;
        bar.visible = false;
        bar.auto = true;
        bar.fine = false;
    }

    /** A space/tap charge released in cue mode: show the equivalent backswing
        and play the same stroke animation before the ball is struck. */
    strikeFromCharge(strength) {
        this.pull = Math.max(0.05, Math.min(MAX_PULL, (strength / this.maxImpulse) * MAX_PULL));
        this.beginStrike(strength);
    }

    beginStrike(strength) {
        this.strikeStrength = strength;
        // Relative to a normal full shot, so a break comes through faster.
        this.strikeVel = 1.2 + 2.5 * (strength / MAX_IMPULSE); // stroke speed, m/s
        this.state = 'striking';
    }

    /** While the overhead view is drawn, the stick goes over everything. */
    syncOverhead() {
        const overhead = this.gameState.overhead;
        const top = !!overhead && overhead.viewing;
        if (top !== this.onTop) this.setOnTop(top);
    }

    update(dt) {
        const handle = this.handleOnly;
        if (!this.enabled && !handle) {
            this.group.visible = false;
            return;
        }
        this.syncOverhead();

        if (this.state === 'striking') {
            // Drive the tip forward; from a longer bridge it travels the whole
            // gap and strikes as it arrives.
            this.pull -= this.strikeVel * dt;
            if (this.pull <= -(this.tipGap - TIP_GAP)) {
                this.pull = 0;
                this.state = 'aim';
                this.group.visible = false;
                this.gameState.fireShot(this.strikeStrength, this.effElev);
                return;
            }
        } else if (!this.aiming) {
            if (this.pulling) this.endPull();
            this.pull = 0;
            this.group.visible = false;
            // Free the spin pad, unless the AI's stick owns it (the handle
            // never holds it).
            if (!handle && !this.gameState.aiAddressing) this.gameState.spinControl.setYMin(-1);
            return;
        } else if (this.gameState.charging) {
            // Mirror the charging strength bar as backswing.
            const bar = this.gameState.ui.strengthBar;
            this.pull = Math.min(MAX_PULL, (bar.strength / this.maxImpulse) * MAX_PULL);
        }

        const ball = this.game.cueball.mesh.position;
        const angle = this.game.aimAngle();
        this.group.position.copy(ball);
        this.group.rotation.y = angle;

        if (handle) {
            // Flat behind the ball, the tip at the spin pad's contact point;
            // the spin pad and the elevation stay as plain mode has them.
            const spin = this.game.cueball.spin;
            const offR = MAX_TIP * Ball.RADIUS;
            const cx = spin.x * offR, cy = spin.y * offR;
            const surf = Math.sqrt(Math.max(Ball.RADIUS * Ball.RADIUS - cx * cx - cy * cy, 1e-6));
            this.stick.position.set(cx, cy, surf + this.tipGap + this.pull);
            this.pitch.rotation.x = 0;
            this.group.visible = true;
            return;
        }

        // Local +Z points backwards (away from the shot) after the yaw above.
        const bx = Math.sin(angle), bz = Math.cos(angle);
        const constraints = gatherStickConstraints(this.game, bx, bz, ball);

        // Auto lift reaches each obstruction's cap; raising the slider further
        // unlocks lower contact points.
        const yMin = reachableYMin(constraints, this.userElev);
        this.gameState.spinControl.setYMin(yMin);

        // Aim the tip at the (now clamped) contact point on the ball surface.
        const spin = this.game.cueball.spin;
        const offR = MAX_TIP * Ball.RADIUS;
        const cx = spin.x * offR;
        const cy = spin.y * offR;
        const surf = Math.sqrt(Math.max(Ball.RADIUS * Ball.RADIUS - cx * cx - cy * cy, 1e-6));
        this.stick.position.set(cx, cy, surf + this.tipGap + this.pull);

        // Elevation needed from that contact (never above max(slider, cap)).
        const need = elevationFor(constraints, cy);
        this.blockedBy = need.blockedBy;
        this.minElev = need.elev;
        this.effElev = Math.min(MAX_ELEV, Math.max(this.userElev, this.minElev));
        this.pitch.rotation.x = -this.effElev;

        const eff = Math.round(this.effElev / DEG);
        const mn = Math.round(this.minElev / DEG);
        let txt = this.minElev > this.userElev + 0.5 * DEG
            ? `Elevation: ${eff}° (min ${mn}° — ${this.blockedBy})`
            : `Elevation: ${eff}°`;
        if (yMin > -0.95) txt += ' · raise elevation to hit lower';
        if (txt !== this._labelText) {
            this.elevLabel.textContent = txt;
            this._labelText = txt;
        }

        this.group.visible = true;
    }
}

export { CueStick, buildStickMeshes, TIP_GAP, MAX_PULL };
