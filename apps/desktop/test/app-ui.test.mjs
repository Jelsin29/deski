import assert from 'node:assert/strict';
import { test } from 'vitest';
import { flush, mountApp } from './support/mount-app.mjs';

test('chat page sends a message, shows the streamed reply, and preserves history', async () => {
  const { window, calls } = mountApp();
  const { document } = window;
  assert.match(document.querySelector('.empty-state').textContent, /nasıl yardımcı/);
  assert.equal(document.querySelector('.composer__send').disabled, true);

  const input = document.querySelector('.composer__input');
  input.value = 'Merhaba';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(document.querySelector('.composer__send').disabled, false);
  document.querySelector('.composer').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await flush();

  assert.equal(calls.messages.length, 1);
  assert.equal(calls.messages[0].message, 'Merhaba');
  assert.match(document.querySelector('.message-list').textContent, /Merhaba/);
  assert.match(document.querySelector('.message-list').textContent, /Yanıt/);
  assert.equal(document.querySelectorAll('.chat-item').length, 1);
  assert.ok(window.localStorage.length > 0);

  document.querySelector('.sidebar__new-chat').click();
  assert.ok(document.querySelector('.empty-state'));
  document.querySelector('.chat-item__title').click();
  await flush();
  assert.match(document.querySelector('.message-list').textContent, /Yanıt/);
  window.close();
});

test('settings page saves provider and token, changes theme, and returns to chat', async () => {
  const { window, calls } = mountApp();
  const { document } = window;
  document.querySelector('.nav-button').click();
  await flush();

  assert.equal(document.querySelector('.settings-page').hidden, false);
  assert.match(document.querySelector('.status-badge').textContent, /Demo/);
  const model = document.querySelector('#model-input');
  assert.equal(model.tagName, 'SELECT');
  assert.deepEqual([...model.options].map((option) => option.value), ['gpt-4o', 'gpt-5', 'gpt-5-mini']);
  model.value = 'gpt-5-mini';
  document.querySelector('.settings-section__body').dispatchEvent(
    new window.Event('submit', { bubbles: true, cancelable: true }),
  );
  await flush();
  assert.deepEqual(calls.settings, [{ provider: 'openai', model: 'gpt-5-mini' }]);
  assert.match(document.querySelector('.form-status').textContent, /kaydedildi/);

  const token = document.querySelector('#token-input');
  token.value = 'test-key';
  token.closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  assert.deepEqual(calls.tokens, [{ provider: 'openai', apiKey: 'test-key' }]);
  assert.equal(token.value, '');

  document.querySelector('input[name="provider"][value="anthropic"]').click();
  assert.deepEqual([...model.options].map((option) => option.value),
    ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']);
  document.querySelector('input[name="provider"][value="deepseek"]').click();
  assert.deepEqual([...model.options].map((option) => option.value),
    ['deepseek-flash', 'deepseek-v4-pro']);

  document.querySelector('input[name="theme"][value="dark"]').click();
  assert.equal(document.documentElement.dataset.theme, 'dark');
  document.querySelector('.settings-page .page-header button').click();
  assert.equal(document.querySelector('.chat-page').hidden, false);
  window.close();
});
