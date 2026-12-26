/**
 * @file Xbox / standard-layout gamepad mapping for the viewer.
 *
 * Gamepads are polled from a requestAnimationFrame loop instead of firing
 * events, so this module holds the pure state logic and the hook lives in
 * hooks/useGamepadNavigation.js. Button indices follow the W3C "standard"
 * mapping used by Xbox controllers in Chrome, Edge and Firefox:
 * 0 A, 1 B, 2 X, 3 Y, 8 Back, 9 Start, 12-15 D-pad up/down/left/right.
 * Left stick axes 0 (x) and 1 (y) cover the same four directions.
 *
 * A held direction or button fires once per press. The analog stick fires
 * when it crosses the deadzone and re-arms only after returning near centre,
 * so leaning it cannot spam navigation every frame. The D-pad and stick are
 * edge-tracked independently so holding one never cancels the other.
 */

export const STICK_DEADZONE = 0.5;
/* Re-arm only near centre, not near the deadzone: a stick resting at the rim
   or jittering around the threshold would otherwise re-fire every other frame. */
const STICK_REARM = 0.2;
const BUTTON_DEADZONE = 0.5;

/** Actions the viewer maps from controller input. */
export const GAMEPAD_ACTION = {
  PREV: 'prev',
  NEXT: 'next',
  FOLDER_PREV: 'folderPrev',
  FOLDER_NEXT: 'folderNext',
  TOGGLE_PLAY: 'togglePlay',
  LIKE: 'like',
  DELETE: 'delete',
  EXIT: 'exit',
};

const UP = 1;
const DOWN = 2;
const LEFT = 4;
const RIGHT = 8;

const DPAD = { up: 12, down: 13, left: 14, right: 15 };
/* [button index, action] in the order they are reported. */
const BUTTON_MAP = [
  [0, GAMEPAD_ACTION.LIKE],        /* A */
  [1, GAMEPAD_ACTION.DELETE],      /* B */
  [2, GAMEPAD_ACTION.TOGGLE_PLAY], /* X */
  [9, GAMEPAD_ACTION.EXIT],        /* Start */
];

function actionForDirection(mask) {
  if (mask & LEFT) return GAMEPAD_ACTION.PREV;
  if (mask & RIGHT) return GAMEPAD_ACTION.NEXT;
  if (mask & UP) return GAMEPAD_ACTION.FOLDER_PREV;
  if (mask & DOWN) return GAMEPAD_ACTION.FOLDER_NEXT;
  return null;
}

/**
 * Create the edge-detection state. Call `poll(gamepad)` once per frame with a
 * Gamepad snapshot (`buttons` and `axes`) and it returns the actions to run.
 */
export function createGamepadState() {
  let dpadHeld = 0;
  let stickHeld = 0;
  let buttonsHeld = new Set();

  return {
    /* Returns the action to run this frame, or null. Direction edges take
       precedence over button edges so a diagonal + face-button press never
       drops the navigation. */
    poll(gamepad) {
      if (!gamepad) {
        dpadHeld = 0;
        stickHeld = 0;
        buttonsHeld = new Set();
        return null;
      }

      const rawButtons = gamepad.buttons ?? [];
      /* Real gamepads expose GamepadButton objects; accept plain numbers too. */
      const pressed = (index) => {
        const button = rawButtons[index];
        const value = typeof button === 'number' ? button : (button?.value ?? 0);
        return value >= BUTTON_DEADZONE;
      };
      const x = gamepad.axes?.[0] ?? 0;
      const y = gamepad.axes?.[1] ?? 0;

      /* D-pad faces are discrete buttons: edge on press. */
      let dpad = 0;
      if (pressed(DPAD.left)) dpad |= LEFT;
      if (pressed(DPAD.right)) dpad |= RIGHT;
      if (pressed(DPAD.up)) dpad |= UP;
      if (pressed(DPAD.down)) dpad |= DOWN;
      const dpadEdges = dpad & ~dpadHeld;
      dpadHeld = dpad;

      /* Analog stick directions latch until that axis re-centres. */
      if (Math.abs(x) <= STICK_REARM) stickHeld &= ~(LEFT | RIGHT);
      if (Math.abs(y) <= STICK_REARM) stickHeld &= ~(UP | DOWN);
      let stickEdges = 0;
      if (x <= -STICK_DEADZONE && !(stickHeld & LEFT)) { stickHeld |= LEFT; stickEdges |= LEFT; }
      if (x >= STICK_DEADZONE && !(stickHeld & RIGHT)) { stickHeld |= RIGHT; stickEdges |= RIGHT; }
      if (y <= -STICK_DEADZONE && !(stickHeld & UP)) { stickHeld |= UP; stickEdges |= UP; }
      if (y >= STICK_DEADZONE && !(stickHeld & DOWN)) { stickHeld |= DOWN; stickEdges |= DOWN; }

      const directionAction = actionForDirection(dpadEdges | stickEdges);

      let buttonAction = null;
      const nextButtons = new Set();
      for (const [index, action] of BUTTON_MAP) {
        if (!pressed(index)) continue;
        nextButtons.add(index);
        if (!buttonsHeld.has(index) && !buttonAction) buttonAction = action;
      }
      buttonsHeld = nextButtons;

      return directionAction ?? buttonAction;
    },
  };
}
