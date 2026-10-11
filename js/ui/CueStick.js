import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE, MAX_TIP, WALL_X, WALL_Z } from '../physics/tuning.js';

const DEG = Math.PI / 180;

// Stick dimensions (metres), close to a real 57" two-piece cue.
const STICK_LEN = 1.45;
const TIP_R = 0.0065;
const BUTT_R = 0.0145;
const TIP_GAP = 0.012;      // default resting gap between tip and ball surface
const MIN_GAP = 0.01;       // closest the tip can address the ball (slider min)
const MAX_GAP = 0.30;       // farthest address distance (slider max)
const MAX_PULL = 0.34;      // full-power backswing
// A release fires unless the grab never became a drag: the pull must clear a
// ±2 mm dead band and the pointer must actually have moved.
const MIN_FIRE_PULL = 0.002;
const MIN_FIRE_PX = 4;
// Shift held at the grab gears the stroke down: the whole drag spans 0-20%.
const FINE_SCALE = 0.2;

// Clearance scan for the minimum cue elevation. The stick is a straight rod
// from the contact point backwards, so anything under that line (a ball
// sitting behind the cue ball, or the wooden rail when shooting away from a
// cushion) forces the butt up.
const RAIL_TOP = 0.042;     // rail height above the bed the stick must clear
// Ball-centre lines past which the stick is over the rail (WALL_X / WALL_Z
// plus a margin).
const CUSHION_X = WALL_X + 0.0175;
const CUSHION_Z = WALL_Z + 0.0175;
const SCAN_MAX = 0.9;       // how far behind the ball obstructions matter
const CLEAR = 0.008;        // clearance margin over an obstructing ball
// Lift applied automatically per obstruction type. Needing more blocks the
// low contact points instead, until the player raises the elevation slider.
// With the rail close behind, the bridge hand sits on it and the cue lies
// almost flat (hitting high), so the rail lift ramps from RAIL_BRIDGE_CAP up
// to RAIL_ELEV_CAP between RAIL_NEAR and RAIL_FAR behind the ball.
const RAIL_BRIDGE_CAP = 5 * DEG;
const RAIL_ELEV_CAP = 15 * DEG;
const RAIL_NEAR = 0.10;
const RAIL_FAR = 0.30;
const BALL_ELEV_CAP = 30 * DEG;
const MAX_ELEV = 72 * DEG;

/** Stick radius at distance s behind the tip (it tapers tip → butt). */
function stickRadiusAt(s) {
    return TIP_R + (BUTT_R - TIP_R) * Math.min(1, s / STICK_LEN);
}

/** Automatic lift allowed over a rail first crossed s behind the ball. */
function railCap(s) {
    const t = Math.min(1, Math.max(0, (s - RAIL_NEAR) / (RAIL_FAR - RAIL_NEAR)));
    return RAIL_BRIDGE_CAP + (RAIL_ELEV_CAP - RAIL_BRIDGE_CAP) * t;
}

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

/** Everything under the stick line behind the cue ball, as height-at-
    distance constraints: the stick from a contact height cy at angle ε
    clears constraint {s, H} iff cy + s·tan(ε) ≥ H. */
function gatherStickConstraints(game, bx, bz, ball) {
    const constraints = [];

    // The first point where the stick line is over a rail: the nearest
    // crossing needs the steepest angle.
    for (let s = 0.04; s <= SCAN_MAX; s += 0.03) {
        const px = ball.x + bx * s, pz = ball.z + bz * s;
        if (Math.abs(px) > CUSHION_X || Math.abs(pz) > CUSHION_Z) {
            constraints.push({
                s, H: RAIL_TOP + stickRadiusAt(s),
                cap: railCap(s), type: 'over the rail'
            });
            break;
        }
    }

    // Balls sitting under the stick line behind the cue ball: the stick
    // must clear both the ball's crown and its near shoulder.
    for (const b of game.balls) {
        if (b === game.cueball || b.fallen) continue;
        const wx = b.mesh.position.x - ball.x;
        const wz = b.mesh.position.z - ball.z;
        const proj = wx * bx + wz * bz;
        if (proj < 0.02 || proj > SCAN_MAX) continue;
        const perp = Math.hypot(wx - bx * proj, wz - bz * proj);
        if (perp > Ball.RADIUS + 0.015) continue;
        constraints.push({
            s: proj, H: 2 * Ball.RADIUS + CLEAR,
            cap: BALL_ELEV_CAP, type: 'ball behind'
        });
        constraints.push({
            s: Math.max(0.02, proj - 0.6 * Ball.RADIUS),
            H: 1.8 * Ball.RADIUS + CLEAR,
            cap: BALL_ELEV_CAP, type: 'ball behind'
        });
    }

    return constraints;
}

/** The lowest strikeable tip placement, as a spin-pad y in -1..1, for a cue
    that can be raised to `userElev` (auto mode lifts to each obstruction's own
    cap by itself). -1 means the whole ball is reachable. Shared with the AI's
    stick so both sides are held to the same restriction. */
function reachableYMin(constraints, userElev = 0) {
    if (!constraints.length) return -1;
    let contactMin = -Infinity;
    for (const c of constraints) {
        const avail = Math.max(userElev, c.cap);
        const cy = c.H - c.s * Math.tan(avail);
        if (cy > contactMin) contactMin = cy;
    }
    return Math.max(-1, Math.min(0.9, (contactMin / Ball.RADIUS - 1) / MAX_TIP));
}

/** Elevation needed to clear every constraint from a tip contacting at height
    `cy` above the ball centre, and which obstruction forced it. */
function elevationFor(constraints, cy) {
    const tipY = Ball.RADIUS + cy;
    let elev = 0, blockedBy = '';
    for (const c of constraints) {
        const n = Math.atan((c.H - tipY) / c.s);
        if (n > elev) { elev = n; blockedBy = c.type; }
    }
    return { elev: Math.min(MAX_ELEV, Math.max(0, elev)), blockedBy };
}

/**
 * The cue stick: hangs behind the cue ball along the aim, tip at the contact
 * point set on the spin pad. Drag it back and release to shoot; power is the
 * pull. A Space/tap charge works too, with the stick mirroring it.
 *
 * Obstructions behind the cue ball (a ball, a rail) force a minimum
 * elevation, and a jacked-up cue can only strike the top of the ball, so the
 * spin pad's reachable area shrinks to match.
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

        // Fat invisible cylinder so the thin stick is easy to grab on touch.
        const proxyGeo = new THREE.CylinderGeometry(0.05, 0.05, STICK_LEN, 8);
        proxyGeo.rotateX(Math.PI / 2);
        this.proxy = new THREE.Mesh(proxyGeo, new THREE.MeshBasicMaterial({ visible: false }));
        this.proxy.position.z = STICK_LEN / 2;
        this.stick.add(this.proxy);
    }

    setGap(m) {
        this.tipGap = Math.min(MAX_GAP, Math.max(MIN_GAP, m));
        this.gapLabel.textContent = `Cue distance: ${(this.tipGap * 100).toFixed(1)} cm`;
    }

    /** Whether a shot can be lined up (in a match, not until the last shot
        has been judged). */
    get aiming() {
        const gs = this.gameState;
        return gs.state === 'playing' && this.game.cueball.onTable &&
               this.game.cueball.isSleeping &&
               (!gs.freeCam.enabled || (this.manualAim && !gs.placeMode)) &&
               !(gs.matchManager && gs.matchManager.active && gs.matchManager.shotActive);
    }

    /** Manual-cue mode is on and actually driving the aim. */
    get manualActive() {
        return this.enabled && this.manualAim;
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
        if (!this.enabled || this.pulling || this.state !== 'aim') return;
        if (e.target !== this.game.renderer.domElement) return;
        if (!this.aiming || this.gameState.charging) return;
        // On a timed break the meter sets the power, not the backswing.
        if (this.gameState.timedBreakArmed) return;

        this.ndc.set(
            (e.clientX / window.innerWidth) * 2 - 1,
            -(e.clientY / window.innerHeight) * 2 + 1
        );
        this.raycaster.setFromCamera(this.ndc, this.game.camera);
        if (this.raycaster.intersectObject(this.proxy, false).length === 0) return;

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

    /** Map screen-space dragging onto metres of backswing: project the stick
        axis into screen space so pulling along the visible stick feels 1:1.
        Looking straight down the cue the projection collapses, so fall back to
        "drag down = pull back". */
    computePullMapping() {
        const ball = this.game.cueball.mesh.position;
        const angle = this.manualActive ? this.aimAngle : this.game.controls.getAzimuthalAngle();
        const bx = Math.sin(angle), bz = Math.cos(angle); // backwards, away from the shot
        const cosE = Math.cos(this.effElev), sinE = Math.sin(this.effElev);

        const toScreen = (x, y, z) => {
            this.tmp.set(x, y, z).project(this.game.camera);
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
    }

    /** Project the pointer onto the table plane at ball height, or null. */
    planePoint(e) {
        this.ndc.set(
            (e.clientX / window.innerWidth) * 2 - 1,
            -(e.clientY / window.innerHeight) * 2 + 1
        );
        this.raycaster.setFromCamera(this.ndc, this.game.camera);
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
        if (fire) {
            this.beginStrike((this.pull / MAX_PULL) * this.maxImpulse);
        } else {
            if (this.pull < -0.002) {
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

    update(dt) {
        if (!this.enabled) {
            this.group.visible = false;
            return;
        }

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
            // Free the spin pad, unless the AI's stick owns it.
            if (!this.gameState.aiAddressing) this.gameState.spinControl.setYMin(-1);
            return;
        } else if (this.gameState.charging) {
            // Mirror the charging strength bar as backswing.
            const bar = this.gameState.ui.strengthBar;
            this.pull = Math.min(MAX_PULL, (bar.strength / this.maxImpulse) * MAX_PULL);
        }

        const ball = this.game.cueball.mesh.position;
        const angle = this.manualActive ? this.aimAngle : this.game.controls.getAzimuthalAngle();
        this.group.position.copy(ball);
        this.group.rotation.y = angle;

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

export { CueStick, buildStickMeshes, gatherStickConstraints, reachableYMin,
         elevationFor, TIP_GAP, MAX_PULL };
