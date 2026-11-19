import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';
import { TABLE_LENGTH, TABLE_WIDTH, BODY_OUT, onTableChange } from '../physics/tuning.js';
import { aimToward, fitTable } from './OverheadFit.js';

// The HUD the table is kept clear of (fitTable). The left column (Exit and
// the sidebar) counts down the whole screen, so the table stays put when the
// sidebar grows or shrinks; the rest count as they stand. On a touch screen
// (TouchLayout) the sidebar is in the menu and the four buttons top left
// take its place, counted with the room kept below them for the buttons
// that come and go (touch.css), the power bar's place on the left edge
// (touchPower, counted whether or not the bar shows) and the practice
// buttons on the right (touchPlay, counted in free practice even while
// they are put away).
const COLUMN = ['exitBtn', 'sidebar'];
const HUD = ['helpBtn', 'aiDiffWrap', 'matchHud', 'nineHud', 'snookerHud', 'spinControl', 'mobileControls',
             'gamelog', 'touchHud', 'touchPower', 'touchPlay'];
// The log counts as tall as it is when the table is fitted, and at least as
// tall as its three newest lines with one of them on two rows; on a touch
// screen it shows one line.
const LOG_ROWS = 4, LOG_ROWS_TOUCH = 1;
// The table fills the whole screen instead when keeping clear would leave
// it under this share of that size (fitTable); while Ball Setup's drawer is
// open, under this one.
const MIN_SHARE = 0.5, MIN_SHARE_SETUP = 0.4;
// The camera's height over the bed. From straight above with no perspective
// any height above the lamps gives the same picture.
const CAMERA_HEIGHT = 4;
// A press reaches a ball this many pixels beyond its edge on screen: more
// for a finger than for a mouse pointer.
const REACH_TOUCH = 16, REACH_MOUSE = 4;
// A press that moves at least this far is a drag (CueStick's MIN_FIRE_PX),
// and the click that ends it does nothing more.
const DRAG_PX = 4;

/**
 * The overhead view: the same table, balls, lines and zones seen from
 * straight above through a camera with no perspective, so angles and
 * distances are true everywhere and the balls are exact circles. It plays
 * the way 2D pool games do: press anywhere on the cloth and drag to aim (the
 * aim points from the cue ball at the pointer), then grab the cue stick
 * behind the ball and pull it back for power (CueStick, which also draws the
 * stick as a handle when the cue stick mode is off). Balls in hand, Place
 * Ball and Ball Setup are dragged on the flat table.
 *
 * While it is on, the aim is its own angle (`aimAngle`, read through
 * Game.aimAngle()), as manual cue keeps the stick's; leaving swings the
 * orbit camera onto it.
 */
class Overhead {
    constructor(gameState){
        this.gs = gameState;
        this.game = gameState.game;
        this.enabled = false;
        this.aimAngle = 0;
        // Dragging balls from above for Place Ball ('place', the cue ball)
        // or Ball Setup ('setup', any ball); null otherwise.
        this.placing = null;
        this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2 * CAMERA_HEIGHT);
        // The last fitTable result, and whether the table needs fitting again
        // (the screen or the table changed, or a new game started).
        this.fitInfo = null;
        this.needsFit = true;
        // The press being dragged: { kind: 'aim' | 'ball' | 'stick', id,
        // x, y, moved } (pixels).
        this.press = null;
        // The click that ends a drag is not a tap.
        this.eatClick = false;
        // The last press's pointer: 'mouse', 'touch' or 'pen'.
        this.pointerType = 'mouse';
        // Whether the log has said the cue ball drags (ball in hand).
        this.inHandShown = false;

        this.raycaster = new THREE.Raycaster();
        this.ndc = new THREE.Vector2();
        this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -Ball.RADIUS);
        this.hit = new THREE.Vector3();
        this.tmp = new THREE.Vector3();
        this.button = document.getElementById('overheadBtn');
        // At ball-centre height, and the table refitted, on every table.
        onTableChange(() => {
            this.plane.constant = -Ball.RADIUS;
            this.needsFit = true;
        });

        // Capture phase, registered after the cue stick's, so a grab of the
        // stick is seen (cueStick.pulling) and left to it.
        window.addEventListener('pointerdown', e => this.onPointerDown(e), true);
        window.addEventListener('pointermove', e => this.onPointerMove(e));
        for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, e => this.onPointerUp(e));
    }

    /** The overhead camera is the one drawn: the view is on and the free
        camera isn't flying. */
    get viewing(){
        return this.enabled && !this.gs.freeCam.enabled;
    }

    /** O and the Overhead button. */
    toggle(){
        const gs = this.gs;
        if (gs.cueStick.pulling){
            gs.ui.log('Finish or cancel the shot before changing the view');
            return;
        }
        this.set(!this.enabled);
        if (this.enabled){
            gs.ui.log('Overhead view: drag on the cloth to aim, then grab the cue stick behind the ball, ' +
                      'pull it back for power and let go to shoot');
            gs.ui.log('The arrow keys or buttons fine-tune the aim. O or the 3D View button goes back');
            // Again with these lines in the log, which may wrap on a phone.
            this.needsFit = true;
        } else {
            gs.ui.log('3D view again, aimed the same way');
        }
    }

    /** Turn the view on or off, keeping the aim. A look-around in the free
        camera lands first; manual cue, which flies its own camera, goes off
        (its aim stays); Place Ball or Ball Setup carries on in the new
        view. */
    set(on){
        if (on === this.enabled) return;
        const gs = this.gs, cams = gs.cameras, fc = gs.freeCam;
        const aim = this.game.aimAngle();
        if (on && gs.cueStick.manualAim){
            cams.setManualCue(false);
            gs.ui.log('Manual cue flies its own camera, so it is off in the overhead view');
        }
        const placing = gs.ballSetup.placeMode ? 'setup'
            : this.placing || (fc.enabled && fc.mode === 'place' ? 'place' : null);
        if (placing || (fc.enabled && fc.mode === 'inspect')) cams.exitCam();
        this.cancelPress();
        if (on){
            this.aimAngle = aim;
            this.enabled = true;
            document.body.classList.add('overhead');
            this.fit();
        } else {
            this.enabled = false;
            document.body.classList.remove('overhead');
            gs.aim.orbitTo(this.aimAngle);
        }
        this.syncControls();
        if (placing) cams.enterCam(placing);
        cams.refreshButtons();
    }

    /** No orbiting, zooming or panning while the overhead camera is drawn;
        the orbit camera's own controls otherwise (unless a camera flies). */
    syncControls(){
        this.game.controls.enabled = this.viewing ? false : !this.gs.freeCam.enabled;
    }

    /** Place Ball or Ball Setup from above (CameraModes.enterCam). Ball
        Setup refits the table clear of its drawer, so every ball can be
        reached, and back when it closes. */
    startPlacing(mode){
        this.placing = mode;
        if (mode === 'setup') this.needsFit = true;
        this.cancelPress();
    }

    stopPlacing(){
        if (this.placing === 'setup') this.needsFit = true;
        this.placing = null;
        this.cancelPress();
    }

    /** Drop the drag in progress, if any. */
    cancelPress(){
        if (this.press && this.press.kind === 'ball') this.gs.freeCam.dragBall = null;
        this.press = null;
    }

    /** Every frame, before anything reads the aim or draws. */
    update(){
        if (!this.enabled) return;
        // Not while the cue ball is placed: its HUD is out of the way then.
        if (this.needsFit && this.placing !== 'place') this.fit();
        if (!this.viewing && this.press) this.cancelPress();
        if (this.viewing && this.game.controls.enabled) this.game.controls.enabled = false;
        // Say once, as ball in hand comes up, that the cue ball drags.
        const inHand = this.viewing && !this.placing && this.inHand();
        if (inHand && !this.inHandShown) this.gs.ui.log(this.inHandWords());
        this.inHandShown = inHand;
    }

    /** What the log says as the cue ball comes into hand from above. */
    inHandWords(){
        const mm = this.gs.matchManager;
        if (mm.active ? mm.snooker : this.game.onSnooker) return 'Cue ball in hand: drag it where you want it in the D';
        if (!mm.isBreak) return 'Ball in hand: drag the cue ball where you want it';
        const bounds = mm.placementBounds();
        return `Your break: drag the cue ball to place it${bounds && bounds.xMax !== undefined ? ' behind the head string' : ''}, ` +
               'or shoot from where it is';
    }

    /* ---------- Fitting the table ---------- */

    /** Fit the whole table, rails included, on the screen, clear of the
        HUD where it can be (fitTable), and point the camera straight down
        at it: on a landscape screen with the head end on the left, on an
        upright one with the head end at the bottom. */
    fit(){
        this.needsFit = false;
        const width = window.innerWidth, height = window.innerHeight;
        const obstacles = [];
        const column = COLUMN.map(rectOf).filter(Boolean);
        if (column.length) obstacles.push({ left: 0, top: 0, right: Math.max(...column.map(r => r.right)), bottom: height });
        const setup = this.placing === 'setup';
        for (const id of setup ? [...HUD, 'ballCatalog'] : HUD){
            const r = rectOf(id);
            if (r) obstacles.push(r);
        }
        const table = { length: TABLE_LENGTH + 2 * BODY_OUT, width: TABLE_WIDTH + 2 * BODY_OUT };
        const f = fitTable({ width, height }, table, obstacles, { minShare: setup ? MIN_SHARE_SETUP : MIN_SHARE });
        const cam = this.camera;
        Object.assign(cam, f.frustum);
        cam.position.set(0, CAMERA_HEIGHT, 0);
        cam.up.set(f.portrait ? 1 : 0, 0, f.portrait ? 0 : -1);
        cam.lookAt(0, 0, 0);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld();
        this.fitInfo = { ...f, width, height, obstacles };
    }

    /* ---------- Pointer ---------- */

    /** The table point under the pointer, at ball-centre height. */
    planePoint(e){
        this.ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
        this.raycaster.setFromCamera(this.ndc, this.camera);
        return this.raycaster.ray.intersectPlane(this.plane, this.hit);
    }

    /** Where table point `p` is on screen, in pixels. */
    toScreen(p){
        this.tmp.copy(p).project(this.camera);
        return { x: (this.tmp.x + 1) / 2 * window.innerWidth, y: (1 - this.tmp.y) / 2 * window.innerHeight };
    }

    /** How far from a ball's centre a press still reaches it, in pixels. A
        click carries no pointer type in every browser: it has the press's. */
    reach(e){
        const touch = (e.pointerType || this.pointerType) === 'touch';
        return Ball.RADIUS * this.fitInfo.scale + (touch ? REACH_TOUCH : REACH_MOUSE);
    }

    /** Is the press on (or within reach of) the cue ball? For the tap that
        starts a charge (Input.click). */
    nearCueBall(e){
        if (!this.viewing || !this.fitInfo) return false;
        const s = this.toScreen(this.game.cueball.mesh.position);
        return Math.hypot(s.x - e.clientX, s.y - e.clientY) <= this.reach(e);
    }

    /** May the cue ball be dragged without Place Ball? With ball in hand:
        in a match when the rules give it (in the D in snooker, behind the
        head string on a 9-ball break), in snooker practice while it is in
        hand in the D. */
    inHand(){
        const gs = this.gs;
        if (!gs.cameras.canPlaceCueBall()) return false;
        return gs.matchManager.active || gs.practiceCueInHand();
    }

    /** What a press may drag: 'setup' (any ball), 'place' (the cue ball)
        or null. */
    dragMode(){
        if (this.placing) return this.placing;
        return this.inHand() ? 'place' : null;
    }

    /** The ball a press picks up in `mode`: the one under it (FreeCam's
        pick), else the nearest within reach on screen. */
    pickBall(e, mode){
        const gs = this.gs;
        const under = gs.freeCam.pickBall(e, mode);
        if (under) return under;
        if (mode !== 'setup' && !gs.cameras.canPlaceCueBall()) return null;
        const balls = mode === 'setup' ? this.game.balls.filter(b => b.onTable && !b.fallen) : [this.game.cueball];
        let best = null, bestD = this.reach(e);
        for (const b of balls){
            const s = this.toScreen(b.mesh.position);
            const d = Math.hypot(s.x - e.clientX, s.y - e.clientY);
            if (d <= bestD){ best = b; bestD = d; }
        }
        return best;
    }

    /** A press on the table: the cue stick (taken by CueStick), a ball to
        drag, or the aim. While a shot charges a press doesn't aim, so the
        tap that shoots leaves the aim alone; nor does a press on the cue
        ball until it moves, as a tap there starts the charge. */
    onPointerDown(e){
        this.eatClick = false;
        if (!this.viewing || this.press || e.target !== this.game.renderer.domElement) return;
        this.pointerType = e.pointerType;
        const gs = this.gs;
        const press = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
        if (gs.cueStick.pulling){
            this.press = { ...press, kind: 'stick' };
            return;
        }
        const mode = this.dragMode();
        const ball = mode && this.pickBall(e, mode);
        if (ball){
            const fc = gs.freeCam;
            // A 9-ball break behind the head string, the snooker cue ball
            // in hand in the D; Ball Setup anywhere.
            fc.setBounds(mode === 'setup' ? null : gs.placementBounds());
            fc.dragBall = ball;
            this.press = { ...press, kind: 'ball' };
            fc.moveBallTo(e);
            e.preventDefault();
            return;
        }
        if (!gs.canShoot || gs.charging) return;
        this.press = { ...press, kind: 'aim', onCue: this.nearCueBall(e) };
        if (!this.press.onCue) this.aimAt(e);
    }

    onPointerMove(e){
        const p = this.press;
        if (!p || e.pointerId !== p.id) return;
        p.moved = Math.max(p.moved, Math.hypot(e.clientX - p.x, e.clientY - p.y));
        if (p.kind === 'ball'){
            if (this.gs.freeCam.dragBall) this.gs.freeCam.moveBallTo(e);
        } else if (p.kind === 'aim' && this.gs.canShoot && (!p.onCue || p.moved >= DRAG_PX)){
            this.aimAt(e);
        }
    }

    onPointerUp(e){
        const p = this.press;
        if (!p || e.pointerId !== p.id) return;
        this.press = null;
        if (p.kind === 'ball') this.gs.freeCam.dragBall = null;
        this.eatClick = p.kind !== 'aim' || p.moved >= DRAG_PX;
    }

    /** The click ending a drag (Input.click asks): true once, and it then
        does nothing else. */
    consumeClick(){
        const eat = this.eatClick;
        this.eatClick = false;
        return eat;
    }

    /** Aim from the cue ball at the pointer; a press on the cue ball itself
        leaves the aim as it is. */
    aimAt(e){
        const p = this.planePoint(e);
        if (!p) return;
        const a = aimToward(this.game.cueball.mesh.position, p, Ball.RADIUS);
        if (a !== null) this.aimAngle = a;
    }
}

/** A HUD piece's box on screen ({ left, top, right, bottom } in pixels), or
    null while it is hidden. */
function rectOf(id){
    const el = document.getElementById(id);
    if (!el || el.classList.contains('hide')) return null;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    let top = r.top;
    if (id === 'gamelog'){
        // Each line is its line height plus 2px of padding; then the log's
        // own padding and border.
        const line = (parseFloat(cs.lineHeight) || 18) + 2;
        const frame = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) +
                      parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
        const rows = document.body.classList.contains('touch') ? LOG_ROWS_TOUCH : LOG_ROWS;
        top = Math.min(top, r.bottom - rows * line - frame);
    }
    return { left: r.left, top, right: r.right, bottom: r.bottom };
}

export { Overhead };
