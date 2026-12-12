import assert from 'node:assert/strict';
import { test } from 'vitest';
import { flush, mountApp, send } from './support/mount-app.mjs';

const messageList = (window) => window.document.querySelector('.message-list').textContent;

test('smoke: a sent message shows its streamed reply and appears in the history', async () => {
  const { window, calls } = mountApp();

  await send(window, 'Merhaba');

  assert.deepEqual(calls.messages.map(({ message }) => message), ['Merhaba']);
  assert.match(messageList(window), /Merhaba/);
  assert.match(messageList(window), /Yanıt/);
  assert.equal(window.document.querySelectorAll('.chat-item').length, 1);
});

test('a conversation is still there after the app is started again with the same storage', async () => {
  const first = mountApp();
  await send(first.window, 'Merhaba');

  const { window } = first.remount();
  window.document.querySelector('.chat-item__title').click();
  await flush();

  assert.match(messageList(window), /Merhaba/);
  assert.match(messageList(window), /Yanıt/);
});

test('a new chat starts empty while the previous one stays in the history', async () => {
  const { window } = mountApp();
  await send(window, 'Merhaba');

  window.document.querySelector('.sidebar__new-chat').click();

  assert.ok(window.document.querySelector('.empty-state'));
  assert.equal(window.document.querySelectorAll('.chat-item').length, 1);
});

test('the settings button swaps the chat for the settings page and back returns to the chat', async () => {
  const { window } = mountApp();

  window.document.querySelector('.nav-button').click();
  await flush();
  assert.equal(window.document.querySelector('.settings-page').hidden, false);
  assert.equal(window.document.querySelector('.chat-page').hidden, true);

  window.document.querySelector('.settings-page .page-header button').click();

  assert.equal(window.document.querySelector('.chat-page').hidden, false);
  assert.equal(window.document.querySelector('.settings-page').hidden, true);
});
