/**
 * @file Poll the first connected gamepad and translate it into viewer actions.
 * The mapping lives in utils/gamepad.js; this hook owns the
 * requestAnimationFrame loop and the connected-gamepad selection.
 */

import { useEffect, useRef } from 'react';
import { createGamepadState, GAMEPAD_ACTION } from '../utils/gamepad.js';

function connectedGamepad() {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
  for (const pad of navigator.getGamepads()) {
    if (pad && pad.connected && pad.buttons?.length) return pad;
  }
  return null;
}

/**
 * Run `onAction(action)` while `enabled` is true. `onAction` is read through a
 * ref so changing callbacks do not restart the polling loop.
 */
export default function useGamepadNavigation({ enabled, onAction }) {
  const actionRef = useRef(onAction);
  useEffect(() => { actionRef.current = onAction; });

  useEffect(() => {
    /* Browsers expose a gamepad only after it has produced an input, so a
       controller connected at mount may not be listed yet. The loop simply
       finds nothing until one is. */
    if (!enabled || typeof window === 'undefined' || !navigator.getGamepads) return;
    const state = createGamepadState();
    let frameId = 0;
    let stopped = false;

    const tick = () => {
      if (stopped) return;
      const action = state.poll(connectedGamepad());
      if (action) actionRef.current?.(action);
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => {
      stopped = true;
      window.cancelAnimationFrame(frameId);
    };
  }, [enabled]);
}

export { GAMEPAD_ACTION };
