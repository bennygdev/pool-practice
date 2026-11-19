import { MAX_IMPULSE } from '../physics/tuning.js';

const CHARGE_TIME = 1.8; // seconds from empty to full

// Timed break: the bar becomes a needle sweeping a zoned track, up to 200%.
const BREAK_TIMED_SCALE = 2.0;

// Scoring zones as fractions of the bar, nested widest-first; the narrowest
// band holding the needle scores. The prize sits at 74% of the sweep, not the
// end, where the needle lingers as it reverses. At the 1.8 s sweep the windows
// last ~470 ms (good), ~230 ms (great) and ~80 ms (perfect). Power is flat per
// zone, so a mistimed break is a plain 100%.
const BREAK_ZONES = [
    { name: 'base',    from: 0,      to: 1,      power: 1.00, color: '#3d7fb0', label: '' },
    { name: 'good',    from: 0.610,  to: 0.870,  power: 1.35, color: '#e8c22a', label: 'GOOD' },
    { name: 'great',   from: 0.675,  to: 0.805,  power: 1.65, color: '#e8802a', label: 'GREAT' },
    { name: 'perfect', from: 0.7175, to: 0.7625, power: 2.00, color: '#d63b2f', label: 'PERFECT' },
];

/** The narrowest zone containing `fraction` (0-1 of the bar). */
function zoneAt(zones, fraction){
    for (let i = zones.length - 1; i >= 0; i--){
        const z = zones[i];
        if (fraction >= z.from && fraction <= z.to) return z;
    }
    return zones[0];
}

/** A div of class `cls`, appended to `parent`. */
function part(cls, parent){
    const el = document.createElement('div');
    el.className = cls;
    parent.appendChild(el);
    return el;
}

/**
 * The power bar (styled in styles.css under .power). Normally a fill that
 * charges up and down; stretched past 100% for a break, with a tick where
 * 100% sits; on a timed break a needle sweeping coloured zones. Across the
 * screen, filling to the right; on a touch screen (`vertical`, touch.css)
 * an upright bar on the left edge, filling downwards.
 */
class StrengthBar {
    constructor(){
        this.domElement = part('power', document.body);
        // Upright: the fill, the marks and the zones run down the bar.
        this.vertical = false;
        const track = part('power-track', this.domElement);
        this.strengthBar = part('power-fill', track);
        // Where 100% sits once the scale is stretched for a break.
        this.fullMark = part('power-full-mark', track);
        // The pace the A key recommends, set through `hint`.
        this.hintMark = part('power-hint', track);
        this._hint = null;
        // Timed break: the track shows the zones and a needle replaces the fill.
        this.zoneWrap = part('power-zones', track);
        this.needle = part('power-needle', track);
        this._zones = null;
        // Percent readout: at the soft end a few percent matters.
        this.readout = part('power-readout', this.domElement);
        // Names the AI while it plays its break on this bar.
        this.caption = part('power-caption', this.domElement);

        this._strength = 0;
        this._direction = 1;
        this._fine = false;
        // Top of the scale as a fraction of a normal full shot: 1 usually,
        // BREAK_SCALE while a break is on the table.
        this._max = 1;
        // False while the cue stick's drag sets the strength directly.
        this.auto = true;
    }

    // Time-based charge that ping-pongs between 0 and the top of the scale,
    // always taking CHARGE_TIME end to end.
    update(dt = 1 / 60){
        if (this.visible && this.auto){
            let value = this._strength + this._direction * this._max * dt / CHARGE_TIME;
            if (value >= this._max){
                value = this._max;
                this._direction = -1;
            } else if (value <= 0){
                value = 0;
                this._direction = 1;
            }
            this.strength = value;
        }
    }

    // The shot impulse (N·s) the current fill is worth.
    get strength(){
        return this._strength * MAX_IMPULSE;
    }

    // Fraction of the current scale, 0-1 (the AI mirrors it during the lag).
    get progress(){
        return this._max ? this._strength / this._max : 0;
    }

    // The style properties along the bar: its length and a point on it.
    get lengthProp(){ return this.vertical ? 'height' : 'width'; }

    get posProp(){ return this.vertical ? 'top' : 'left'; }

    set strength(strength){
        if (strength < 0) strength = 0;
        if (strength > this._max) strength = this._max;
        this._strength = strength;
        // The upright bar is narrow: the number above, the words below it.
        const sep = this.vertical ? '\n' : '  ·  ';

        // Timed mode moves the needle; the readout names the zone it's in
        // (by its colour alone on the narrow upright bar).
        if (this._zones){
            const f = this.progress;
            this.needle.style[this.posProp] = `${f * 100}%`;
            const z = zoneAt(this._zones, f);
            const pct = Math.round(z.power * 100);
            this.readout.textContent = z.label && !this.vertical ? `${z.label}${sep}${pct}%` : `${pct}%`;
            this.readout.style.color = z.label ? z.color : '#fff';
            return;
        }
        this.readout.style.color = '#fff';

        const percent = strength * 100;
        this.strengthBar.style[this.lengthProp] = `${percent / this._max}%`;
        // Past 100% (break only) shows red.
        this.strengthBar.style.background =
            strength > 1 ? '#c33' : (this._fine ? '#2a8' : '#22a');
        // One decimal below 10%.
        const shown = percent < 10 ? percent.toFixed(1) : percent.toFixed(0);
        const tag = this._fine ? `${sep}fine` : (this._max > 1 ? `${sep}break` : '');
        this.readout.textContent = `${shown}%${tag}`;
    }

    /** Lay the bar upright (a touch screen) or across. Every mark moves to
        the other axis and the zones are drawn again. */
    setVertical(on){
        if (on === this.vertical) return;
        for (const el of [this.strengthBar, this.fullMark, this.hintMark, this.needle]){
            el.style.removeProperty(this.lengthProp);
            el.style.removeProperty(this.posProp);
        }
        this.vertical = on;
        this.domElement.classList.toggle('vertical', on);
        const zones = this._zones;
        this._zones = null;
        this.zones = zones;
        this.fullMark.style[this.posProp] = `${100 / this._max}%`;
        this.paintHint();
        this.strength = this._strength;
    }

    // Stretch the scale for a break shot (BREAK_SCALE) or put it back to a
    // normal 100% top end. The 100% tick only appears while stretched.
    set max(value){
        if (value === this._max) return;
        this._max = value;
        this.fullMark.style[this.posProp] = `${100 / value}%`;
        this.fullMark.style.display = !this._zones && value > 1 ? 'block' : 'none';
        this.paintHint();
        this.strength = this._strength; // re-clamp and repaint
    }

    // The recommended pace as a fraction of a normal full shot, or null.
    set hint(value){
        this._hint = value;
        this.paintHint();
    }

    get hint(){
        return this._hint;
    }

    paintHint(){
        const on = this._hint !== null && this._hint !== undefined && !this._zones;
        this.hintMark.style.display = on ? 'block' : 'none';
        if (on) this.hintMark.style[this.posProp] = `${Math.min(100, 100 * this._hint / this._max)}%`;
    }

    // A zone table turns the bar into the timed-break meter; null restores the
    // fill. Compared by identity because it is set every frame.
    set zones(list){
        if ((list || null) === this._zones) return;
        this._zones = list || null;
        const on = !!this._zones;

        this.zoneWrap.replaceChildren();
        this.zoneWrap.style.display = on ? 'block' : 'none';
        this.needle.style.display = on ? 'block' : 'none';
        this.strengthBar.style.display = on ? 'none' : 'block';
        // No 100% tick while the zones show.
        this.fullMark.style.display = !on && this._max > 1 ? 'block' : 'none';
        this.paintHint();

        if (on){
            for (const z of this._zones){
                const band = part('power-band', this.zoneWrap);
                band.style[this.posProp] = `${z.from * 100}%`;
                band.style[this.lengthProp] = `${(z.to - z.from) * 100}%`;
                band.style.background = z.color;
            }
        }
        this.strength = this._strength; // repaint into the new look
    }

    get zones(){
        return this._zones;
    }

    // The zone under the needle, or null for an ordinary fill.
    get zone(){
        return this._zones ? zoneAt(this._zones, this.progress) : null;
    }

    // Name the shooter above the bar, or null for your own meter.
    set owner(name){
        this.caption.textContent = name ? `${name} BREAK` : '';
        this.caption.style.display = name ? 'block' : 'none';
    }

    get max(){
        return this._max;
    }

    // Fine-stroke mode: re-tint the fill and tag the readout.

    set fine(value){
        this._fine = !!value;
        this.strength = this._strength; // repaint the fill and readout
    }

    get fine(){
        return this._fine;
    }

    set visible(value){
        if (value){
            if (!this.visible){
                this.strength = 0; // through the setter, so the readout resets too
                this._direction = 1;
            }
            this.domElement.style.display = 'flex';
        } else {
            this.domElement.style.display = 'none';
        }
    }

    get visible(){
        return this.domElement.style.display == 'flex';
    }
}

export { StrengthBar, BREAK_TIMED_SCALE, BREAK_ZONES, zoneAt };
