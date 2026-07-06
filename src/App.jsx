import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  TABLE_W, TABLE_H, BALL_R, MAX_SHOT_SPEED,
} from './game/constants.js';
import { step, anyMoving, ballSpeed, strikeCueBall } from './game/physics.js';
import { rackBalls, randomSpread, respotCue } from './game/setup.js';
import { render, CANVAS_W, CANVAS_H, pxToMeters } from './game/render.js';
import SettingsModal from './components/SettingsModal.jsx';
import SpinControl from './components/SpinControl.jsx';

const MAX_PULL = 0.35; // meters of cue pull-back = full power

export default function App() {
  const canvasRef = useRef(null);
  const gameRef = useRef({
    balls: rackBalls(15),
    aim: { active: false, dirX: 1, dirY: 0, pullback: 0, charging: false },
    draggingCue: false,
    frictionScale: 1,
  });

  const [guideOn, setGuideOn] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState({ ballCount: 15, layout: 'rack' });
  const [spin, setSpin] = useState({ x: 0, y: 0 });
  const [hud, setHud] = useState({
    cueSpeed: 0, maxSpeed: 0, shotSpeed: 0, power: 0, ballsLeft: 15, pocketed: 0,
  });

  const guideOnRef = useRef(guideOn);
  guideOnRef.current = guideOn;
  const spinRef = useRef(spin);
  spinRef.current = spin;

  const applySetup = useCallback((ballCount, layout) => {
    const g = gameRef.current;
    g.balls = layout === 'random' ? randomSpread(ballCount) : rackBalls(ballCount);
    g.aim.active = false;
    g.aim.charging = false;
    g.aim.pullback = 0;
    setHud(h => ({ ...h, shotSpeed: 0, pocketed: 0, ballsLeft: ballCount }));
  }, []);

  // Main loop
  useEffect(() => {
    window.__pool = gameRef.current; // handy for debugging / driving tests
    const ctx = canvasRef.current.getContext('2d');
    let raf, last = performance.now();
    const loop = (now) => {
      const g = gameRef.current;
      const dt = (now - last) / 1000;
      last = now;

      step(g.balls, dt, g.frictionScale, (ball) => {
        if (ball.id === 0) {
          respotCue(ball, g.balls);
        }
      });

      const cue = g.balls.find(b => b.id === 0);
      const moving = anyMoving(g.balls);
      g.aim.active = !moving && !g.draggingCue && cue && !cue.pocketed;

      render(ctx, { balls: g.balls, aim: g.aim, guideOn: guideOnRef.current });

      const maxSpeed = Math.max(0, ...g.balls.filter(b => !b.pocketed).map(ballSpeed));
      const objectBalls = g.balls.filter(b => b.id !== 0);
      const left = objectBalls.filter(b => !b.pocketed).length;
      const next = {
        cueSpeed: cue && !cue.pocketed ? Math.round(ballSpeed(cue) * 100) / 100 : 0,
        maxSpeed: Math.round(maxSpeed * 100) / 100,
        power: Math.round((g.aim.pullback / MAX_PULL) * MAX_SHOT_SPEED * 100) / 100,
        ballsLeft: left,
        pocketed: objectBalls.length - left,
      };
      setHud(h => (
        h.cueSpeed === next.cueSpeed && h.maxSpeed === next.maxSpeed &&
        h.power === next.power && h.ballsLeft === next.ballsLeft
          ? h : { ...h, ...next }
      ));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const mousePos = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const px = (e.clientX - rect.left) * (CANVAS_W / rect.width);
    const py = (e.clientY - rect.top) * (CANVAS_H / rect.height);
    return pxToMeters(px, py);
  };

  const onMouseMove = (e) => {
    const g = gameRef.current;
    const cue = g.balls.find(b => b.id === 0);
    if (!cue || cue.pocketed) return;
    const m = mousePos(e);

    if (g.draggingCue) {
      // Ball in hand: reposition, keep on table, avoid overlaps
      const x = Math.min(TABLE_W - BALL_R, Math.max(BALL_R, m.x));
      const y = Math.min(TABLE_H - BALL_R, Math.max(BALL_R, m.y));
      const clear = g.balls.every(b =>
        b.id === 0 || b.pocketed || Math.hypot(b.x - x, b.y - y) > 2 * BALL_R);
      if (clear) { cue.x = x; cue.y = y; }
      return;
    }

    if (!g.aim.active) return;
    if (g.aim.charging) {
      // Direction is locked; pull-back is the drag distance opposite the aim
      const dx = m.x - g.aim.anchorX, dy = m.y - g.aim.anchorY;
      const pull = -(dx * g.aim.dirX + dy * g.aim.dirY);
      g.aim.pullback = Math.min(MAX_PULL, Math.max(0, pull));
    } else {
      const dx = m.x - cue.x, dy = m.y - cue.y;
      const d = Math.hypot(dx, dy);
      if (d > 1e-6) { g.aim.dirX = dx / d; g.aim.dirY = dy / d; }
    }
  };

  const onMouseDown = (e) => {
    const g = gameRef.current;
    const cue = g.balls.find(b => b.id === 0);
    if (!cue || cue.pocketed || anyMoving(g.balls)) return;
    const m = mousePos(e);

    // Grab the cue ball itself to place it (ball in hand)
    if (Math.hypot(m.x - cue.x, m.y - cue.y) < BALL_R * 1.6) {
      g.draggingCue = true;
      return;
    }
    if (!g.aim.active) return;
    g.aim.charging = true;
    g.aim.anchorX = m.x;
    g.aim.anchorY = m.y;
    g.aim.pullback = 0;
  };

  const onMouseUp = () => {
    const g = gameRef.current;
    if (g.draggingCue) { g.draggingCue = false; return; }
    if (!g.aim.charging) return;
    g.aim.charging = false;
    const speed = (g.aim.pullback / MAX_PULL) * MAX_SHOT_SPEED;
    g.aim.pullback = 0;
    if (speed > 0.15) {
      const cue = g.balls.find(b => b.id === 0);
      const s = spinRef.current;
      strikeCueBall(cue, g.aim.dirX, g.aim.dirY, speed, s.x, s.y);
      setHud(h => ({ ...h, shotSpeed: Math.round(speed * 100) / 100 }));
    }
  };

  const powerPct = Math.min(100, (hud.power / MAX_SHOT_SPEED) * 100);

  return (
    <div className="app">
      <header className="topbar">
        <h1>Pool Practice</h1>
        <div className="controls">
          <label className="toggle">
            <input
              type="checkbox"
              checked={guideOn}
              onChange={e => setGuideOn(e.target.checked)}
            />
            Aiming guide
          </label>
          <button onClick={() => applySetup(settings.ballCount, 'rack')}>Re-rack</button>
          <button onClick={() => applySetup(settings.ballCount, 'random')}>Random spread</button>
          <button onClick={() => setSettingsOpen(true)}>Settings</button>
        </div>
      </header>

      <div className="table-wrap">
        <div className="side-panel">
          <span className="side-label">Power</span>
          <div className="vpower">
            <div className="vpower-empty" style={{ height: `${100 - powerPct}%` }} />
          </div>
          <span className="vpower-value">
            {hud.power > 0 ? `${hud.power.toFixed(1)}` : '0'} m/s
          </span>
          <SpinControl spin={spin} onChange={setSpin} />
        </div>
        <canvas
          ref={canvasRef}
          width={CANVAS_W}
          height={CANVAS_H}
          onMouseMove={onMouseMove}
          onMouseDown={onMouseDown}
          onMouseUp={onMouseUp}
          onMouseLeave={onMouseUp}
        />
      </div>

      <div className="hud">
        <div className="hud-block">
          <span className="hud-label">Cue ball</span>
          <span className="hud-value">{hud.cueSpeed.toFixed(2)} m/s</span>
          <span className="hud-sub">{(hud.cueSpeed * 3.6).toFixed(1)} km/h</span>
        </div>
        <div className="hud-block">
          <span className="hud-label">Fastest ball</span>
          <span className="hud-value">{hud.maxSpeed.toFixed(2)} m/s</span>
          <span className="hud-sub">{(hud.maxSpeed * 3.6).toFixed(1)} km/h</span>
        </div>
        <div className="hud-block">
          <span className="hud-label">Last shot</span>
          <span className="hud-value">{hud.shotSpeed.toFixed(2)} m/s</span>
          <span className="hud-sub">{(hud.shotSpeed * 3.6).toFixed(1)} km/h</span>
        </div>
        <div className="hud-block">
          <span className="hud-label">Balls left</span>
          <span className="hud-value">{hud.ballsLeft}</span>
          <span className="hud-sub">{hud.pocketed} pocketed</span>
        </div>
        <div className="hud-block">
          <span className="hud-label">Spin</span>
          <span className="hud-value">
            {spin.x === 0 && spin.y === 0 ? '—'
              : `${spin.y > 0.1 ? 'follow ' : spin.y < -0.1 ? 'draw ' : ''}${
                spin.x < -0.1 ? 'left' : spin.x > 0.1 ? 'right' : ''}`.trim() || 'slight'}
          </span>
          <span className="hud-sub">
            {(spin.x * 100).toFixed(0)}% side · {(spin.y * 100).toFixed(0)}% high
          </span>
        </div>
      </div>

      <footer className="specs">
        <span>9 ft table — playing surface <b>2.54 m × 1.27 m</b> (100″ × 50″)</span>
        <span>Ball ⌀ <b>57.15 mm</b> (2¼″), 170 g</span>
        <span>Pockets: 4 corner (mouth ≈ 11.7 cm) + 2 side (≈ 13.5 cm)</span>
        <span className="help">
          Aim with the mouse · click &amp; drag back to set power · release to shoot ·
          drag the cue ball to reposition it · click the small cue ball on the left
          to set spin (follow / draw / english)
        </span>
      </footer>

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          guideOn={guideOn}
          onClose={() => setSettingsOpen(false)}
          onApply={(next, nextGuide) => {
            setSettings(next);
            setGuideOn(nextGuide);
            applySetup(next.ballCount, next.layout);
            setSettingsOpen(false);
          }}
        />
      )}
    </div>
  );
}
