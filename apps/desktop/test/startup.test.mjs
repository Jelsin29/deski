import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test, vi } from 'vitest';
import { startDeski } from '../src/main/startup.ts';

// Everything the fake Electron records during one boot of src/main/main.ts.
let electron;
const ipcHandlers = new Map();
const windows = [];

class FakeBrowserWindow {
  static getAllWindows() {
    return windows;
  }

  constructor(options) {
    this.options = options;
    this.shown = false;
    this.listeners = new Map();
    this.webContents = {
      setWindowOpenHandler: (handler) => (this.openHandler = handler),
      on: (name, handler) => this.listeners.set(name, handler),
    };
    windows.push(this);
  }

  once(name, handler) {
    this.readyToShow = { name, handler };
  }

  show() {
    this.shown = true;
  }

  async loadFile(path) {
    if (electron.loadFileError) throw electron.loadFileError;
    this.loadedFile = path;
  }
}

const app = {
  whenReady: () => electron.ready(),
  on: (name, handler) => electron.appHandlers.set(name, handler),
  exit: (code) => electron.exitCodes.push(code),
  quit: () => (electron.quits += 1),
};
const nativeTheme = {
  get shouldUseDarkColors() {
    return electron.dark;
  },
};
const session = {
  defaultSession: {
    setPermissionRequestHandler: (handler) => (electron.permissionRequestHandler = handler),
    setPermissionCheckHandler: (handler) => (electron.permissionCheckHandler = handler),
  },
};
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** Starts the main process with the given host inputs and lets startup settle. */
async function boot({ argv = [], platform = 'darwin', dark = false, env = {}, fetchImpl = fetch, loadFileError, ready = () => Promise.resolve() } = {}) {
  electron = {
    dark,
    loadFileError,
    ready,
    appHandlers: new Map(),
    exitCodes: [],
    quits: 0,
    dock: { icon: undefined },
  };
  app.dock = platform === 'darwin' ? { setIcon: (icon) => (electron.dock.icon = icon) } : undefined;
  windows.length = 0;
  ipcHandlers.clear();

  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    startDeski(
      { app, BrowserWindow: FakeBrowserWindow, nativeTheme, session, ipcMain: { handle: (channel, handler) => ipcHandlers.set(channel, handler) } },
      { argv: ['node', 'main', ...argv], platform, env, fetch: fetchImpl },
    );
    await flush();
    electron.errors = errors.mock.calls;
  } finally {
    errors.mockRestore();
  }
  return electron;
}

// The frame metadata Electron provides for the trusted caller: the bundled
// renderer document, sitting at the top of its frame tree (no parent).
const rendererUrl = pathToFileURL(fileURLToPath(new URL('../src/renderer/index.html', import.meta.url))).href;
const trusted = { senderFrame: { url: rendererUrl, parent: null } };

test('opens a locked-down window on macOS in live mode and denies permissions', async () => {
  const state = await boot({ dark: true });
  const [window] = windows;

  assert.equal(windows.length, 1);
  assert.match(window.loadedFile, /renderer\/index\.html$/);
  const { webPreferences, ...options } = window.options;
  assert.deepEqual(options, {
    width: 1120, height: 760, minWidth: 720, minHeight: 520, title: 'Deski',
    icon: options.icon, show: false, backgroundColor: '#17171a', titleBarStyle: 'hiddenInset',
  });
  assert.match(options.icon, /assets\/icon\.png$/);
  assert.equal(state.dock.icon, options.icon);
  assert.match(webPreferences.preload, /preload\/index\.cjs$/);
  assert.deepEqual(
    { ...webPreferences, preload: undefined },
    {
      preload: undefined,
      additionalArguments: ['--deski-backend-mode=live'],
      contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false,
    },
  );

  assert.equal(window.shown, false);
  window.readyToShow.handler();
  assert.equal(window.shown, true);
  assert.equal(window.readyToShow.name, 'ready-to-show');
  assert.deepEqual(window.openHandler(), { action: 'deny' });
  for (const name of ['will-navigate', 'will-redirect']) {
    let prevented = false;
    window.listeners.get(name)({ preventDefault: () => (prevented = true) });
    assert.equal(prevented, true, name);
  }

  const answers = [];
  state.permissionRequestHandler({}, 'media', (allowed) => answers.push(allowed));
  assert.deepEqual(answers, [false]);
  assert.equal(state.permissionCheckHandler(), false);
});

test.each([
  ['http://localhost:8001', 'http://localhost:8001'],
  ['https://[::1]:8001', 'https://[::1]:8001'],
  ['http://127.0.0.1:8002/', 'http://127.0.0.1:8002'],
])('accepts the configured loopback backend %s', async (url, base) => {
  const requested = [];
  const state = await boot({ env: { DESKI_BACKEND_URL: url }, fetchImpl: async (target) => {
    requested.push(target);
    return Response.json({ status: 'ok' });
  } });

  assert.deepEqual(await ipcHandlers.get('backend:health')(trusted), { ok: true, data: { status: 'ok' } });
  assert.deepEqual(requested, [`${base}/api/v1/health`]);
  assert.deepEqual(state.exitCodes, []);
});

test.each([
  'not a URL', 'https://backend.example.test', 'ftp://localhost',
  'http://name@localhost', 'http://localhost?unexpected=1', 'http://localhost#unexpected',
  'http://localhost?', 'http://localhost#', 'http://localhost:8001/api',
])('rejects an invalid backend URL without opening a window or logging it: %s', async (url) => {
  const state = await boot({ env: { DESKI_BACKEND_URL: url }, fetchImpl: async () => {
    assert.fail('must reject the configuration before contacting the backend');
  } });

  assert.deepEqual(state.exitCodes, [1]);
  assert.equal(ipcHandlers.size, 0);
  assert.equal(windows.length, 0);
  assert.equal(state.errors.length, 1);
  assert.equal(state.errors[0][1].message, 'DESKI_BACKEND_URL must be a loopback HTTP(S) address.');
});

test('uses a light background and the default title bar outside macOS', async () => {
  const state = await boot({ platform: 'linux' });
  const [window] = windows;

  assert.equal(window.options.backgroundColor, '#ffffff');
  assert.equal(window.options.titleBarStyle, 'default');
  assert.equal(state.exitCodes.length, 0);
});

test('binds IPC to the exact document the window loaded, at the top-level frame', async () => {
  await boot({ argv: ['--fake-api'] });

  // A different file:// page, even at the top level, may not call the bridge.
  const foreign = { senderFrame: { url: 'file:///tmp/other.html', parent: null } };
  await assert.rejects(ipcHandlers.get('settings:get')(foreign), /Rejected IPC call on settings:get/);

  // The window's own loaded document, at its top-level frame, may.
  const loadedUrl = pathToFileURL(windows[0].loadedFile).href;
  assert.deepEqual(await ipcHandlers.get('settings:get')({ senderFrame: { url: loadedUrl, parent: null } }), {
    ok: true,
    data: { provider: 'openai', model: 'gpt-5' },
  });
});

test('live mode calls the configured backend with the profile token', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push([url, init.headers.Authorization]);
    return Response.json({ provider: 'openai', model: 'm' });
  };
  await boot({ env: { DESKI_BACKEND_URL: 'http://127.0.0.1:9999', DESKI_PROFILE_TOKEN: 'tok' }, fetchImpl });

  const result = await ipcHandlers.get('settings:get')(trusted);

  assert.deepEqual(result, { ok: true, data: { provider: 'openai', model: 'm' } });
  assert.deepEqual(requests, [['http://127.0.0.1:9999/api/v1/settings', 'Bearer tok']]);
});

test('live mode defaults to the local backend without a token', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push([url, init.headers.Authorization]);
    return Response.json({ provider: 'openai', model: 'm' });
  };
  await boot({ fetchImpl });

  await ipcHandlers.get('settings:get')(trusted);

  assert.deepEqual(requests, [['http://127.0.0.1:8000/api/v1/settings', undefined]]);
});

test('--fake-api answers from the built-in stand-in and tells the renderer', async () => {
  await boot({ argv: ['--fake-api'] });

  assert.deepEqual(windows[0].options.webPreferences.additionalArguments, ['--deski-backend-mode=fake']);
  assert.deepEqual(await ipcHandlers.get('settings:get')(trusted), {
    ok: true,
    data: { provider: 'openai', model: 'gpt-5' },
  });
});

test('recreates the window on activate only when none is open', async () => {
  const state = await boot();
  const activate = state.appHandlers.get('activate');

  activate();
  await flush();
  assert.equal(windows.length, 1);

  windows.length = 0;
  activate();
  await flush();
  assert.equal(windows.length, 1);
  assert.equal(state.exitCodes.length, 0);
});

test('exits with code 1 when the window cannot be recreated on activate', async () => {
  const state = await boot();
  state.loadFileError = new Error('gone');
  windows.length = 0;
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

  state.appHandlers.get('activate')();
  await flush();
  const logged = errors.mock.calls;
  errors.mockRestore();

  assert.deepEqual(logged, [['Unable to open Deski:', state.loadFileError]]);
  assert.deepEqual(state.exitCodes, [1]);
});

test('exits with code 1 and logs when startup fails', async () => {
  const failure = new Error('no renderer');
  const state = await boot({ loadFileError: failure });

  assert.deepEqual(state.exitCodes, [1]);
  assert.deepEqual(state.errors, [['Unable to open Deski:', failure]]);
});

test('exits with code 1 when Electron never becomes ready', async () => {
  const failure = new Error('not ready');
  const state = await boot({ ready: () => Promise.reject(failure) });

  assert.deepEqual(state.exitCodes, [1]);
  assert.equal(windows.length, 0);
});

test('quits when all windows close, except on macOS', async () => {
  const mac = await boot({ platform: 'darwin' });
  mac.appHandlers.get('window-all-closed')();
  assert.equal(mac.quits, 0);

  const linux = await boot({ platform: 'linux' });
  linux.appHandlers.get('window-all-closed')();
  assert.equal(linux.quits, 1);
});
