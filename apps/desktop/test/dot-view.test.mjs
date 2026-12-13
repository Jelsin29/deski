import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createDotView } from '../src/renderer/features/dot/dot-view.ts';
import { installDom } from './support/dom.mjs';

function mouse(window, type, { movementX = 0, movementY = 0, ...init } = {}) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, ...init });
  Object.defineProperties(event, { movementX: { value: movementX }, movementY: { value: movementY } });
  return event;
}

function setup({ languages = ['en'], storage = {}, dark = false, rejects = false } = {}) {
  const window = installDom();
  const system = { matches: dark, listeners: [], addEventListener: (_type, listener) => system.listeners.push(listener) };
  window.matchMedia = () => system;
  for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);
  const calls = { moves: [], activations: 0, reported: [] };
  const listeners = [];
  const settle = (value) => (rejects ? Promise.reject(new Error('ipc')) : Promise.resolve(value));
  const api = {
    moveWindow: (offset) => {
      calls.moves.push(offset);
      return settle({ ok: true, data: undefined });
    },
    activateDot: () => {
      calls.activations += 1;
      return settle({ ok: true, data: undefined });
    },
    onDotState: (listener) => {
      listeners.push(listener);
      return () => {};
    },
    reportLocale: (locale) => {
      calls.reported.push(locale);
      return settle({ ok: true, data: undefined });
    },
  };
  const root = window.document.getElementById('app');
  createDotView(root, api, window.localStorage, languages);
  const button = root.querySelector('.dot');
  const badge = root.querySelector('.dot__badge');
  const show = (state) => listeners.forEach((listener) => listener(state));
  const press = () => button.dispatchEvent(mouse(window, 'mousedown'));
  const move = (init) => window.document.dispatchEvent(mouse(window, 'mousemove', init));
  const release = () => window.document.dispatchEvent(mouse(window, 'mouseup', { buttons: 0 }));
  return { window, system, calls, button, badge, show, press, move, release, root };
}

test('marks the page as the dot window and draws the brand mark as one button', () => {
  const { window, button } = setup();

  assert.equal(window.document.documentElement.dataset.window, 'dot');
  assert.equal(button.tagName, 'BUTTON');
  assert.ok(button.querySelector('img.brand-mark[src="./assets/logo.svg"]'));
  assert.equal(button.getAttribute('aria-label'), 'Deski, open quick chat');
  assert.equal(button.classList.contains('dot--working'), false);
});

test('follows the theme preference and the system theme', () => {
  const light = setup();
  const stored = setup({ storage: { 'deski.theme': 'dark' } });
  const system = setup({ dark: true });

  assert.equal(light.window.document.documentElement.dataset.theme, 'light');
  assert.equal(stored.window.document.documentElement.dataset.theme, 'dark');
  assert.equal(system.window.document.documentElement.dataset.theme, 'dark');
  system.system.matches = false;
  system.system.listeners.forEach((listener) => listener());
  assert.equal(system.window.document.documentElement.dataset.theme, 'light');
});

test.each([
  [['es-AR'], 'es', 'Deski, abrir chat rápido'],
  [['tr'], 'tr', 'Deski, hızlı sohbeti aç'],
])('labels the dot in the system language %j', (languages, lang, label) => {
  const { window, button } = setup({ languages });

  assert.equal(window.document.documentElement.lang, lang);
  assert.equal(button.getAttribute('aria-label'), label);
});

test('working turns the ring and says so', () => {
  const { button, badge, show } = setup();

  show({ kind: 'working', unread: 0 });

  assert.equal(button.classList.contains('dot--working'), true);
  assert.equal(button.getAttribute('aria-label'), 'Deski is replying');
  assert.equal(badge.hidden, true);
});

test('attention shows the unread count, capped at 99+', () => {
  const { button, badge, show } = setup();

  show({ kind: 'attention', unread: 3 });
  assert.equal(button.classList.contains('dot--attention'), true);
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '3');
  assert.equal(button.getAttribute('aria-label'), 'Deski, 3 unread');

  show({ kind: 'attention', unread: 250 });
  assert.equal(badge.textContent, '99+');
});

test('offline greys the mark with a cross and promises a retry', () => {
  const { button, badge, show } = setup();

  show({ kind: 'offline', unread: 0 });

  assert.equal(button.classList.contains('dot--offline'), true);
  assert.equal(badge.textContent, '×');
  assert.equal(badge.classList.contains('dot__badge--off'), true);
  assert.equal(button.getAttribute('aria-label'), 'Deski is offline, click to retry');
});

test('going back to idle clears every state', () => {
  const { button, badge, show } = setup();
  show({ kind: 'offline', unread: 0 });

  show({ kind: 'idle', unread: 0 });

  assert.equal(button.className, 'dot');
  assert.equal(badge.hidden, true);
  assert.equal(badge.classList.contains('dot__badge--off'), false);
  assert.equal(button.getAttribute('aria-label'), 'Deski, open quick chat');
});

test('a click activates the dot', () => {
  const { button, calls, press, release } = setup();

  press();
  release();
  button.click();

  assert.deepEqual([calls.activations, calls.moves], [1, []]);
});

test('a keyboard activation (a click without a press) activates it too', () => {
  const { button, calls } = setup();

  button.click();

  assert.equal(calls.activations, 1);
});

test('a small wobble while clicking neither moves the dot nor suppresses the click', () => {
  const { button, calls, press, move, release } = setup();

  press();
  move({ movementX: 2, movementY: 1 });
  release();
  button.click();

  assert.deepEqual([calls.activations, calls.moves], [1, []]);
});

test('dragging past the threshold moves the dot by the pointer travel and does not activate it; main snaps it once it rests', () => {
  const { button, calls, press, move, release } = setup();

  press();
  move({ movementX: 3, movementY: 0 });
  move({ movementX: 4, movementY: 2 });
  move({ movementX: 10, movementY: -6 });
  release();
  button.click();

  assert.deepEqual(calls.moves, [{ dx: 7, dy: 2 }, { dx: 10, dy: -6 }]);
  assert.equal(calls.activations, 0);
});

test('rounds fractional travel and skips moves that rounded to nothing', () => {
  const { calls, press, move } = setup();

  press();
  move({ movementX: 20, movementY: 0 });
  move({ movementX: 0.3, movementY: -0.3 });
  move({ movementX: 2.6, movementY: 0 });

  assert.deepEqual(calls.moves, [{ dx: 20, dy: 0 }, { dx: 3, dy: 0 }]);
});

test('does nothing without a press, and a drag does not outlive its release', () => {
  const { window, calls, move, press, release } = setup();

  move({ movementX: 50, movementY: 50 });
  release();
  press();
  release();
  move({ movementX: 50, movementY: 50 });

  assert.deepEqual(calls.moves, []);
  assert.ok(window);
});

test('only the primary button starts a press', () => {
  const { button, window, calls, move } = setup();

  button.dispatchEvent(mouse(window, 'mousedown', { button: 2 }));
  move({ movementX: 50, movementY: 50 });

  assert.deepEqual(calls.moves, []);
});

test('a release outside the window (no button held) ends the drag, so later pointer travel moves nothing', () => {
  const { window, calls, press, move } = setup();

  press();
  move({ movementX: 30, movementY: 0 });
  window.document.dispatchEvent(mouse(window, 'mousemove', { buttons: 0, movementX: 5 }));
  move({ movementX: 40, movementY: 0 });

  assert.equal(calls.moves.length, 1);
});

test('a failed bridge call never breaks the dot', async () => {
  const { button, press, move, release } = setup({ rejects: true });

  press();
  move({ movementX: 30, movementY: 0 });
  release();
  button.click();
  button.click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(button.isConnected);
});

test('follows a theme chosen in another window and ignores other storage changes', () => {
  const { window } = setup();
  const storageEvent = (key) => Object.assign(new window.Event('storage'), { key });

  window.localStorage.setItem('deski.theme', 'dark');
  window.dispatchEvent(storageEvent('deski.chats.v1'));
  assert.equal(window.document.documentElement.dataset.theme, 'light');

  window.dispatchEvent(storageEvent('deski.theme'));
  assert.equal(window.document.documentElement.dataset.theme, 'dark');
});

test.each([
  [['es-AR'], {}, 'es'],
  [['tr'], { 'deski.language': 'en' }, 'en'],
  [['de'], {}, 'en'],
])('reports the resolved language to main (%j, %j)', (languages, storage, expected) => {
  const { calls } = setup({ languages, storage });

  assert.deepEqual(calls.reported, [expected]);
});
