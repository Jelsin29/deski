import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createDeskiApi } from '../src/preload/index.cts';

// The module also wires itself into Electron when loaded; these fakes record
// that wiring so the tests can look at it.
const wiring = vi.hoisted(() => ({ exposed: [], invokes: [] }));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (name, api) => wiring.exposed.push({ name, api }) },
  ipcRenderer: {
    invoke: async (channel, request) => wiring.invokes.push([channel, request]),
    on() {},
    removeListener() {},
  },
}));

/** A scriptable ipcRenderer that records invocations and chunk subscriptions. */
function createFakeIpc(result = { ok: true, data: 'r' }) {
  const ipc = {
    invokes: [],
    listeners: new Map(),
    invoke: async (channel, request) => {
      ipc.invokes.push([channel, request]);
      if (result instanceof Error) throw result;
      return result;
    },
    on: (channel, listener) => ipc.listeners.set(channel, listener),
    removeListener: (channel, listener) => {
      if (ipc.listeners.get(channel) === listener) ipc.listeners.delete(channel);
    },
  };
  return ipc;
}

function build({ ipc = createFakeIpc(), argv = ['electron'], platform = 'darwin', newStreamId = () => 'stream-1' } = {}) {
  return { ipc, api: createDeskiApi(ipc, { argv, platform, newStreamId }) };
}

test('exposes only named operations, never the IPC renderer itself', () => {
  const { api } = build();

  assert.deepEqual(Object.keys(api).sort(), [
    'activateDot', 'backendMode', 'checkHealth', 'deleteChat', 'deleteDocument', 'expandPanel',
    'getChatMessages', 'getDotVisibility', 'getSettings', 'getShortcut', 'getTokenStatus', 'hidePanel', 'holdPanel', 'listChats', 'moveWindow',
    'onDotState', 'onDotVisibility', 'onOpenChat', 'onShortcutChange', 'platform', 'reportFullActivity', 'reportLocale', 'saveToken', 'setDotVisibility',
    'setPanelFullScreen', 'setShortcut', 'shortcut', 'streamMessage', 'updateSettings', 'uploadDocument', 'windowMode',
  ]);
});

test('reports the platform it was given', () => {
  assert.equal(build({ platform: 'linux' }).api.platform, 'linux');
});

test('reports live mode unless main passes the fake flag', () => {
  assert.equal(build({ argv: ['electron'] }).api.backendMode, 'live');
});

test('reports fake mode when main passes the flag', () => {
  assert.equal(build({ argv: ['electron', '--deski-backend-mode=fake'] }).api.backendMode, 'fake');
});

test.each([
  ['checkHealth', (api) => api.checkHealth(), 'backend:health', undefined],
  ['uploadDocument', (api) => api.uploadDocument({ a: 1 }), 'documents:upload', { a: 1 }],
  ['getSettings', (api) => api.getSettings(), 'settings:get', undefined],
  ['updateSettings', (api) => api.updateSettings({ model: 'm' }), 'settings:update', { model: 'm' }],
  ['saveToken', (api) => api.saveToken({ k: 1 }), 'tokens:save', { k: 1 }],
  ['getTokenStatus', (api) => api.getTokenStatus(), 'tokens:status', undefined],
  ['listChats', (api) => api.listChats(), 'chats:list', undefined],
  ['getChatMessages', (api) => api.getChatMessages('c1'), 'chats:messages', 'c1'],
  ['deleteChat', (api) => api.deleteChat('c1'), 'chats:delete', 'c1'],
  ['deleteDocument', (api) => api.deleteDocument('d1'), 'documents:delete', 'd1'],
])('%s invokes its IPC channel with its payload and returns the answer', async (_name, call, channel, payload) => {
  const { api, ipc } = build();

  assert.deepEqual(await call(api), { ok: true, data: 'r' });

  assert.deepEqual(ipc.invokes, [[channel, payload]]);
});

test('streams the chat request under the generated stream id', async () => {
  const { api, ipc } = build({ newStreamId: () => 'stream-7' });

  await api.streamMessage({ message: 'hi' }, () => {}, 'es');

  assert.deepEqual(ipc.invokes, [['chat:stream', { streamId: 'stream-7', chat: { message: 'hi' }, locale: 'es' }]]);
});

test('asks main to move the window through the window:move channel', async () => {
  const { api, ipc } = build();

  await api.moveWindow({ dx: 3, dy: 4 });

  assert.deepEqual(ipc.invokes, [['window:move', { dx: 3, dy: 4 }]]);
});

test('delivers only the chunks of its own stream and unsubscribes afterwards', async () => {
  const { api, ipc } = build();
  const deltas = [];
  const pending = api.streamMessage({ message: 'hi' }, (delta) => deltas.push(delta));
  const listener = ipc.listeners.get('chat:chunk');

  listener({}, { streamId: 'stream-1', delta: 'mine' });
  listener({}, { streamId: 'other', delta: 'theirs' });
  await pending;

  assert.deepEqual(deltas, ['mine']);
  assert.equal(ipc.listeners.has('chat:chunk'), false);
});

test('unsubscribes even when the stream call rejects', async () => {
  const { api, ipc } = build({ ipc: createFakeIpc(new Error('ipc down')) });

  await assert.rejects(api.streamMessage({ message: 'hi' }, () => {}), /ipc down/);

  assert.equal(ipc.listeners.has('chat:chunk'), false);
});

test('loading the preload exposes the bridge as window.deski', () => {
  const [{ name, api }] = wiring.exposed;

  assert.equal(name, 'deski');
  assert.equal(api.platform, process.platform);
  assert.equal(api.backendMode, 'live');
});

test('the loaded preload tags each stream with a fresh random id', async () => {
  const [{ api }] = wiring.exposed;

  await api.streamMessage({ message: 'one' }, () => {});
  await api.streamMessage({ message: 'two' }, () => {});

  const [first, second] = wiring.invokes.map(([, request]) => request.streamId);
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.notEqual(first, second);
});

test.each([
  [['electron'], 'full'],
  [['electron', '--deski-window-mode=full'], 'full'],
  [['electron', '--deski-window-mode=dot'], 'dot'],
  [['electron', '--deski-window-mode=panel'], 'panel'],
  [['electron', '--deski-window-mode=evil'], 'full'],
])('reads the window mode from %j as %s', (argv, mode) => {
  assert.equal(build({ argv }).api.windowMode, mode);
});

test.each([
  ['activateDot', 'dot:activate'],
  ['getDotVisibility', 'dot:visibility'],
  ['getShortcut', 'shortcut:get'],
])('%s invokes %s without a payload', async (method, channel) => {
  const { api, ipc } = build();

  await api[method]();

  assert.deepEqual(ipc.invokes, [[channel, undefined]]);
});

test('delivers each dot state main sends until unsubscribed', () => {
  const { api, ipc } = build();
  const states = [];

  const stop = api.onDotState((state) => states.push(state));
  const listener = ipc.listeners.get('dot:state');
  listener({}, { kind: 'working', unread: 0 });
  stop();

  assert.deepEqual(states, [{ kind: 'working', unread: 0 }]);
  assert.equal(ipc.listeners.has('dot:state'), false);
});

test.each([
  [['electron'], null],
  [['electron', '--deski-shortcut=Alt+Space'], 'Alt+Space'],
  [['electron', '--deski-shortcut=Ctrl+Alt+Space'], 'Ctrl+Alt+Space'],
])('reads the registered shortcut from %j as %s', (argv, shortcut) => {
  assert.equal(build({ argv }).api.shortcut, shortcut);
});

test('hidePanel, expandPanel and holdPanel invoke their channels', async () => {
  const { api, ipc } = build();

  await api.hidePanel();
  await api.expandPanel('chat-1');
  await api.expandPanel(null);
  await api.holdPanel(true);

  assert.deepEqual(ipc.invokes, [
    ['panel:hide', undefined],
    ['panel:expand', { chatId: 'chat-1' }],
    ['panel:expand', { chatId: null }],
    ['panel:hold', { held: true }],
  ]);
});

test('setPanelFullScreen and setDotVisibility invoke their channels with a flag', async () => {
  const { api, ipc } = build();

  await api.setPanelFullScreen(true);
  await api.setDotVisibility(false);

  assert.deepEqual(ipc.invokes, [
    ['panel:fullscreen', { on: true }],
    ['dot:set-visibility', { visible: false }],
  ]);
});

test('delivers each dot visibility change main sends until unsubscribed', () => {
  const { api, ipc } = build();
  const seen = [];

  const stop = api.onDotVisibility((visible) => seen.push(visible));
  const listener = ipc.listeners.get('dot:visibility-changed');
  listener({}, { visible: false });
  listener({}, { visible: true });
  stop();

  assert.deepEqual(seen, [false, true]);
  assert.equal(ipc.listeners.has('dot:visibility-changed'), false);
});

test('setShortcut invokes its channel with the text', async () => {
  const { api, ipc } = build();

  await api.setShortcut('Alt+K');

  assert.deepEqual(ipc.invokes, [['shortcut:set', { shortcut: 'Alt+K' }]]);
});

test('delivers each shortcut change main sends until unsubscribed', () => {
  const { api, ipc } = build();
  const seen = [];

  const stop = api.onShortcutChange((shortcut) => seen.push(shortcut));
  const listener = ipc.listeners.get('shortcut:changed');
  listener({}, { shortcut: 'Alt+K' });
  listener({}, { shortcut: null });
  stop();

  assert.deepEqual(seen, ['Alt+K', null]);
  assert.equal(ipc.listeners.has('shortcut:changed'), false);
});

test('delivers each chat main asks to open until unsubscribed', () => {
  const { api, ipc } = build();
  const opened = [];

  const stop = api.onOpenChat((chatId) => opened.push(chatId));
  const listener = ipc.listeners.get('chat:open');
  listener({}, 'chat-1');
  listener({}, null);
  stop();

  assert.deepEqual(opened, ['chat-1', null]);
  assert.equal(ipc.listeners.has('chat:open'), false);
});

test('reportLocale invokes its channel with the locale', async () => {
  const { api, ipc } = build();

  await api.reportLocale('es');

  assert.deepEqual(ipc.invokes, [['app:locale', { locale: 'es' }]]);
});

test('reportFullActivity invokes its channel with the chat and whether a reply streams', async () => {
  const { api, ipc } = build();

  await api.reportFullActivity({ chatId: 'chat-1', busy: true });

  assert.deepEqual(ipc.invokes, [['window:activity', { chatId: 'chat-1', busy: true }]]);
});
