/**
 * @file Fixed corner indicator showing whether the browser Gamepad API sees a
 * controller, its id and the currently pressed buttons / stick position.
 * Chrome only lists a gamepad after it has produced an input, so "No
 * controller" until a button is pressed is expected.
 */
import useGamepadStatus from '../hooks/useGamepadStatus.js';

export default function GamepadIndicator() {
  const { supported, pad } = useGamepadStatus();
  if (!supported) return null;

  return (
    <div className={`gamepad-indicator${pad ? ' gamepad-indicator--on' : ''}`} title={pad ? pad.id : 'Press a button on the controller to wake it'}>
      <span className={`gamepad-dot${pad ? ' gamepad-dot--on' : ''}`} />
      {pad ? (
        <span className="gamepad-text">
          Gamepad: {pad.id}
          {pad.buttons.length > 0 && ` · b[${pad.buttons.join(',')}]`}
          {` · x=${pad.axes[0]} y=${pad.axes[1]}`}
        </span>
      ) : (
        <span className="gamepad-text">No controller</span>
      )}
    </div>
  );
}
