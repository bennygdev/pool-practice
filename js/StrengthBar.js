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
		this.fullMark.style.display = value > 1 ? 'block' : 'none';
		this.strength = this._strength; // re-clamp and repaint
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

export { StrengthBar, MAX_IMPULSE, BREAK_SCALE };
