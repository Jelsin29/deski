import assert from 'node:assert/strict';
import { test } from 'vitest';
import { installDom } from './support/dom.mjs';

test('fails loudly when the #app root element is missing', async () => {
  installDom('<!doctype html><body></body>');

  await assert.rejects(import('../src/renderer/main.ts'), /Deski requires an #app root element\./);
});
