const CHARGE_TIME = 1.8; // seconds from empty to full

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
		// When false the bar is a passive display (the cue stick drag sets the
		// strength directly) instead of the self-charging ping-pong meter.
		this.auto = true;

		document.body.appendChild(this.domElement);
	}

	// Charge is time-based (frame-rate independent) and ping-pongs between
	// 0 and 1 so an overshot power level can be caught on the way back down.
	update(dt = 1/60){
		if (this.visible && this.auto){
			let value = this._strength + this._direction * dt / CHARGE_TIME;
			if (value >= 1){
				value = 1;
				this._direction = -1;
			} else if (value <= 0){
				value = 0;
				this._direction = 1;
			}
			this.strength = value;
		}
	}

	// Max impulse (N·s). At ball mass 0.17kg this is ~8.8 m/s at full power.
	// Tuned together with Ball.ROLL_DECEL: balls launch at a natural pace and
	// the low cloth resistance carries them the realistic distance instead.
	// (AimAssist converts recommended power with this same 1.5 figure.)
	get strength(){
		return this._strength * 1.5;
	}

	set strength(strength){
		if (strength<0) strength = 0;
		if (strength>1) strength = 1;
		this._strength = strength;
		const percent = strength*100;
		this.strengthBar.style.width = `${percent}%`;
		// One decimal below 10%, where the interesting touch shots live.
		const shown = percent < 10 ? percent.toFixed(1) : percent.toFixed(0);
		this.readout.textContent = `${shown}%${this._fine ? '  ·  fine' : ''}`;
	}

	// Fine-stroke mode: the pull is geared down, so say so and re-tint the
	// fill — at 3% the bar alone looks identical to a mis-grab.
	set fine(value){
		this._fine = !!value;
		this.strengthBar.style.background = this._fine ? '#2a8' : '#22a';
		this.strength = this._strength; // refresh the readout text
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

export { StrengthBar };
