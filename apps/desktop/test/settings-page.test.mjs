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
    platform: 'darwin',
    backendMode: 'live',
    getShortcut: async () => ({ ok: true, data: { shortcut: 'Alt+Space', default: 'Alt+Space', supported: true } }),
    setShortcut: async (shortcut) => ({ ok: true, data: { saved: true, shortcut } }),
    checkHealth: async () => ({ ok: true, data: { status: 'ok' } }),
    getSettings: async () => ({ ok: true, data: { provider: 'openai', model: 'gpt-5' } }),
    updateSettings: async (patch) => ({ ok: true, data: patch }),
    getTokenStatus: async () => ({ ok: true, data: [] }),
    saveToken: async ({ provider }) => ({ ok: true, data: { provider, configured: true } }),
    ...overrides,
  };
  const page = createSettingsPage(api, { theme: 'system', language: 'system', panelOpaque: false, onBack() {}, onThemeChange() {}, onLanguageChange() {}, onPanelOpaqueChange() {}, ...pageOptions });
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


// --- loading and token status as explicit states -----------------------------

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const settingsOf = (provider, model) => ({ ok: true, data: { provider, model } });
const providerFieldset = (window) => window.document.querySelector('fieldset');
const providerSave = (window) => window.document.querySelector('.settings-section__body button[type="submit"]');

test('the provider form is disabled while settings load and enabled once they arrive', async () => {
  const load = deferred();
  const { window, page } = mountSettings({ getSettings: () => load.promise });

  const opening = page.open();
  assert.equal(providerFieldset(window).disabled, true);
  assert.equal(providerSave(window).disabled, true);
  assert.equal(window.document.querySelector('#model-input').disabled, true);

  load.resolve(settingsOf('anthropic', modelsOf('anthropic')[0]));
  await opening;
  assert.equal(providerFieldset(window).disabled, false);
  assert.equal(providerSave(window).disabled, false);
  assert.equal(window.document.querySelector('#model-input').disabled, false);
});

test('the provider form is usable again when loading the settings throws', async () => {
  const { window, page } = mountSettings({ getSettings: async () => { throw new Error('ipc closed'); } });

  await assert.rejects(page.open(), /ipc closed/);

  assert.equal(providerFieldset(window).disabled, false);
});

test('opening twice applies only the latest load', async () => {
  const first = deferred();
  const second = deferred();
  const loads = [first, second];
  const { window, page } = mountSettings({ getSettings: () => loads.shift().promise });

  const firstOpening = page.open();
  const secondOpening = page.open();
  second.resolve(settingsOf('anthropic', modelsOf('anthropic')[1]));
  await secondOpening;
  first.resolve(settingsOf('deepseek', modelsOf('deepseek')[0]));
  await firstOpening;

  assert.equal(providerRadio(window, 'anthropic').checked, true);
  assert.equal(window.document.querySelector('#model-input').value, modelsOf('anthropic')[1]);
  assert.equal(providerFieldset(window).disabled, false);
});

test('a stale load that resolves after the user saved does not overwrite the saved choice', async () => {
  const stale = deferred();
  const loads = [stale.promise, Promise.resolve(settingsOf('openai', 'gpt-5'))];
  const saved = [];
  const { window, page } = mountSettings({
    getSettings: () => loads.shift(),
    updateSettings: async (patch) => { saved.push(patch); return { ok: true, data: patch }; },
  });
  const firstOpening = page.open();
  await page.open();
  providerRadio(window, 'anthropic').click();
  submit(window, providerSave(window).closest('form'));
  await flush();
  assert.equal(saved[0].provider, 'anthropic');

  stale.resolve(settingsOf('deepseek', modelsOf('deepseek')[0]));
  await firstOpening;

  assert.equal(providerRadio(window, 'anthropic').checked, true);
  assert.equal(providerRadio(window, 'deepseek').checked, false);
});

test('a failed token status load still reports its error for providers other than the one just saved', async () => {
  const window = await openSettings({ getTokenStatus: async () => failure('offline') });
  const token = window.document.querySelector('#token-input');
  token.value = 'sk-test';
  submit(window, token.closest('form'));
  await flush();
  assert.equal(tokenHint(window), 'Anahtar kayıtlı.');

  providerRadio(window, 'anthropic').click();

  assert.equal(tokenHint(window), "Backend'e ulaşılamıyor. Sunucunun çalıştığından emin olun.");
});

test('reopening forgets token statuses from the previous load', async () => {
  const statuses = [
    { ok: true, data: [{ provider: 'openai', configured: true }] },
    failure('offline'),
  ];
  const { window, page } = mountSettings({ getTokenStatus: async () => statuses.shift() });
  await page.open();
  assert.equal(tokenHint(window), 'Anahtar kayıtlı.');

  await page.open();

  assert.equal(tokenHint(window), "Backend'e ulaşılamıyor. Sunucunun çalıştığından emin olun.");
});

test('a provider save that finishes during a new load does not re-enable the save button early', async () => {
  const saving = deferred();
  const reload = deferred();
  const loads = [Promise.resolve(settingsOf('openai', 'gpt-5')), reload.promise];
  const { window, page } = mountSettings({
    getSettings: () => loads.shift(),
    updateSettings: () => saving.promise,
  });
  await page.open();
  submit(window, providerSave(window).closest('form'));
  assert.equal(providerSave(window).disabled, true);

  const reopening = page.open();
  saving.resolve({ ok: true, data: { provider: 'openai', model: 'gpt-5' } });
  await flush();
  assert.equal(providerSave(window).disabled, true);

  reload.resolve(settingsOf('openai', 'gpt-5'));
  await reopening;
  assert.equal(providerSave(window).disabled, false);
});

// --- keyboard shortcut -------------------------------------------------------

const shortcutKeys = (window) => [...window.document.querySelectorAll('.shortcut-setting__keys .kbd')].map((key) => key.textContent);
const shortcutButton = (window, label) => [...window.document.querySelectorAll('.shortcut-setting__keys ~ .form-actions button')].find((button) => button.textContent === label);
const shortcutStatus = (window) => window.document.querySelector('.shortcut-setting__keys ~ .form-actions .form-status').textContent.trim();
const pressKey = (window, init) => {
  const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  window.document.body.dispatchEvent(event);
  return event;
};

test('shows the current shortcut as key caps under its own section', async () => {
  const window = await openSettings();

  assert.equal(window.document.querySelector('.settings-section__title:last-of-type') !== null, true);
  assert.deepEqual(shortcutKeys(window), ['⌥', 'Space']);
  assert.equal(shortcutButton(window, 'Değiştir').disabled, false);
  assert.equal(shortcutButton(window, 'Varsayılana dön').disabled, false);
});

test('says so when no shortcut is registered', async () => {
  const window = await openSettings({ getShortcut: async () => ({ ok: true, data: { shortcut: null, default: 'Alt+Space', supported: true } }) });

  assert.deepEqual(shortcutKeys(window), []);
  assert.equal(window.document.querySelector('.shortcut-setting__keys').textContent, 'Ayarlanmadı');
});

test('where the desktop owns global shortcuts it explains how to bind --toggle instead of offering to record', async () => {
  const window = await openSettings({ getShortcut: async () => ({ ok: true, data: { shortcut: null, default: 'Alt+Space', supported: false } }) });

  assert.match(window.document.querySelector('.shortcut-setting__keys').textContent, /deski --toggle/);
  assert.equal(window.document.querySelector('.shortcut-setting__keys ~ .form-actions').hidden, true);
});

test('a shortcut that cannot be read shows an error and no way to change it', async () => {
  const refused = await openSettings({ getShortcut: async () => failure('failed') });
  const broken = await openSettings({ getShortcut: async () => { throw new Error('ipc'); } });

  for (const window of [refused, broken]) {
    assert.equal(window.document.querySelector('.shortcut-setting__keys ~ .form-actions').hidden, true);
    assert.equal(shortcutStatus(window), 'Beklenmeyen bir hata oluştu.');
  }
});

test('Change records the next key combination and applies it', async () => {
  const calls = [];
  const window = await openSettings({ setShortcut: async (shortcut) => (calls.push(shortcut), { ok: true, data: { saved: true, shortcut } }) });

  shortcutButton(window, 'Değiştir').click();
  assert.equal(shortcutStatus(window), 'Yeni kısayola basın. Esc iptal eder.');
  assert.equal(shortcutButton(window, 'Değiştir').disabled, true);
  assert.equal(shortcutButton(window, 'Varsayılana dön').disabled, true);
  const modifierOnly = pressKey(window, { code: 'ControlLeft', ctrlKey: true });
  const combination = pressKey(window, { code: 'KeyK', ctrlKey: true, shiftKey: true });
  await flush();

  assert.deepEqual(calls, ['Ctrl+Shift+K']);
  assert.deepEqual([modifierOnly.defaultPrevented, combination.defaultPrevented], [true, true]);
  assert.deepEqual(shortcutKeys(window), ['⌃', '⇧', 'K']);
  assert.equal(shortcutStatus(window), 'Kısayol kaydedildi.');
  assert.equal(shortcutButton(window, 'Değiştir').disabled, false);
});

test('while recording, keys are taken before any other handler sees them, so Esc does not hide the panel', async () => {
  const window = await openSettings();
  const seen = [];
  window.document.addEventListener('keydown', (event) => seen.push(event.key), true);
  window.document.addEventListener('keydown', (event) => seen.push(event.key));

  shortcutButton(window, 'Değiştir').click();
  pressKey(window, { key: 'Escape', code: 'Escape' });
  pressKey(window, { key: 'a', code: 'KeyA' });

  assert.deepEqual(seen, ['a', 'a']);
});

test('Esc cancels recording and changes nothing', async () => {
  const calls = [];
  const window = await openSettings({ setShortcut: async (shortcut) => (calls.push(shortcut), { ok: true, data: { saved: true, shortcut } }) });

  shortcutButton(window, 'Değiştir').click();
  pressKey(window, { code: 'Escape' });
  const later = pressKey(window, { code: 'KeyK', ctrlKey: true });
  await flush();

  assert.deepEqual(calls, []);
  assert.deepEqual(shortcutKeys(window), ['⌥', 'Space']);
  assert.equal(shortcutStatus(window), '');
  assert.equal(shortcutButton(window, 'Değiştir').disabled, false);
  assert.equal(later.defaultPrevented, false);
});

test.each([
  ['a click elsewhere', (window) => window.document.body.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }))],
  ['the window losing focus', (window) => window.dispatchEvent(new window.Event('blur'))],
])('%s gives up recording, so later keys go where they were meant', async (_name, interrupt) => {
  const window = await openSettings();
  shortcutButton(window, 'Değiştir').click();

  interrupt(window);
  const later = pressKey(window, { code: 'KeyK', ctrlKey: true });

  assert.equal(later.defaultPrevented, false);
  assert.equal(shortcutStatus(window), '');
  assert.equal(shortcutButton(window, 'Değiştir').disabled, false);
});

test('opening the page again stops a recording that was left running', async () => {
  const { window, page } = mountSettings();
  await page.open();
  shortcutButton(window, 'Değiştir').click();

  await page.open();

  assert.equal(pressKey(window, { code: 'KeyK', ctrlKey: true }).defaultPrevented, false);
  assert.equal(shortcutButton(window, 'Değiştir').disabled, false);
});

test.each([
  ['invalid', 'Bu geçerli bir kısayol değil.'],
  ['reserved', 'Esc tek başına kısayol olamaz.'],
  ['taken', 'Bu kısayol sistem veya başka bir uygulama tarafından kullanılıyor.'],
  ['unsaved', 'Kısayol kaydedilemedi.'],
  ['unsupported', 'Masaüstünüz uygulamaların genel kısayol tanımlamasına izin vermiyor. Bunun yerine masaüstü ayarlarında bir tuşu “deski --toggle” komutuna bağlayın.'],
])('a refused shortcut (%s) is explained and the old one stays', async (reason, message) => {
  const window = await openSettings({ setShortcut: async () => ({ ok: true, data: { saved: false, reason } }) });

  shortcutButton(window, 'Değiştir').click();
  pressKey(window, { code: 'KeyK', altKey: true });
  await flush();

  assert.equal(shortcutStatus(window), message);
  assert.deepEqual(shortcutKeys(window), ['⌥', 'Space']);
});

test.each([
  ['darwin', 'Kısayola Cmd, Alt veya Ctrl ekleyin.'],
  ['linux', 'Kısayola Ctrl, Alt veya Super ekleyin.'],
])('a shortcut with no modifier is refused in the words of %s', async (platform, message) => {
  const window = await openSettings({ platform, setShortcut: async () => ({ ok: true, data: { saved: false, reason: 'needs-modifier' } }) });

  shortcutButton(window, 'Değiştir').click();
  pressKey(window, { code: 'KeyK' });
  await flush();

  assert.equal(shortcutStatus(window), message);
});

test('a shortcut call that fails or is rejected says so', async () => {
  const rejected = await openSettings({ setShortcut: async () => failure('invalid') });
  const broken = await openSettings({ setShortcut: async () => { throw new Error('ipc'); } });

  for (const window of [rejected, broken]) {
    shortcutButton(window, 'Değiştir').click();
    pressKey(window, { code: 'KeyK', altKey: true });
    await flush();
    assert.notEqual(shortcutStatus(window), '');
    assert.deepEqual(shortcutKeys(window), ['⌥', 'Space']);
  }
  assert.equal(shortcutStatus(rejected), 'İstek geçersiz.');
  assert.equal(shortcutStatus(broken), 'Beklenmeyen bir hata oluştu.');
});

test('Reset to default applies the platform default shortcut', async () => {
  const calls = [];
  const window = await openSettings({
    getShortcut: async () => ({ ok: true, data: { shortcut: 'Ctrl+Alt+K', default: 'Ctrl+Alt+Space', supported: true } }),
    setShortcut: async (shortcut) => (calls.push(shortcut), { ok: true, data: { saved: true, shortcut } }),
    platform: 'win32',
  });
  assert.deepEqual(shortcutKeys(window), ['Ctrl', 'Alt', 'K']);

  shortcutButton(window, 'Varsayılana dön').click();
  await flush();

  assert.deepEqual(calls, ['Ctrl+Alt+Space']);
  assert.deepEqual(shortcutKeys(window), ['Ctrl', 'Alt', 'Space']);
});

const panelToggle = (window) => window.document.querySelector('input[name="panel-opaque"]');

test('Appearance offers an opaque panel option, off unless told otherwise, and reports changes', async () => {
  const changes = [];
  const window = await openSettings({}, { onPanelOpaqueChange: (opaque) => changes.push(opaque) });

  assert.equal(panelToggle(window).checked, false);
  assert.equal(window.document.querySelector('label.toggle-option').textContent.includes('Opak panel'), true);

  panelToggle(window).click();
  panelToggle(window).click();
  assert.deepEqual(changes, [true, false]);
});

test('the opaque panel option starts on when the stored choice is opaque', async () => {
  const window = await openSettings({}, { panelOpaque: true });

  assert.equal(panelToggle(window).checked, true);
});

test('showPanelOpaque moves the option to what another window chose', () => {
  const { window, page } = mountSettings();
  const toggle = window.document.querySelector('input[name="panel-opaque"]');

  page.showPanelOpaque(true);
  assert.equal(toggle.checked, true);
  page.showPanelOpaque(false);
  assert.equal(toggle.checked, false);
});
