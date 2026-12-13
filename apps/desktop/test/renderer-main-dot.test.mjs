import assert from 'node:assert/strict';
import { test } from 'vitest';
import { installDom } from './support/dom.mjs';

test('boots the floating dot instead of the app in a dot window', async () => {
  const window = installDom();
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  window.deski = {
    platform: 'darwin',
    backendMode: 'live',
    windowMode: 'dot',
    onDotState: () => () => {},
    reportLocale: async () => ({ ok: true, data: undefined }),
    activateDot: async () => ({ ok: true, data: undefined }),
    moveWindow: async () => ({ ok: true, data: undefined }),
    listChats: async () => assert.fail('the dot never touches chats'),
  };

  await import('../src/renderer/main.ts');

  assert.ok(window.document.querySelector('#app .dot'));
  assert.equal(window.document.querySelector('.composer__input'), null);
});
