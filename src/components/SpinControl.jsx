import React, { useRef } from 'react';

// Cue-ball tip selector: click/drag to place the contact dot.
// Up = follow (topspin), down = draw (backspin), left/right = side english.
export default function SpinControl({ spin, onChange }) {
  const ref = useRef(null);
  const dragging = useRef(false);

  const set = (e) => {
    const rect = ref.current.getBoundingClientRect();
    const r = rect.width / 2;
    let x = (e.clientX - rect.left - r) / (r * 0.78);
    let y = -(e.clientY - rect.top - r) / (r * 0.78); // up positive
    const d = Math.hypot(x, y);
    if (d > 1) { x /= d; y /= d; }
    onChange({ x, y });
  };

  return (
    <div className="spin-control">
      <span className="side-label">Spin</span>
      <div
        ref={ref}
        className="spin-ball"
        title="Click to set cue tip contact: up = follow, down = draw, sides = english"
        onPointerDown={(e) => {
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          set(e);
        }}
        onPointerMove={(e) => { if (dragging.current) set(e); }}
        onPointerUp={() => { dragging.current = false; }}
      >
        <div className="spin-cross spin-cross-h" />
        <div className="spin-cross spin-cross-v" />
        <div
          className="spin-dot"
          style={{
            left: `${50 + spin.x * 39}%`,
            top: `${50 - spin.y * 39}%`,
          }}
        />
      </div>
      <span className="spin-hint">follow ↑</span>
      <span className="spin-hint">draw ↓</span>
      <button className="mini" onClick={() => onChange({ x: 0, y: 0 })}>
        Center
      </button>
    </div>
  );
}
