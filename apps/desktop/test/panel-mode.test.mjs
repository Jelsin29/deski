import assert from 'node:assert/strict';
import { test } from 'vitest';
import { flush, mountApp, send } from './support/mount-app.mjs';

const panelApp = (overrides = {}, options) => mountApp({ windowMode: 'panel', ...overrides }, { languages: ['en'], ...options });
const query = (window, selector) => window.document.querySelector(selector);
const keydown = (window, init) => {
  const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  (init.target ?? window.document.body).dispatchEvent(event);
  return event;
};
const type = (window, text) => {
  const input = query(window, '.composer__input');
  input.value = text;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
};

test('a panel window shows the chat without the sidebar or settings, under a compact header', () => {
  const { window } = panelApp();

  assert.equal(window.document.documentElement.dataset.window, 'panel');
  assert.equal(query(window, '.sidebar'), null);
  assert.equal(query(window, '.settings-page'), null);
  assert.ok(query(window, '.app.app--panel .chat-page'));
  assert.equal(query(window, '.panel-header__title').textContent, 'Deski');
  assert.equal(query(window, '.panel-header .demo-badge').textContent, 'Demo');
  assert.deepEqual(
    [...window.document.querySelectorAll('.panel-header button')].map((button) => button.getAttribute('aria-label')),
    ['New chat', 'Open in full window', 'Close panel'],
  );
});

test('the full window is untouched: sidebar, no panel header, no panel marker', () => {
  const { window } = mountApp({}, { languages: ['en'] });

  assert.ok(query(window, '.sidebar'));
  assert.equal(query(window, '.panel-header'), null);
  assert.equal(window.document.documentElement.dataset.window, undefined);
});

test('the live backend shows no demo badge in the panel header', () => {
  const { window } = panelApp({ backendMode: 'live' });

  assert.equal(query(window, '.panel-header .demo-badge'), null);
});

test('the close button and Escape hide the panel', () => {
  const { window, calls } = panelApp();

  query(window, 'button[aria-label="Close panel"]').click();
  const escape = keydown(window, { key: 'Escape', target: query(window, '.composer__input') });

  assert.deepEqual(calls.panel, [['hide'], ['hide']]);
  assert.equal(escape.defaultPrevented, true);
});

test('keys other than Escape and the expand and new-chat chords are left alone', () => {
  const { window, calls } = panelApp();

  const events = [
    keydown(window, { key: 'a' }),
    keydown(window, { key: 'Enter' }),
    keydown(window, { key: 'x', metaKey: true }),
  ];

  assert.deepEqual(calls.panel, []);
  assert.deepEqual(events.map((event) => event.defaultPrevented), [false, false, false]);
});

test('Command+Enter and Ctrl+Enter open the full window on the current chat, without sending the draft', async () => {
  const { window, calls } = panelApp();
  await send(window, 'Hello');
  type(window, 'a draft');

  const input = query(window, '.composer__input');
  keydown(window, { key: 'Enter', metaKey: true, target: input });
  keydown(window, { key: 'Enter', ctrlKey: true, target: input });
  await flush();

  const chatId = JSON.parse(window.localStorage.getItem('deski.chats.v1'))[0].id;
  assert.deepEqual(calls.panel, [['expand', chatId], ['expand', chatId]]);
  assert.equal(calls.messages.length, 1);
});

test('expanding before any message passes no chat', () => {
  const { window, calls } = panelApp();

  query(window, 'button[aria-label="Open in full window"]').click();

  assert.deepEqual(calls.panel, [['expand', null]]);
});

test('Command+N and the new chat button start a fresh conversation', async () => {
  const { window } = panelApp();
  await send(window, 'Hello');
  assert.match(query(window, '.message-list').textContent, /Hello/);

  keydown(window, { key: 'n', metaKey: true });
  assert.ok(query(window, '.empty-state'));
  await send(window, 'Second');
  query(window, 'button[aria-label="New chat"]').click();

  assert.ok(query(window, '.empty-state'));
  assert.equal(JSON.parse(window.localStorage.getItem('deski.chats.v1')).length, 2);
});

test.each([
  ['darwin', 'Alt+Space', ['⌥', 'Space', '⌘', '↵']],
  ['darwin', 'Ctrl+Alt+Space', ['⌃', '⌥', 'Space', '⌘', '↵']],
  ['win32', 'Ctrl+Alt+Space', ['Ctrl', 'Alt', 'Space', 'Ctrl', '↵']],
  ['linux', 'Alt+Space', ['Alt', 'Space', 'Ctrl', '↵']],
  ['linux', null, ['Ctrl', '↵']],
])('on %s with the shortcut %s the hint shows %j', (platform, shortcut, keys) => {
  const { window } = panelApp({ platform, shortcut });

  assert.deepEqual([...window.document.querySelectorAll('.panel-hint .kbd')].map((key) => key.textContent), keys);
});

test('the hint is worded in the UI language', () => {
  const { window } = panelApp({ shortcut: 'Alt+Space' }, { languages: ['es'] });

  assert.equal(query(window, '.panel-hint').textContent.replace(/\s+/g, ' ').trim(), '⌥ Space mostrar u ocultar · ⌘ ↵ ventana completa');
});

test('the file picker holds the panel open until a file is chosen or the picker is cancelled', () => {
  const { window, calls } = panelApp();
  const fileInput = query(window, 'input[type="file"]');
  fileInput.click = () => {};
  Object.defineProperty(fileInput, 'files', { value: [], configurable: true });

  query(window, 'button[aria-label="Attach file"]').click();
  fileInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  query(window, 'button[aria-label="Attach file"]').click();
  fileInput.dispatchEvent(new window.Event('cancel'));

  assert.deepEqual(calls.panel, [['hold', true], ['hold', false], ['hold', true], ['hold', false]]);
});

test('the full window never holds anything for the file picker', () => {
  const { window, calls } = mountApp({}, { languages: ['en'] });
  const fileInput = query(window, 'input[type="file"]');
  fileInput.click = () => {};
  Object.defineProperty(fileInput, 'files', { value: [], configurable: true });

  query(window, 'button[aria-label="Attach file"]').click();
  fileInput.dispatchEvent(new window.Event('change', { bubbles: true }));

  assert.deepEqual(calls.panel, []);
});

test('a failed hold call never breaks the picker', async () => {
  const { window } = panelApp({ holdPanel: async () => { throw new Error('ipc'); } });
  const fileInput = query(window, 'input[type="file"]');
  fileInput.click = () => {};

  query(window, 'button[aria-label="Attach file"]').click();
  await flush();

  assert.ok(fileInput.isConnected);
});

test('failed hide and expand calls never break the panel', async () => {
  const { window } = panelApp({
    hidePanel: async () => { throw new Error('ipc'); },
    expandPanel: async () => { throw new Error('ipc'); },
  });

  query(window, 'button[aria-label="Close panel"]').click();
  query(window, 'button[aria-label="Open in full window"]').click();
  await flush();

  assert.ok(query(window, '.panel-header'));
});

// --- chats shared between windows ----------------------------------------

const storedChat = (id, title) => ({
  id,
  title,
  updatedAt: '2026-11-10T12:00:00.000Z',
  messages: [
    { id: `${id}-u`, role: 'user', content: title, createdAt: '2026-11-10T12:00:00.000Z', attachments: [] },
    { id: `${id}-a`, role: 'assistant', content: `answer to ${title}`, createdAt: '2026-11-10T12:00:01.000Z', attachments: [] },
  ],
});

test('a chat another window saved shows up in the sidebar when its storage event arrives', () => {
  const { window } = mountApp({}, { languages: ['en'] });
  window.localStorage.setItem('deski.chats.v1', JSON.stringify([storedChat('c1', 'From the panel')]));

  window.dispatchEvent(new window.StorageEvent('storage', { key: 'deski.chats.v1' }));

  assert.deepEqual([...window.document.querySelectorAll('.chat-item__title')].map((node) => node.textContent), ['From the panel']);
});

test('storage changes to other keys, or while a reply streams, are ignored', async () => {
  let finish;
  const { window } = mountApp(
    { streamMessage: () => new Promise((resolve) => (finish = resolve)) },
    { languages: ['en'] },
  );
  window.localStorage.setItem('deski.chats.v1', JSON.stringify([storedChat('c1', 'Other')]));
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'deski.theme' }));
  assert.equal(window.document.querySelectorAll('.chat-item').length, 0);

  const sending = send(window, 'Streaming');
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'deski.chats.v1' }));
  assert.deepEqual([...window.document.querySelectorAll('.chat-item__title')].map((node) => node.textContent), ['Streaming']);
  finish({ ok: true, data: { chat_id: 'r', message_id: 'm', message: 'done' } });
  await sending;
});

test('main asking for a chat shows it, after reading what the other windows saved', () => {
  const { window, calls } = mountApp({}, { languages: ['en'] });
  window.localStorage.setItem('deski.chats.v1', JSON.stringify([storedChat('c1', 'Quick question')]));

  calls.openChat[0]('c1');

  assert.equal(query(window, '.page-header__title').textContent, 'Quick question');
  assert.match(query(window, '.message-list').textContent, /answer to Quick question/);
});

test('main asking for no chat shows a new one', async () => {
  const { window, calls } = mountApp({}, { languages: ['en'] });
  await send(window, 'Hello');

  calls.openChat[0](null);

  assert.ok(query(window, '.empty-state'));
});
