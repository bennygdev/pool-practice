// Pool sounds from the recordings in assets/sounds. Each file is decoded once
// (on the first user gesture) and a clean slice of it is played. Loudness
// follows the impact speed; ball clicks vary the slice and pitch.
class SoundManager {
    constructor() {
        this.ctx = null;
        this.master = null;
        this.muted = false;
        this.buffers = {};   // key -> decoded AudioBuffer
        this.norm = {};      // key -> gain that lifts the clip's peak to full scale
        this.loading = false;

        // Last time (audio clock) each contact pair sounded, so a collision
        // firing on both bodies, or resting jitter, doesn't repeat.
        this.lastPlayed = new Map();

        this.files = {
            clack:  'assets/sounds/pool ball hit.wav',
            rail:   'assets/sounds/ballhittingsideoftable.wav',
            pocket: 'assets/sounds/pocketing ball.mp3',
        };

        // Usable [offset, duration] slices of each file, in seconds.
        this.clips = {
            clack:  [[0.262, 0.18], [1.828, 0.18], [3.572, 0.18]],
            rail:   [[2.140, 0.30]],   // the deep thock, not the bright first transient
            pocket: [[0.090, 0.55]],
        };

        // Mix levels, applied after each clip is normalised to full scale.
        this.voiceGain = { clack: 0.9, rail: 0.14, pocket: 0.7 };

        // A low-pass on the rail deepens it and cuts hiss from normalising.
        this.voiceFilter = { rail: { type: 'lowpass', freq: 1400, Q: 0.7 } };

        // Browsers block audio until a user gesture.
        const unlock = () => this.unlock();
        ['pointerdown', 'keydown', 'touchstart'].forEach(evt =>
            window.addEventListener(evt, unlock, { once: false }));
    }

    unlock() {
        if (!this.ctx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            this.ctx = new AC();

            // Master gain into a limiter, which tames the stack-up on a break.
            this.master = this.ctx.createGain();
            this.master.gain.value = 0.9;
            const comp = this.ctx.createDynamicsCompressor();
            comp.threshold.value = -6;
            comp.ratio.value = 12;
            comp.attack.value = 0.002;
            comp.release.value = 0.15;
            this.master.connect(comp).connect(this.ctx.destination);

            this.loadSamples();
        }
        if (this.ctx.state === 'suspended') this.ctx.resume();
    }

    async loadSamples() {
        if (this.loading) return;
        this.loading = true;
        await Promise.all(Object.entries(this.files).map(async ([key, path]) => {
            try {
                const res = await fetch(encodeURI(path));
                const data = await res.arrayBuffer();
                const buf = await this.ctx.decodeAudioData(data);
                this.buffers[key] = buf;
                // Normalise the clip's peak to ~full scale (recorded levels
                // range from ~0.06 to ~0.87).
                const [o, d] = this.clips[key][0];
                const peak = this.clipPeak(buf, o, d);
                this.norm[key] = peak > 1e-4 ? Math.min(20, 0.95 / peak) : 1;
            } catch (e) {
                console.warn('Sound load failed:', path, e);
            }
        }));
    }

    /** Peak absolute sample value within a time slice (channel 0). */
    clipPeak(buf, offset, dur) {
        const d = buf.getChannelData(0), sr = buf.sampleRate;
        const i0 = Math.max(0, Math.floor(offset * sr));
        const i1 = Math.min(d.length, Math.floor((offset + dur) * sr));
        let peak = 0;
        for (let i = i0; i < i1; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
        return peak;
    }

    setMuted(muted) {
        this.muted = muted;
    }

    /** Play a contact: `type` 'ball' | 'cushion', `speed` the impact speed
        along the normal (m/s). */
    collision(type, speed, pairKey) {
        if (this.muted || !this.ctx || this.ctx.state !== 'running') return;

        const now = this.ctx.currentTime;
        if (pairKey !== undefined) {
            const last = this.lastPlayed.get(pairKey);
            if (last !== undefined && now - last < 0.04) return;
            this.lastPlayed.set(pairKey, now);
            if (this.lastPlayed.size > 128) this.lastPlayed.clear();
        }

        if (type === 'ball')    this.play('clack',  speed, 8, 0.06);
        else if (type === 'cushion') this.play('rail', speed, 6, 0.03);
    }

    /** A ball dropped into a pocket at `speed`. */
    pocket(speed) {
        if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
        this.play('pocket', speed, 3, 0.02);
    }

    /** Impact speed (m/s) to a 0..1 loudness; the gentle curve keeps soft
        taps audible. */
    loudness(speed, ref) {
        const x = Math.min(1, speed / ref);
        return Math.pow(x, 0.6);
    }

    /** Play a random slice of a voice, scaled by loudness and mix level, with
        a little pitch wobble. */
    play(key, speed, ref, pitchJitter) {
        const buffer = this.buffers[key];
        if (!buffer) return; // not decoded yet
        const vol = this.loudness(speed, ref) * this.voiceGain[key] * (this.norm[key] || 1);
        if (vol < 0.01) return;

        const variations = this.clips[key];
        const [offset, duration] = variations[(Math.random() * variations.length) | 0];

        const t = this.ctx.currentTime;
        const fade = Math.min(0.03, duration * 0.3);
        const g = this.ctx.createGain();
        // Short fade-out so the crop point doesn't click.
        g.gain.setValueAtTime(vol, t);
        g.gain.setValueAtTime(vol, t + duration - fade);
        g.gain.linearRampToValueAtTime(0, t + duration);
        g.connect(this.master);

        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = 1 + (Math.random() * 2 - 1) * pitchJitter;

        const f
 = this.voiceFilter[key];
        if (f) {
            const bq = this.ctx.createBiquadFilter();
            bq.type = f.type;
            bq.frequency.value = f.freq;
            bq.Q.value = f.Q || 0.7;
            src.connect(bq).connect(g);
        } else {
            src.connect(g);
        }
        src.start(t, offset, duration);
    }
}

export { SoundManager };
