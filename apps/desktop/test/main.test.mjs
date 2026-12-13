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
      this.webContents = { setWindowOpenHandler() {}, on() {}, send() {} };
      windows.push(this);
    }

    once() {}

    on() {}

    showInactive() {}

    setVisibleOnAllWorkspaces() {}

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
    getPath: () => '/nonexistent/deski-main-test',
    getAppPath: () => '/nonexistent/deski-main-test/app',
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    getLoginItemSettings: () => ({ openAtLogin: false }),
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
  // Every Tray member tray.ts calls: Linux attaches the menu with setContextMenu,
  // so a partial fake fails only on Linux hosts such as CI.
  Tray: class {
    setToolTip() {}

    setContextMenu() {}

    popUpContextMenu() {}

    destroy() {}

    on() {}
  },
  globalShortcut: { register: () => true, unregister() {}, unregisterAll() {} },
  screen: {
    getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } }],
    getPrimaryDisplay: () => ({ id: 1 }),
    getDisplayMatching: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
    on() {},
  },
  Menu: { buildFromTemplate: (template) => template },
  nativeImage: { createFromPath: () => ({ setTemplateImage() {}, resize() { return this; } }) },
}));

test('main.ts wires the real Electron members into the app and opens the window', async () => {
  await import('../src/main/main.ts');
  await new Promise((resolve) => setImmediate(resolve));

  const { windows, registered, state } = electron;
  assert.equal(windows.length, 2, 'the full window and the floating dot');
  assert.match(windows[0].loaded, /renderer\/index\.html$/);
  assert.equal(windows[0].options.titleBarStyle, process.platform === 'darwin' ? 'hiddenInset' : 'default');
  assert.ok(registered.includes('backend:health'));
  assert.equal(state.exitCode, undefined);
});
