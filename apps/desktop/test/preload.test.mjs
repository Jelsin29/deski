import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  invokes: [],
  listeners: new Map(),
  exposed: undefined,
  invokeResult: { ok: true, data: 'r' },
}));
const { invokes, listeners } = bridge;

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (name, api) => (bridge.exposed = { name, api }) },
  ipcRenderer: {
    invoke: async (channel, request) => {
      bridge.invokes.push([channel, request]);
      if (bridge.invokeResult instanceof Error) throw bridge.invokeResult;
      return bridge.invokeResult;
    },
    on: (channel, listener) => bridge.listeners.set(channel, listener),
    removeListener: (channel, listener) => {
      if (bridge.listeners.get(channel) === listener) bridge.listeners.delete(channel);
    },
  },
}));

// The preload reads process.argv once at load time, so each scenario loads a
// fresh copy of the module under the argv it needs.
const load = async (argv) => {
  const original = process.argv;
  process.argv = argv;
  try {
    vi.resetModules();
    await import('../src/preload/index.cts');
  } finally {
    process.argv = original;
  }
  return bridge.exposed;
};

test('exposes only named operations as window.deski, in live mode by default', async () => {
  const { name, api } = await load(['electron']);

  assert.equal(name, 'deski');
  assert.equal(api.platform, process.platform);
  assert.equal(api.backendMode, 'live');
  assert.deepEqual(Object.keys(api).sort(), [
    'backendMode', 'checkHealth', 'deleteChat', 'getChatMessages', 'getSettings', 'getTokenStatus',
    'listChats', 'platform', 'saveToken', 'streamMessage', 'updateSettings', 'uploadDocument',
  ]);
});

test('reports fake mode when main passes the flag', async () => {
  assert.equal((await load(['electron', '--deski-backend-mode=fake'])).api.backendMode, 'fake');
});

test('maps each operation to its IPC channel and payload', async () => {
  const { api } = await load(['electron']);
  invokes.length = 0;
  const calls = [
    [() => api.checkHealth(), 'backend:health', undefined],
    [() => api.uploadDocument({ a: 1 }), 'documents:upload', { a: 1 }],
    [() => api.getSettings(), 'settings:get', undefined],
    [() => api.updateSettings({ model: 'm' }), 'settings:update', { model: 'm' }],
    [() => api.saveToken({ k: 1 }), 'tokens:save', { k: 1 }],
    [() => api.getTokenStatus(), 'tokens:status', undefined],
    [() => api.listChats(), 'chats:list', undefined],
    [() => api.getChatMessages('c1'), 'chats:messages', 'c1'],
    [() => api.deleteChat('c1'), 'chats:delete', 'c1'],
  ];
  for (const [call, channel, payload] of calls) {
    invokes.length = 0;
    assert.deepEqual(await call(), { ok: true, data: 'r' });
    assert.deepEqual(invokes, [[channel, payload]]);
  }
});

test('streams only chunks of its own stream id and unsubscribes afterwards', async () => {
  const { api } = await load(['electron']);
  invokes.length = 0;
  const deltas = [];
  const pending = api.streamMessage({ message: 'hi' }, (delta) => deltas.push(delta));
  const listener = listeners.get('chat:chunk');
  assert.equal(typeof listener, 'function');
  const [[channel, request]] = invokes;
  assert.equal(channel, 'chat:stream');
  assert.deepEqual(request.chat, { message: 'hi' });

  listener({}, { streamId: request.streamId, delta: 'mine' });
  listener({}, { streamId: 'other', delta: 'theirs' });

  assert.deepEqual(await pending, { ok: true, data: 'r' });
  assert.deepEqual(deltas, ['mine']);
  assert.equal(listeners.has('chat:chunk'), false);
});

test('unsubscribes even when the stream call rejects', async () => {
  const { api } = await load(['electron']);
  bridge.invokeResult = new Error('ipc down');
  try {
    await assert.rejects(api.streamMessage({ message: 'hi' }, () => {}), /ipc down/);
    assert.equal(listeners.has('chat:chunk'), false);
  } finally {
    bridge.invokeResult = { ok: true, data: 'r' };
  }
});
