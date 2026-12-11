import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

const registered = [];
const windows = [];
let exitCode;
class FakeBrowserWindow {
  static getAllWindows() {
    return windows;
  }

  constructor(options) {
    this.options = options;
    this.webContents = { setWindowOpenHandler() {}, on() {} };
    windows.push(this);
  }

  once() {}

  async loadFile(path) {
    this.loaded = path;
  }
}
const app = {
  whenReady: () => Promise.resolve(),
  on() {},
  exit: (code) => (exitCode = code),
  quit() {},
  dock: undefined,
};
mock.module('electron', {
  namedExports: {
    app,
    BrowserWindow: FakeBrowserWindow,
    nativeTheme: { shouldUseDarkColors: false },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    ipcMain: { handle: (channel) => registered.push(channel) },
  },
});

test('main.ts wires the real Electron members into the app and opens the window', async () => {
  await import('../src/main/main.ts');
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(windows.length, 1);
  assert.match(windows[0].loaded, /renderer\/index\.html$/);
  assert.equal(windows[0].options.titleBarStyle, process.platform === 'darwin' ? 'hiddenInset' : 'default');
  assert.equal(registered.length, 10);
  assert.equal(exitCode, undefined);
});
