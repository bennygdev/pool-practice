/**
 * The spin pad: click or drag on the ball to place the red contact mark (up =
 * follow, down = draw, sides = english), plus Follow / Stop / Draw presets.
 */
class SpinControl {
    constructor(onChange) {
        this.onChange = onChange;
        // The tip the player picked, and the mark actually struck: the chosen
        // tip pushed up out of the blocked zone. Keeping both lets the mark
        // fall back to the choice (or a post-shot reset) once the zone lifts.
        this.chosen = { x: 0, y: 0 };
        this.spin = { x: 0, y: 0 };
        // Lowest reachable contact height, -1..1, raised by the cue stick when
        // something behind the ball blocks low contact.
        this.yMin = -1;

        this.canvas = document.getElementById('spinCanvas');
        this.ctx = this.canvas.getContext('2d');
        this.size = this.canvas.width;
        this.cx = this.size / 2;
        this.cy = this.size / 2;
        this.r = this.size / 2 - 9;

        // The presets only move the mark (Stop is centre ball).
        this.bindPointer();
        document.getElementById('spinFollow').onclick = () => this.setSpin(0, 0.8);
        document.getElementById('spinStop').onclick = () => this.setSpin(0, 0);
        document.getElementById('spinDraw').onclick = () => this.setSpin(0, -0.8);

        this.draw();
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
            this.chosen.x = nx;
            this.chosen.y = -ny; // screen-up is positive (follow)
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
        this.chosen.x = x;
        this.chosen.y = y;
        this.applyYMin();
        this.draw();
        if (this.onChange) this.onChange(this.spin.x, this.spin.y);
    }

    /** Place the mark at the chosen tip, kept inside the reachable
        (unblocked) part of the ball. */
    applyYMin() {
        this.spin.y = Math.max(this.yMin, this.chosen.y);
        const maxX = Math.sqrt(Math.max(0, 1 - this.spin.y * this.spin.y));
        this.spin.x = Math.max(-maxX, Math.min(maxX, this.chosen.x));
    }

    /** Called by the cue stick as its elevation restriction changes. */
    setYMin(y) {
        if (Math.abs(y - this.yMin) < 0.01) return;
        this.yMin = y;
        const { x, y: before } = this.spin;
        this.applyYMin();
        this.draw();
        if ((this.spin.x !== x || this.spin.y !== before) && this.onChange) this.onChange(this.spin.x, this.spin.y);
    }

    draw() {
        drawSpinPad(this.ctx, this.size, this.spin.x, this.spin.y, this.yMin);
    }
}

/** The cue ball as the pad shows it, on a square canvas `size` px across,
    with the red mark (`dot` px) at tip (x, y) (-1..1, up = follow) and the
    zone below `yMin` shaded. The coach panel shows its tip with it too. */
function drawSpinPad(ctx, size, x, y, yMin = -1, dot = 7) {
    const s = size, cx = size / 2, cy = size / 2, r = size / 2 - 9 * size / 120;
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

    // Shade the unreachable zone below yMin.
    if (yMin > -0.999) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.clip();
        const lineY = cy - yMin * r;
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
    const dx = cx + x * r;
    const dy = cy - y * r;
    ctx.beginPath();
    ctx.arc(dx, dy, dot, 0, Math.PI * 2);
    ctx.fillStyle = '#e11d1d';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
}

export { SpinControl, drawSpinPad };
