/**
 * @file Tests for Xbox / standard-layout gamepad mapping used by the viewer.
 */

import test from 'node:test';
import { createGamepadState, GAMEPAD_ACTION } from '../src/utils/gamepad.js';

function pad({ buttons = {}, axes = [0, 0] } = {}) {
  const full = Array.from({ length: 16 }, (_, i) => ({ value: buttons[i] ?? 0 }));
  return { buttons: full, axes };
}

function press(state, buttons, axes) {
  return state.poll(pad({ buttons, axes }));
}

test('gamepad mapping', async (t) => {
  await t.test('d-pad left/right moves and fires once per press', (t) => {
    const state = createGamepadState();
    t.assert.equal(press(state, { 14: 1 }), GAMEPAD_ACTION.PREV);
    t.assert.equal(press(state, { 14: 1 }), null);
    t.assert.equal(press(state, { 14: 1 }), null);
    t.assert.equal(press(state, {}), null);
    t.assert.equal(press(state, { 14: 1 }), GAMEPAD_ACTION.PREV);
    t.assert.equal(press(state, { 15: 1 }), GAMEPAD_ACTION.NEXT);
  });

  await t.test('d-pad up/down navigate folder siblings', (t) => {
    const state = createGamepadState();
    t.assert.equal(press(state, { 12: 1 }), GAMEPAD_ACTION.FOLDER_PREV);
    t.assert.equal(press(state, { 12: 1 }), null);
    t.assert.equal(press(state, { 12: 0, 13: 1 }), GAMEPAD_ACTION.FOLDER_NEXT);
  });

  await t.test('stick jitter around the deadzone does not re-fire every frame', (t) => {
    const state = createGamepadState();
    const fired = [];
    for (let i = 0; i < 60; i++) {
      const x = i % 2 ? 0.3 : 0.55;
      fired.push(press(state, {}, [x, 0]));
    }
    t.assert.deepEqual(fired.filter(Boolean), [GAMEPAD_ACTION.NEXT]);
  });

  await t.test('left stick fires once and re-arms only after centring', (t) => {
    const state = createGamepadState();
    t.assert.equal(press(state, {}, [-0.9, 0]), GAMEPAD_ACTION.PREV);
    t.assert.equal(press(state, {}, [-0.9, 0]), null);
    t.assert.equal(press(state, {}, [-0.6, 0]), null);
    /* Still inside the deadzone: no second fire yet. */
    t.assert.equal(press(state, {}, [-0.45, 0]), null);
    t.assert.equal(press(state, {}, [0, 0]), null);
    t.assert.equal(press(state, {}, [0.9, 0]), GAMEPAD_ACTION.NEXT);
  });

  await t.test('a held stick does not spam across frames', (t) => {
    const state = createGamepadState();
    const fired = [];
    for (let i = 0; i < 30; i++) fired.push(press(state, {}, [1, 0]));
    t.assert.deepEqual(fired.filter(Boolean), [GAMEPAD_ACTION.NEXT]);
  });

  await t.test('a diagonal stick pushes only the first direction of the pair', (t) => {
    const state = createGamepadState();
    t.assert.equal(press(state, {}, [-0.9, 0.9]), GAMEPAD_ACTION.PREV);
    t.assert.equal(press(state, {}, [-0.9, 0.9]), null);
  });

  await t.test('face buttons map to like, play and exit on press', (t) => {
    const state = createGamepadState();
    t.assert.equal(press(state, { 0: 1 }), GAMEPAD_ACTION.LIKE);
    t.assert.equal(press(state, { 0: 1 }), null);
    t.assert.equal(press(state, { 0: 1, 2: 1 }), GAMEPAD_ACTION.TOGGLE_PLAY);
    t.assert.equal(press(state, { 0: 1, 2: 1 }), null);
    t.assert.equal(press(state, { 1: 1 }), GAMEPAD_ACTION.EXIT);
    t.assert.equal(press(state, { 1: 1 }), null);
  });

  await t.test('B and Start both exit, and an unplugged pad releases held edges', (t) => {
    const state = createGamepadState();
    t.assert.equal(press(state, { 1: 1 }), GAMEPAD_ACTION.EXIT);
    t.assert.equal(state.poll(null), null);
    t.assert.equal(press(state, { 1: 1 }), GAMEPAD_ACTION.EXIT);
    t.assert.equal(press(state, { 9: 1 }), GAMEPAD_ACTION.EXIT);
  });

  await t.test('direction edges win over a simultaneous face button', (t) => {
    const state = createGamepadState();
    t.assert.equal(press(state, { 15: 1, 0: 1 }), GAMEPAD_ACTION.NEXT);
    /* The A press was consumed by the direction edge; it does not fire on the
       next frame either while still held. */
    t.assert.equal(press(state, { 15: 1, 0: 1 }), null);
  });

  await t.test('holding the stick does not cancel a d-pad press in the same direction', (t) => {
    const state = createGamepadState();
    t.assert.equal(press(state, {}, [1, 0]), GAMEPAD_ACTION.NEXT);
    t.assert.equal(press(state, { 15: 1 }, [1, 0]), GAMEPAD_ACTION.NEXT);
  });
});
