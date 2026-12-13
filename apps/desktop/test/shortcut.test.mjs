import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createShortcutController, shortcutFor } from '../src/main/shortcut.ts';

test.each([
  ['darwin', 'Alt+Space'],
  ['linux', 'Alt+Space'],
  ['win32', 'Ctrl+Alt+Space'],
])('the default shortcut on %s is %s', (platform, accelerator) => {
  assert.equal(shortcutFor(platform), accelerator);
});

function setup({ platform = 'darwin', stored, supported = true, taken = [], throwsFor = [], saves = true } = {}) {
  const calls = { registered: new Map(), registrations: [], unregistered: [], logged: [], toggled: 0, changed: [], written: [] };
  const globalShortcut = {
    register: (accelerator, handler) => {
      if (throwsFor.includes(accelerator)) throw new Error('invalid accelerator');
      calls.registrations.push(accelerator);
      if (taken.includes(accelerator)) return false;
      calls.registered.set(accelerator, handler);
      return true;
    },
    unregister: (accelerator) => {
      calls.unregistered.push(accelerator);
      calls.registered.delete(accelerator);
    },
  };
  const file = {
    read: () => stored,
    write: (text) => {
      calls.written.push(JSON.parse(text));
      return saves;
    },
  };
  const controller = createShortcutController({
    globalShortcut,
    platform,
    supported,
    file,
    toggle: () => (calls.toggled += 1),
    log: { error: (...args) => calls.logged.push(args) },
    onChange: (shortcut) => calls.changed.push(shortcut),
  });
  return { calls, controller };
}

test('registers the default shortcut at launch to toggle the panel, and says which one', () => {
  const { calls, controller } = setup();

  controller.start();
  calls.registered.get('Alt+Space')();

  assert.equal(controller.current(), 'Alt+Space');
  assert.equal(calls.toggled, 1);
  assert.deepEqual(calls.logged, []);
});

test('registers Ctrl+Alt+Space on Windows', () => {
  const { controller } = setup({ platform: 'win32' });

  controller.start();

  assert.equal(controller.current(), 'Ctrl+Alt+Space');
});

test('registers the saved shortcut instead of the default', () => {
  const { calls, controller } = setup({ stored: JSON.stringify({ shortcut: 'alt+shift+k' }) });

  controller.start();

  assert.equal(controller.current(), 'Alt+Shift+K');
  assert.deepEqual([...calls.registered.keys()], ['Alt+Shift+K']);
});

test.each([
  ['nothing saved', undefined],
  ['text that is not JSON', 'not json'],
  ['JSON that is not an object', '42'],
  ['JSON null', 'null'],
  ['a shortcut that is not text', JSON.stringify({ shortcut: 5 })],
  ['a saved shortcut that is not valid', JSON.stringify({ shortcut: 'Nonsense' })],
  ['a saved shortcut that needs a modifier', JSON.stringify({ shortcut: 'K' })],
])('falls back to the default shortcut for %s', (_name, stored) => {
  const { controller } = setup({ stored });

  controller.start();

  assert.equal(controller.current(), 'Alt+Space');
});

test('a shortcut another app already holds is reported, not fatal', () => {
  const { calls, controller } = setup({ taken: ['Alt+Space'] });

  controller.start();

  assert.equal(controller.current(), null);
  assert.deepEqual(calls.logged, [['Unable to register the global shortcut Alt+Space; another app may be using it.']]);
});

test('a registration that throws is reported, not fatal', () => {
  const { calls, controller } = setup({ throwsFor: ['Alt+Space'] });

  controller.start();

  assert.equal(controller.current(), null);
  assert.equal(calls.logged[0][0], 'Unable to register the global shortcut Alt+Space:');
  assert.equal(calls.logged[0][1].message, 'invalid accelerator');
});

test('where shortcuts cannot be registered (native Wayland) nothing is registered and every change is refused', () => {
  const { calls, controller } = setup({ supported: false });

  controller.start();

  assert.equal(controller.current(), null);
  assert.deepEqual(calls.registrations, []);
  assert.deepEqual(controller.set('Alt+K'), { saved: false, reason: 'unsupported' });
  assert.deepEqual(controller.info(), { shortcut: null, default: 'Alt+Space', supported: false });
});

test('describes the shortcut, the default and whether shortcuts are supported', () => {
  const { controller } = setup({ platform: 'win32' });
  controller.start();

  assert.deepEqual(controller.info(), { shortcut: 'Ctrl+Alt+Space', default: 'Ctrl+Alt+Space', supported: true });
});

test('a new shortcut is bound first, saved in its normal spelling, then the old one is released and listeners told', () => {
  const { calls, controller } = setup();
  controller.start();

  const outcome = controller.set('shift+alt+k');
  calls.registered.get('Alt+Shift+K')();

  assert.deepEqual(outcome, { saved: true, shortcut: 'Alt+Shift+K' });
  assert.equal(controller.current(), 'Alt+Shift+K');
  assert.deepEqual(calls.registrations, ['Alt+Space', 'Alt+Shift+K']);
  assert.deepEqual(calls.unregistered, ['Alt+Space']);
  assert.deepEqual(calls.written, [{ shortcut: 'Alt+Shift+K' }]);
  assert.deepEqual(calls.changed, ['Alt+Shift+K']);
  assert.equal(calls.toggled, 1);
});

test.each([
  ['an accelerator that does not parse', 'Alt+Nonsense', 'invalid'],
  ['one with no modifier', 'K', 'needs-modifier'],
  ['Esc alone', 'Esc', 'reserved'],
])('refuses %s and keeps the old shortcut untouched', (_name, text, reason) => {
  const { calls, controller } = setup();
  controller.start();

  const outcome = controller.set(text);

  assert.deepEqual(outcome, { saved: false, reason });
  assert.equal(controller.current(), 'Alt+Space');
  assert.deepEqual(calls.registrations, ['Alt+Space']);
  assert.deepEqual([calls.unregistered, calls.written, calls.changed], [[], [], []]);
});

test('a shortcut the system or another app holds is refused and the old one stays', () => {
  const { calls, controller } = setup({ taken: ['Alt+K'] });
  controller.start();

  const outcome = controller.set('Alt+K');

  assert.deepEqual(outcome, { saved: false, reason: 'taken' });
  assert.equal(controller.current(), 'Alt+Space');
  assert.deepEqual([...calls.registered.keys()], ['Alt+Space']);
  assert.deepEqual([calls.unregistered, calls.written, calls.changed], [[], [], []]);
});

test('an accelerator the system rejects while registering is refused as invalid', () => {
  const { calls, controller } = setup({ throwsFor: ['Alt+K'] });
  controller.start();

  assert.deepEqual(controller.set('Alt+K'), { saved: false, reason: 'invalid' });
  assert.equal(controller.current(), 'Alt+Space');
  assert.deepEqual(calls.written, []);
});

test('when the new shortcut cannot be saved it is released again and the old one stays', () => {
  const { calls, controller } = setup({ saves: false });
  controller.start();

  const outcome = controller.set('Alt+K');

  assert.deepEqual(outcome, { saved: false, reason: 'unsaved' });
  assert.equal(controller.current(), 'Alt+Space');
  assert.deepEqual(calls.unregistered, ['Alt+K']);
  assert.deepEqual([...calls.registered.keys()], ['Alt+Space']);
  assert.deepEqual(calls.changed, []);
});

test('asking for the shortcut already in use saves it without registering again', () => {
  const { calls, controller } = setup();
  controller.start();

  const outcome = controller.set('alt+space');

  assert.deepEqual(outcome, { saved: true, shortcut: 'Alt+Space' });
  assert.deepEqual(calls.registrations, ['Alt+Space']);
  assert.deepEqual([calls.unregistered, calls.written, calls.changed], [[], [], []]);
});

test('with no shortcut registered (the default was taken) a new one can still be set, with nothing to release', () => {
  const { calls, controller } = setup({ taken: ['Alt+Space'] });
  controller.start();

  const outcome = controller.set('Ctrl+Alt+K');

  assert.deepEqual(outcome, { saved: true, shortcut: 'Ctrl+Alt+K' });
  assert.equal(controller.current(), 'Ctrl+Alt+K');
  assert.deepEqual(calls.unregistered, []);
});
