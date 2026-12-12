import assert from 'node:assert/strict';
import { test } from 'vitest';
import { flush, mountApp } from './support/mount-app.mjs';

const failure = (kind, status = null, detail = null) => ({ ok: false, error: { kind, status, detail } });
const submit = (window, element) => element.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));

async function openSettings(overrides) {
  const mounted = mountApp(overrides);
  mounted.window.document.querySelector('.nav-button').click();
  await flush();
  return mounted;
}

test('shows the backend as connected in live mode when the health check passes', async () => {
  const { window } = await openSettings({ backendMode: 'live' });

  assert.equal(window.document.querySelector('.status-badge').textContent, 'Backend: Bağlı');
  assert.equal(window.document.querySelector('.status-badge').className, 'status-badge status-badge--connected');
});

test('shows the backend as unreachable in live mode when the health check fails', async () => {
  const { window } = await openSettings({ backendMode: 'live', checkHealth: async () => failure('offline') });

  assert.equal(window.document.querySelector('.status-badge').textContent, 'Backend: Bağlantı yok');
});

test('warns and keeps the defaults when the saved settings cannot be loaded', async () => {
  const { window } = await openSettings({ getSettings: async () => failure('unavailable', 503, 'Settings service unavailable') });

  assert.equal(
    window.document.querySelector('.settings-section__body .form-status .notice--warning').textContent,
    'Bu servis henüz hazır değil. (503) Settings service unavailable',
  );
  assert.equal(window.document.querySelector('input[name="provider"][value="openai"]').checked, true);
  assert.equal(window.document.querySelector('#model-input').value, 'gpt-5');
});

test('shows the reason in place of the key hint when token status cannot be loaded', async () => {
  const { window } = await openSettings({ getTokenStatus: async () => failure('offline') });

  assert.equal(
    window.document.querySelector('#token-input ~ .field__hint').textContent,
    "Backend'e ulaşılamıyor. Sunucunun çalıştığından emin olun.",
  );
});

test('reports which providers already have an API key', async () => {
  const { window } = await openSettings({
    getTokenStatus: async () => ({ ok: true, data: [{ provider: 'openai', configured: true }] }),
  });

  assert.match(window.document.querySelector('#token-input').parentElement.textContent, /Anahtar kayıtlı\./);
});

test('shows an error when saving the provider settings fails and re-enables the button', async () => {
  const { window } = await openSettings({ updateSettings: async () => failure('invalid', 422, 'Unsupported model') });
  const form = window.document.querySelector('.settings-section__body');

  submit(window, form);
  await flush();

  assert.equal(form.querySelector('.notice--error').textContent, 'İstek geçersiz. (422) Unsupported model');
  assert.equal(form.querySelector('button[type="submit"]').disabled, false);
});

test('shows an error and keeps the typed key when saving the API key fails', async () => {
  const { window } = await openSettings({ saveToken: async () => failure('failed', 500, 'Vault locked') });
  const token = window.document.querySelector('#token-input');
  token.value = 'sk-test';

  submit(window, token.closest('form'));
  await flush();

  assert.equal(token.closest('form').querySelector('.notice--error').textContent, 'Beklenmeyen bir hata oluştu. (500) Vault locked');
  assert.equal(token.value, 'sk-test');
});

const providerRadio = (window, id) => window.document.querySelector(`input[name="provider"][value="${id}"]`);
const tokenHint = (window) => window.document.querySelector('#token-input ~ .field__hint').textContent;

test('switching provider selects its first model and shows its key status', async () => {
  const { window } = await openSettings({
    getTokenStatus: async () => ({ ok: true, data: [{ provider: 'anthropic', configured: true }] }),
  });

  providerRadio(window, 'anthropic').click();

  assert.equal(providerRadio(window, 'anthropic').checked, true);
  assert.equal(providerRadio(window, 'openai').checked, false);
  assert.equal(window.document.querySelector('#model-input').value, 'claude-sonnet-5-5');
  assert.equal(tokenHint(window), 'Anahtar kayıtlı.');
  assert.match(window.document.querySelector('#token-input').closest('section').textContent, /Anthropic için API anahtarınızı girin/);
  providerRadio(window, 'deepseek').click();
  assert.equal(tokenHint(window), 'Henüz anahtar kaydedilmedi.');
});

test('shows a saved custom model next to the suggestions', async () => {
  const { window } = await openSettings({
    getSettings: async () => ({ ok: true, data: { provider: 'openai', model: 'my-model' } }),
  });
  const model = window.document.querySelector('#model-input');

  assert.equal(model.value, 'my-model');
  assert.deepEqual([...model.options].map((option) => option.value), ['my-model', 'gpt-5', 'gpt-5-mini']);
});

test('saving the API key confirms it, clears the field and keeps the chosen model', async () => {
  const { window } = await openSettings({
    getSettings: async () => ({ ok: true, data: { provider: 'openai', model: 'my-model' } }),
  });
  const token = window.document.querySelector('#token-input');
  token.value = 'sk-test';
  assert.equal(tokenHint(window), 'Henüz anahtar kaydedilmedi.');

  submit(window, token.closest('form'));
  await flush();

  assert.equal(token.value, '');
  assert.equal(token.closest('form').querySelector('.notice--success').textContent, 'OpenAI anahtarı kaydedildi.');
  assert.equal(tokenHint(window), 'Anahtar kayıtlı.');
  assert.equal(window.document.querySelector('#model-input').value, 'my-model');
});

test('selects a saved model that is already a suggestion without duplicating it', async () => {
  const { window } = await openSettings({
    getSettings: async () => ({ ok: true, data: { provider: 'anthropic', model: 'claude-opus-5-5' } }),
  });
  const model = window.document.querySelector('#model-input');

  assert.equal(model.value, 'claude-opus-5-5');
  assert.deepEqual([...model.options].map((option) => option.value),
    ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']);
});
