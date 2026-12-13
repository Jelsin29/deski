import assert from 'node:assert/strict';
import { test } from 'vitest';
import { supportsFloatingWindows } from '../src/main/platform.ts';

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
])('on %s with %j and %j floating windows are supported: %s', (platform, env, argv, expected) => {
  assert.equal(supportsFloatingWindows(platform, env, ['electron', '.', ...argv]), expected);
});
