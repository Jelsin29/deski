import assert from 'node:assert/strict';
import { test } from 'vitest';
import { JSDOM } from 'jsdom';

test('fails loudly when the #app root element is missing', async () => {
  const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
  globalThis.window = window;
  globalThis.document = window.document;

  await assert.rejects(import('../src/renderer/main.ts'), /Deski requires an #app root element\./);
});
