/**
 * The cue-ball spin selector: a little cue ball you click (or drag) to place a
 * red contact mark, plus Follow / Stop / Draw presets. The mark's position maps
 * to spin: up = follow (top spin), down = draw (back spin), sides = english.
 * Works with mouse, pen and touch.
 */
class SpinControl {
    constructor(onChange) {
        this.onChange = onChange;
        this.spin = { x: 0, y: 0 };
        // Lowest reachable contact height, -1..1. The cue stick raises this
        // when an obstruction (rail or ball behind) blocks the low tip
        // placements at the current elevation; -1 means the whole ball is
        // reachable. Raising the cue elevation lowers it again.
        this.yMin = -1;

        this.canvas = document.getElementById('spinCanvas');
        this.ctx = this.canvas.getContext('2d');
        this.size = this.canvas.width;
        this.cx = this.size / 2;
        this.cy = this.size / 2;
        this.r = this.size / 2 - 9;

        // The Stop preset asks for a dead stop, not merely centre ball: over
        // the approach the cloth turns a sliding cue ball into a rolling one,
        // so a stop at any distance needs a little draw — how much depends on
        // the pace, which is only known at the strike. GameState works it out
        // then (applyStunDraw) while this flag is up. Placing the mark by hand
        // or picking another preset drops it.
        this.stun = false;

        this.bindPointer();
        document.getElementById('spinFollow').onclick = () => this.setSpin(0, 0.8);
        document.getElementById('spinStop').onclick = () => this.setStop();
        document.getElementById('spinDraw').onclick = () => this.setSpin(0, -0.8);

        this.draw();
    }

    setStop() {
        this.spin.x = 0;
        this.spin.y = 0;
        this.stun = true;
        this.applyYMin();
        this.draw();
        if (this.onChange) this.onChange(0, 0);
    }

    bindPointer() {
        let dragging = false;
        const place = (e) => {
            e.preventDefault();
            e.stopPropagation(); // don't let it reach the table click / free cam
            const rect = this.canvas.getBoundingClientRect();
            const x = (e.clientX - rect.left) * (this.size / rect.width);
            const y = (e.clientY - rect.top) * (this.size / rect.height);
            let nx = (x - this.cx) / this.r;
            let ny = (y - this.cy) / this.r;
            const m = Math.hypot(nx, ny);
            if (m > 1) { nx /= m; ny /= m; } // clamp inside the ball
            this.stun = false;
            this.spin.x = nx;
            this.spin.y = -ny; // screen-up is positive (follow)
            this.applyYMin();
            this.draw();
            if (this.onChange) this.onChange(this.spin.x, this.spin.y);
        };
        this.canvas.addEventListener('pointerdown', (e) => { dragging = true; this.canvas.setPointerCapture(e.pointerId); place(e); });
        this.canvas.addEventListener('pointermove', (e) => { if (dragging) place(e); });
        this.canvas.addEventListener('pointerup', () => { dragging = false; });
        this.canvas.addEventListener('pointercancel', () => { dragging = false; });
    }

    setSpin(x, y) {
        this.stun = false;
        this.spin.x = x;
        this.spin.y = y;
        this.applyYMin();
        this.draw();
        if (this.onChange) this.onChange(this.spin.x, this.spin.y);
    }

    /** Keep the mark inside the reachable (unblocked) part of the ball. */
    applyYMin() {
        if (this.spin.y < this.yMin) this.spin.y = this.yMin;
        const maxX = Math.sqrt(Math.max(0, 1 - this.spin.y * this.spin.y));
        this.spin.x = Math.max(-maxX, Math.min(maxX, this.spin.x));
    }

    /** Called by the cue stick as its elevation restriction changes. */
    setYMin(y) {
        if (Math.abs(y - this.yMin) < 0.01) return;
        this.yMin = y;
        const before = this.spin.y;
        this.applyYMin();
        this.draw();
        if (this.spin.y !== before && this.onChange) this.onChange(this.spin.x, this.spin.y);
    }

    draw() {
        const { ctx, size: s, cx, cy, r } = this;
        ctx.clearRect(0, 0, s, s);

        // The ball
        const grad = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.15, cx, cy, r);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(1, '#cfcfcf');
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(0,0,0,0.45)';
        ctx.stroke();

        // Cross-hair through the centre
        ctx.strokeStyle = 'rgba(0,0,0,0.15)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy);
        ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r);
        ctx.stroke();

        // Unreachable zone when something blocks the low tip placements:
        // everything below the yMin line can't be struck, so shade it out.
        if (this.yMin > -0.999) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.clip();
            const lineY = cy - this.yMin * r;
            ctx.fillStyle = 'rgba(190, 40, 40, 0.28)';
            ctx.fillRect(cx - r, lineY, 2 * r, cy + r - lineY);
            ctx.strokeStyle = 'rgba(190, 40, 40, 0.7)';
            ctx.beginPath();
            ctx.moveTo(cx - r, lineY);
            ctx.lineTo(cx + r, lineY);
            ctx.stroke();
            ctx.restore();
        }

        // The red contact mark
        const dx = cx + this.spin.x * r;
        const dy = cy - this.spin.y * r;
        ctx.beginPath();
        ctx.arc(dx, dy, 7, 0, Math.PI * 2);
        ctx.fillStyle = '#e11d1d';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#fff';
        ctx.stroke();

        // Stop preset armed: a gold ring says the tip will drop to wherever a
        // dead stop needs at the pace struck.
        if (this.stun) {
            ctx.beginPath();
            ctx.arc(dx, dy, 12, 0, Math.PI * 2);
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#ffd54a';
            ctx.stroke();
        }
        document.getElementById('spinStop').classList.toggle('active', this.stun);
    }
}

export { SpinControl };
