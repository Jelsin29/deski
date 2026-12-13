import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createPanel } from '../src/main/panel.ts';

const workArea = { x: 0, y: 25, width: 1440, height: 875 };

function setup({ dotBounds = null, held = false, platform = 'darwin' } = {}) {
  const log = { opened: [], shown: 0, windows: [] };
  const state = { time: 10_000, dotBounds, displays: [workArea] };
  // The display a point or a frame is on: the first work area that contains its top-left corner.
  const displayAt = ({ x, y }) => ({ workArea: state.displays.find((a) => x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height) ?? state.displays[0] });
  const screen = {
    getCursorScreenPoint: () => state.cursor ?? { x: 700, y: 400 },
    getDisplayNearestPoint: displayAt,
    getDisplayMatching: displayAt,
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
      sent: [],
      bounds: { x: 0, y: 0, width: options.width, height: options.height },
      webContents: { send: (channel, payload) => window.sent.push([channel, payload]) },
      getBounds: () => window.bounds,
      setBounds: (bounds) => (window.bounds = bounds),
      setPosition: (x, y) => {
        window.position = [x, y];
        window.bounds = { ...window.bounds, x, y };
      },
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
    platform,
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
    { width: 420, height: 640, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, resizable: false, show: false },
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

test('on macOS the panel is translucent, with vibrancy that stays active without focus; elsewhere it is not', async () => {
  const mac = setup();
  const other = setup({ platform: 'linux' });
  await mac.panel.show();
  await other.panel.show();

  assert.equal(mac.log.opened[0].vibrancy, 'hud');
  assert.equal(mac.log.opened[0].visualEffectState, 'active');
  assert.equal('vibrancy' in other.log.opened[0], false);
  assert.equal('visualEffectState' in other.log.opened[0], false);
});

test('shows and focuses the panel beside the dot, and tells the app it was shown', async () => {
  const { panel, log, window } = setup({ dotBounds: { x: 1356, y: 426, width: 72, height: 72 } });

  await panel.show();

  assert.deepEqual(window().position, [928, 142]);
  assert.deepEqual([window().shows, window().focuses, log.shown], [1, 1, 1]);
  assert.equal(panel.isVisible(), true);
});

test('without a dot the panel opens at the right edge of the display under the cursor, vertically centered', async () => {
  const { panel, window } = setup();

  await panel.show();

  assert.deepEqual(window().position, [1008, 142]);
});

test('without a dot the panel returns to where it was last hidden when that is on the display under the cursor', async () => {
  const { panel, window } = setup();
  await panel.show();
  window().bounds = { ...window().bounds, x: 300, y: 100 };
  panel.hide();
  window().bounds = { ...window().bounds, x: 0, y: 0 };

  await panel.show();

  assert.deepEqual(window().position, [300, 100]);
});

test('a panel hidden by losing focus is remembered too', async () => {
  const { panel, window } = setup();
  await panel.show();
  window().bounds = { ...window().bounds, x: 400, y: 60 };
  window().listeners.get('blur')();

  await panel.show();

  assert.deepEqual(window().position, [400, 60]);
});

test('without a dot the panel opens at the right edge of the display under the cursor when it was last hidden on another one', async () => {
  const { panel, window, state } = setup();
  const other = { x: 1440, y: 0, width: 1920, height: 1080 };
  state.displays = [workArea, other];
  await panel.show();
  window().bounds = { ...window().bounds, x: 300, y: 100 };
  panel.hide();
  state.cursor = { x: 2000, y: 500 };

  await panel.show();

  assert.deepEqual(window().position, [1440 + 1920 - 420 - 12, 220]);
});

test('with the dot showing, the panel ignores where it was last hidden', async () => {
  const { panel, window, state } = setup();
  await panel.show();
  window().bounds = { ...window().bounds, x: 300, y: 100 };
  panel.hide();
  state.dotBounds = { x: 1356, y: 426, width: 72, height: 72 };

  await panel.show();

  assert.deepEqual(window().position, [928, 142]);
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

// --- full screen -----------------------------------------------------------

test('full screen fills the work area of the display the panel is on and says so', async () => {
  const { panel, window } = setup({ dotBounds: { x: 1356, y: 426, width: 72, height: 72 } });
  await panel.show();

  assert.equal(panel.isFullScreen(), false);
  const on = panel.setFullScreen(true);

  assert.equal(on, true);
  assert.equal(panel.isFullScreen(), true);
  assert.deepEqual(window().bounds, workArea);
});

test('leaving full screen restores the frame from before', async () => {
  const { panel, window } = setup();
  await panel.show();
  const before = window().bounds;
  panel.setFullScreen(true);

  const on = panel.setFullScreen(false);

  assert.equal(on, false);
  assert.equal(panel.isFullScreen(), false);
  assert.deepEqual(window().bounds, before);
});

test('the frame before full screen comes back pulled inside a display that still exists', async () => {
  const { panel, window, state } = setup();
  const other = { x: 1440, y: 0, width: 1920, height: 1080 };
  state.displays = [workArea, other];
  await panel.show();
  window().bounds = { x: 2000, y: 100, width: 420, height: 640 };
  panel.setFullScreen(true);
  state.displays = [workArea];

  panel.setFullScreen(false);

  assert.deepEqual(window().bounds, { x: 1008, y: 100, width: 420, height: 640 });
});

test('asking for the state the panel is already in changes nothing', async () => {
  const { panel, window } = setup();
  await panel.show();
  const before = window().bounds;

  assert.equal(panel.setFullScreen(false), false);
  assert.deepEqual(window().bounds, before);
  panel.setFullScreen(true);
  window().bounds = { ...workArea, x: 5 };
  assert.equal(panel.setFullScreen(true), true);
  assert.equal(window().bounds.x, 5);
});

test('without a window there is no full screen to enter', () => {
  const { panel } = setup();

  assert.equal(panel.setFullScreen(true), false);
  assert.equal(panel.isFullScreen(), false);
});

test('a full-screen panel is not moved when it opens, and its frame is not remembered as the spot it was hidden at', async () => {
  const { panel, window } = setup({ dotBounds: { x: 1356, y: 426, width: 72, height: 72 } });
  await panel.show();
  panel.setFullScreen(true);
  panel.hide();

  await panel.show();

  assert.deepEqual(window().bounds, workArea);
  assert.deepEqual(window().position, [928, 142]);
});

test('the full-screen frame is never the spot the panel returns to once it is back to normal', async () => {
  const { panel, window } = setup();
  await panel.show();
  window().bounds = { ...window().bounds, x: 300, y: 100 };
  panel.setFullScreen(true);
  panel.hide();
  panel.setFullScreen(false);
  panel.hide();
  window().bounds = { ...window().bounds, x: 0, y: 0 };

  await panel.show();

  assert.deepEqual(window().position, [300, 100]);
});

test('a closed panel is no longer full screen', async () => {
  const { panel, window } = setup();
  await panel.show();
  panel.setFullScreen(true);
  window().listeners.get('closed')();

  assert.equal(panel.isFullScreen(), false);
});

test('sends an event to the panel window, and to nobody before it exists', async () => {
  const { panel, window } = setup();
  assert.doesNotThrow(() => panel.send('dot:visibility-changed', { visible: false }));
  await panel.show();

  panel.send('dot:visibility-changed', { visible: false });

  assert.deepEqual(window().sent, [['dot:visibility-changed', { visible: false }]]);
});
