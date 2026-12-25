/**
 * @file Poll the browser Gamepad API for visibility only: is a controller
 * exposed (Chrome only lists a pad after a button press), its id, and the
 * currently pressed buttons / stick deflection. Used by the on-screen
 * controller indicator; navigation uses useGamepadNavigation.
 */

import { useEffect, useState } from 'react';

function snapshotPad(pad) {
  if (!pad || !pad.connected) return null;
  const buttons = [];
  for (let i = 0; i < (pad.buttons?.length ?? 0); i++) {
    const b = pad.buttons[i];
    const value = typeof b === 'number' ? b : (b?.value ?? 0);
    if (value >= 0.5) buttons.push(i);
  }
  const x = pad.axes?.[0] ?? 0;
  const y = pad.axes?.[1] ?? 0;
  return {
    id: pad.id || 'unknown',
    mapping: pad.mapping || '',
    buttons,
    axes: [Number(x.toFixed(2)), Number(y.toFixed(2))],
  };
}

/** Poll navigator.getGamepads() for the first connected pad. */
export default function useGamepadStatus() {
  const [state, setState] = useState(() => ({
    supported: typeof navigator !== 'undefined' && !!navigator.getGamepads,
    pad: null,
  }));

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    let frameId = 0;
    let stopped = false;
    let lastKey = '';
    const tick = () => {
      if (stopped) return;
      let pad = null;
      for (const p of navigator.getGamepads()) {
        if (p && p.connected && p.buttons?.length) { pad = snapshotPad(p); break; }
      }
      const key = pad ? `${pad.id}|${pad.buttons.join(',')}|${pad.axes.join(',')}` : 'none';
      if (key !== lastKey) {
        lastKey = key;
        setState({ supported: true, pad });
      }
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => {
      stopped = true;
      window.cancelAnimationFrame(frameId);
    };
  }, []);

  return state;
}
