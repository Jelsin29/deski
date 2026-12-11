import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'vitest';
import { registerIpcHandlers } from '../src/main/ipc.ts';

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
  getSettings: record('getSettings'),
  updateSettings: record('updateSettings'),
  saveToken: record('saveToken'),
  getTokenStatus: record('getTokenStatus'),
  listChats: record('listChats'),
  getChatMessages: record('getChatMessages'),
  deleteChat: record('deleteChat'),
};
// The exact URL the bundled renderer document gets; the test derives it the
// same way startup.ts does from the location of src/renderer/index.html.
const rendererUrl = pathToFileURL(fileURLToPath(new URL('../src/renderer/index.html', import.meta.url))).href;
registerIpcHandlers(backend, { handle: (channel, handler) => handlers.set(channel, handler) }, rendererUrl);

// The frame metadata Electron provides for the trusted caller: the renderer
// document itself, sitting at the top of its frame tree (no parent).
const trusted = { senderFrame: { url: rendererUrl, parent: null } };
const invoke = (channel, input, event = trusted) => handlers.get(channel)(event, input);
const INVALID = { ok: false, error: { kind: 'invalid', status: null, detail: 'Invalid request' } };

test('registers one handler per IPC channel', () => {
  assert.deepEqual([...handlers.keys()].sort(), [
    'backend:health', 'chat:stream', 'chats:delete', 'chats:list', 'chats:messages',
    'documents:upload', 'settings:get', 'settings:update', 'tokens:save', 'tokens:status',
  ]);
});

test('rejects calls from untrusted senders without touching the backend', async () => {
  calls.length = 0;
  for (const event of [{}, { senderFrame: { url: 'https://evil.test/' } }, { senderFrame: null }]) {
    await assert.rejects(invoke('settings:get', undefined, event), /Rejected IPC call on settings:get/);
  }
  assert.deepEqual(calls, []);
});

test('binds the bridge to the exact renderer document and its top-level frame', async () => {
  calls.length = 0;
  // A different file:// page, and a child frame carrying the renderer URL.
  const foreignDocument = { senderFrame: { url: 'file:///tmp/other.html', parent: null } };
  const childFrame = { senderFrame: { url: trusted.senderFrame.url, parent: { url: 'about:blank' } } };
  for (const event of [foreignDocument, childFrame]) {
    await assert.rejects(invoke('settings:get', undefined, event), /Rejected IPC call on settings:get/);
  }
  assert.deepEqual(calls, []);
});

test('answers invalid payloads with an invalid result and no backend call', async () => {
  calls.length = 0;
  assert.deepEqual(await invoke('chats:delete', ''), INVALID);
  assert.deepEqual(await invoke('settings:update', {}), INVALID);
  assert.deepEqual(calls, []);
});

test('forwards payload-free and validated calls to the backend', async () => {
  calls.length = 0;
  const document = { document_name: 'n.txt', content: 'x' };
  assert.deepEqual(await invoke('backend:health'), { ok: true, data: 'health' });
  assert.deepEqual(await invoke('documents:upload', document), { ok: true, data: 'uploadDocument' });
  assert.deepEqual(await invoke('settings:get'), { ok: true, data: 'getSettings' });
  assert.deepEqual(await invoke('settings:update', { model: 'm' }), { ok: true, data: 'updateSettings' });
  assert.deepEqual(await invoke('tokens:save', { provider: 'openai', apiKey: 'k' }), { ok: true, data: 'saveToken' });
  assert.deepEqual(await invoke('tokens:status'), { ok: true, data: 'getTokenStatus' });
  assert.deepEqual(await invoke('chats:list'), { ok: true, data: 'listChats' });
  assert.deepEqual(await invoke('chats:messages', 'c1'), { ok: true, data: 'getChatMessages' });
  assert.deepEqual(await invoke('chats:delete', 'c1'), { ok: true, data: 'deleteChat' });
  assert.deepEqual(calls.map(([name]) => name), [
    'health', 'uploadDocument', 'getSettings', 'updateSettings', 'saveToken',
    'getTokenStatus', 'listChats', 'getChatMessages', 'deleteChat',
  ]);
  assert.deepEqual(calls[1][1], document);
  assert.deepEqual(calls[3][1], { model: 'm' });
  assert.deepEqual(calls[4][1], { provider: 'openai', apiKey: 'k' });
  assert.equal(calls[7][1], 'c1');
  assert.equal(calls[8][1], 'c1');
});

test('streams chunks to the sender tagged with the stream id and stops once it is destroyed', async () => {
  const sent = [];
  let destroyed = false;
  const sender = {
    isDestroyed: () => destroyed,
    send: (channel, chunk) => {
      sent.push([channel, chunk]);
      destroyed = true;
    },
  };
  const event = { ...trusted, sender };

  const result = await invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' } }, event);

  assert.deepEqual(result, { ok: true, data: 'stream' });
  assert.deepEqual(sent, [['chat:chunk', { streamId: 's1', delta: 'a' }]]);
});
