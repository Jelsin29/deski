import assert from 'node:assert/strict';
import { test } from 'vitest';
import { recordKey } from '../src/renderer/features/settings/shortcut-recorder.ts';
import { expandKeys, shortcutKeys } from '../src/renderer/features/panel/shortcut-keys.ts';

const press = (code, modifiers = {}) => recordKey({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers });
const shortcut = (accelerator) => ({ kind: 'shortcut', accelerator });

test.each([
  ['Space', { altKey: true }, 'Alt+Space'],
  ['KeyK', { ctrlKey: true, shiftKey: true }, 'Ctrl+Shift+K'],
  ['KeyK', { metaKey: true, altKey: true, ctrlKey: true, shiftKey: true }, 'Ctrl+Alt+Shift+Super+K'],
  ['Digit7', { altKey: true }, 'Alt+7'],
  ['F5', {}, 'F5'],
  ['F24', { shiftKey: true }, 'Shift+F24'],
  ['Enter', { ctrlKey: true }, 'Ctrl+Return'],
  ['NumpadEnter', { ctrlKey: true }, 'Ctrl+Return'],
  ['ArrowUp', { altKey: true }, 'Alt+Up'],
  ['ArrowLeft', { altKey: true }, 'Alt+Left'],
  ['PageDown', { altKey: true }, 'Alt+PageDown'],
  ['Minus', { altKey: true }, 'Alt+-'],
  ['Equal', { altKey: true }, 'Alt+='],
  ['BracketLeft', { altKey: true }, 'Alt+['],
  ['BracketRight', { altKey: true }, 'Alt+]'],
  ['Backslash', { altKey: true }, 'Alt+\\'],
  ['Semicolon', { altKey: true }, 'Alt+;'],
  ['Quote', { altKey: true }, "Alt+'"],
  ['Comma', { altKey: true }, 'Alt+,'],
  ['Period', { altKey: true }, 'Alt+.'],
  ['Slash', { altKey: true }, 'Alt+/'],
  ['Backquote', { altKey: true }, 'Alt+`'],
  ['Tab', { altKey: true }, 'Alt+Tab'],
  ['Backspace', { altKey: true }, 'Alt+Backspace'],
  ['Delete', { altKey: true }, 'Alt+Delete'],
  ['Insert', { altKey: true }, 'Alt+Insert'],
  ['Home', { altKey: true }, 'Alt+Home'],
  ['End', { altKey: true }, 'Alt+End'],
  ['PageUp', { altKey: true }, 'Alt+PageUp'],
  ['ArrowDown', { altKey: true }, 'Alt+Down'],
  ['ArrowRight', { altKey: true }, 'Alt+Right'],
  ['Escape', { altKey: true }, 'Alt+Escape'],
])('records %s with %j as %s, from the physical key', (code, modifiers, accelerator) => {
  assert.deepEqual(press(code, modifiers), shortcut(accelerator));
});

test('Esc on its own cancels the recording', () => {
  assert.deepEqual(press('Escape'), { kind: 'cancel' });
  assert.deepEqual(press('Escape', { shiftKey: true }), shortcut('Shift+Escape'));
});

test.each(['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight', 'CapsLock'])(
  'a modifier alone (%s) keeps waiting for the key',
  (code) => {
    assert.deepEqual(press(code, { altKey: true }), { kind: 'pending' });
  },
);

test('a key that has no accelerator name keeps waiting too', () => {
  assert.deepEqual(press('IntlBackslash', { altKey: true }), { kind: 'pending' });
  assert.deepEqual(press('Unidentified', { altKey: true }), { kind: 'pending' });
});

test.each([
  ['Alt+Space', 'darwin', ['⌥', 'Space']],
  ['Ctrl+Alt+Shift+Super+K', 'darwin', ['⌃', '⌥', '⇧', '⌘', 'K']],
  ['Ctrl+Alt+Return', 'darwin', ['⌃', '⌥', '↵']],
  ['Ctrl+Alt+Shift+Super+K', 'linux', ['Ctrl', 'Alt', 'Shift', 'Super', 'K']],
  ['Super+Space', 'win32', ['Win', 'Space']],
  ['Alt+Space', 'win32', ['Alt', 'Space']],
])('draws %s on %s as the caps %j', (accelerator, platform, caps) => {
  assert.deepEqual(shortcutKeys(accelerator, platform), caps);
});

test('the chord that opens the full window', () => {
  assert.deepEqual(expandKeys('darwin'), ['⌘', '↵']);
  assert.deepEqual(expandKeys('linux'), ['Ctrl', '↵']);
});
