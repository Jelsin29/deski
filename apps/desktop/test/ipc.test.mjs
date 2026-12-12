import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'vitest';
import { registerIpcHandlers } from '../src/main/ipc.ts';

// The exact URL the bundled renderer document gets; the test derives it the
// same way startup.ts does from the location of src/renderer/index.html.
const rendererUrl = pathToFileURL(fileURLToPath(new URL('../src/renderer/index.html', import.meta.url))).href;
// The frame metadata Electron provides for the trusted caller: the renderer
// document itself, sitting at the top of its frame tree (no parent).
const trusted = { senderFrame: { url: rendererUrl, parent: null } };
const INVALID = { ok: false, error: { kind: 'invalid', status: null, detail: 'Invalid request' } };

/** Registers the handlers against a recording backend that belongs to one test. */
function setup() {
  const handlers = new Map();
  const calls = [];
  const record = (name) => async (...args) => {
    calls.push([name, ...args]);
    return { ok: true, data: name };
  };
  const backend = {
    health: record('health'),
    streamMessage: async (chat, onDelta) => {
      calls.push(['streamMessage', chat]);
      onDelta('a');
      onDelta('b');
      return { ok: true, data: 'stream' };
    },
    uploadDocument: record('uploadDocument'),
    deleteDocument: record('deleteDocument'),
    getSettings: record('getSettings'),
    updateSettings: record('updateSettings'),
    saveToken: record('saveToken'),
    getTokenStatus: record('getTokenStatus'),
    listChats: record('listChats'),
    getChatMessages: record('getChatMessages'),
    deleteChat: record('deleteChat'),
  };
  registerIpcHandlers(backend, { handle: (channel, handler) => handlers.set(channel, handler) }, rendererUrl);
  return { calls, invoke: (channel, input, event = trusted) => handlers.get(channel)(event, input) };
}

const SPOOFED_SENDERS = [
  ['no frame information', {}],
  ['a frame from another site', { senderFrame: { url: 'https://evil.test/' } }],
  ['a destroyed frame', { senderFrame: null }],
  ['another file:// document', { senderFrame: { url: 'file:///tmp/other.html', parent: null } }],
  ['a child frame carrying the renderer URL', { senderFrame: { url: rendererUrl, parent: { url: 'about:blank' } } }],
];

test.each(SPOOFED_SENDERS)('rejects calls from %s without touching the backend', async (_name, event) => {
  const { calls, invoke } = setup();

  await assert.rejects(invoke('settings:get', undefined, event), /Rejected IPC call on settings:get/);

  assert.deepEqual(calls, []);
});

test.each(SPOOFED_SENDERS)('rejects document deletion from %s without touching the backend', async (_name, event) => {
  const { calls, invoke } = setup();

  await assert.rejects(invoke('documents:delete', 'd1', event), /Rejected IPC call on documents:delete/);

  assert.deepEqual(calls, []);
});

test.each([
  ['chat:stream', { streamId: '', chat: { message: 'hi' } }],
  ['chat:stream', { streamId: 's1', chat: { message: ' ' } }],
  ['documents:upload', { document_name: '', content: 'x' }],
  ['tokens:save', { provider: 'gemini', apiKey: 'k' }],
  ['chats:messages', ''],
  ['chats:delete', ''],
  ['documents:delete', ''],
  ['documents:delete', { id: 'd1' }],
  ['settings:update', {}],
])('answers an invalid %s payload with an invalid result and no backend call', async (channel, payload) => {
  const { calls, invoke } = setup();

  assert.deepEqual(await invoke(channel, payload), INVALID);

  assert.deepEqual(calls, []);
});

test.each([
  ['backend:health', undefined, 'health', []],
  ['documents:upload', { document_name: 'n.txt', content: 'x' }, 'uploadDocument', [{ document_name: 'n.txt', content: 'x' }]],
  ['settings:get', undefined, 'getSettings', []],
  ['settings:update', { model: 'm' }, 'updateSettings', [{ model: 'm' }]],
  ['tokens:save', { provider: 'openai', apiKey: 'k' }, 'saveToken', [{ provider: 'openai', apiKey: 'k' }]],
  ['tokens:status', undefined, 'getTokenStatus', []],
  ['chats:list', undefined, 'listChats', []],
  ['chats:messages', 'c1', 'getChatMessages', ['c1']],
  ['chats:delete', 'c1', 'deleteChat', ['c1']],
  ['documents:delete', 'd1', 'deleteDocument', ['d1']],
])('forwards %s to the backend', async (channel, payload, method, args) => {
  const { calls, invoke } = setup();

  assert.deepEqual(await invoke(channel, payload), { ok: true, data: method });

  assert.deepEqual(calls, [[method, ...args]]);
});

test('forwards a chat stream request with its defaults filled in', async () => {
  const { calls, invoke } = setup();

  await invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' } }, { ...trusted, sender: { isDestroyed: () => false, send() {} } });

  assert.deepEqual(calls, [['streamMessage', { message: 'hi', chat_id: null, document_ids: [] }]]);
});

test('streams chunks to the sender tagged with the stream id', async () => {
  const { invoke } = setup();
  const sent = [];
  const sender = { isDestroyed: () => false, send: (channel, chunk) => sent.push([channel, chunk]) };

  const result = await invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' } }, { ...trusted, sender });

  assert.deepEqual(result, { ok: true, data: 'stream' });
  assert.deepEqual(sent, [
    ['chat:chunk', { streamId: 's1', delta: 'a' }],
    ['chat:chunk', { streamId: 's1', delta: 'b' }],
  ]);
});

test('stops sending chunks once the sender is destroyed', async () => {
  const { invoke } = setup();
  const sent = [];
  let destroyed = false;
  const sender = {
    isDestroyed: () => destroyed,
    send: (channel, chunk) => {
      sent.push([channel, chunk]);
      destroyed = true;
    },
  };

  await invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' } }, { ...trusted, sender });

  assert.deepEqual(sent, [['chat:chunk', { streamId: 's1', delta: 'a' }]]);
});
