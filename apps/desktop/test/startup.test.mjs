import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test, vi } from 'vitest';
import { loopbackBackendUrl, startDeski } from '../src/main/startup.ts';

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * A fake Electron that owns everything one boot records, so no state is shared
 * between tests: its windows, registered IPC handlers, app handlers and exits.
 */
function createFakeElectron({ platform, dark, ready, loadFileError, locale = 'en-US' }) {
  const state = {
    trays: [],
    windows: [],
    ipcHandlers: new Map(),
    appHandlers: new Map(),
    exitCodes: [],
    quits: 0,
    dockIcon: undefined,
    permissionRequestHandler: undefined,
    permissionCheckHandler: undefined,
    loadFileError,
  };

  class FakeBrowserWindow {
    static getAllWindows() {
      return state.windows;
    }

    static fromWebContents(contents) {
      return state.windows.find((window) => window.webContents === contents) ?? null;
    }

    constructor(options) {
      this.options = options;
      this.shown = false;
      this.minimized = false;
      this.focused = 0;
      this.destroyed = false;
      this.listeners = new Map();
      this.windowListeners = new Map();
      this.webContents = {
        setWindowOpenHandler: (handler) => (this.openHandler = handler),
        on: (name, handler) => this.listeners.set(name, handler),
      };
      state.windows.push(this);
    }

    once(name, handler) {
      this.readyToShow = { name, handler };
    }

    on(name, handler) {
      this.windowListeners.set(name, handler);
    }

    /** Simulates the user closing the window. */
    close() {
      this.destroyed = true;
      state.windows.splice(state.windows.indexOf(this), 1);
      this.windowListeners.get('closed')?.();
    }

    isDestroyed() {
      return this.destroyed;
    }

    isMinimized() {
      return this.minimized;
    }

    restore() {
      this.minimized = false;
    }

    focus() {
      this.focused += 1;
    }

    show() {
      this.shown = true;
    }

    getBounds() {
      const [x, y] = this.position ?? [100, 50];
      return { x, y, width: 1120, height: 760 };
    }

    setPosition(x, y) {
      this.position = [x, y];
    }

    async loadFile(path) {
      if (state.loadFileError) throw state.loadFileError;
      this.loadedFile = path;
    }
  }

  const electron = {
    app: {
      whenReady: ready,
      on: (name, handler) => state.appHandlers.set(name, handler),
      exit: (code) => state.exitCodes.push(code),
      quit: () => (state.quits += 1),
      getLocale: () => locale,
      dock: platform === 'darwin' ? { setIcon: (icon) => (state.dockIcon = icon) } : undefined,
    },
    BrowserWindow: FakeBrowserWindow,
    nativeTheme: { shouldUseDarkColors: dark },
    session: {
      defaultSession: {
        setPermissionRequestHandler: (handler) => (state.permissionRequestHandler = handler),
        setPermissionCheckHandler: (handler) => (state.permissionCheckHandler = handler),
      },
    },
    ipcMain: { handle: (channel, handler) => state.ipcHandlers.set(channel, handler) },
    Tray: class FakeTray {
      constructor(icon) {
        this.icon = icon;
        this.handlers = new Map();
        this.destroyed = false;
        state.trays.push(this);
      }

      setToolTip(text) {
        this.tooltip = text;
      }

      setContextMenu(menu) {
        this.contextMenu = menu;
      }

      on(name, handler) {
        this.handlers.set(name, handler);
      }

      popUpContextMenu(menu) {
        this.popup = menu;
      }

      destroy() {
        this.destroyed = true;
      }
    },
    Menu: { buildFromTemplate: (template) => ({ template }) },
    nativeImage: {
      createFromPath: (path) => ({ path, resize() { return this; }, setTemplateImage() {} }),
    },
  };
  return { electron, state };
}

/**
 * Starts the main process with the given host inputs and lets startup settle.
 * Returns what this boot recorded; startup failures land in `errors`.
 */
async function boot({
  argv = [],
  platform = 'darwin',
  dark = false,
  env = {},
  fetchImpl = fetch,
  loadFileError,
  locale,
  ready = () => Promise.resolve(),
} = {}) {
  const { electron, state } = createFakeElectron({ platform, dark, ready, loadFileError, locale });
  const errors = [];
  startDeski(electron, {
    argv: ['node', 'main', ...argv],
    platform,
    env,
    fetch: fetchImpl,
    log: { error: (...args) => errors.push(args) },
  });
  await flush();
  return { ...state, state, errors, window: state.windows[0] };
}

// The frame metadata Electron provides for the trusted caller: the bundled
// renderer document, sitting at the top of its frame tree (no parent).
const rendererUrl = pathToFileURL(fileURLToPath(new URL('../src/renderer/index.html', import.meta.url))).href;
const trusted = { senderFrame: { url: rendererUrl, parent: null } };

// --- security policy -----------------------------------------------------

test('opens the window with a locked-down renderer', async () => {
  const { window } = await boot();

  const { contextIsolation, nodeIntegration, sandbox, webviewTag } = window.options.webPreferences;

  assert.deepEqual(
    { contextIsolation, nodeIntegration, sandbox, webviewTag },
    { contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false },
  );
});

test('gives the renderer only the built preload script', async () => {
  const { window } = await boot();

  assert.match(window.options.webPreferences.preload, /preload\/index\.cjs$/);
});

test('loads the bundled renderer page', async () => {
  const { window } = await boot();

  assert.match(window.loadedFile, /renderer\/index\.html$/);
});

test('denies opening new windows from the renderer', async () => {
  const { window } = await boot();

  assert.deepEqual(window.openHandler(), { action: 'deny' });
});

test('prevents the renderer from redirecting away from the page', async () => {
  const { window } = await boot();
  let prevented = false;

  window.listeners.get('will-redirect')({ preventDefault: () => (prevented = true) });

  assert.equal(prevented, true);
});

test.each([
  'https://evil.test/',
  'file:///tmp/other.html',
  `${rendererUrl}#elsewhere`,
  `${rendererUrl}?next=1`,
])('prevents the renderer from navigating to %s', async (url) => {
  const { window } = await boot();
  let prevented = false;

  window.listeners.get('will-navigate')({ url, preventDefault: () => (prevented = true) });

  assert.equal(prevented, true);
});

// `location.reload()` raises will-navigate for the page's own URL. Denying it
// made the language change in Settings do nothing; reloading must stay allowed.
test('lets the renderer reload its own page', async () => {
  const { window } = await boot();
  let prevented = false;

  window.listeners.get('will-navigate')({ url: rendererUrl, preventDefault: () => (prevented = true) });

  assert.equal(prevented, false);
});

test('shifts the window that sent a window:move request from where it is', async () => {
  const { ipcHandlers, window } = await boot();
  const move = (offset) => ipcHandlers.get('window:move')({ ...trusted, sender: window.webContents }, offset);

  await move({ dx: 12, dy: -3 });
  await move({ dx: 5, dy: 5 });

  assert.deepEqual(window.position, [117, 52]);
});

test('ignores a window:move request from contents that belong to no window', async () => {
  const { ipcHandlers, window } = await boot();

  const result = await ipcHandlers.get('window:move')({ ...trusted, sender: {} }, { dx: 1, dy: 2 });

  assert.deepEqual(result, { ok: true, data: undefined });
  assert.equal(window.position, undefined);
});

test('denies every permission request and check', async () => {
  const { permissionRequestHandler, permissionCheckHandler } = await boot();
  const answers = [];

  permissionRequestHandler({}, 'media', (allowed) => answers.push(allowed));

  assert.deepEqual(answers, [false]);
  assert.equal(permissionCheckHandler(), false);
});

test('binds IPC to the exact document the window loaded, at the top-level frame', async () => {
  const { ipcHandlers, window } = await boot({ argv: ['--fake-api'] });
  const foreign = { senderFrame: { url: 'file:///tmp/other.html', parent: null } };

  await assert.rejects(ipcHandlers.get('settings:get')(foreign), /Rejected IPC call on settings:get/);

  const loadedUrl = pathToFileURL(window.loadedFile).href;
  assert.deepEqual(await ipcHandlers.get('settings:get')({ senderFrame: { url: loadedUrl, parent: null } }), {
    ok: true,
    data: { provider: 'openai', model: 'gpt-5' },
  });
});

// --- backend configuration -----------------------------------------------

test.each([
  ['http://localhost:8001', 'http://localhost:8001'],
  ['https://[::1]:8001', 'https://[::1]:8001'],
  ['http://127.0.0.1:8002/', 'http://127.0.0.1:8002'],
])('accepts the configured loopback backend %s', (url, origin) => {
  assert.equal(loopbackBackendUrl(url), origin);
});

test('no configured backend address leaves the default in place', () => {
  assert.equal(loopbackBackendUrl(undefined), undefined);
});

test.each([
  'not a URL', 'https://backend.example.test', 'ftp://localhost',
  'http://name@localhost', 'http://localhost?unexpected=1', 'http://localhost#unexpected',
  'http://localhost?', 'http://localhost#', 'http://localhost:8001/api',
])('refuses the backend address %s without echoing it', (url) => {
  assert.throws(() => loopbackBackendUrl(url), (error) => {
    assert.equal(error.message, 'DESKI_BACKEND_URL must be a loopback HTTP(S) address.');
    return true;
  });
});

test.each([
  'not a URL', 'https://backend.example.test', 'http://localhost:8001/api',
])('an invalid backend address %s opens no window, registers no IPC and logs only the generic reason', async (url) => {
  const { exitCodes, ipcHandlers, windows, errors } = await boot({
    env: { DESKI_BACKEND_URL: url },
    fetchImpl: async () => assert.fail('must reject the configuration before contacting the backend'),
  });

  assert.deepEqual(exitCodes, [1]);
  assert.equal(ipcHandlers.size, 0);
  assert.equal(windows.length, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0][1].message, 'DESKI_BACKEND_URL must be a loopback HTTP(S) address.');
});

test('live mode verifies the backend, sends the profile token, and scrubs it from env', async () => {
  const requests = [];
  const token = 'tok';
  const fetchImpl = async (url, init) => {
    requests.push([url, init.headers.Authorization]);
    if (url.endsWith('/health')) {
      const proof = createHmac('sha256', token)
        .update(`deski-server-proof:${init.headers['X-Deski-Challenge']}`)
        .digest('base64url');
      return Response.json({ status: 'ok' }, { headers: { 'X-Deski-Server-Proof': proof } });
    }
    return Response.json({ provider: 'openai', model: 'm' });
  };
  const env = { DESKI_BACKEND_URL: 'http://127.0.0.1:9999', DESKI_PROFILE_TOKEN: token };
  const { ipcHandlers } = await boot({
    env,
    fetchImpl,
  });

  assert.equal('DESKI_PROFILE_TOKEN' in env, false);

  const result = await ipcHandlers.get('settings:get')(trusted);

  assert.deepEqual(result, { ok: true, data: { provider: 'openai', model: 'm' } });
  assert.deepEqual(requests, [
    ['http://127.0.0.1:9999/api/v1/health', undefined],
    ['http://127.0.0.1:9999/api/v1/settings', 'Bearer tok'],
  ]);
});

test('live mode defaults to the local backend without a token', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push([url, init.headers.Authorization]);
    return Response.json({ provider: 'openai', model: 'm' });
  };
  const { ipcHandlers } = await boot({ fetchImpl });

  await ipcHandlers.get('settings:get')(trusted);

  assert.deepEqual(requests, [['http://127.0.0.1:8000/api/v1/settings', undefined]]);
});

test('--fake-api answers from the built-in stand-in and tells the renderer', async () => {
  const { ipcHandlers, window } = await boot({ argv: ['--fake-api'] });

  assert.deepEqual(window.options.webPreferences.additionalArguments, ['--deski-backend-mode=fake']);
  assert.deepEqual(await ipcHandlers.get('settings:get')(trusted), {
    ok: true,
    data: { provider: 'openai', model: 'gpt-5' },
  });
});

test('live mode tells the renderer it talks to the real backend', async () => {
  const { window } = await boot();

  assert.deepEqual(window.options.webPreferences.additionalArguments, ['--deski-backend-mode=live']);
});

// --- appearance ----------------------------------------------------------

test('shows the window only once it is ready to show', async () => {
  const { window } = await boot();
  assert.equal(window.shown, false);
  assert.equal(window.readyToShow.name, 'ready-to-show');

  window.readyToShow.handler();

  assert.equal(window.shown, true);
});

test('titles the window Deski and gives it the app icon, also in the macOS dock', async () => {
  const { window, dockIcon } = await boot({ platform: 'darwin' });

  assert.equal(window.options.title, 'Deski');
  assert.match(window.options.icon, /assets\/icon\.png$/);
  assert.equal(dockIcon, window.options.icon);
});

test('opens at a size that respects its own minimum', async () => {
  const { window } = await boot();
  const { width, height, minWidth, minHeight } = window.options;

  assert.ok(minWidth <= width && minHeight <= height);
});

test('matches the window background to the system theme so no flash appears before paint', async () => {
  const dark = await boot({ dark: true });
  const light = await boot({ dark: false });

  assert.notEqual(dark.window.options.backgroundColor, light.window.options.backgroundColor);
});

test.each([
  ['darwin', 'hiddenInset'],
  ['linux', 'default'],
  ['win32', 'default'],
])('uses the %s title bar style %s', async (platform, titleBarStyle) => {
  const { window } = await boot({ platform });

  assert.equal(window.options.titleBarStyle, titleBarStyle);
});

// --- lifecycle -----------------------------------------------------------

test('recreates the window on activate once the user closed it', async () => {
  const { appHandlers, windows, window } = await boot();
  window.close();

  appHandlers.get('activate')();
  await flush();

  assert.equal(windows.length, 1);
  assert.notEqual(windows[0], window);
});

test('does not open a second window on activate while one is open', async () => {
  const { appHandlers, windows } = await boot();

  appHandlers.get('activate')();
  await flush();

  assert.equal(windows.length, 1);
});

test('exits with code 1 when the window cannot be recreated on activate', async () => {
  const { state, appHandlers, windows, exitCodes, errors } = await boot();
  state.loadFileError = new Error('gone');
  windows[0].close();

  appHandlers.get('activate')();
  await flush();

  assert.deepEqual(errors, [['Unable to open Deski:', state.loadFileError]]);
  assert.deepEqual(exitCodes, [1]);
});

test('exits with code 1 and logs when startup fails', async () => {
  const failure = new Error('no renderer');

  const { exitCodes, errors } = await boot({ loadFileError: failure });

  assert.deepEqual(exitCodes, [1]);
  assert.deepEqual(errors, [['Unable to open Deski:', failure]]);
});

test('exits with code 1 when Electron never becomes ready', async () => {
  const { exitCodes, windows } = await boot({ ready: () => Promise.reject(new Error('not ready')) });

  assert.deepEqual(exitCodes, [1]);
  assert.equal(windows.length, 0);
});

test('reports startup failures to the console when the host supplies no log', async () => {
  const failure = new Error('no renderer');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { electron } = createFakeElectron({
    platform: 'linux', dark: false, ready: () => Promise.resolve(), loadFileError: failure,
  });

  startDeski(electron, { argv: ['node', 'main'], platform: 'linux', env: {}, fetch });
  await flush();

  assert.deepEqual(logged.mock.calls, [['Unable to open Deski:', failure]]);
});

test.each([
  ['darwin', 0],
  ['linux', 1],
  ['win32', 1],
])('on %s closing all windows quits the app %i time(s)', async (platform, quits) => {
  const booted = await boot({ platform });

  booted.appHandlers.get('window-all-closed')();

  assert.equal(booted.state.quits, quits);
});

// --- tray ----------------------------------------------------------------

test('creates the tray entry with the localized tooltip', async () => {
  const { trays } = await boot({ locale: 'es-AR' });

  assert.equal(trays.length, 1);
  assert.equal(trays[0].tooltip, 'Deski');
  assert.equal(trays[0].contextMenu, undefined);
});

test('the tray icon is the template glyph on macOS and the app icon elsewhere', async () => {
  const mac = await boot({ platform: 'darwin' });
  const win = await boot({ platform: 'win32' });

  assert.match(mac.trays[0].icon.path, /assets\/tray\/trayTemplate\.png$/);
  assert.match(win.trays[0].icon.path, /assets\/icon\.png$/);
});

test('the tray menu is localized', async () => {
  const { trays } = await boot({ platform: 'linux', locale: 'es-419' });

  assert.deepEqual(trays[0].contextMenu.template.map((item) => item.label), ['Abrir Deski', undefined, 'Salir de Deski']);
});

test('activating the tray brings the open window to the front', async () => {
  const { trays, windows, window } = await boot();
  window.minimized = true;

  trays[0].handlers.get('click')();

  assert.equal(windows.length, 1);
  assert.equal(window.minimized, false);
  assert.equal(window.shown, true);
  assert.equal(window.focused, 1);
});

test('activating the tray does not restore a window that is not minimized', async () => {
  const { trays, window } = await boot();

  trays[0].handlers.get('click')();

  assert.equal(window.minimized, false);
  assert.equal(window.focused, 1);
});

test('activating the tray reopens the window the user closed', async () => {
  const { trays, windows, window } = await boot();
  window.close();

  trays[0].handlers.get('click')();
  await flush();

  assert.equal(windows.length, 1);
  assert.notEqual(windows[0], window);
});

test('quitting from the tray quits the app', async () => {
  const { trays, state } = await boot({ platform: 'linux' });

  trays[0].contextMenu.template[2].click();

  assert.equal(state.quits, 1);
});

test('removes the tray entry when the app is about to quit', async () => {
  const { appHandlers, trays } = await boot();

  appHandlers.get('will-quit')();

  assert.equal(trays[0].destroyed, true);
});

test('a window that cannot reopen from the tray is reported and exits', async () => {
  const { state, trays, windows, exitCodes, errors } = await boot();
  state.loadFileError = new Error('gone');
  windows[0].close();

  trays[0].handlers.get('click')();
  await flush();

  assert.deepEqual(exitCodes, [1]);
  assert.equal(errors.length, 1);
});
