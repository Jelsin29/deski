import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const electron = vi.hoisted(() => {
  const registered = [];
  const windows = [];
  const state = { exitCode: undefined };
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

    on() {}

    async loadFile(path) {
      this.loaded = path;
    }
  }
  const app = {
    whenReady: () => Promise.resolve(),
    on() {},
    exit: (code) => (state.exitCode = code),
    quit() {},
    getLocale: () => 'en-US',
    dock: undefined,
  };
  return { registered, windows, state, FakeBrowserWindow, app };
});

vi.mock('electron', () => ({
  app: electron.app,
  BrowserWindow: electron.FakeBrowserWindow,
  nativeTheme: { shouldUseDarkColors: false },
  session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
  ipcMain: { handle: (channel) => electron.registered.push(channel) },
  Tray: class {
    setToolTip() {}

    on() {}
  },
  Menu: { buildFromTemplate: (template) => template },
  nativeImage: { createFromPath: () => ({ setTemplateImage() {}, resize() { return this; } }) },
}));

test('main.ts wires the real Electron members into the app and opens the window', async () => {
  await import('../src/main/main.ts');
  await new Promise((resolve) => setImmediate(resolve));

  const { windows, registered, state } = electron;
  assert.equal(windows.length, 1);
  assert.match(windows[0].loaded, /renderer\/index\.html$/);
  assert.equal(windows[0].options.titleBarStyle, process.platform === 'darwin' ? 'hiddenInset' : 'default');
  assert.ok(registered.includes('backend:health'));
  assert.equal(state.exitCode, undefined);
});
