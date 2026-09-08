const CHARGE_TIME = 1.8; // seconds from empty to full

// Max impulse (N·s) of a 100% shot. At ball mass 0.17kg this is ~8.8 m/s at
// the tip, settling to ~5.3 m/s once the cloth grips. Tuned together with
// Ball.ROLL_DECEL: balls launch at a natural pace and the low cloth resistance
// carries them the realistic distance instead. Everything that converts a
// power fraction into an impulse (the cue stick, the advisor, the AI) reads it
// from here.
const MAX_IMPULSE = 1.5;

// A break is stroked harder than any shot in the game — the whole body goes
// into it — so break shots alone unlock half as much power again. At 150% the
// cue ball leaves at ~13 m/s and settles to ~8 m/s, which is a solid amateur
// break (the pros hit 11-13 m/s at the object ball).
const BREAK_SCALE = 1.5;

// Timed break: the bar stops being a fill you stop wherever you like and
// becomes a needle sweeping a zoned track. The extra 50% over the plain break
// bar is the prize for hitting the middle of it, so the scale runs to 200%.
const BREAK_TIMED_SCALE = 2.0;

// The scoring zones, as fractions of the bar's travel. Nested widest-first —
// every zone contains the next — so the readout and the score both come from
// the narrowest band the needle is inside.
//
// The prize sits at 74% of the sweep, not at the top: the meter reverses at
// both ends and lingers there, so a window on the end rail would be the
// easiest thing on the bar to hit rather than the hardest. At the 1.8s sweep
// the windows are worth ~470ms (good), ~230ms (great) and ~80ms (perfect).
//
// Power is flat per zone rather than read off the needle — mistiming a break
// still gives you a break, just an ordinary one. That is the whole bet the
// mode asks you to make: the plain break bar is a guaranteed 150%, this is
// 100% unless you can find the red.
const BREAK_ZONES = [
	{ name: 'base',    from: 0,      to: 1,      power: 1.00, color: '#3d7fb0', label: '' },
	{ name: 'good',    from: 0.610,  to: 0.870,  power: 1.35, color: '#e8c22a', label: 'GOOD' },
	{ name: 'great',   from: 0.675,  to: 0.805,  power: 1.65, color: '#e8802a', label: 'GREAT' },
	{ name: 'perfect', from: 0.7175, to: 0.7625, power: 2.00, color: '#d63b2f', label: 'PERFECT' },
];

/** The narrowest zone containing `fraction` (0-1 of the bar). Scans from the
    tightest band outward, so nesting resolves to the best score on offer. */
function zoneAt(zones, fraction){
	for (let i = zones.length - 1; i >= 0; i--){
		const z = zones[i];
		if (fraction >= z.from && fraction <= z.to) return z;
	}
	return zones[0];
}

class StrengthBar{
	constructor(options){
		this.domElement = document.createElement("div");
		this.domElement.style.position = 'fixed';
		this.domElement.style.bottom = '40px';
		this.domElement.style.width = '50%';
		this.domElement.style.left = '50%';
		this.domElement.style.transform = 'translateX(-50%)';
		this.domElement.style.height = '15px';
		this.domElement.style.display = 'none';
		this.domElement.style.alignItems = 'center';
		this.domElement.style.justifyContent = 'center';
		this.domElement.style.zIndex = '1111';
		const barBase = document.createElement("div");
		barBase.style.background = '#aaa';
		barBase.style.width = '100%';
		barBase.style.minWidth = '100px';
		barBase.style.borderRadius = '10px';
		barBase.style.height = '15px';
		this.domElement.appendChild(barBase);
		const bar = document.createElement("div");
		bar.style.background = '#22a';
		bar.style.width = '0%';
		bar.style.borderRadius = '10px';
		bar.style.height = '100%';
		bar.style.width = '0';
		barBase.appendChild(bar);
		this.strengthBar = bar;

		// Where normal full power sits once the scale is stretched for a break
		// — without it there is no way to feel where 100% was.
		const mark = document.createElement("div");
		mark.style.position = 'absolute';
		mark.style.top = '-3px';
		mark.style.width = '2px';
		mark.style.height = '21px';
		mark.style.background = '#fff';
		mark.style.opacity = '0.75';
		mark.style.display = 'none';
		mark.style.pointerEvents = 'none';
		barBase.style.position = 'relative';
		barBase.appendChild(mark);
		this.fullMark = mark;

		// The pace the aim assist asked for. The whole leave rides on landing
		// it, so it is marked on the bar rather than left to a number in the
		// log. Set through `hint`; cleared by the shot.
		const hint = document.createElement("div");
		hint.style.position = 'absolute';
		hint.style.top = '-5px';
		hint.style.width = '3px';
		hint.style.height = '25px';
		hint.style.marginLeft = '-1.5px';
		hint.style.background = '#ffd54a';
		hint.style.borderRadius = '2px';
		hint.style.boxShadow = '0 0 4px rgba(0,0,0,0.9)';
		hint.style.display = 'none';
		hint.style.pointerEvents = 'none';
		barBase.appendChild(hint);
		this.hintMark = hint;
		this._hint = null;

		// Timed break: the track becomes the scoring zones and the fill is
		// replaced by a needle, because what you are judging is where the
		// sweep is right now, not how much of the bar is coloured in.
		const zoneWrap = document.createElement("div");
		zoneWrap.style.position = 'absolute';
		zoneWrap.style.left = '0';
		zoneWrap.style.top = '0';
		zoneWrap.style.width = '100%';
		zoneWrap.style.height = '100%';
		zoneWrap.style.borderRadius = '10px';
		zoneWrap.style.overflow = 'hidden';
		zoneWrap.style.display = 'none';
		zoneWrap.style.pointerEvents = 'none';
		barBase.appendChild(zoneWrap);
		this.zoneWrap = zoneWrap;

		const needle = document.createElement("div");
		needle.style.position = 'absolute';
		needle.style.top = '-4px';
		needle.style.width = '3px';
		needle.style.height = '23px';
		needle.style.marginLeft = '-1.5px';
		needle.style.background = '#fff';
		needle.style.borderRadius = '2px';
		needle.style.boxShadow = '0 0 5px rgba(0,0,0,0.9)';
		needle.style.display = 'none';
		needle.style.pointerEvents = 'none';
		barBase.appendChild(needle);
		this.needle = needle;
		this._zones = null;

		// Numeric readout: at the bottom of the range a few percent is the
		// difference between a stop shot and a roll-through, and that is far
		// too small to read off the bar itself.
		const readout = document.createElement("div");
		readout.style.position = 'absolute';
		readout.style.left = '50%';
		readout.style.bottom = '20px';
		readout.style.transform = 'translateX(-50%)';
		readout.style.font = '12px system-ui, sans-serif';
		readout.style.color = '#fff';
		readout.style.textShadow = '0 1px 2px #000';
		readout.style.whiteSpace = 'nowrap';
		this.domElement.appendChild(readout);
		this.readout = readout;

		// Whose meter this is. Blank for your own — you know — and named while
		// you are watching the AI play its break on it, so the bar appearing
		// during someone else's turn can never be mistaken for your shot.
		const caption = document.createElement("div");
		caption.style.position = 'absolute';
		caption.style.left = '50%';
		caption.style.bottom = '38px';
		caption.style.transform = 'translateX(-50%)';
		caption.style.font = 'bold 11px system-ui, sans-serif';
		caption.style.letterSpacing = '1.5px';
		caption.style.color = '#ffc9d2';
		caption.style.textShadow = '0 1px 2px #000';
		caption.style.whiteSpace = 'nowrap';
		caption.style.display = 'none';
		this.domElement.appendChild(caption);
		this.caption = caption;

		this._strength = 0;
		this._direction = 1;
		this._fine = false;
		// Top of the scale as a fraction of a normal full shot: 1 usually,
		// BREAK_SCALE while a break is on the table.
		this._max = 1;
		// When false the bar is a passive display (the cue stick drag sets the
		// strength directly) instead of the self-charging ping-pong meter.
		this.auto = true;

		document.body.appendChild(this.domElement);
	}

	// Charge is time-based (frame-rate independent) and ping-pongs between
	// 0 and the top of the scale so an overshot power level can be caught on
	// the way back down. A stretched (break) scale sweeps proportionally
	// faster, so the meter always takes CHARGE_TIME end to end.
	update(dt = 1/60){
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

	// How far through its stroke the bar is, 0-1 of whatever scale is showing
	// — i.e. how far back the cue is drawn, which is what the AI mirrors
	// during the lag so both sticks stroke together.
	get progress(){
		return this._max ? this._strength / this._max : 0;
	}

	set strength(strength){
		if (strength<0) strength = 0;
		if (strength>this._max) strength = this._max;
		this._strength = strength;

		// Timed mode paints nothing but the needle — the track is already the
		// zones, and the readout names what you would get if you fired now.
		if (this._zones){
			const f = this.progress;
			this.needle.style.left = `${f * 100}%`;
			const z = zoneAt(this._zones, f);
			const pct = Math.round(z.power * 100);
			this.readout.textContent = z.label ? `${z.label}  ·  ${pct}%` : `${pct}%`;
			this.readout.style.color = z.label ? z.color : '#fff';
			return;
		}
		this.readout.style.color = '#fff';

		const percent = strength*100;
		this.strengthBar.style.width = `${percent / this._max}%`;
		// Over 100% is break-only territory — colour it so a normal-looking
		// bar can never quietly be an extra-hard hit.
		this.strengthBar.style.background =
			strength > 1 ? '#c33' : (this._fine ? '#2a8' : '#22a');
		// One decimal below 10%, where the interesting touch shots live.
		const shown = percent < 10 ? percent.toFixed(1) : percent.toFixed(0);
		const tag = this._fine ? '  ·  fine' : (this._max > 1 ? '  ·  break' : '');
		this.readout.textContent = `${shown}%${tag}`;
	}

	// Stretch the scale for a break shot (BREAK_SCALE) or put it back to a
	// normal 100% top end. The 100% tick only appears while stretched.
	set max(value){
		if (value === this._max) return;
		this._max = value;
		this.fullMark.style.left = `${100 / value}%`;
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
		if (on) this.hintMark.style.left = `${Math.min(100, 100 * this._hint / this._max)}%`;
	}

	// Hand the bar a zone table to turn it into the timed-break meter, or null
	// to put it back to the ordinary fill. Compared by identity, because this
	// is re-asserted every frame and rebuilding the bands would thrash the DOM.
	set zones(list){
		if ((list || null) === this._zones) return;
		this._zones = list || null;
		const on = !!this._zones;

		this.zoneWrap.replaceChildren();
		this.zoneWrap.style.display = on ? 'block' : 'none';
		this.needle.style.display = on ? 'block' : 'none';
		this.strengthBar.style.display = on ? 'none' : 'block';
		// The 100% tick means nothing once the zones are what you are reading.
		this.fullMark.style.display = !on && this._max > 1 ? 'block' : 'none';
		this.paintHint();

		if (on){
			for (const z of this._zones){
				const band = document.createElement("div");
				band.style.position = 'absolute';
				band.style.top = '0';
				band.style.height = '100%';
				band.style.left = `${z.from * 100}%`;
				band.style.width = `${(z.to - z.from) * 100}%`;
				band.style.background = z.color;
				this.zoneWrap.appendChild(band);
			}
		}
		this.strength = this._strength; // repaint into the new look
	}

	get zones(){
		return this._zones;
	}

	// Where the needle is sitting right now — what firing this instant scores.
	// Null whenever the bar is an ordinary fill.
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

	// Fine-stroke mode: the pull is geared down, so say so and re-tint the
	// fill — at 3% the bar alone looks identical to a mis-grab.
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
		}else{
			this.domElement.style.display = 'none';
		}
	}

	get visible(){
		return this.domElement.style.display == 'flex';
	}
}

export { StrengthBar, MAX_IMPULSE, BREAK_SCALE, BREAK_TIMED_SCALE, BREAK_ZONES, zoneAt };
