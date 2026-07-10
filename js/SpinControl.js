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

        this.canvas = document.getElementById('spinCanvas');
        this.ctx = this.canvas.getContext('2d');
        this.size = this.canvas.width;
        this.cx = this.size / 2;
        this.cy = this.size / 2;
        this.r = this.size / 2 - 9;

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
            this.spin.x = nx;
            this.spin.y = -ny; // screen-up is positive (follow)
            this.draw();
            if (this.onChange) this.onChange(this.spin.x, this.spin.y);
        };
        this.canvas.addEventListener('pointerdown', (e) => { dragging = true; this.canvas.setPointerCapture(e.pointerId); place(e); });
        this.canvas.addEventListener('pointermove', (e) => { if (dragging) place(e); });
        this.canvas.addEventListener('pointerup', () => { dragging = false; });
        this.canvas.addEventListener('pointercancel', () => { dragging = false; });
    }

    setSpin(x, y) {
        this.spin.x = x;
        this.spin.y = y;
        this.draw();
        if (this.onChange) this.onChange(x, y);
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
    }
}

export { SpinControl };
