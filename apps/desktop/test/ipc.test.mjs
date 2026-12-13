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
    streamMessage: async (chat, onDelta, locale) => {
      calls.push(['streamMessage', chat, locale]);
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
  const moves = [];
  const dots = [];
  const panels = [];
  const activity = [];
  const host = {
    moveWindow: (sender, position) => moves.push([sender, position]),
    activateDot: (sender) => dots.push(['activate', sender]),
    shortcutInfo: () => ({ shortcut: 'Alt+Space', default: 'Alt+Space', supported: true }),
    setShortcut: (shortcut) => (dots.push(['shortcut', shortcut]), { saved: true, shortcut }),
    setLocale: (locale) => dots.push(['locale', locale]),
    dotVisible: () => true,
    setDotVisible: (sender, visible) => (dots.push(['visible', sender, visible]), visible),
    setPanelFullScreen: (sender, on) => (panels.push(['fullscreen', sender, on]), on),
    hidePanel: (sender) => panels.push(['hide', sender]),
    reportFullActivity: (sender, report) => panels.push(['activity', sender, report]),
    expandPanel: (sender, chatId) => panels.push(['expand', sender, chatId]),
    holdPanel: (sender, held) => panels.push(['hold', sender, held]),
    activity: {
      streamStarted: () => activity.push(['started']),
      streamSettled: (reply) => activity.push(['settled', reply]),
      healthChecked: (result) => activity.push(['health', result]),
    },
  };
  registerIpcHandlers(backend, { handle: (channel, handler) => handlers.set(channel, handler) }, rendererUrl, host);
  return { calls, moves, dots, panels, activity, backend, invoke: (channel, input, event = trusted) => handlers.get(channel)(event, input) };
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
  ['chat:stream', { streamId: '', chat: { message: 'hi' }, locale: 'en' }],
  ['chat:stream', { streamId: 's1', chat: { message: ' ' }, locale: 'en' }],
  ['chat:stream', { streamId: 's1', chat: { message: 'hi' }, locale: 'de' }],
  ['window:move', { dx: 1.5, dy: 2 }],
  ['window:move', undefined],
  ['panel:expand', undefined],
  ['panel:expand', { chatId: '' }],
  ['panel:expand', { chatId: 5 }],
  ['panel:hold', { held: 'yes' }],
  ['panel:hold', undefined],
  ['panel:fullscreen', { on: 'yes' }],
  ['panel:fullscreen', undefined],
  ['dot:set-visibility', { visible: 1 }],
  ['dot:set-visibility', undefined],
  ['shortcut:set', { shortcut: '' }],
  ['shortcut:set', undefined],
  ['app:locale', { locale: 'de' }],
  ['app:locale', { locale: 5 }],
  ['app:locale', undefined],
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

  await invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' }, locale: 'en' }, { ...trusted, sender: { isDestroyed: () => false, send() {} } });

  assert.deepEqual(calls, [['streamMessage', { message: 'hi', chat_id: null, document_ids: [] }, 'en']]);
});

test.each(['tr', 'en', 'es'])('hands the %s UI language to the backend with the chat request', async (locale) => {
  const { calls, invoke } = setup();

  await invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' }, locale }, { ...trusted, sender: { isDestroyed: () => false, send() {} } });

  assert.equal(calls[0][2], locale);
});

test('shifts the sender window by the requested offset', async () => {
  const { moves, invoke } = setup();
  const sender = { id: 'contents' };

  const result = await invoke('window:move', { dx: -40, dy: 120 }, { ...trusted, sender });

  assert.deepEqual(result, { ok: true, data: undefined });
  assert.deepEqual(moves, [[sender, { dx: -40, dy: 120 }]]);
});

test.each(SPOOFED_SENDERS)('rejects window moves from %s', async (_name, event) => {
  const { moves, invoke } = setup();

  await assert.rejects(invoke('window:move', { dx: 0, dy: 0 }, event), /Rejected IPC call on window:move/);

  assert.deepEqual(moves, []);
});

test('streams chunks to the sender tagged with the stream id', async () => {
  const { invoke } = setup();
  const sent = [];
  const sender = { isDestroyed: () => false, send: (channel, chunk) => sent.push([channel, chunk]) };

  const result = await invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' }, locale: 'en' }, { ...trusted, sender });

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

  await invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' }, locale: 'en' }, { ...trusted, sender });

  assert.deepEqual(sent, [['chat:chunk', { streamId: 's1', delta: 'a' }]]);
});

test('dot:activate tells the host which web contents sent it', async () => {
  const { dots, invoke } = setup();
  const sender = { id: 'dot' };

  const result = await invoke('dot:activate', undefined, { ...trusted, sender });

  assert.deepEqual(result, { ok: true, data: undefined });
  assert.deepEqual(dots, [['activate', sender]]);
});

test.each([[true], [false]])('panel:fullscreen on=%s reaches the host, which answers with the resulting state', async (on) => {
  const { panels, invoke } = setup();
  const sender = { id: 'panel' };

  const result = await invoke('panel:fullscreen', { on }, { ...trusted, sender });

  assert.deepEqual(result, { ok: true, data: { on } });
  assert.deepEqual(panels, [['fullscreen', sender, on]]);
});

test('dot:visibility answers whether the dot is shown', async () => {
  const { invoke } = setup();

  assert.deepEqual(await invoke('dot:visibility'), { ok: true, data: { visible: true } });
});

test.each([[true], [false]])('dot:set-visibility visible=%s reaches the host, which answers with the resulting state', async (visible) => {
  const { dots, invoke } = setup();
  const sender = { id: 'panel' };

  const result = await invoke('dot:set-visibility', { visible }, { ...trusted, sender });

  assert.deepEqual(result, { ok: true, data: { visible } });
  assert.deepEqual(dots, [['visible', sender, visible]]);
});

test.each([['dot:activate', undefined], ['dot:visibility', undefined], ['dot:set-visibility', { visible: true }]])('rejects %s from an untrusted sender', async (channel, payload) => {
  const { dots, invoke } = setup();

  await assert.rejects(invoke(channel, payload, { senderFrame: { url: 'file:///tmp/other.html', parent: null } }), new RegExp(`Rejected IPC call on ${channel}`));

  assert.deepEqual(dots, []);
});

test('reports a chat stream to the activity tracker from start to settled reply', async () => {
  const { activity, invoke } = setup();
  const sender = { isDestroyed: () => false, send() {} };

  await invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' }, locale: 'en' }, { ...trusted, sender });

  assert.deepEqual(activity, [['started'], ['settled', { ok: true, data: 'stream' }]]);
});

test('settles the activity tracker even when the stream throws', async () => {
  const { activity, backend, invoke } = setup();
  backend.streamMessage = async () => {
    throw new Error('boom');
  };

  await assert.rejects(
    invoke('chat:stream', { streamId: 's1', chat: { message: 'hi' }, locale: 'en' }, { ...trusted, sender: { isDestroyed: () => false, send() {} } }),
    /boom/,
  );

  assert.deepEqual(activity, [['started'], ['settled', undefined]]);
});

test('does not report an invalid stream request as activity', async () => {
  const { activity, invoke } = setup();

  await invoke('chat:stream', { streamId: '', chat: { message: 'hi' }, locale: 'en' });

  assert.deepEqual(activity, []);
});

test('reports a health check result to the activity tracker', async () => {
  const { activity, invoke } = setup();

  await invoke('backend:health');

  assert.deepEqual(activity, [['health', { ok: true, data: 'health' }]]);
});

test('panel:hide tells the host which web contents sent it', async () => {
  const { panels, invoke } = setup();
  const sender = { id: 'panel' };

  const result = await invoke('panel:hide', undefined, { ...trusted, sender });

  assert.deepEqual(result, { ok: true, data: undefined });
  assert.deepEqual(panels, [['hide', sender]]);
});

test.each([['chat-1'], [null]])('panel:expand carries the chat %j to open in the full window', async (chatId) => {
  const { panels, invoke } = setup();
  const sender = { id: 'panel' };

  const result = await invoke('panel:expand', { chatId }, { ...trusted, sender });

  assert.deepEqual(result, { ok: true, data: undefined });
  assert.deepEqual(panels, [['expand', sender, chatId]]);
});

test.each([[true], [false]])('panel:hold %s reaches the host', async (held) => {
  const { panels, invoke } = setup();
  const sender = { id: 'panel' };

  await invoke('panel:hold', { held }, { ...trusted, sender });

  assert.deepEqual(panels, [['hold', sender, held]]);
});

test.each([['panel:hide', undefined], ['panel:expand', { chatId: null }], ['panel:hold', { held: true }], ['panel:fullscreen', { on: true }]])(
  'rejects %s from an untrusted sender',
  async (channel, payload) => {
    const { panels, invoke } = setup();

    await assert.rejects(invoke(channel, payload, { senderFrame: { url: 'file:///tmp/other.html', parent: null } }), new RegExp(`Rejected IPC call on ${channel}`));

    assert.deepEqual(panels, []);
  },
);

test('shortcut:get answers the shortcut, the default and whether shortcuts are supported', async () => {
  const { invoke } = setup();

  assert.deepEqual(await invoke('shortcut:get'), { ok: true, data: { shortcut: 'Alt+Space', default: 'Alt+Space', supported: true } });
});

test('shortcut:set reaches the host and answers its outcome', async () => {
  const { dots, invoke } = setup();

  const result = await invoke('shortcut:set', { shortcut: 'Alt+K' });

  assert.deepEqual(result, { ok: true, data: { saved: true, shortcut: 'Alt+K' } });
  assert.deepEqual(dots, [['shortcut', 'Alt+K']]);
});

test.each([['shortcut:get', undefined], ['shortcut:set', { shortcut: 'Alt+K' }]])('rejects %s from an untrusted sender', async (channel, payload) => {
  const { dots, invoke } = setup();

  await assert.rejects(invoke(channel, payload, { senderFrame: { url: 'file:///tmp/other.html', parent: null } }), new RegExp(`Rejected IPC call on ${channel}`));

  assert.deepEqual(dots, []);
});

test('app:locale hands the known locale to the host', async () => {
  const { dots, invoke } = setup();

  assert.deepEqual(await invoke('app:locale', { locale: 'es' }), { ok: true, data: undefined });
  assert.deepEqual(dots, [['locale', 'es']]);
});

test('rejects app:locale from an untrusted sender', async () => {
  const { dots, invoke } = setup();

  await assert.rejects(invoke('app:locale', { locale: 'es' }, { senderFrame: { url: 'file:///tmp/other.html', parent: null } }), /Rejected IPC call on app:locale/);

  assert.deepEqual(dots, []);
});

test('window:activity hands the validated report and its sender to the window layer', async () => {
  const { invoke, panels } = setup();
  const sender = { id: 'full' };

  assert.deepEqual(await invoke('window:activity', { chatId: 'chat-1', busy: true, extra: 1 }, { ...trusted, sender }), { ok: true, data: undefined });

  assert.deepEqual(panels, [['activity', sender, { chatId: 'chat-1', busy: true }]]);
});

test('window:activity rejects an invalid report, and an untrusted sender, without reaching the window layer', async () => {
  const { invoke, panels } = setup();

  assert.deepEqual(await invoke('window:activity', { chatId: 'a/b', busy: true }), INVALID);
  await assert.rejects(invoke('window:activity', { chatId: null, busy: false }, {}), /Rejected IPC call on window:activity/);

  assert.deepEqual(panels, []);
});
