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

		this._strength = 0;
		this._direction = 1;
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
	}

	set visible(value){
		if (value){
			if (!this.visible){
				this._strength = 0;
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
