import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createLaunchAtLogin } from '../src/main/login-item.ts';

function setup({ platform = 'darwin', env = { HOME: '/home/ana' }, isPackaged = true, files = new Set(), openAtLogin = false, failWith } = {}) {
  const calls = { queried: [], set: [], mkdirs: [], written: [], removed: [], logged: [] };
  const app = {
    getLoginItemSettings: (query) => {
      calls.queried.push(query);
      return { openAtLogin };
    },
    setLoginItemSettings: (settings) => {
      if (failWith) throw failWith;
      calls.set.push(settings);
    },
  };
  const fs = {
    existsSync: (path) => files.has(path),
    mkdirSync: (path, options) => {
      if (failWith) throw failWith;
      calls.mkdirs.push([path, options]);
    },
    writeFileSync: (path, text, encoding) => {
      calls.written.push([path, text, encoding]);
      files.add(path);
    },
    rmSync: (path, options) => {
      if (failWith) throw failWith;
      calls.removed.push([path, options]);
      files.delete(path);
    },
  };
  const launch = createLaunchAtLogin({
    app,
    platform,
    env,
    fs,
    execPath: '/opt/Deski/deski',
    appPath: '/src/deski/apps/desktop',
    isPackaged,
    log: { error: (...args) => calls.logged.push(args) },
  });
  return { launch, calls, files };
}

test('on macOS it reads and writes the login item through Electron', () => {
  const { launch, calls } = setup({ openAtLogin: true });

  assert.equal(launch.isEnabled(), true);
  launch.setEnabled(false);
  launch.setEnabled(true);

  assert.deepEqual(calls.queried, [{}]);
  assert.deepEqual(calls.set, [{ openAtLogin: false }, { openAtLogin: true }]);
});

test('on Windows the login item names the executable, and the app folder while it is not packaged', () => {
  const packaged = setup({ platform: 'win32', isPackaged: true });
  const dev = setup({ platform: 'win32', isPackaged: false });

  packaged.launch.setEnabled(true);
  dev.launch.setEnabled(true);
  dev.launch.isEnabled();

  assert.deepEqual(packaged.calls.set, [{ openAtLogin: true, path: '/opt/Deski/deski', args: [] }]);
  assert.deepEqual(dev.calls.set, [{ openAtLogin: true, path: '/opt/Deski/deski', args: ['/src/deski/apps/desktop'] }]);
  assert.deepEqual(dev.calls.queried, [{ path: '/opt/Deski/deski', args: ['/src/deski/apps/desktop'] }]);
});

test('a login item Electron refuses to change is reported, not fatal', () => {
  const failure = new Error('denied');
  const { launch, calls } = setup({ failWith: failure });

  launch.setEnabled(true);

  assert.deepEqual(calls.logged, [['Unable to change launch at login:', failure]]);
});

const ENTRY = '/home/ana/.config/autostart/deski.desktop';

test('on Linux enabling writes an XDG autostart entry that starts the packaged app', () => {
  const { launch, calls } = setup({ platform: 'linux' });

  assert.equal(launch.isEnabled(), false);
  launch.setEnabled(true);

  assert.deepEqual(calls.mkdirs, [['/home/ana/.config/autostart', { recursive: true }]]);
  assert.deepEqual(calls.written, [[ENTRY, [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Deski',
    'Exec="/opt/Deski/deski"',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n'), 'utf8']]);
  assert.equal(launch.isEnabled(), true);
});

test('on Linux an unpackaged app starts through Electron with the app folder, quoted for the Exec key', () => {
  const { launch, calls } = setup({ platform: 'linux', isPackaged: false });

  launch.setEnabled(true);

  assert.match(calls.written[0][1], /^Exec="\/opt\/Deski\/deski" "\/src\/deski\/apps\/desktop"$/m);
});

test('the Exec key escapes what the desktop entry specification reserves', () => {
  const calls = [];
  const launch = createLaunchAtLogin({
    app: {},
    platform: 'linux',
    env: { HOME: '/home/ana' },
    fs: { existsSync: () => false, mkdirSync() {}, writeFileSync: (_path, text) => calls.push(text), rmSync() {} },
    execPath: '/opt/My "Deski" $HOME/`x`\\100%/deski',
    appPath: '',
    isPackaged: true,
    log: { error() {} },
  });

  launch.setEnabled(true);

  assert.match(calls[0], /^Exec="\/opt\/My \\"Deski\\" \\\$HOME\/\\`x\\`\\\\100%%\/deski"$/m);
});

test('on Linux disabling removes the entry, and disabling twice is fine', () => {
  const { launch, calls } = setup({ platform: 'linux', files: new Set([ENTRY]) });

  assert.equal(launch.isEnabled(), true);
  launch.setEnabled(false);
  launch.setEnabled(false);

  assert.deepEqual(calls.removed, [[ENTRY, { force: true }], [ENTRY, { force: true }]]);
  assert.equal(launch.isEnabled(), false);
});

test('on Linux the autostart folder follows XDG_CONFIG_HOME', () => {
  const { launch, calls } = setup({ platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg', HOME: '/home/ana' } });

  launch.setEnabled(true);

  assert.equal(calls.written[0][0], '/cfg/autostart/deski.desktop');
});

test('on Linux with no config folder to name, launch at login is reported as unavailable and stays off', () => {
  const { launch, calls } = setup({ platform: 'linux', env: {} });

  assert.equal(launch.isEnabled(), false);
  launch.setEnabled(true);

  assert.deepEqual(calls.written, []);
  assert.deepEqual(calls.logged, [['Unable to change launch at login: no config folder (set HOME or XDG_CONFIG_HOME).']]);
});

test('on Linux a failed write or removal is reported and leaves the entry as it was', () => {
  const failure = new Error('read-only');
  const enable = setup({ platform: 'linux', failWith: failure });
  const disable = setup({ platform: 'linux', files: new Set([ENTRY]), failWith: failure });

  enable.launch.setEnabled(true);
  disable.launch.setEnabled(false);

  assert.deepEqual(enable.calls.logged, [['Unable to change launch at login:', failure]]);
  assert.deepEqual(disable.calls.logged, [['Unable to change launch at login:', failure]]);
  assert.equal(enable.launch.isEnabled(), false);
  assert.equal(disable.launch.isEnabled(), true);
});
