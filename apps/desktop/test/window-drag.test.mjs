import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { mountApp } from './support/mount-app.mjs';

// On macOS Electron 45 swallows a mouse press on a native drag region and then
// fails to start the window move ("Window move completed without beginning").
// The renderer therefore drives the move itself through the narrow
// `moveWindow` bridge call, and the headers must not declare native regions.

function mouse(window, type, { movementX = 0, movementY = 0, ...init } = {}) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, ...init });
  // jsdom does not implement the Pointer Lock movement fields.
  Object.defineProperties(event, { movementX: { value: movementX }, movementY: { value: movementY } });
  return event;
}

const title = (window) => window.document.querySelector('.page-header__title');
const press = (window, target = title(window), init = {}) => target.dispatchEvent(mouse(window, 'mousedown', init));
const move = (window, init) => window.document.dispatchEvent(mouse(window, 'mousemove', init));

test('dragging a page header shifts the window by the pointer travel', () => {
  const { window, calls } = mountApp();

  press(window);
  move(window, { movementX: 20, movementY: -5 });
  move(window, { movementX: 40, movementY: 25 });

  assert.deepEqual(calls.moves, [{ dx: 20, dy: -5 }, { dx: 40, dy: 25 }]);
});

test('rounds fractional pointer travel and skips events that did not move', () => {
  const { window, calls } = mountApp();

  press(window);
  move(window, { movementX: 0.4, movementY: -0.4 });
  move(window, { movementX: 2.6, movementY: 0 });

  assert.deepEqual(calls.moves, [{ dx: 3, dy: 0 }]);
});

test('dragging the sidebar header shifts the window too', () => {
  const { window, calls } = mountApp();

  press(window, window.document.querySelector('.sidebar__wordmark'));
  move(window, { movementX: 5, movementY: 10 });

  assert.deepEqual(calls.moves, [{ dx: 5, dy: 10 }]);
});

test('does not move the window before a press, or after the button is released', () => {
  const { window, calls } = mountApp();

  move(window, { movementX: 1, movementY: 1 });
  press(window);
  window.document.dispatchEvent(mouse(window, 'mouseup', { buttons: 0 }));
  move(window, { movementX: 9, movementY: 9 });

  assert.deepEqual(calls.moves, []);
});

test('stops following the pointer when the release happened outside the window', () => {
  const { window, calls } = mountApp();

  press(window);
  move(window, { movementX: 10, buttons: 0 });
  move(window, { movementX: 10 });

  assert.deepEqual(calls.moves, []);
});

test('buttons inside a header stay clickable and do not start a drag', () => {
  const { window, calls } = mountApp();

  press(window, window.document.querySelector('.page-header button'));
  move(window, { movementX: 100, movementY: 70 });

  assert.deepEqual(calls.moves, []);
});

test.each([
  ['a press outside any header', (window) => window.document.querySelector('.composer__input')],
  ['the sidebar footer', (window) => window.document.querySelector('.sidebar__footer')],
])('%s does not start a drag', (_name, target) => {
  const { window, calls } = mountApp();

  press(window, target(window));
  move(window, { movementX: 80, movementY: 80 });

  assert.deepEqual(calls.moves, []);
});

test('only the primary button drags the window', () => {
  const { window, calls } = mountApp();

  press(window, title(window), { button: 2, buttons: 2 });
  move(window, { movementX: 100, movementY: 70, buttons: 2 });

  assert.deepEqual(calls.moves, []);
});

test('a later press outside a header cancels a drag that missed its release', () => {
  const { window, calls } = mountApp();

  press(window);
  press(window, window.document.querySelector('.composer__input'));
  move(window, { movementX: 50, movementY: 50 });

  assert.deepEqual(calls.moves, []);
});

test('other platforms keep their native title bar and never move the window', () => {
  const { window, calls } = mountApp({ platform: 'linux' });

  press(window);
  move(window, { movementX: 20, movementY: 10 });

  assert.deepEqual(calls.moves, []);
});

test('a failed move request does not surface as an unhandled rejection', async () => {
  const { window } = mountApp({ moveWindow: async () => { throw new Error('ipc closed'); } });
  const rejections = [];
  const record = (reason) => rejections.push(reason);
  process.on('unhandledRejection', record);

  try {
    press(window);
    move(window, { movementX: 20, movementY: 10 });
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off('unhandledRejection', record);
  }

  assert.deepEqual(rejections, []);
});

test('the stylesheet declares no native drag region that would swallow the press', () => {
  const css = readFileSync(new URL('../src/renderer/styles/layout.css', import.meta.url), 'utf8');

  assert.doesNotMatch(css, /-webkit-app-region\s*:\s*drag/);
});
