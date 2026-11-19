import { MAX_IMPULSE } from '../physics/tuning.js';

const $ = id => document.getElementById(id);

// Let go under this share of a normal full shot and the shot is called off.
const CALL_OFF = 0.02;
// On a timed break, a press shorter than this (milliseconds) is a stray
// tap, called off too: the needle takes over a second to reach the first
// scoring zone (61% of its 1.8 s sweep, StrengthBar's BREAK_ZONES).
const TIMED_CALL_OFF_MS = 250;
// What the bar says until the first shot of the session.
const TIP_DRAG = 'Drag down to shoot';
const TIP_TIMED = 'Hold, let go to break';

/**
 * Shooting on a touch screen (TouchLayout switches it on). The power bar
 * (StrengthBar) rests upright on the left edge whenever a shot can be
 * played (#touchPower in touch.css). Put a finger on it and drag down: the
 * further, the more power, up to the bar's top end (150% on a break), with
 * the readout showing the percent. Let go to shoot; slide back up to the
 * start (under CALL_OFF) and let go to call the shot off.
 *
 * Letting go plays the shot Space plays at that strength
 * (GameState.releaseShot): the plain shot, or with the cue stick on the
 * stick's stroke, the stick drawing back with the bar meanwhile (CueStick
 * mirrors a charge). The stick can still be grabbed and pulled instead.
 *
 * On a timed break, hold the bar: the needle sweeps while the finger is
 * down, and letting go stops it and breaks, as letting go of Space does.
 *
 * Until the first shot of the session the bar says how it works.
 */
class TouchShot {
    constructor(gameState){
        this.gs = gameState;
        this.bar = gameState.ui.strengthBar;
        this.enabled = false;
        // The finger on the bar: { id, timed, at (when it went down, the
        // event's time stamp), start (pixels along the bar), length (the
        // bar's, in pixels) }; null while there is none.
        this.hold = null;
        // A shot has been played this session (the hint goes).
        this.played = false;
        this.tip = null;
        this.tipText = '';
        // Where the bar lives on other screens.
        this.home = null;
        this.bar.domElement.addEventListener('pointerdown', e => this.onDown(e));
        window.addEventListener('pointermove', e => this.onMove(e));
        window.addEventListener('pointerup', e => this.onUp(e, false));
        window.addEventListener('pointercancel', e => this.onUp(e, true));
    }

    /** On a touch screen the bar moves into its place on the left edge and
        stands upright; elsewhere it goes back to the middle of the bottom. */
    setEnabled(on){
        if (on === this.enabled) return;
        const el = this.bar.domElement;
        if (!on){
            this.letGo();
            // A charge keeps the bar; the resting bar goes.
            if (!this.busy) this.bar.visible = false;
            el.classList.remove('resting', 'teach', 'nudge');
            this.home.parent.insertBefore(el, this.home.next);
        } else {
            if (!this.tip) this.makeTip();
            this.home = { parent: el.parentNode, next: el.nextSibling };
            $('touchPower').appendChild(el);
        }
        this.enabled = on;
        this.bar.setVertical(on);
    }

    /** The hint along the bar: a few words and an arrow pointing down. */
    makeTip(){
        this.tip = document.createElement('div');
        this.tip.className = 'power-tip';
        this.tip.innerHTML = '<span></span><svg viewBox="0 0 12 16" aria-hidden="true" fill="none" stroke="currentColor" ' +
            'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 1v13"/><path d="M1.5 9.5 6 14l4.5-4.5"/></svg>';
        this.bar.domElement.appendChild(this.tip);
    }

    /** Something else has the bar: a charge (Space, or this bar held), the
        cue stick's pull, or the AI's break meter. */
    get busy(){
        const gs = this.gs;
        return gs.charging || gs.cueStick.pulling || gs.aiBreakMeter.active;
    }

    /** A finger is on the bar. */
    get holding(){
        return !!this.hold;
    }

    /* ---------- Every frame ---------- */

    /** The bar rests in view, empty, while a shot can be played and nothing
        else has it, and hides otherwise (the balls rolling, the AI's turn,
        placing balls). */
    update(){
        if (!this.enabled) return;
        const gs = this.gs, bar = this.bar, el = bar.domElement;
        const busy = this.busy;
        if (!busy){
            const show = gs.state === 'playing' && gs.canShoot;
            if (show && !bar.visible){
                bar.visible = true;
                bar.auto = false;
            } else if (!show && bar.visible){
                bar.visible = false;
            }
        }
        // At rest the readout has nothing to say; until the first shot the
        // hint says what to do.
        el.classList.toggle('resting', !busy);
        const teach = !this.played && !busy;
        el.classList.toggle('teach', teach);
        if (teach){
            const text = gs.timedBreakArmed ? TIP_TIMED : TIP_DRAG;
            if (text !== this.tipText){
                this.tipText = text;
                this.tip.firstChild.textContent = text;
            }
        }
    }

    /* ---------- The finger on the bar ---------- */

    /** A press on the bar starts the shot: the bar follows the finger, or
        on a timed break the needle starts sweeping. */
    onDown(e){
        const gs = this.gs, bar = this.bar;
        if (!this.enabled || this.hold || !bar.visible) return;
        if (gs.state !== 'playing' || !gs.canShoot || this.busy) return;
        e.preventDefault();
        // Moves and the lift reach the bar even off its edge; a pointer the
        // browser has already dropped can't be captured.
        try { bar.domElement.setPointerCapture(e.pointerId); } catch (err) { /* see above */ }
        const timed = gs.timedBreakArmed;
        const track = bar.strengthBar.parentNode.getBoundingClientRect();
        this.hold = {
            id: e.pointerId, timed, at: e.timeStamp,
            start: bar.vertical ? e.clientY : e.clientX,
            length: Math.max(1, bar.vertical ? track.height : track.width),
        };
        gs.startCharge(timed);
        this.update();
    }

    /** Dragging along the bar sets the power: the distance from where the
        finger went down, as a share of the bar's length. */
    onMove(e){
        const h = this.hold;
        if (!h || e.pointerId !== h.id) return;
        // Called off meanwhile (the cancel button, Esc).
        if (!this.gs.charging){
            this.hold = null;
            return;
        }
        if (h.timed) return;
        const d = (this.bar.vertical ? e.clientY : e.clientX) - h.start;
        this.bar.strength = Math.max(0, Math.min(1, d / h.length)) * this.bar.max;
    }

    /** Letting go shoots, unless the bar is back under CALL_OFF (or a timed
        break was only tapped), or the browser took the touch away
        (`cancelled`), which call the shot off. */
    onUp(e, cancelled){
        const h = this.hold;
        if (!h || e.pointerId !== h.id) return;
        this.hold = null;
        const gs = this.gs, bar = this.bar;
        if (!gs.charging) return;
        const off = cancelled || (h.timed ? e.timeStamp - h.at < TIMED_CALL_OFF_MS
                                          : bar.strength < CALL_OFF * MAX_IMPULSE);
        if (off) gs.cancelCharge();
        else gs.releaseShot();
        // Back at rest at once (or hidden as the shot goes), with no frame
        // in between.
        this.update();
    }

    /** Drop the finger's hold, calling the shot off (the touch layout is
        switching off). */
    letGo(){
        if (!this.hold) return;
        this.hold = null;
        if (this.gs.charging) this.gs.cancelCharge();
    }

    /* ---------- Teaching it ---------- */

    /** A shot has been played (GameState.fireShot): the hint goes. */
    onShotFired(){
        this.played = true;
    }

    /** What to do with the bar, in words. */
    words(){
        if (this.gs.timedBreakArmed) return 'Timed break: hold the power bar on the left, and let go to stop the needle and break';
        return this.gs.cueStick.enabled
            ? 'To shoot, drag the power bar on the left down and let go, or pull the cue stick back'
            : 'To shoot, drag the power bar on the left down and let go';
    }

    /** A session starts on a touch screen (a practice or a match from the
        start menu): one line in the log on how to shoot. */
    greet(){
        if (!this.enabled) return;
        this.gs.ui.log('Touch screen: drag the power bar on the left down for power and let go to shoot; ' +
                       'slide back up and let go to call it off');
    }

    /** A tap on the cue ball, which charged a shot before the bar: the bar
        pulses and the log says how to shoot (once, not again and again). */
    pointAtBar(){
        const words = this.words();
        const last = this.gs.ui.logList.lastElementChild;
        if (!last || last.textContent !== words) this.gs.ui.log(words);
        const el = this.bar.domElement;
        el.classList.remove('nudge');
        // Start the pulse again from the beginning.
        void el.offsetWidth;
        el.classList.add('nudge');
    }
}

export { TouchShot, CALL_OFF, TIMED_CALL_OFF_MS };
