import assert from 'node:assert/strict';
import { test } from 'vitest';
import { installDom } from './support/dom.mjs';

test('boots the app into #app using the preload bridge and local storage', async () => {
  const window = installDom();
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  const chatListReads = [];
  window.deski = {
    platform: 'linux',
    backendMode: 'live',
    onOpenChat: () => () => {},
    reportLocale: async () => ({ ok: true, data: undefined }),
    listChats: async () => {
      chatListReads.push(true);
      return { ok: true, data: [] };
    },
  };

  await import('../src/renderer/main.ts');

  assert.ok(window.document.querySelector('#app .composer__input'));
  assert.equal(window.document.documentElement.dataset.platform, 'linux');
  assert.deepEqual(chatListReads, [true]);
});
