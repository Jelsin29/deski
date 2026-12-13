import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createDot } from '../src/main/dot.ts';

const primary = { id: 1, workArea: { x: 0, y: 25, width: 1440, height: 875 } };
const secondary = { id: 2, workArea: { x: 1440, y: 0, width: 1920, height: 1080 } };

function setup({ stored, platform = 'darwin', displays = [primary, secondary] } = {}) {
  const log = { windows: [], writes: [], screenHandlers: new Map(), opened: [] };
  const file = { read: () => stored, write: (text) => log.writes.push(JSON.parse(text)) };
  const screen = {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    getDisplayMatching: (bounds) => displays.find(({ workArea: a }) => bounds.x >= a.x && bounds.x < a.x + a.width) ?? displays[0],
    on: (name, handler) => log.screenHandlers.set(name, handler),
  };
  const openWindow = async (options) => {
    log.opened.push(options);
    const window = {
      bounds: { x: options.x, y: options.y, width: options.width, height: options.height },
      shows: 0,
      hides: 0,
      sent: [],
      workspaces: undefined,
      listeners: new Map(),
      webContents: { send: (channel, payload) => window.sent.push([channel, payload]) },
      getBounds: () => window.bounds,
      setPosition: (x, y) => (window.bounds = { ...window.bounds, x, y }),
      showInactive: () => (window.shows += 1),
      hide: () => (window.hides += 1),
      on: (name, handler) => window.listeners.set(name, handler),
      setVisibleOnAllWorkspaces: (...args) => (window.workspaces = args),
    };
    log.windows.push(window);
    return window;
  };
  const dot = createDot({ screen, platform, file, openWindow });
  return { dot, log, window: () => log.windows[0] };
}

test('opens a small frameless transparent always-on-top window that never takes focus', async () => {
  const { dot, log } = setup();

  await dot.open();

  const { width, height, frame, transparent, alwaysOnTop, focusable, skipTaskbar, resizable, hasShadow, show } = log.opened[0];
  assert.deepEqual(
    { width, height, frame, transparent, alwaysOnTop, focusable, skipTaskbar, resizable, hasShadow, show },
    { width: 72, height: 72, frame: false, transparent: true, alwaysOnTop: true, focusable: false, skipTaskbar: true, resizable: false, hasShadow: false, show: false },
  );
});

test('opens in the default corner and shows without stealing focus', async () => {
  const { dot, log, window } = setup();

  await dot.open();

  assert.deepEqual([log.opened[0].x, log.opened[0].y], [1344, 804]);
  assert.equal(window().shows, 1);
  assert.equal(dot.isVisible(), true);
});

test('opens where it was left, on the display it was last on', async () => {
  const stored = JSON.stringify({ displayId: 2, positions: { 2: { x: 3000, y: 300 } } });
  const { dot, log } = setup({ stored });

  await dot.open();

  assert.deepEqual([log.opened[0].x, log.opened[0].y], [3000, 300]);
});

test('stays hidden when the user hid it, until shown again', async () => {
  const { dot, window, log } = setup({ stored: JSON.stringify({ hidden: true }) });

  await dot.open();
  assert.equal(window().shows, 0);
  assert.equal(dot.isVisible(), false);

  dot.setVisible(true);

  assert.equal(window().shows, 1);
  assert.equal(dot.isVisible(), true);
  assert.equal(log.writes.at(-1).hidden, false);
});

test('hiding hides the window and remembers the choice', async () => {
  const { dot, window, log } = setup();
  await dot.open();

  dot.setVisible(false);

  assert.equal(window().hides, 1);
  assert.equal(dot.isVisible(), false);
  assert.equal(log.writes.at(-1).hidden, true);
});

test('records the choice even before the window exists', () => {
  const { dot, log } = setup();

  dot.setVisible(false);

  assert.equal(dot.isVisible(), false);
  assert.equal(log.writes.length, 1);
});

test('keeps the dot over full-screen apps on macOS only', async () => {
  const mac = setup();
  const other = setup({ platform: 'win32' });

  await mac.dot.open();
  await other.dot.open();

  assert.deepEqual(mac.window().workspaces, [true, { visibleOnFullScreen: true, skipTransformProcessType: true }]);
  assert.equal(other.window().workspaces, undefined);
});

test('sends the state it was given, now and later', async () => {
  const { dot, window } = setup();
  dot.setState({ kind: 'working', unread: 0 });
  await dot.open();

  dot.setState({ kind: 'attention', unread: 2 });

  assert.deepEqual(window().sent, [
    ['dot:state', { kind: 'working', unread: 0 }],
    ['dot:state', { kind: 'attention', unread: 2 }],
  ]);
});

test('a state change before the window opens is held back, not lost', async () => {
  const { dot, log } = setup();

  assert.doesNotThrow(() => dot.setState({ kind: 'offline', unread: 0 }));
  await dot.open();

  assert.deepEqual(log.windows[0].sent, [['dot:state', { kind: 'offline', unread: 0 }]]);
});

test('owns only its own web contents', async () => {
  const { dot, window } = setup();
  assert.equal(dot.owns({}), false);
  await dot.open();

  assert.equal(dot.owns(window().webContents), true);
  assert.equal(dot.owns({}), false);
});

test('a drop snaps the dot to the nearer edge of its display and remembers it there', async () => {
  const { dot, window, log } = setup();
  await dot.open();
  window().bounds = { ...window().bounds, x: 1500, y: 300 };

  dot.drop();

  assert.deepEqual([window().bounds.x, window().bounds.y], [1448, 300]);
  assert.deepEqual(log.writes.at(-1), { hidden: false, displayId: 2, positions: { 2: { x: 1448, y: 300 } } });
});

test('a drop without a window does nothing', () => {
  const { dot, log } = setup();

  dot.drop();

  assert.deepEqual(log.writes, []);
});

test.each(['display-removed', 'display-metrics-changed'])('on %s the dot is moved back onto the screen', async (event) => {
  const { dot, window, log } = setup();
  await dot.open();
  window().bounds = { ...window().bounds, x: 1700, y: 3000 };

  log.screenHandlers.get(event)();

  assert.deepEqual([window().bounds.x, window().bounds.y], [1700, 1008]);
});

test('display changes after the window is gone are ignored', async () => {
  const { dot, window, log } = setup();
  await dot.open();
  window().listeners.get('closed')();

  assert.doesNotThrow(() => log.screenHandlers.get('display-removed')());
  dot.setState({ kind: 'idle', unread: 0 });
  dot.setVisible(false);
  dot.drop();

  assert.equal(window().sent.length, 1);
  assert.equal(dot.owns(window().webContents), false);
});

test('reports where the dot is only while it is shown', async () => {
  const { dot, window } = setup();
  assert.equal(dot.bounds(), null);
  await dot.open();

  assert.deepEqual(dot.bounds(), { x: 1344, y: 804, width: 72, height: 72 });
  dot.setVisible(false);
  assert.equal(dot.bounds(), null);
  dot.setVisible(true);
  window().listeners.get('closed')();
  assert.equal(dot.bounds(), null);
});
