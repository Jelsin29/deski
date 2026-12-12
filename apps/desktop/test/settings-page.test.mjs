import assert from 'node:assert/strict';
import { test } from 'vitest';
import { LIMITS } from '../src/shared/limits.ts';
import { PROVIDERS } from '../src/renderer/features/settings/providers.ts';
import { createSettingsPage } from '../src/renderer/pages/settings-page.ts';
import { installDom } from './support/dom.mjs';
import { flush } from './support/mount-app.mjs';

const failure = (kind, status = null, detail = null) => ({ ok: false, error: { kind, status, detail } });
const submit = (window, element) => element.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
const modelsOf = (id) => PROVIDERS.find((provider) => provider.id === id).models;
const optionValues = (select) => [...select.options].map((option) => option.value);

/** Mounts only the settings page against a scriptable bridge, without opening it. */
function mountSettings(overrides = {}, pageOptions = {}) {
  const window = installDom();
  const api = {
    backendMode: 'live',
    checkHealth: async () => ({ ok: true, data: { status: 'ok' } }),
    getSettings: async () => ({ ok: true, data: { provider: 'openai', model: 'gpt-5' } }),
    updateSettings: async (patch) => ({ ok: true, data: patch }),
    getTokenStatus: async () => ({ ok: true, data: [] }),
    saveToken: async ({ provider }) => ({ ok: true, data: { provider, configured: true } }),
    ...overrides,
  };
  const page = createSettingsPage(api, { theme: 'system', onBack() {}, onThemeChange() {}, ...pageOptions });
  window.document.body.append(page.element);
  return { window, page };
}

async function openSettings(overrides, pageOptions) {
  const { window, page } = mountSettings(overrides, pageOptions);
  await page.open();
  return window;
}

const providerRadio = (window, id) => window.document.querySelector(`input[name="provider"][value="${id}"]`);
const tokenHint = (window) => window.document.querySelector('#token-input ~ .field__hint').textContent;
const badge = (window) => window.document.querySelector('.status-badge');

test('shows the backend as connected in live mode when the health check passes', async () => {
  const window = await openSettings();

  assert.equal(badge(window).textContent, 'Backend: Bağlı');
  assert.equal(badge(window).className, 'status-badge status-badge--connected');
});

test('shows the backend as unreachable in live mode when the health check fails', async () => {
  const window = await openSettings({ checkHealth: async () => failure('offline') });

  assert.equal(badge(window).textContent, 'Backend: Bağlantı yok');
});

test('labels the fake backend as a demo without consulting the health check', async () => {
  const window = await openSettings({ backendMode: 'fake', checkHealth: async () => failure('offline') });

  assert.equal(badge(window).textContent, 'Backend: Demo (sahte API)');
});

test('warns and keeps the defaults when the saved settings cannot be loaded', async () => {
  const window = await openSettings({ getSettings: async () => failure('unavailable', 503, 'Settings service unavailable') });

  assert.equal(
    window.document.querySelector('.settings-section__body .form-status .notice--warning').textContent,
    'Bu servis henüz hazır değil. (503) Settings service unavailable',
  );
  assert.equal(providerRadio(window, 'openai').checked, true);
  assert.equal(window.document.querySelector('#model-input').value, modelsOf('openai')[0]);
});

test('shows the reason in place of the key hint when token status cannot be loaded', async () => {
  const window = await openSettings({ getTokenStatus: async () => failure('offline') });

  assert.equal(tokenHint(window), "Backend'e ulaşılamıyor. Sunucunun çalıştığından emin olun.");
});

test('keeps showing the token status error after switching provider', async () => {
  const window = await openSettings({ getTokenStatus: async () => failure('offline') });

  providerRadio(window, 'anthropic').click();

  assert.equal(tokenHint(window), "Backend'e ulaşılamıyor. Sunucunun çalıştığından emin olun.");
});

test('reports which providers already have an API key', async () => {
  const window = await openSettings({
    getTokenStatus: async () => ({ ok: true, data: [{ provider: 'openai', configured: true }] }),
  });

  assert.equal(tokenHint(window), 'Anahtar kayıtlı.');
});

test('switching provider selects its first model and shows its key status', async () => {
  const window = await openSettings({
    getTokenStatus: async () => ({ ok: true, data: [{ provider: 'anthropic', configured: true }] }),
  });

  providerRadio(window, 'anthropic').click();

  assert.equal(providerRadio(window, 'anthropic').checked, true);
  assert.equal(providerRadio(window, 'openai').checked, false);
  assert.deepEqual(optionValues(window.document.querySelector('#model-input')), modelsOf('anthropic'));
  assert.equal(window.document.querySelector('#model-input').value, modelsOf('anthropic')[0]);
  assert.equal(tokenHint(window), 'Anahtar kayıtlı.');
});

test('switching to a provider without a key says no key was saved', async () => {
  const window = await openSettings();

  providerRadio(window, 'deepseek').click();

  assert.equal(tokenHint(window), 'Henüz anahtar kaydedilmedi.');
});

test('asks for the key of the selected provider by name', async () => {
  const window = await openSettings();

  providerRadio(window, 'anthropic').click();

  assert.match(window.document.querySelector('#token-input').closest('section').textContent, /Anthropic için API anahtarınızı girin/);
});

test('lists a saved custom model first and selects it', async () => {
  const window = await openSettings({
    getSettings: async () => ({ ok: true, data: { provider: 'openai', model: 'my-model' } }),
  });
  const model = window.document.querySelector('#model-input');

  assert.equal(model.value, 'my-model');
  assert.deepEqual(optionValues(model), ['my-model', ...modelsOf('openai')]);
});

test('selects a saved model that is already a suggestion without duplicating it', async () => {
  const [, suggested] = modelsOf('anthropic');
  const window = await openSettings({
    getSettings: async () => ({ ok: true, data: { provider: 'anthropic', model: suggested } }),
  });
  const model = window.document.querySelector('#model-input');

  assert.equal(model.value, suggested);
  assert.deepEqual(optionValues(model), modelsOf('anthropic'));
});

test('saves the chosen provider and model and confirms it', async () => {
  const saved = [];
  const window = await openSettings({ updateSettings: async (patch) => { saved.push(patch); return { ok: true, data: patch }; } });
  providerRadio(window, 'anthropic').click();
  window.document.querySelector('#model-input').value = modelsOf('anthropic')[1];

  submit(window, window.document.querySelector('.settings-section__body'));
  await flush();

  assert.deepEqual(saved, [{ provider: 'anthropic', model: modelsOf('anthropic')[1] }]);
  assert.equal(window.document.querySelector('.settings-section__body .notice--success').textContent, 'Sağlayıcı ayarları kaydedildi.');
});

test('shows an error when saving the provider settings fails and re-enables the button', async () => {
  const window = await openSettings({ updateSettings: async () => failure('invalid', 422, 'Unsupported model') });
  const form = window.document.querySelector('.settings-section__body');

  submit(window, form);
  await flush();

  assert.equal(form.querySelector('.notice--error').textContent, 'İstek geçersiz. (422) Unsupported model');
  assert.equal(form.querySelector('button[type="submit"]').disabled, false);
});

test('disables the save button while saving and ignores a second submit', async () => {
  const requests = [];
  let release;
  const window = await openSettings({
    updateSettings: (patch) => {
      requests.push(patch);
      return new Promise((resolve) => { release = resolve; });
    },
  });
  const form = window.document.querySelector('.settings-section__body');
  const button = form.querySelector('button[type="submit"]');

  submit(window, form);
  assert.equal(button.disabled, true);
  button.click();
  await flush();
  assert.equal(requests.length, 1);

  release({ ok: true, data: requests[0] });
  await flush();
  assert.equal(button.disabled, false);
});

test('saving the API key confirms it, clears the field and keeps the chosen model', async () => {
  const window = await openSettings({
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

test('sends the key to the provider that was selected when it was submitted', async () => {
  const saved = [];
  const window = await openSettings({ saveToken: async (update) => { saved.push(update); return { ok: true, data: { provider: update.provider, configured: true } }; } });
  providerRadio(window, 'deepseek').click();
  const token = window.document.querySelector('#token-input');
  token.value = 'sk-test';

  submit(window, token.closest('form'));
  await flush();

  assert.deepEqual(saved, [{ provider: 'deepseek', apiKey: 'sk-test' }]);
});

test('shows an error and keeps the typed key when saving the API key fails', async () => {
  const window = await openSettings({ saveToken: async () => failure('failed', 500, 'Vault locked') });
  const token = window.document.querySelector('#token-input');
  token.value = 'sk-test';

  submit(window, token.closest('form'));
  await flush();

  assert.equal(token.closest('form').querySelector('.notice--error').textContent, 'Beklenmeyen bir hata oluştu. (500) Vault locked');
  assert.equal(token.value, 'sk-test');
});

test('limits the API key field to the length the main process accepts', async () => {
  const window = await openSettings();

  assert.equal(window.document.querySelector('#token-input').maxLength, LIMITS.apiKey);
});

test('reports the chosen theme and the back button to the app', async () => {
  const themes = [];
  let backs = 0;
  const window = await openSettings({}, { onThemeChange: (theme) => themes.push(theme), onBack: () => { backs += 1; } });

  window.document.querySelector('input[name="theme"][value="dark"]').click();
  window.document.querySelector('.page-header button').click();

  assert.deepEqual([themes, backs], [['dark'], 1]);
});

test('opening the page again clears the previous save confirmations', async () => {
  const { window, page } = mountSettings();
  await page.open();
  submit(window, page.element.querySelector('.settings-section__body'));
  await flush();
  assert.ok(page.element.querySelector('.notice--success'));

  await page.open();

  assert.equal(page.element.querySelector('.notice--success'), null);
});
