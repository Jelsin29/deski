import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createApp } from '../src/renderer/app.ts';
import { installDom } from './support/dom.mjs';
import { FIXED_NOW, flush, mountApp, send } from './support/mount-app.mjs';

const hoursAgo = (hours) => new Date(FIXED_NOW.getTime() - hours * 3_600_000).toISOString();
const storedChats = (...chats) => ({ 'deski.chats.v1': JSON.stringify(chats) });
const chat = (id, overrides = {}) => ({
  id, remoteId: null, title: `Sohbet ${id}`, updatedAt: hoursAgo(1), messages: [], ...overrides,
});
const titles = (window) => [...window.document.querySelectorAll('.chat-item__title')].map((node) => node.textContent);
const messages = (window) => window.document.querySelector('.message-list').textContent;
const failure = (kind, status = null, detail = null) => ({ ok: false, error: { kind, status, detail } });

test('a failed reply is shown as an error message with its reason', async () => {
  const { window } = mountApp({ streamMessage: async () => failure('unavailable', 503, 'Chat service unavailable') });

  await send(window, 'Merhaba');

  const error = window.document.querySelector('.message__body--error');
  assert.equal(error.textContent, 'Bu servis henüz hazır değil. (503) Chat service unavailable');
  assert.ok(error.querySelector('svg'));
});

test('a failed reply stays in the history after the app is started again', async () => {
  const first = mountApp({ streamMessage: async () => failure('offline') });
  await send(first.window, 'Merhaba');

  const { window } = first.remount();
  window.document.querySelector('.chat-item__title').click();
  await flush();

  assert.match(messages(window), /Merhaba/);
  assert.ok(window.document.querySelector('.message__body--error'));
});

test('a failed reply does not tie the chat to a remote chat', async () => {
  const requests = [];
  const { window } = mountApp({
    streamMessage: async (request) => {
      requests.push(request);
      return failure('offline');
    },
  });

  await send(window, 'Bir');
  await send(window, 'İki');

  assert.deepEqual(requests.map(({ chat_id }) => chat_id), [null, null]);
});

test('a reply stream that went silent is reported as a timeout, not a generic failure', async () => {
  const { window } = mountApp({ streamMessage: async () => failure('timeout') });

  await send(window, 'Merhaba');

  const error = window.document.querySelector('.message__body--error');
  assert.equal(error.textContent, 'Backend yanıt vermeyi bıraktı. Bağlantıyı kontrol edip tekrar deneyin.');
});

test('a successful reply links the local chat to its remote id and answers follow-ups in that chat', async () => {
  const { window, calls } = mountApp();

  await send(window, 'Bir');
  await send(window, 'İki');

  assert.equal(calls.messages[0].chat_id, null);
  assert.equal(calls.messages[1].chat_id, 'remote-1');
  assert.equal(window.document.querySelectorAll('.chat-item').length, 1);
});

test('a reply for a chat deleted while waiting is dropped without error', async () => {
  let finish;
  const { window } = mountApp({ streamMessage: () => new Promise((resolve) => { finish = resolve; }) });
  await send(window, 'Merhaba');
  window.document.querySelector('.chat-item__delete').click();
  await flush();
  assert.equal(window.document.querySelectorAll('.chat-item').length, 0);

  finish({ ok: true, data: { chat_id: 'r1', message_id: 'm1', message: 'Geç yanıt' } });
  await flush();

  assert.equal(window.document.querySelectorAll('.chat-item').length, 0);
  assert.doesNotMatch(messages(window), /Geç yanıt/);
});

test('streamed text is shown only while its chat is open in the chat view', async () => {
  let deltas;
  let finish;
  const { window } = mountApp({
    streamMessage: (_request, onDelta) => {
      deltas = onDelta;
      return new Promise((resolve) => { finish = resolve; });
    },
  });
  await send(window, 'Merhaba');
  deltas('Birinci ');
  assert.match(messages(window), /Birinci/);

  window.document.querySelector('.nav-button').click();
  deltas('gizli ');
  window.document.querySelector('.settings-page .page-header button').click();
  assert.match(messages(window), /Birinci gizli/);

  window.document.querySelector('.sidebar__new-chat').click();
  deltas('başka ');
  assert.doesNotMatch(messages(window), /başka/);

  window.document.querySelector('.chat-item__title').click();
  assert.match(messages(window), /Birinci gizli başka/);
  finish({ ok: true, data: { chat_id: 'r1', message_id: 'm1', message: 'Birinci gizli başka' } });
  await flush();
});

test('the sidebar toggle collapses and expands the sidebar', () => {
  const { window } = mountApp();
  const toggle = window.document.querySelector('button[aria-label="Kenar çubuğunu aç/kapat"]');

  toggle.click();
  assert.equal(window.document.querySelector('.app').classList.contains('is-sidebar-collapsed'), true);
  toggle.click();
  assert.equal(window.document.querySelector('.app').classList.contains('is-sidebar-collapsed'), false);
});

test('follows the operating system theme while the preference is system', () => {
  const { window, systemTheme } = mountApp();
  const { documentElement } = window.document;
  assert.equal(documentElement.dataset.theme, 'light');
  assert.equal(documentElement.dataset.platform, 'darwin');

  systemTheme.set(true);
  assert.equal(documentElement.dataset.theme, 'dark');
  systemTheme.set(false);
  assert.equal(documentElement.dataset.theme, 'light');
});

test('an explicit theme choice wins over the operating system and is remembered', () => {
  const { window, systemTheme } = mountApp();
  window.document.querySelector('input[name="theme"][value="dark"]').click();
  assert.equal(window.localStorage.getItem('deski.theme'), 'dark');

  systemTheme.set(false);

  assert.equal(window.document.documentElement.dataset.theme, 'dark');
});

test('deleting asks for confirmation and keeps the chat when declined', async () => {
  const asked = [];
  const { window, calls } = mountApp({}, {
    storage: storedChats(chat('a')),
    confirm: (message) => { asked.push(message); return false; },
  });

  window.document.querySelector('.chat-item__delete').click();
  await flush();

  assert.deepEqual(asked, ['“Sohbet a” sohbeti silinsin mi?']);
  assert.deepEqual(titles(window), ['Sohbet a']);
  assert.deepEqual(calls.deleted, []);
});

test('deleting a local chat removes it and returns to the empty chat when it was open', async () => {
  const { window, calls } = mountApp({}, { storage: storedChats(chat('a'), chat('b', { updatedAt: hoursAgo(3) })) });
  window.document.querySelectorAll('.chat-item__title')[0].click();
  await flush();

  window.document.querySelector('.chat-item.is-active .chat-item__delete').click();
  await flush();

  assert.deepEqual(titles(window), ['Sohbet b']);
  assert.ok(window.document.querySelector('.empty-state'));
  assert.deepEqual(calls.deleted, []);
});

test('a deleted local chat stays deleted after the app is started again', async () => {
  const { window, remount } = mountApp({}, { storage: storedChats(chat('a'), chat('b', { updatedAt: hoursAgo(3) })) });
  window.document.querySelector('.chat-item__delete').click();
  await flush();

  assert.deepEqual(titles(remount().window), ['Sohbet b']);
});

test('deleting another chat keeps the open chat open', async () => {
  const open = chat('a', { messages: [{ id: 'm', role: 'user', content: 'Açık sohbet', createdAt: hoursAgo(1), attachments: [] }] });
  const { window } = mountApp({}, { storage: storedChats(open, chat('b', { updatedAt: hoursAgo(3) })) });
  window.document.querySelectorAll('.chat-item__title')[0].click();
  await flush();

  window.document.querySelectorAll('.chat-item__delete')[1].click();
  await flush();

  assert.deepEqual(titles(window), ['Sohbet a']);
  assert.match(messages(window), /Açık sohbet/);
});

test('deleting a synced chat deletes it on the backend too', async () => {
  const { window, calls } = mountApp({ backendMode: 'live' }, { storage: storedChats(chat('a', { remoteId: 'remote-a' })) });
  await flush();

  window.document.querySelector('.chat-item__delete').click();
  await flush();

  assert.deepEqual(calls.deleted, ['remote-a']);
  assert.deepEqual(titles(window), []);
});

test('a remote-backed chat stays when the backend cannot confirm the delete', async () => {
  for (const kind of ['offline', 'unavailable']) {
    const deleted = [];
    const { window, calls, remount } = mountApp(
      {
        backendMode: 'live',
        deleteChat: async (chatId) => {
          deleted.push(chatId);
          return failure(kind);
        },
      },
      { storage: storedChats(chat('a', { remoteId: 'remote-a' })) },
    );
    await flush();

    window.document.querySelector('.chat-item__delete').click();
    await flush();

    // Removing only the local copy would let the next sync reimport the chat.
    assert.deepEqual(deleted, ['remote-a'], kind);
    assert.deepEqual(calls.alerts, [kind === 'offline'
      ? "Backend'e ulaşılamıyor. Sunucunun çalıştığından emin olun."
      : 'Bu servis henüz hazır değil.'], kind);
    assert.deepEqual(titles(window), ['Sohbet a'], kind);
    assert.deepEqual(titles(remount().window), ['Sohbet a'], kind);
  }
});

test('a remote-backed chat the backend reports as already deleted (404) is removed locally', async () => {
  const deleted = [];
  const { window, calls, remount } = mountApp(
    {
      backendMode: 'live',
      deleteChat: async (chatId) => {
        deleted.push(chatId);
        return failure('failed', 404);
      },
    },
    { storage: storedChats(chat('a', { remoteId: 'remote-a' })) },
  );
  await flush();

  window.document.querySelector('.chat-item__delete').click();
  await flush();

  assert.deepEqual(deleted, ['remote-a']);
  assert.deepEqual(calls.alerts, []);
  assert.deepEqual(titles(window), []);
  assert.deepEqual(titles(remount().window), []);
});

test('a backend rejection of the delete keeps the chat and tells the user', async () => {
  const { window, calls } = mountApp(
    { backendMode: 'live', deleteChat: async () => failure('failed', 500, 'Boom') },
    { storage: storedChats(chat('a', { remoteId: 'remote-a' })) },
  );
  await flush();

  window.document.querySelector('.chat-item__delete').click();
  await flush();

  assert.deepEqual(calls.alerts, ['Beklenmeyen bir hata oluştu. (500) Boom']);
  assert.deepEqual(titles(window), ['Sohbet a']);
});

test('a chat synced in demo mode is deleted locally without calling the backend', async () => {
  const { window, calls } = mountApp({}, { storage: storedChats(chat('a', { remoteId: 'remote-a' })) });

  window.document.querySelector('.chat-item__delete').click();
  await flush();

  assert.deepEqual(calls.deleted, []);
  assert.deepEqual(titles(window), []);
});

test('a stale delete click for a chat that is already gone does nothing', async () => {
  const { window, calls } = mountApp({}, { storage: storedChats(chat('a')) });
  const stale = window.document.querySelector('.chat-item__delete');
  stale.click();
  await flush();
  assert.deepEqual(titles(window), []);

  stale.click();
  await flush();

  assert.deepEqual(calls.deleted, []);
  assert.deepEqual(calls.alerts, []);
});

test('live mode adds the backend chats to the local history', async () => {
  const { window } = mountApp(
    {
      backendMode: 'live',
      listChats: async () => ({ ok: true, data: [{ chat_id: 'r9', title: 'Sunucudan', updated_at: hoursAgo(0.5) }] }),
    },
    { storage: storedChats(chat('a')) },
  );
  await flush();

  assert.deepEqual(titles(window), ['Sunucudan', 'Sohbet a']);
});

test('live mode keeps the local history when the backend chat list fails', async () => {
  const { window } = mountApp({ backendMode: 'live', listChats: async () => failure('offline') }, { storage: storedChats(chat('a')) });
  await flush();

  assert.deepEqual(titles(window), ['Sohbet a']);
});

test('demo mode never asks the backend for chats', async () => {
  const { window } = mountApp({ listChats: async () => assert.fail('must not be called') }, { storage: storedChats(chat('a')) });
  await flush();

  assert.deepEqual(titles(window), ['Sohbet a']);
});

test('live mode retries the backend chat list when the window regains focus', async () => {
  let attempts = 0;
  const { window } = mountApp({
    backendMode: 'live',
    listChats: async () => {
      attempts += 1;
      return attempts === 1
        ? failure('offline')
        : { ok: true, data: [{ chat_id: 'r9', title: 'Sunucudan', updated_at: hoursAgo(0.5) }] };
    },
  }, { storage: storedChats(chat('a')) });
  await flush();
  assert.deepEqual(titles(window), ['Sohbet a']);

  window.dispatchEvent(new window.Event('focus'));
  await flush();

  assert.deepEqual(titles(window), ['Sunucudan', 'Sohbet a']);
});

test('a successful sync stops the focus retries', async () => {
  let attempts = 0;
  const { window } = mountApp({
    backendMode: 'live',
    listChats: async () => {
      attempts += 1;
      assert.equal(attempts, 1, 'must not sync again after a successful load');
      return { ok: true, data: [{ chat_id: 'r9', title: 'Sunucudan', updated_at: hoursAgo(0.5) }] };
    },
  }, { storage: storedChats(chat('a')) });
  await flush();
  assert.deepEqual(titles(window), ['Sunucudan', 'Sohbet a']);

  window.dispatchEvent(new window.Event('focus'));
  await flush();

  assert.equal(attempts, 1);
});

test('a focus-triggered reload does not merge while a reply is streaming', async () => {
  let attempts = 0;
  const { window } = mountApp({
    backendMode: 'live',
    listChats: async () => {
      attempts += 1;
      return attempts === 1
        ? failure('offline')
        : { ok: true, data: [{ chat_id: 'r9', title: 'Sunucudan', updated_at: hoursAgo(0.5) }] };
    },
    streamMessage: () => new Promise(() => {}),
  }, { storage: storedChats(chat('a', { remoteId: 'remote-a' })) });
  await flush();
  window.document.querySelector('.chat-item__title').click();
  await send(window, 'Selam');
  assert.deepEqual(titles(window), ['Sohbet a']);

  window.dispatchEvent(new window.Event('focus'));
  await flush();

  assert.equal(attempts, 2);
  assert.deepEqual(titles(window), ['Sohbet a']);
});

test('a focus retry while a chat list read is outstanding does not start a second read', async () => {
  let attempts = 0;
  let release;
  const { window } = mountApp({
    backendMode: 'live',
    listChats: () => {
      attempts += 1;
      return new Promise((resolve) => { release = resolve; });
    },
  }, { storage: storedChats(chat('a')) });
  await flush();
  assert.equal(attempts, 1);

  window.dispatchEvent(new window.Event('focus'));
  await flush();
  assert.equal(attempts, 1, 'focus must coalesce with the outstanding read');

  release({ ok: true, data: [{ chat_id: 'r9', title: 'Sunucudan', updated_at: hoursAgo(0.5) }] });
  await flush();
  assert.equal(attempts, 1);
  assert.deepEqual(titles(window), ['Sunucudan', 'Sohbet a']);
});

test('a sync that completed while a reply was streaming resumes once the turn settles', async () => {
  let attempts = 0;
  let release;
  let finish;
  const { window } = mountApp({
    backendMode: 'live',
    listChats: () => {
      attempts += 1;
      return attempts === 1
        ? new Promise((resolve) => { release = resolve; })
        : { ok: true, data: [{ chat_id: 'r9', title: 'Sunucudan', updated_at: hoursAgo(0.5) }] };
    },
    streamMessage: () => new Promise((resolve) => { finish = resolve; }),
  }, { storage: storedChats(chat('a', { remoteId: 'remote-a' })) });
  await flush();
  window.document.querySelector('.chat-item__title').click();
  await send(window, 'Selam');
  assert.equal(attempts, 1);

  release({ ok: true, data: [{ chat_id: 'r9', title: 'Sunucudan', updated_at: hoursAgo(0.5) }] });
  await flush();
  // Applying the list while the reply streams could duplicate its chat, so
  // the completed sync must stay discarded until the turn settles.
  assert.equal(attempts, 1);
  assert.deepEqual(titles(window), ['Sohbet a']);

  finish({ ok: true, data: { chat_id: 'remote-a', message_id: 'm1', message: 'Yanıt' } });
  await flush();
  assert.equal(attempts, 2, 'the initial sync must resume after the turn settles');
  assert.deepEqual(titles(window), ['Sohbet a', 'Sunucudan']);
});

test('a settled live-mode turn does not restart a sync that already succeeded', async () => {
  let attempts = 0;
  const { window } = mountApp({
    backendMode: 'live',
    listChats: () => {
      attempts += 1;
      return { ok: true, data: [] };
    },
  }, { storage: storedChats(chat('a', { remoteId: 'remote-a' })) });
  await flush();
  assert.equal(attempts, 1);

  await send(window, 'Selam');
  assert.equal(attempts, 1, 'a settled turn must not restart a completed sync');
});

test('a chat deleted this session is not reintroduced by a later focus sync', async () => {
  let attempts = 0;
  const { window } = mountApp({
    backendMode: 'live',
    listChats: async () => {
      attempts += 1;
      return attempts === 1
        ? failure('offline')
        : { ok: true, data: [{ chat_id: 'remote-a', title: 'Sohbet a', updated_at: hoursAgo(0.5) }] };
    },
  }, { storage: storedChats(chat('a', { remoteId: 'remote-a' })) });
  await flush();
  window.document.querySelector('.chat-item__delete').click();
  await flush();
  assert.deepEqual(titles(window), []);

  window.dispatchEvent(new window.Event('focus'));
  await flush();

  assert.deepEqual(titles(window), []);
});

test('opening a synced chat loads its messages from the backend', async () => {
  const { window } = mountApp({ backendMode: 'live' }, { storage: storedChats(chat('a', { remoteId: 'remote-a' })) });
  await flush();

  window.document.querySelector('.chat-item__title').click();
  await flush();

  assert.match(messages(window), /Merhaba/);
  assert.match(messages(window), /Yanıt/);
});

test('opening a synced chat keeps the local messages when loading fails', async () => {
  const local = chat('a', {
    remoteId: 'remote-a',
    messages: [{ id: 'm', role: 'user', content: 'Yerel mesaj', createdAt: hoursAgo(1), attachments: [] }],
  });
  const { window } = mountApp(
    { backendMode: 'live', getChatMessages: async () => failure('offline') },
    { storage: storedChats(local) },
  );
  await flush();

  window.document.querySelector('.chat-item__title').click();
  await flush();

  assert.match(messages(window), /Yerel mesaj/);
});

test('loaded messages are ignored when the chat was deleted meanwhile', async () => {
  let release;
  const { window } = mountApp(
    { backendMode: 'live', getChatMessages: () => new Promise((resolve) => { release = resolve; }) },
    { storage: storedChats(chat('a', { remoteId: 'remote-a' })) },
  );
  await flush();
  window.document.querySelector('.chat-item__title').click();
  window.document.querySelector('.chat-item__delete').click();
  await flush();
  assert.deepEqual(titles(window), []);

  release({ ok: true, data: [] });
  await flush();

  assert.deepEqual(titles(window), []);
});

test('does not reload messages over a chat that is waiting for its reply', async () => {
  let loads = 0;
  const { window } = mountApp(
    {
      backendMode: 'live',
      getChatMessages: async () => { loads += 1; return { ok: true, data: [] }; },
      streamMessage: () => new Promise(() => {}),
    },
    { storage: storedChats(chat('a', { remoteId: 'remote-a' })) },
  );
  await flush();
  window.document.querySelector('.chat-item__title').click();
  await flush();
  assert.equal(loads, 1);
  await send(window, 'Selam');

  window.document.querySelector('.sidebar__new-chat').click();
  window.document.querySelector('.chat-item__title').click();
  await flush();

  assert.equal(loads, 1);
});

test('messages that arrive while the reply of that chat is pending are not applied', async () => {
  let release;
  let loads = 0;
  const { window } = mountApp(
    {
      backendMode: 'live',
      getChatMessages: () => { loads += 1; return new Promise((resolve) => { release = resolve; }); },
      streamMessage: () => new Promise(() => {}),
    },
    { storage: storedChats(chat('a', { remoteId: 'remote-a' })) },
  );
  await flush();
  window.document.querySelector('.chat-item__title').click();
  await send(window, 'Selam');
  assert.equal(loads, 1);

  release({ ok: true, data: [] });
  await flush();

  assert.match(messages(window), /Selam/);
});

test('the history is grouped relative to the injected clock', async () => {
  const { window } = mountApp({}, { storage: storedChats(chat('a')) });

  assert.equal(window.document.querySelector('.chat-group__label').textContent, 'Bugün');
});

test('a later injected clock moves the same chat to an older group', async () => {
  const { window } = mountApp({}, {
    storage: storedChats(chat('a')),
    now: () => new Date(FIXED_NOW.getTime() + 2 * 24 * 3_600_000),
  });

  assert.equal(window.document.querySelector('.chat-group__label').textContent, 'Önceki 7 gün');
});

test('without an injected environment the app confirms and warns through the window it lives in', async () => {
  const window = installDom();
  const warnings = [];
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  window.confirm = () => true;
  window.alert = (message) => warnings.push(message);
  window.localStorage.setItem('deski.chats.v1', JSON.stringify([chat('a', { remoteId: 'remote-a' })]));
  const bridge = {
    platform: 'darwin',
    backendMode: 'live',
    listChats: async () => ({ ok: true, data: [] }),
    deleteChat: async () => failure('offline'),
    streamMessage: async () => failure('offline'),
  };

  createApp(window.document.getElementById('app'), bridge, window.localStorage);
  await flush();
  window.document.querySelector('.chat-item__delete').click();
  await flush();

  assert.deepEqual(warnings, ["Backend'e ulaşılamıyor. Sunucunun çalıştığından emin olun."]);
  assert.deepEqual(titles(window), ['Sohbet a']);
});

test('without an injected environment a new message still gets an id and a send time', async () => {
  const window = installDom();
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  const bridge = {
    platform: 'darwin',
    backendMode: 'fake',
    streamMessage: async () => failure('offline'),
  };
  createApp(window.document.getElementById('app'), bridge, window.localStorage);

  await send(window, 'Merhaba');

  assert.equal(titles(window).length, 1);
  assert.ok(window.document.querySelector('.message__body--error'));
});

// --- review fixes: races and stored data ------------------------------------

test('a new chat deleted while its first reply streams is deleted on the backend once the reply names it', async () => {
  let finish;
  const backendChats = new Set();
  const deleted = [];
  const bridge = {
    backendMode: 'live',
    streamMessage: () => new Promise((resolve) => { finish = resolve; }),
    listChats: async () => ({
      ok: true,
      data: [...backendChats].map((chat_id) => ({ chat_id, title: 'Selam', updated_at: hoursAgo(1) })),
    }),
    deleteChat: async (chatId) => {
      deleted.push(chatId);
      backendChats.delete(chatId);
      return { ok: true, data: undefined };
    },
  };
  const { window, remount } = mountApp(bridge);
  await flush();
  await send(window, 'Selam');

  window.document.querySelector('.chat-item__delete').click();
  await flush();
  backendChats.add('r1'); // the backend persists the chat while it streams
  finish({ ok: true, data: { chat_id: 'r1', message_id: 'm1', message: 'Yanıt' } });
  await flush();

  assert.deepEqual(deleted, ['r1']);
  assert.deepEqual(titles(window), []);
  const restarted = remount();
  await flush();
  assert.deepEqual(titles(restarted.window), []);
});

test('a failed reply for a deleted chat does not call the backend', async () => {
  let finish;
  const { window, calls } = mountApp({
    backendMode: 'live',
    streamMessage: () => new Promise((resolve) => { finish = resolve; }),
  });
  await send(window, 'Selam');
  window.document.querySelector('.chat-item__delete').click();
  await flush();

  finish(failure('offline'));
  await flush();

  assert.deepEqual(calls.deleted, []);
});

test('a slow history load does not overwrite a turn that finished while it loaded', async () => {
  let release;
  const { window, remount } = mountApp(
    {
      backendMode: 'live',
      getChatMessages: () => new Promise((resolve) => { release = resolve; }),
    },
    { storage: storedChats(chat('a', { remoteId: 'remote-a' })) },
  );
  await flush();
  window.document.querySelector('.chat-item__title').click();
  await send(window, 'Yeni soru');

  release({ ok: true, data: [] });
  await flush();

  assert.match(messages(window), /Yeni soru/);
  assert.match(messages(window), /Yanıt/);
  const restarted = remount();
  restarted.window.document.querySelector('.chat-item__title').click();
  assert.match(messages(restarted.window), /Yeni soru/);
});

test('stored messages that are malformed are dropped instead of breaking the chat', async () => {
  const valid = { id: 'm1', role: 'user', content: 'Sağlam', createdAt: hoursAgo(1), attachments: [] };
  const { window } = mountApp({}, {
    storage: storedChats(chat('a', {
      messages: [
        valid,
        { id: 'm2', role: 'user', content: 'Eklentisiz', createdAt: hoursAgo(1) },
        { id: 'm3', role: 'user', content: 42, createdAt: hoursAgo(1), attachments: [] },
        { id: 'm4', role: 'system', content: 'Rol', createdAt: hoursAgo(1), attachments: [] },
        null,
      ],
    })),
  });

  window.document.querySelector('.chat-item__title').click();
  await send(window, 'Devam');

  assert.match(messages(window), /Sağlam/);
  assert.doesNotMatch(messages(window), /Eklentisiz|Rol/);
  assert.match(messages(window), /Devam/);
});
