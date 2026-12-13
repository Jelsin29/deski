// The active locale is module-level state; keeping every locale-switching test
// in this file stops it leaking into the Turkish assertions of other files.
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createApp } from '../src/renderer/app.ts';
import {
  loadLanguagePreference,
  resolveLocale,
  saveLanguagePreference,
} from '../src/renderer/features/settings/language.ts';
import { en } from '../src/renderer/i18n/en.ts';
import { es } from '../src/renderer/i18n/es.ts';
import { tr } from '../src/renderer/i18n/tr.ts';
import { installDom } from './support/dom.mjs';
import { flush, mountApp, send } from './support/mount-app.mjs';

const memoryStorage = () => {
  const data = new Map();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
};
const languageRadio = (window, value) => window.document.querySelector(`input[name="language"][value="${value}"]`);
const newChatLabel = (window) => window.document.querySelector('.sidebar__new-chat').textContent;

test('persists the language preference and falls back to system', () => {
  const storage = memoryStorage();

  assert.equal(loadLanguagePreference(storage), 'system');
  saveLanguagePreference(storage, 'es');
  assert.equal(storage.data.get('deski.language'), 'es');
  assert.equal(loadLanguagePreference(storage), 'es');
  storage.data.set('deski.language', 'klingon');
  assert.equal(loadLanguagePreference(storage), 'system');
});

test('resolves the system language by base subtag, first match wins, else English', () => {
  assert.equal(resolveLocale('system', ['es-AR', 'en-US']), 'es');
  assert.equal(resolveLocale('system', ['fr-FR', 'TR-tr', 'es']), 'tr');
  assert.equal(resolveLocale('system', ['fr', 'de-DE']), 'en');
  assert.equal(resolveLocale('system', []), 'en');
  assert.equal(resolveLocale('es', ['tr']), 'es');
});

test('sets the document language and renders in English from a system language', () => {
  const { window } = mountApp({}, { languages: ['en-GB'] });

  assert.equal(window.document.documentElement.lang, 'en');
  assert.equal(newChatLabel(window), 'New chat');
  assert.equal(window.document.querySelector('.empty-state__title').textContent, 'How can I help you?');
});

test('renders in Spanish when stored as the preference, over the system language', () => {
  const { window } = mountApp({}, { languages: ['tr'], storage: { 'deski.language': 'es' } });

  assert.equal(window.document.documentElement.lang, 'es');
  assert.equal(newChatLabel(window), 'Nuevo chat');
  assert.equal(window.document.querySelector('.composer__input').placeholder, 'Escribe un mensaje…');
});

test('error messages follow the locale', async () => {
  const { window } = mountApp(
    { streamMessage: async () => ({ ok: false, error: { kind: 'offline', status: null, detail: null } }) },
    { languages: ['en'] },
  );

  await send(window, 'Hello');

  assert.equal(
    window.document.querySelector('.message__body--error').textContent,
    'Cannot reach the backend. Make sure the server is running.',
  );
});

test.each([
  ['en', ['en-GB'], {}],
  ['es', ['tr'], { 'deski.language': 'es' }],
  ['tr', ['en'], { 'deski.language': 'tr' }],
])('asks the backend to reply in the active UI language (%s)', async (locale, languages, storage) => {
  const { window, calls } = mountApp({}, { languages, storage });

  await send(window, 'Hello');

  assert.deepEqual(calls.locales, [locale]);
});

test('the language picker lists each language by its own name and marks the current choice', async () => {
  const { window } = mountApp({}, { languages: ['es'] });
  window.document.querySelector('.nav-button').click();
  await flush();

  const group = window.document.querySelector('[role="radiogroup"][aria-label="Idioma"]');
  const labels = [...group.querySelectorAll('.segmented__option')].map((option) => option.textContent);
  assert.deepEqual(labels, ['Sistema', 'Türkçe', 'English', 'Español']);
  assert.equal(languageRadio(window, 'system').checked, true);
  assert.equal(languageRadio(window, 'es').checked, false);
});

test('choosing a language saves it and reloads the window', async () => {
  let reloads = 0;
  const { window } = mountApp({}, { reload: () => { reloads += 1; } });

  languageRadio(window, 'en').click();

  assert.equal(window.localStorage.getItem('deski.language'), 'en');
  assert.equal(reloads, 1);
});

test('the reload after a language change waits for a streaming reply to settle', async () => {
  let reloads = 0;
  let finish;
  const { window } = mountApp(
    { streamMessage: () => new Promise((resolve) => { finish = resolve; }) },
    { reload: () => { reloads += 1; } },
  );
  await send(window, 'Merhaba');

  languageRadio(window, 'es').click();
  assert.equal(window.localStorage.getItem('deski.language'), 'es');
  assert.equal(reloads, 0);

  finish({ ok: true, data: { chat_id: 'r1', message_id: 'm1', message: 'Yanıt' } });
  await flush();
  assert.equal(reloads, 1);
  assert.match(window.localStorage.getItem('deski.chats.v1'), /Yanıt/);
});

test('uses the browser languages and window reload when the environment gives none', () => {
  const window = installDom();
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  Object.defineProperty(window.navigator, 'languages', { value: ['es-MX'] });
  const api = { platform: 'linux', backendMode: 'fake', onOpenChat: () => () => {}, reportLocale: async () => ({ ok: true, data: undefined }) };

  createApp(window.document.getElementById('app'), api, window.localStorage);
  assert.equal(window.document.documentElement.lang, 'es');

  // jsdom cannot navigate; the default reload must still be callable without throwing.
  languageRadio(window, 'tr').click();
  assert.equal(window.localStorage.getItem('deski.language'), 'tr');
});

/** Flattens a catalog to `path -> text`, calling message functions with a sample argument. */
function flatten(node, path = '') {
  if (typeof node === 'string') return { [path]: node };
  if (typeof node === 'function') return { [path]: node('SAMPLE') };
  return Object.assign({}, ...Object.entries(node).map(([key, value]) => flatten(value, path ? `${path}.${key}` : key)));
}

test('English and Spanish translate every Turkish message and keep function arguments', () => {
  const source = flatten(tr);
  for (const [name, catalog] of [['en', en], ['es', es]]) {
    const translated = flatten(catalog);
    assert.deepEqual(Object.keys(translated), Object.keys(source), name);
    for (const [path, text] of Object.entries(translated)) {
      assert.notEqual(text.trim(), '', `${name}.${path}`);
      assert.equal(text.includes('SAMPLE'), source[path].includes('SAMPLE'), `${name}.${path}`);
    }
  }
});

test('a shortcut taken by the system or another app is refused in these exact words, and the old one stays', async () => {
  const { window } = mountApp(
    { setShortcut: async () => ({ ok: true, data: { saved: false, reason: 'taken' } }) },
    { languages: ['en'] },
  );
  window.document.querySelector('.nav-button').click();
  await flush();
  const caps = () => [...window.document.querySelectorAll('.shortcut-setting__keys .kbd')].map((key) => key.textContent);
  const actions = window.document.querySelector('.shortcut-setting__keys ~ .form-actions');

  [...actions.querySelectorAll('button')].find((button) => button.textContent === 'Change').click();
  window.document.body.dispatchEvent(new window.KeyboardEvent('keydown', { code: 'KeyK', altKey: true, bubbles: true, cancelable: true }));
  await flush();

  assert.equal(actions.querySelector('.form-status').textContent.trim(), 'That shortcut is taken by the system or another app.');
  assert.deepEqual(caps(), ['⌥', 'Space']);
});

test.each([
  ['tr', 'Opak panel'],
  ['en', 'Opaque panel'],
  ['es', 'Panel opaco'],
])('the opaque panel option is labelled in %s', (language, label) => {
  const { window } = mountApp({}, { storage: { 'deski.language': language } });

  assert.equal(window.document.querySelector('label.toggle-option').textContent.startsWith(label), true);
});
