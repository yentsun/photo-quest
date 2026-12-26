/**
 * @file Poll the first connected gamepad and translate it into viewer actions.
 * The mapping lives in utils/gamepad.js; this hook owns the
 * requestAnimationFrame loop and the connected-gamepad selection.
 */

import { useEffect, useRef, useState } from 'react';
import { createGamepadState, GAMEPAD_ACTION } from '../utils/gamepad.js';

/** First connected pad, or null. */
export function connectedGamepad() {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
  for (const pad of navigator.getGamepads()) {
    if (pad && pad.connected && pad.buttons?.length) return pad;
  }
  return null;
}

/**
 * Run `onAction(action)` while `enabled` is true. `onAction` is read through a
 * ref so changing callbacks do not restart the polling loop.
 *
 * Always polls (even when `enabled` is false) so the returned `status` can
 * show whether the browser exposes a controller to the app at all; `onAction`
 * only fires while `enabled` is true. `status` is `{ connected, id, axes }`.
 */
export default function useGamepadNavigation({ enabled, onAction }) {
  const actionRef = useRef(onAction);
  const enabledRef = useRef(enabled);
  useEffect(() => { actionRef.current = onAction; enabledRef.current = enabled; });
  const [status, setStatus] = useState({ connected: false, id: null, axes: [0, 0] });
  const lastStatus = useRef('');

  useEffect(() => {
    if (typeof window === 'undefined' || !navigator.getGamepads) return;
    const state = createGamepadState();
    let frameId = 0;
    let stopped = false;

    const tick = () => {
      if (stopped) return;
      const pad = connectedGamepad();
      if (enabledRef.current) {
        const action = state.poll(pad);
        if (action) actionRef.current?.(action);
      } else {
        /* Discard edges while inactive so re-enabling never replays a press. */
        state.poll(null);
      }
      const next = pad
        ? { connected: true, id: pad.id, axes: [Number((pad.axes?.[0] ?? 0).toFixed(2)), Number((pad.axes?.[1] ?? 0).toFixed(2))] }
        : { connected: false, id: null, axes: [0, 0] };
      const key = `${next.connected}|${next.id}|${next.axes.join(',')}`;
      if (key !== lastStatus.current) {
        lastStatus.current = key;
        setStatus(next);
      }
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => {
      stopped = true;
      window.cancelAnimationFrame(frameId);
    };
  }, []);

  return status;
}

export { GAMEPAD_ACTION };
