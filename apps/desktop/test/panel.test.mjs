import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createPanel } from '../src/main/panel.ts';

const workArea = { x: 0, y: 25, width: 1440, height: 875 };

function setup({ dotBounds = null, held = false } = {}) {
  const log = { opened: [], shown: 0, windows: [] };
  const state = { time: 10_000, dotBounds };
  const screen = {
    getCursorScreenPoint: () => ({ x: 700, y: 400 }),
    getDisplayNearestPoint: () => ({ workArea }),
    getDisplayMatching: () => ({ workArea }),
  };
  const openWindow = async (options) => {
    log.opened.push(options);
    const window = {
      visible: false,
      shows: 0,
      hides: 0,
      focuses: 0,
      listeners: new Map(),
      position: undefined,
      workspaces: undefined,
      webContents: {},
      setPosition: (x, y) => (window.position = [x, y]),
      show: () => {
        window.visible = true;
        window.shows += 1;
      },
      hide: () => {
        window.visible = false;
        window.hides += 1;
      },
      focus: () => (window.focuses += 1),
      isVisible: () => window.visible,
      on: (name, handler) => window.listeners.set(name, handler),
      setVisibleOnAllWorkspaces: (...args) => (window.workspaces = args),
    };
    log.windows.push(window);
    return window;
  };
  const panel = createPanel({
    screen,
    platform: 'darwin',
    dotBounds: () => state.dotBounds,
    openWindow,
    now: () => state.time,
    onShown: () => (log.shown += 1),
  });
  if (held) panel.hold(true);
  return { panel, log, state, window: () => log.windows[0] };
}

test('opens nothing until the panel is first shown, then a hidden frameless always-on-top window of the design size', async () => {
  const { panel, log } = setup();
  assert.deepEqual(log.opened, []);

  await panel.show();

  const { width, height, frame, transparent, alwaysOnTop, skipTaskbar, resizable, show } = log.opened[0];
  assert.deepEqual(
    { width, height, frame, transparent, alwaysOnTop, skipTaskbar, resizable, show },
    { width: 380, height: 500, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, resizable: false, show: false },
  );
});

test('on macOS the panel is a non-activating panel window, elsewhere an ordinary one', async () => {
  const mac = setup();
  await mac.panel.show();
  const other = createPanel({
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea }) },
    platform: 'win32',
    dotBounds: () => null,
    openWindow: async (options) => {
      assert.equal('type' in options, false);
      return { webContents: {}, on() {}, setPosition() {}, show() {}, focus() {} };
    },
    now: () => 0,
    onShown() {},
  });

  await other.show();

  assert.equal(mac.log.opened[0].type, 'panel');
});

test('shows and focuses the panel beside the dot, and tells the app it was shown', async () => {
  const { panel, log, window } = setup({ dotBounds: { x: 1344, y: 804, width: 72, height: 72 } });

  await panel.show();

  assert.deepEqual(window().position, [956, 376]);
  assert.deepEqual([window().shows, window().focuses, log.shown], [1, 1, 1]);
  assert.equal(panel.isVisible(), true);
});

test('without a dot the panel opens in the top-right corner of the display under the cursor', async () => {
  const { panel, window } = setup();

  await panel.show();

  assert.deepEqual(window().position, [1044, 33]);
});

test('keeps the panel over full-screen apps and in every Space on macOS only', async () => {
  const mac = setup();
  await mac.panel.show();
  const other = createPanel({
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea }) },
    platform: 'linux',
    dotBounds: () => null,
    openWindow: async () => {
      const window = {
        webContents: {},
        on() {},
        setPosition() {},
        show() {},
        focus() {},
        setVisibleOnAllWorkspaces: () => assert.fail('only macOS uses workspaces'),
      };
      return window;
    },
    now: () => 0,
    onShown() {},
  });

  await other.show();

  assert.deepEqual(mac.window().workspaces, [true, { visibleOnFullScreen: true, skipTransformProcessType: true }]);
});

test('toggling shows a hidden panel and hides a visible one', async () => {
  const { panel, window } = setup();

  await panel.toggle();
  assert.equal(panel.isVisible(), true);
  await panel.toggle();

  assert.equal(panel.isVisible(), false);
  assert.equal(window().hides, 1);
});

test('two quick toggles while the window is still opening create one window', async () => {
  const { panel, log } = setup();

  await Promise.all([panel.toggle(), panel.toggle()]);

  assert.equal(log.opened.length, 1);
});

test('losing focus hides the panel', async () => {
  const { panel, window } = setup();
  await panel.show();

  window().listeners.get('blur')();

  assert.equal(panel.isVisible(), false);
});

test('the click that made the panel lose focus does not reopen it', async () => {
  const { panel, window, state } = setup();
  await panel.show();
  window().listeners.get('blur')();
  state.time += 100;

  await panel.toggle();

  assert.equal(panel.isVisible(), false);
});

test('a later click reopens it', async () => {
  const { panel, window, state } = setup();
  await panel.show();
  window().listeners.get('blur')();
  state.time += 600;

  await panel.toggle();

  assert.equal(panel.isVisible(), true);
});

test('hiding by hand is never mistaken for a blur', async () => {
  const { panel, state } = setup();
  await panel.show();
  panel.hide();
  state.time += 10;

  await panel.toggle();

  assert.equal(panel.isVisible(), true);
});

test('a held panel (a file picker is open) ignores the blur once, then hides normally', async () => {
  const { panel, window } = setup({ held: true });
  await panel.show();

  window().listeners.get('blur')();
  assert.equal(panel.isVisible(), true);
  window().listeners.get('blur')();

  assert.equal(panel.isVisible(), false);
});

test('holding can be released, and getting focus back releases it too', async () => {
  const { panel, window } = setup({ held: true });
  await panel.show();

  panel.hold(false);
  window().listeners.get('blur')();
  assert.equal(panel.isVisible(), false);

  await panel.show();
  panel.hold(true);
  window().listeners.get('focus')();
  window().listeners.get('blur')();
  assert.equal(panel.isVisible(), false);
});

test('owns only its own web contents', async () => {
  const { panel, window } = setup();
  assert.equal(panel.owns({}), false);
  await panel.show();

  assert.equal(panel.owns(window().webContents), true);
  assert.equal(panel.owns({}), false);
});

test('hiding without a window, and visibility before it exists, are harmless', () => {
  const { panel } = setup();

  assert.doesNotThrow(() => panel.hide());
  assert.equal(panel.isVisible(), false);
});

test('after its window is closed the next show opens a fresh one', async () => {
  const { panel, log, window } = setup();
  await panel.show();
  window().listeners.get('closed')();

  await panel.show();

  assert.equal(log.opened.length, 2);
  assert.equal(panel.isVisible(), true);
});

test('a window that failed to open can be tried again', async () => {
  let attempts = 0;
  const panel = createPanel({
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea }) },
    platform: 'linux',
    dotBounds: () => null,
    openWindow: async () => {
      attempts += 1;
      throw new Error('no renderer');
    },
    now: () => 0,
    onShown() {},
  });

  await assert.rejects(panel.show(), /no renderer/);
  await assert.rejects(panel.show(), /no renderer/);

  assert.equal(attempts, 2);
});
