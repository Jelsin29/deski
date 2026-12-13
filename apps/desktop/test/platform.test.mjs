import assert from 'node:assert/strict';
import { test } from 'vitest';
import { planDisplay, X11_FLAG } from '../src/main/platform.ts';

test.each([
  ['darwin', {}, [], true],
  ['win32', {}, [], true],
  ['darwin', { XDG_SESSION_TYPE: 'wayland' }, [], true],
  ['win32', { XDG_SESSION_TYPE: 'wayland' }, ['--ozone-platform=wayland'], true],
  ['linux', {}, [], true],
  ['linux', { XDG_SESSION_TYPE: 'x11' }, [], true],
  ['linux', { XDG_SESSION_TYPE: 'tty' }, [], true],
  ['linux', { XDG_SESSION_TYPE: 'wayland' }, [], false],
  // An explicit ozone choice beats the session: XWayland can place windows.
  ['linux', { XDG_SESSION_TYPE: 'wayland' }, ['--ozone-platform=x11'], true],
  ['linux', { XDG_SESSION_TYPE: 'wayland' }, ['--ozone-platform-hint=x11'], true],
  ['linux', { XDG_SESSION_TYPE: 'wayland', ELECTRON_OZONE_PLATFORM_HINT: 'x11' }, [], true],
  ['linux', { XDG_SESSION_TYPE: 'x11' }, ['--ozone-platform=wayland'], false],
  ['linux', { XDG_SESSION_TYPE: 'x11' }, ['--ozone-platform-hint=wayland'], false],
  ['linux', { XDG_SESSION_TYPE: 'x11', ELECTRON_OZONE_PLATFORM_HINT: 'wayland' }, [], false],
  // `auto` leaves the decision to the session.
  ['linux', { XDG_SESSION_TYPE: 'wayland', ELECTRON_OZONE_PLATFORM_HINT: 'auto' }, [], false],
  ['linux', { XDG_SESSION_TYPE: 'wayland' }, ['--ozone-platform-hint=auto'], false],
  ['linux', { XDG_SESSION_TYPE: 'x11' }, ['--ozone-platform-hint=auto'], true],
  // The argument wins over the environment.
  ['linux', { ELECTRON_OZONE_PLATFORM_HINT: 'wayland' }, ['--ozone-platform=x11'], true],
])('on %s with %j and %j floating windows are supported: %s (when no DISPLAY is set)', (platform, env, argv, expected) => {
  assert.equal(planDisplay(platform, env, ['electron', '.', ...argv]).floating, expected);
});

// --- GNOME on Wayland runs under XWayland ----------------------------------------

const GNOME = { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' };
const plan = (platform, env, ...argv) => planDisplay(platform, env, ['electron', '.', ...argv]);

test('a GNOME Wayland session with XWayland (DISPLAY set) is moved to X11, where the dot, the panel and the shortcut work', () => {
  assert.deepEqual(plan('linux', GNOME), { floating: true, needsX11: true });
  assert.equal(X11_FLAG, '--ozone-platform=x11');
});

test.each([
  ['HYPRLAND_INSTANCE_SIGNATURE is set', { ...GNOME, HYPRLAND_INSTANCE_SIGNATURE: 'abc123' }],
  ['XDG_CURRENT_DESKTOP is Hyprland', { ...GNOME, XDG_CURRENT_DESKTOP: 'Hyprland' }],
  ['XDG_CURRENT_DESKTOP lists Hyprland', { ...GNOME, XDG_CURRENT_DESKTOP: 'something:hyprland' }],
])('native Wayland stays native on Hyprland (%s): the tray and the full window', (_name, env) => {
  assert.deepEqual(plan('linux', env), { floating: false, needsX11: false });
});

test('without XWayland (no DISPLAY, or an empty one) a Wayland session stays native', () => {
  const { DISPLAY: _display, ...withoutDisplay } = GNOME;

  assert.deepEqual(plan('linux', withoutDisplay), { floating: false, needsX11: false });
  assert.deepEqual(plan('linux', { ...GNOME, DISPLAY: '' }), { floating: false, needsX11: false });
});

test.each([
  ['--ozone-platform=wayland', { floating: false, needsX11: false }],
  ['--ozone-platform-hint=wayland', { floating: false, needsX11: false }],
  [X11_FLAG, { floating: true, needsX11: false }],
])('a choice made on the command line (%s) is respected and never asks to restart', (argument, expected) => {
  assert.deepEqual(plan('linux', GNOME, argument), expected);
});

test('a choice made through the environment is respected too', () => {
  assert.deepEqual(plan('linux', { ...GNOME, ELECTRON_OZONE_PLATFORM_HINT: 'wayland' }), { floating: false, needsX11: false });
  assert.deepEqual(plan('linux', { ...GNOME, ELECTRON_OZONE_PLATFORM_HINT: 'x11' }), { floating: true, needsX11: false });
});

test('an X11 session, and every other platform, never asks to restart', () => {
  assert.deepEqual(plan('linux', { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }), { floating: true, needsX11: false });
  assert.deepEqual(plan('darwin', GNOME), { floating: true, needsX11: false });
  assert.deepEqual(plan('win32', GNOME), { floating: true, needsX11: false });
});
