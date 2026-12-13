import assert from 'node:assert/strict';
import { test } from 'vitest';
import { normalizeAccelerator } from '../src/main/accelerator.ts';

const ok = (accelerator) => ({ ok: true, accelerator });
const refused = (reason) => ({ ok: false, reason });

test.each([
  ['Alt+Space', 'darwin', 'Alt+Space'],
  ['alt+space', 'linux', 'Alt+Space'],
  ['Space+Alt', 'linux', 'Alt+Space'],
  ['Shift+Super+Alt+Control+k', 'win32', 'Ctrl+Alt+Shift+Super+K'],
  ['Option+1', 'darwin', 'Alt+1'],
  ['Cmd+Shift+F', 'darwin', 'Shift+Super+F'],
  ['Command+Space', 'darwin', 'Super+Space'],
  ['Meta+Space', 'linux', 'Super+Space'],
  ['CommandOrControl+Space', 'darwin', 'Super+Space'],
  ['CmdOrCtrl+Space', 'win32', 'Ctrl+Space'],
  ['Ctrl+alt+Enter', 'linux', 'Ctrl+Alt+Return'],
  ['Ctrl+Alt+pageup', 'linux', 'Ctrl+Alt+PageUp'],
  ['Ctrl+Alt+Plus', 'linux', 'Ctrl+Alt+Plus'],
  ['Ctrl+Alt+,', 'linux', 'Ctrl+Alt+,'],
  ['Ctrl+Alt+/', 'linux', 'Ctrl+Alt+/'],
  ['Ctrl+Alt+num5', 'linux', 'Ctrl+Alt+num5'],
  ['Ctrl+Alt+MediaPlayPause', 'linux', 'Ctrl+Alt+MediaPlayPause'],
  ['  Ctrl + Alt + Space ', 'linux', 'Ctrl+Alt+Space'],
])('accepts %s on %s and spells it %s', (input, platform, expected) => {
  assert.deepEqual(normalizeAccelerator(input, platform), ok(expected));
});

test.each(['F1', 'f5', 'F24'])('a function key needs no modifier: %s', (input) => {
  assert.deepEqual(normalizeAccelerator(input, 'linux'), ok(input.toUpperCase()));
});

test.each([
  ['A', 'a letter'],
  ['Space', 'Space'],
  ['Shift+A', 'a letter with Shift only'],
  ['Shift+Space', 'Space with Shift only'],
])('needs Cmd, Alt or Ctrl unless it is F1-F24: %s (%s)', (input) => {
  assert.deepEqual(normalizeAccelerator(input, 'linux'), refused('needs-modifier'));
});

test('refuses Esc on its own, since Esc cancels recording a shortcut', () => {
  assert.deepEqual(normalizeAccelerator('Esc', 'linux'), refused('reserved'));
  assert.deepEqual(normalizeAccelerator('Escape', 'darwin'), refused('reserved'));
});

test('Esc with a modifier is an ordinary key', () => {
  assert.deepEqual(normalizeAccelerator('Ctrl+Esc', 'linux'), ok('Ctrl+Escape'));
});

test.each([
  [''],
  ['   '],
  ['Alt+'],
  ['+Space'],
  ['Alt++Space'],
  ['Alt+Shift'],
  ['Ctrl'],
  ['Alt+Space+K'],
  ['Alt+Nonsense'],
  ['Alt+F25'],
  ['Alt+F0'],
  ['Alt+AB'],
  ['AltGr+Space'],
  ['Cmd+Space', 'linux'],
  ['Command+Space', 'win32'],
  ['Alt+Space\n'.concat('x')],
  ['Alt+é'],
])('refuses %j as not a valid accelerator', (input, platform = 'darwin') => {
  assert.deepEqual(normalizeAccelerator(input, platform), refused('invalid'));
});

test('a repeated modifier is the same modifier', () => {
  assert.deepEqual(normalizeAccelerator('Ctrl+Control+Space', 'linux'), ok('Ctrl+Space'));
});
