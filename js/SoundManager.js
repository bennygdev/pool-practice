// Pool sounds, played from the recorded samples in assets/sounds. Each file is
// fetched and decoded once (on the first user gesture); rather than shipping
// pre-cut clips, we keep the whole decoded buffer and play just the good
// time-slice of it with source.start(when, offset, duration). Loudness tracks
// the real impact speed reported by the physics engine, and ball clicks pick a
// random variation + slight pitch wobble so a break doesn't sound copy-pasted.
class SoundManager {
    constructor() {
        this.ctx = null;
        this.master = null;
        this.muted = false;
        this.buffers = {};   // key -> decoded AudioBuffer
        this.norm = {};      // key -> gain that lifts the clip's peak to full scale
        this.loading = false;

        // Last time (audio-clock seconds) a given contact pair made a sound, so
        // the collide event firing on both bodies — and rapid resting jitter —
        // don't machine-gun the same click. Keyed by the sorted body-id pair.
        this.lastPlayed = new Map();

        this.files = {
            clack:  'assets/sounds/pool ball hit.wav',
            rail:   'assets/sounds/ballhittingsideoftable.wav',
            pocket: 'assets/sounds/pocketing ball.mp3',
        };

        // Usable [offset, duration] slices within each file (seconds), found by
        // scanning the recordings for their transients. clack has three so ball
        // clicks vary; rail/pocket take the one clean hit and drop the rest.
        // (Rail kept short — its recording is quieter and a touch hissy, so we
        // grab just the thock; pocket uses its loudest, cleanest first rattle.)
        this.clips = {
            clack:  [[0.262, 0.18], [1.828, 0.18], [3.572, 0.18]],
            // The file's first big transient (~1.75s) is its BRIGHTEST region
            // (centroid ~1950 Hz) — it read as a high click. This later hit
            // (~2.15s) is the deep "thock" of the cushion (centroid ~880 Hz),
            // which is what a ball into a rail actually sounds like.
            rail:   [[2.140, 0.30]],
            pocket: [[0.090, 0.55]],
        };

        // Per-voice mix levels, applied AFTER each sample is normalised to full
        // scale — so these are the real relative loudnesses, independent of how
        // hot each file was recorded. The rail sits well under the ball click:
        // a cushion is a dull contact, not a hard strike.
        this.voiceGain = { clack: 0.9, rail: 0.14, pocket: 0.7 };

        // Optional per-voice tone shaping. A low-pass on the rail deepens the
        // thock and rolls off the high-frequency hiss that surfaces when the
        // quieter cushion slice is normalised up.
        this.voiceFilter = { rail: { type: 'lowpass', freq: 1400, Q: 0.7 } };

        // Unlock (create + resume + load) on the first user gesture; browsers
        // block audio until then. Collisions can only happen after the player
        // has shot, so samples are always decoded before the first sound.
        const unlock = () => this.unlock();
        ['pointerdown', 'keydown', 'touchstart'].forEach(evt =>
            window.addEventListener(evt, unlock, { once: false }));
    }

    unlock() {
        if (!this.ctx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            this.ctx = new AC();

            // master gain -> soft limiter -> speakers. The limiter tames the
            // stack-up when many clacks land in the same instant on the break.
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
                // Normalise: lift this voice's clip peak to ~full scale so the
                // voiceGain trims control the actual mix. Recorded levels vary
                // wildly (the rail file peaks ~0.06, the clack ~0.87).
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

    /** Route a physics contact to the right voice. `speed` is the impact
        velocity along the contact normal (m/s); `type` is 'ball' | 'cushion'.
        Pairs are de-duplicated so a single collision, which fires on both
        bodies, is only heard once. */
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

    /** A ball dropped into a pocket. Called from Ball.onEnterHole with the
        ball's speed as it fell in, so a ball trickling in is softer than one
        slammed home. */
    pocket(speed) {
        if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
        this.play('pocket', speed, 3, 0.02);
    }

    /** Map an impact speed (m/s) to a 0..1 loudness. Balls leave the cue at
        ~11 m/s; most contacts land in the 0.5–5 m/s range. The gentle power
        curve keeps soft taps audible without slamming the hard ones. */
    loudness(speed, ref) {
        const x = Math.min(1, speed / ref);
        return Math.pow(x, 0.6);
    }

    /** Play one clip of a decoded sample: a random variation for the voice,
        gain scaled by impact loudness and the voice trim, with a little pitch
        wobble so repeats don't sound identical. */
    play(key, speed, ref, pitchJitter) {
        const buffer = this.buffers[key];
        if (!buffer) return; // not decoded yet — skip rather than click silently
        const vol = this.loudness(speed, ref) * this.voiceGain[key] * (this.norm[key] || 1);
        if (vol < 0.01) return;

        const variations = this.clips[key];
        const [offset, duration] = variations[(Math.random() * variations.length) | 0];

        const t = this.ctx.currentTime;
        const fade = Math.min(0.03, duration * 0.3);
        const g = this.ctx.createGain();
        // Flat through the clip, then a short fade so the crop point doesn't
        // click and any trailing room noise (the rail file) is pulled down.
        g.gain.setValueAtTime(vol, t);
        g.gain.setValueAtTime(vol, t + duration - fade);
        g.gain.linearRampToValueAtTime(0, t + duration);
        g.connect(this.master);

        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = 1 + (Math.random() * 2 - 1) * pitchJitter;

        // Optional tone-shaping filter (e.g. the rail low-pass) between the
        // source and the gain envelope.
        const f = this.voiceFilter[key];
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
