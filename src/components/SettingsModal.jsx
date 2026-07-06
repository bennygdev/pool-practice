import React, { useState } from 'react';

export default function SettingsModal({ settings, guideOn, onClose, onApply }) {
  const [ballCount, setBallCount] = useState(settings.ballCount);
  const [layout, setLayout] = useState(settings.layout);
  const [guide, setGuide] = useState(guideOn);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h2>Practice settings</h2>

        <div className="field">
          <label htmlFor="ball-count">
            Object balls: <b>{ballCount}</b>
          </label>
          <input
            id="ball-count"
            type="range"
            min="1"
            max="15"
            value={ballCount}
            onChange={e => setBallCount(Number(e.target.value))}
          />
          <p className="hint">15 = full triangle. Cue ball is always added.</p>
        </div>

        <div className="field">
          <span className="field-title">Layout</span>
          <label className="radio">
            <input
              type="radio"
              name="layout"
              checked={layout === 'rack'}
              onChange={() => setLayout('rack')}
            />
            Racked triangle (you break)
          </label>
          <label className="radio">
            <input
              type="radio"
              name="layout"
              checked={layout === 'random'}
              onChange={() => setLayout('random')}
            />
            Random spread (already broken)
          </label>
        </div>

        <div className="field">
          <label className="toggle">
            <input
              type="checkbox"
              checked={guide}
              onChange={e => setGuide(e.target.checked)}
            />
            Aiming guide lines (ghost ball, object-ball path, cue deflection)
          </label>
          <p className="hint">Turn this off to practice visualising the shot yourself.</p>
        </div>

        <div className="modal-actions">
          <button className="secondary" onClick={onClose}>Cancel</button>
          <button onClick={() => onApply({ ballCount, layout }, guide)}>
            Apply &amp; set up table
          </button>
        </div>
      </div>
    </div>
  );
}
