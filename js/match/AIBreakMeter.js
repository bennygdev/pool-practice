import { BREAK_TIMED_SCALE, BREAK_ZONES } from '../ui/StrengthBar.js';

/**
 * The AI playing the timed-break meter, on the same bar the player uses.
 */
class AIBreakMeter {
    constructor(bar){
        this.bar = bar;
        this.meter = null; // { at, locked, prev, started } while it is up
    }

    /** While up, the meter owns the bar. */
    get active(){ return !!this.meter; }

    get locked(){ return !!this.meter && this.meter.locked; }

    /** Put the meter up and start it sweeping; `at` is the point on the bar
        the needle is going to stop at. */
    show(at){
        this.meter = { at, locked: false, prev: 0, started: false };
        const bar = this.bar;
        bar.max = BREAK_TIMED_SCALE;
        bar.zones = BREAK_ZONES;
        bar.owner = 'AI';
        bar.auto = true;
        bar.visible = true; // resets the needle to 0 and the sweep to rising
    }

    /** Stop the needle dead on the AI's number. */
    lock(){
        const m = this.meter;
        if (!m || m.locked) return;
        m.locked = true;
        this.bar.auto = false;
        this.bar.strength = m.at * this.bar.max;
    }

    /** Lock the needle on the frame the sweep crosses the AI's number. Must
        run every frame the meter is up, or it compares a stale position. */

    update(){
        const m = this.meter;
        if (!m || m.locked) return;
        const p = this.bar.progress;
        if (m.started && ((m.prev <= m.at && p >= m.at) || (m.prev >= m.at && p <= m.at))){
            this.lock();
            return;
        }
        m.prev = p;
        m.started = true; // one full frame of travel before a crossing can count
    }

    hide(){
        if (!this.meter) return;
        this.meter = null;
        this.bar.visible = false;
        this.bar.auto = true;
        this.bar.owner = null;
    }
}

export { AIBreakMeter };
