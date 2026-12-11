import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { readFileSync } from 'node:fs';
import Module from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const invokes = [];
const listeners = new Map();
let exposed;
let invokeResult = { ok: true, data: 'r' };
mock.module('electron', {
  namedExports: {
    contextBridge: { exposeInMainWorld: (name, api) => (exposed = { name, api }) },
    ipcRenderer: {
      invoke: async (channel, request) => {
        invokes.push([channel, request]);
        if (invokeResult instanceof Error) throw invokeResult;
        return invokeResult;
      },
      on: (channel, listener) => listeners.set(channel, listener),
      removeListener: (channel, listener) => {
        if (listeners.get(channel) === listener) listeners.delete(channel);
      },
    },
  },
});

// Node strips types from .cts but does not turn its ES imports into require()
// calls the way tsc does for the real build, so compile it the same way tsc
// would and evaluate it as CommonJS. The inline source map attributes coverage
// to the original file.
const preloadPath = fileURLToPath(new URL('../src/preload/index.cts', import.meta.url));
const { outputText: code } = ts.transpileModule(readFileSync(preloadPath, 'utf8'), {
  fileName: preloadPath,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, inlineSourceMap: true, inlineSources: true },
});

const load = (argv) => {
  const original = process.argv;
  process.argv = argv;
  try {
    const preload = new Module(preloadPath);
    preload.filename = preloadPath;
    preload.paths = Module._nodeModulePaths(dirname(preloadPath));
    preload._compile(code, preloadPath);
  } finally {
    process.argv = original;
  }
  return exposed;
};

test('exposes only named operations as window.deski, in live mode by default', () => {
  const { name, api } = load(['electron']);

  assert.equal(name, 'deski');
  assert.equal(api.platform, process.platform);
  assert.equal(api.backendMode, 'live');
  assert.deepEqual(Object.keys(api).sort(), [
    'backendMode', 'checkHealth', 'deleteChat', 'getChatMessages', 'getSettings', 'getTokenStatus',
    'listChats', 'platform', 'saveToken', 'streamMessage', 'updateSettings', 'uploadDocument',
  ]);
});

test('reports fake mode when main passes the flag', () => {
  assert.equal(load(['electron', '--deski-backend-mode=fake']).api.backendMode, 'fake');
});

test('maps each operation to its IPC channel and payload', async () => {
  const { api } = load(['electron']);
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
  const { api } = load(['electron']);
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
  const { api } = load(['electron']);
  invokeResult = new Error('ipc down');
  try {
    await assert.rejects(api.streamMessage({ message: 'hi' }, () => {}), /ipc down/);
    assert.equal(listeners.has('chat:chunk'), false);
  } finally {
    invokeResult = { ok: true, data: 'r' };
  }
});
