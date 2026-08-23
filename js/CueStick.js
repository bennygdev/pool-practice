import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from './Ball.js';
import { MAX_IMPULSE } from './StrengthBar.js';

const DEG = Math.PI / 180;

// Stick dimensions (metres), close to a real 57" two-piece cue.
const STICK_LEN = 1.45;
const TIP_R = 0.0065;
const BUTT_R = 0.0145;
const TIP_GAP = 0.012;      // default resting gap between tip and ball surface
const MIN_GAP = 0.01;       // closest the tip can address the ball (slider min)
const MAX_GAP = 0.30;       // farthest address distance (slider max)
// Only the retired bridge-hand code uses this; kept so that code still reads.
const BRIDGE_BACK = 0.12;   // bridge hand sat this far behind the tip
const MAX_PULL = 0.34;      // full-power backswing
// A stroke is cancelled when the grab never became a drag, not when it was
// gentle — a soft tap is a shot like any other. The two guards below catch the
// real accident (a click on the stick that goes nowhere): the pull must leave a
// ±2mm dead band around the rest position, mirroring the forward re-plant
// threshold, and the pointer must have actually travelled.
const MIN_FIRE_PULL = 0.002;
const MIN_FIRE_PX = 4;
// Fine-stroke scale while Shift is held at the moment of the grab: the same
// pointer travel buys a fifth of the power, so the whole drag range becomes
// 0-20% and touch shots get five times the resolution. (Shift is already the
// finest-adjustment modifier on the aim keys.)
const FINE_SCALE = 0.2;
const MAX_TIP = 0.7;        // tip offset limit as a fraction of R (matches WhiteBall)

// Clearance scan for the minimum cue elevation. The stick is a straight rod
// from the contact point backwards, so anything under that line — a ball
// sitting behind the cue ball, or the wooden rail when shooting away from a
// cushion — forces the butt up.
const RAIL_TOP = 0.042;     // rail height above the bed the stick must clear
// Ball-centre lines where the stick clears the cushion nose and is over the
// rail (≈ WALL_X / WALL_Z + a small margin). CUSHION_X was 1.31 — well inside
// the bed — so near an end rail the stick read as "over the rail" for *any*
// shot, including ones run parallel to or toward that rail. Matching it to the
// nose keeps the restriction directional: it only shows when the stick actually
// reaches back over the cushion (i.e. shooting away from the rail).
const CUSHION_X = 1.358;
const CUSHION_Z = 0.675;
const SCAN_MAX = 0.9;       // how far behind the ball obstructions matter
const CLEAR = 0.008;        // clearance margin over an obstructing ball
// How much lift auto mode applies by itself per obstruction type. Anything
// that would need more than this blocks the LOW contact points instead —
// until the player raises the elevation slider, which unlocks them again
// (angling the tip down at the ball like a real jacked-up draw shot).
const RAIL_ELEV_CAP = 15 * DEG;
const BALL_ELEV_CAP = 30 * DEG;
const MAX_ELEV = 72 * DEG;

/** Stick radius at distance s behind the tip (it tapers tip → butt). */
function stickRadiusAt(s) {
    return TIP_R + (BUTT_R - TIP_R) * Math.min(1, s / STICK_LEN);
}

/** Build the cue's tapered segments into `stick` — tip face at local z = 0,
    butt toward +Z. Shared by the player's stick and the AI opponent's. */
function buildStickMeshes(stick) {
    // Segments along local +Z (away from the ball), tip face at z = 0.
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

    // First point where the stick line leaves the bed and is over a rail —
    // the nearest crossing needs the steepest angle, so stop there. Only
    // the stick's own (thin, tapered) radius has to clear the rail wood.
    for (let s = 0.04; s <= SCAN_MAX; s += 0.03) {
        const px = ball.x + bx * s, pz = ball.z + bz * s;
        if (Math.abs(px) > CUSHION_X || Math.abs(pz) > CUSHION_Z) {
            constraints.push({
                s, H: RAIL_TOP + stickRadiusAt(s),
                cap: RAIL_ELEV_CAP, type: 'over the rail'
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
 * Poolians-style cue stick: the stick hangs behind the cue ball along the
 * current aim (the orbit camera's azimuth), its tip pointing at the contact
 * point chosen on the spin control. Drag the stick backwards and release to
 * shoot — power is how far it was pulled. The space-charge shot still works;
 * the stick mirrors the charge and plays the same stroke animation.
 *
 * Realism restrictions: obstructions behind the cue ball (another ball, a
 * rail) force a minimum elevation, and a steeply jacked-up cue can only
 * strike the top of the ball — the spin control's reachable area shrinks to
 * match, turning those shots into forced follow shots.
 */
class CueStick {
    constructor(game, gameState) {
        this.game = game;
        this.gameState = gameState;
        this.enabled = false;

        this.state = 'aim';   // 'aim' | 'striking'
        this.pull = 0;        // current backswing (metres, briefly negative while re-planting)
        this.tipGap = TIP_GAP; // resting tip-to-ball distance (the "bridge length")
        this.randomGap = false; // hardcore: a fresh natural distance every address
        // this.showHand = true;  // retired with the bridge hand, see buildStick
        this._addressed = false;

        // Manual-cue mode: the camera flies free and the stick is aimed by
        // hand in one continuous grab — sliding sideways swings it around the
        // cue ball, moving toward/away sets the backswing, release shoots.
        // aimAngle replaces the camera azimuth as the aim.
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
        /* Retired to make room for the parallel-aim section of the drawer.
           randomGap keeps its field and its code paths, pinned false, so the
           cue distance is always the slider's. The bridge hand went further:
           the hand itself is gone, not just its checkbox — see buildStick.
        const randChk = document.getElementById('gapRandChk');
        randChk.addEventListener('change', () => {
            this.randomGap = randChk.checked;
            this.gapSlider.disabled = this.randomGap;
            if (this.randomGap) this.setGap(this.rollGap());
            else this.setGap(Number(this.gapSlider.value) / 100);
        });
        const bridgeChk = document.getElementById('bridgeChk');
        bridgeChk.addEventListener('change', () => {
            this.showHand = bridgeChk.checked;
        });
        */

        // Capture-phase on window so a grab of the stick wins over the
        // OrbitControls listeners on the canvas (stopPropagation keeps the
        // camera from orbiting while the stick is being pulled).
        window.addEventListener('pointerdown', this.onPointerDown.bind(this), true);
        window.addEventListener('pointermove', this.onPointerMove.bind(this));
        window.addEventListener('pointerup', this.onPointerUp.bind(this));
        // Now that even a feather-light pull fires, releasing gently is no
        // longer a way out of a stroke you've thought better of. Esc is —
        // handled here rather than in GameState.keydown, which returns early
        // while the free cam (i.e. manual-cue mode) owns the keyboard.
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

        /* Closed-bridge hand (retired along with its checkbox): a fist the
           shaft slid through. It lived on the pitch group (not the stick), so
           it stayed planted during the backswing and stroke like a real bridge
           hand. Nothing builds it now, so `this.hand` no longer exists — see
           the matching block in update() before bringing it back.
        this.hand = new THREE.Group();
        const skin = new THREE.MeshStandardMaterial({ color: 0xc98d64, roughness: 0.85, metalness: 0 });
        const palm = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 12), skin);
        palm.scale.set(0.85, 0.62, 1.2);
        palm.castShadow = true;
        this.hand.add(palm);
        const knuckles = new THREE.Mesh(new THREE.SphereGeometry(0.016, 12, 10), skin);
        knuckles.position.set(0.011, 0.016, -0.012);
        knuckles.castShadow = true;
        this.hand.add(knuckles);
        const thumb = new THREE.Mesh(new THREE.SphereGeometry(0.011, 12, 10), skin);
        thumb.position.set(-0.019, 0.013, 0.014);
        thumb.castShadow = true;
        this.hand.add(thumb);
        this.pitch.add(this.hand);
        */
    }

    /** A believable spread of where the bridge hand naturally lands. */
    rollGap() {
        return 0.03 + Math.random() * 0.19;
    }

    setGap(m) {
        this.tipGap = Math.min(MAX_GAP, Math.max(MIN_GAP, m));
        this.gapLabel.textContent =
            `Cue distance: ${(this.tipGap * 100).toFixed(1)} cm${this.randomGap ? ' (random)' : ''}`;
    }

    /** The stick is on the table only while a shot can actually be lined up.
        In a match that excludes the tail of the player's own shot — the cue
        ball may sleep before the referee has resolved the turn, and the stick
        must not flash back up just before the AI takes over. */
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

    /** What a full backswing is worth right now. The stroke follows whatever
        scale the strength bar is showing, so a break drags out to 150% over
        the same pull length — a break stroke is harder, not longer. */
    get maxImpulse() {
        return this.gameState.ui.strengthBar.max * MAX_IMPULSE;
    }

    setEnabled(value) {
        this.enabled = value;
        if (!value) {
            if (this.pulling) this.endPull();
            this.pull = 0;
            this.state = 'aim';
            this._addressed = false;
            this.group.visible = false;
            this.gameState.spinControl.setYMin(-1);
        }
    }

    onPointerDown(e) {
        if (!this.enabled || this.pulling || this.state !== 'aim') return;
        if (e.target !== this.game.renderer.domElement) return;
        if (!this.aiming || this.gameState.charging) return;
        // A timed break's power is won on the meter, so the backswing must not
        // also be able to set it — tap the ball (or space) to open the meter.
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
        // Sampled once, not read live in the move handler: a Shift pressed or
        // released mid-stroke would rescale the pull under the player's hand
        // and make the power jump.
        this.fine = e.shiftKey ? FINE_SCALE : 1;
        this.computePullMapping();

        // Manual mode: track the grab in polar coordinates around the cue
        // ball, so angle and power both live in the same drag. If the pointer
        // doesn't project onto the table (camera at eye level), keep the
        // screen-space pull as a fallback.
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
        Looking straight down the cue the projection collapses — fall back to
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

        // Manual mode: one continuous grab, like a real grip. Sliding
        // sideways swings the stick around the cue ball; moving away from
        // the ball pulls back for power, toward it eases off (and past the
        // rest position slides the whole stick closer). Release to shoot.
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
        // Dragging past the rest position slides the stick toward the ball —
        // release without a stroke to re-plant the bridge there.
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
                if (!this.randomGap) this.gapSlider.value = (this.tipGap * 100).toFixed(1);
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
        // Measured against a normal full shot, not the (stretched) break
        // scale, so a break visibly comes through faster than anything else.
        this.strikeVel = 1.2 + 2.5 * (strength / MAX_IMPULSE); // stroke speed, m/s
        this.state = 'striking';
    }

    update(dt) {
        if (!this.enabled) {
            this.group.visible = false;
            return;
        }

        if (this.state === 'striking') {
            // Drive the tip forward; addressed from farther back the stroke
            // follows through the whole gap, so the ball is struck the moment
            // the tip actually arrives at it.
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
            this._addressed = false;
            this.group.visible = false;
            // Off the table there is no obstruction — free the spin pad, so a
            // stale clamp can't block low contact points. Not while the AI is
            // down on a shot though: its stick owns the pad then, and posts
            // its own restriction there from the same rule.
            if (!this.gameState.aiAddressing) this.gameState.spinControl.setYMin(-1);
            return;
        } else if (this.gameState.charging) {
            // Mirror the charging strength bar as backswing.
            const bar = this.gameState.ui.strengthBar;
            this.pull = Math.min(MAX_PULL, (bar.strength / this.maxImpulse) * MAX_PULL);
        }

        // A fresh address after every shot: in random mode the stick settles
        // at a new natural bridge distance, like re-planting your hand.
        if (!this._addressed) {
            this._addressed = true;
            if (this.randomGap) this.setGap(this.rollGap());
        }

        const ball = this.game.cueball.mesh.position;
        const angle = this.manualActive ? this.aimAngle : this.game.controls.getAzimuthalAngle();
        this.group.position.copy(ball);
        this.group.rotation.y = angle;

        // Local +Z points backwards (away from the shot) after the yaw above.
        const bx = Math.sin(angle), bz = Math.cos(angle);
        const constraints = gatherStickConstraints(this.game, bx, bz, ball);

        // Reachable contact heights: auto mode lifts the butt up to each
        // obstruction's cap on its own, and the elevation slider extends
        // that — so raising the cue unlocks lower tip placements, down to a
        // full jacked-up draw. With nothing behind, the whole ball is open.
        const yMin = reachableYMin(constraints, this.userElev);
        this.gameState.spinControl.setYMin(yMin);

        // Aim the tip at the (now clamped) contact point on the ball surface.
        const spin = this.game.cueball.spin;
        const offR = MAX_TIP * Ball.RADIUS;
        const cx = spin.x * offR;
        const cy = spin.y * offR;
        const surf = Math.sqrt(Math.max(Ball.RADIUS * Ball.RADIUS - cx * cx - cy * cy, 1e-6));
        this.stick.position.set(cx, cy, surf + this.tipGap + this.pull);

        /* Bridge hand planted behind the resting tip; the stick slid through
           it during the backswing and stroke. Retired with its checkbox.
        this.hand.visible = this.showHand;
        if (this.showHand) {
            this.hand.position.set(cx, cy - 0.02, surf + this.tipGap + BRIDGE_BACK);
        }
        */

        // Elevation needed to clear everything from that contact. The clamp
        // above guarantees this never exceeds max(slider, the type's cap).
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
         elevationFor, TIP_GAP, MAX_PULL, MAX_TIP };
