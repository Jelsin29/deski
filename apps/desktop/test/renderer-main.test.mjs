import assert from 'node:assert/strict';
import { test } from 'vitest';
import { JSDOM } from 'jsdom';

test('boots the app into #app using the preload bridge and local storage', async () => {
  const { window } = new JSDOM('<!doctype html><body><div id="app"></div></body>', { url: 'http://localhost' });
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  const healthChecks = [];
  window.deski = {
    platform: 'linux',
    backendMode: 'live',
    checkHealth: async () => {
      healthChecks.push(true);
      return { ok: true, data: { status: 'ok' } };
    },
    getSettings: async () => ({ ok: true, data: { provider: 'openai', model: 'gpt-4o' } }),
    getTokenStatus: async () => ({ ok: true, data: [] }),
    listChats: async () => ({ ok: true, data: [] }),
  };
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.Node = window.Node;

  await import('../src/renderer/main.ts');

  assert.ok(window.document.querySelector('#app .composer__input'));
});
