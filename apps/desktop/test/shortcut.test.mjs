import assert from 'node:assert/strict';
import { test } from 'vitest';
import { registerPanelShortcut, shortcutFor } from '../src/main/shortcut.ts';

test.each([
  ['darwin', 'Alt+Space'],
  ['linux', 'Alt+Space'],
  ['win32', 'Ctrl+Alt+Space'],
])('the default shortcut on %s is %s', (platform, accelerator) => {
  assert.equal(shortcutFor(platform), accelerator);
});

function setup({ registers = true, throws = false } = {}) {
  const calls = { registered: [], logged: [], toggled: 0 };
  const globalShortcut = {
    register: (accelerator, handler) => {
      if (throws) throw new Error('invalid accelerator');
      calls.registered.push([accelerator, handler]);
      return registers;
    },
  };
  const log = { error: (...args) => calls.logged.push(args) };
  const accelerator = registerPanelShortcut(globalShortcut, 'darwin', () => (calls.toggled += 1), log);
  return { calls, accelerator };
}

test('registers the shortcut to toggle the panel and says which one', () => {
  const { calls, accelerator } = setup();

  calls.registered[0][1]();

  assert.equal(accelerator, 'Alt+Space');
  assert.equal(calls.registered[0][0], 'Alt+Space');
  assert.equal(calls.toggled, 1);
  assert.deepEqual(calls.logged, []);
});

test('a shortcut another app already holds is reported, not fatal', () => {
  const { calls, accelerator } = setup({ registers: false });

  assert.equal(accelerator, null);
  assert.deepEqual(calls.logged, [['Unable to register the global shortcut Alt+Space; another app may be using it.']]);
});

test('a registration that throws is reported, not fatal', () => {
  const { calls, accelerator } = setup({ throws: true });

  assert.equal(accelerator, null);
  assert.equal(calls.logged[0][0], 'Unable to register the global shortcut Alt+Space:');
  assert.equal(calls.logged[0][1].message, 'invalid accelerator');
});
