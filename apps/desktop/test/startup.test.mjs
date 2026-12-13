import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test, vi } from 'vitest';
import { loopbackBackendUrl, startDeski } from '../src/main/startup.ts';

/** The default backend: nothing listens, so no test ever reaches a real server. */
const unreachableBackend = async () => {
  throw new TypeError('fetch failed');
};

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * A fake Electron that owns everything one boot records, so no state is shared
 * between tests: its windows, registered IPC handlers, app handlers and exits.
 */
function createFakeElectron({ platform, dark, ready, loadFileError, dotLoadError, locale = 'en-US', displays, shortcutTaken = false, takenShortcuts = [], lockAvailable = true, loginItem = { openAtLogin: false }, packaged = false }) {
  const state = {
    trays: [],
    shortcuts: [],
    shortcutsReleased: [],
    shortcutsCleared: 0,
    loginItemSets: [],
    loginItemQueries: [],
    lockRequests: 0,
    lockReleases: 0,
    relaunches: [],
    screenHandlers: new Map(),
    windows: [],
    ipcHandlers: new Map(),
    appHandlers: new Map(),
    exitCodes: [],
    quits: 0,
    dockIcon: undefined,
    permissionRequestHandler: undefined,
    permissionCheckHandler: undefined,
    loadFileError,
    dotLoadError,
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
      this.hidden = 0;
      this.inactiveShows = 0;
      this.sent = [];
      this.focusedNow = false;
      this.bounds = { x: options.x ?? 100, y: options.y ?? 50, width: options.width, height: options.height };
      this.webContents = {
        setWindowOpenHandler: (handler) => (this.openHandler = handler),
        on: (name, handler) => this.listeners.set(name, handler),
        send: (channel, payload) => this.sent.push([channel, payload]),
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
      this.visibleNow = true;
    }

    isVisible() {
      return this.visibleNow === true;
    }

    getBounds() {
      return this.bounds;
    }

    setPosition(x, y) {
      this.position = [x, y];
      this.bounds = { ...this.bounds, x, y };
    }

    setBounds(bounds) {
      this.bounds = bounds;
    }

    isFocused() {
      return this.focusedNow;
    }

    showInactive() {
      this.inactiveShows += 1;
      this.visibleNow = true;
    }

    hide() {
      this.hidden += 1;
      this.visibleNow = false;
    }

    setVisibleOnAllWorkspaces(...args) {
      this.workspaces = args;
    }

    async loadFile(path) {
      if (state.loadFileError) throw state.loadFileError;
      await state.loadGate;
      if (state.dotLoadError && this.options.webPreferences.additionalArguments.includes('--deski-window-mode=dot')) {
        throw state.dotLoadError;
      }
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
      getPath: (name) => `/userData/${name}`,
      getAppPath: () => '/app',
      isPackaged: packaged,
      requestSingleInstanceLock: () => {
        state.lockRequests += 1;
        return lockAvailable;
      },
      releaseSingleInstanceLock: () => {
        state.lockReleases += 1;
      },
      relaunch: (options) => state.relaunches.push(options),
      getLoginItemSettings: (query) => {
        state.loginItemQueries.push(query);
        return loginItem;
      },
      setLoginItemSettings: (settings) => state.loginItemSets.push(settings),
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
    globalShortcut: {
      register: (accelerator, handler) => {
        if (shortcutTaken === 'throw') throw new Error('invalid');
        if (takenShortcuts.includes(accelerator)) return false;
        state.shortcuts.push([accelerator, handler]);
        return !shortcutTaken;
      },
      unregister: (accelerator) => state.shortcutsReleased.push(accelerator),
      unregisterAll: () => (state.shortcutsCleared += 1),
    },
    screen: {
      getCursorScreenPoint: () => ({ x: 700, y: 400 }),
      getDisplayNearestPoint: () => displays[0],
      getAllDisplays: () => displays,
      getPrimaryDisplay: () => displays[0],
      getDisplayMatching: (bounds) => displays.find(({ workArea: a }) => bounds.x >= a.x && bounds.x < a.x + a.width) ?? displays[0],
      on: (name, handler) => state.screenHandlers.set(name, handler),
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
  fetchImpl = unreachableBackend,
  loadFileError,
  dotLoadError,
  locale,
  shortcutTaken,
  takenShortcuts,
  lockAvailable,
  loginItem,
  packaged,
  files = {},
  displays = DISPLAYS,
  ready = () => Promise.resolve(),
  loadGate,
} = {}) {
  const { electron, state } = createFakeElectron({ platform, dark, ready, loadFileError, dotLoadError, locale, displays, shortcutTaken, takenShortcuts, lockAvailable, loginItem, packaged });
  state.loadGate = loadGate;
  const errors = [];
  const written = [];
  const made = [];
  const fs = {
    readFileSync: (path) => {
      if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files[path];
    },
    writeFileSync: (path, text) => {
      files[path] = text;
      written.push([path, text]);
    },
    existsSync: (path) => path in files,
    mkdirSync: (path) => made.push(path),
    rmSync: (path) => delete files[path],
  };
  startDeski(electron, {
    argv: ['node', 'main', ...argv],
    platform,
    env,
    fetch: fetchImpl,
    fs,
    execPath: '/opt/Deski/deski',
    log: { error: (...args) => errors.push(args) },
  });
  await flush();
  const fullWindows = () => state.windows.filter((window) => window.options.webPreferences.additionalArguments.includes('--deski-window-mode=full'));
  const inMode = (mode) => state.windows.find((window) => window.options.webPreferences.additionalArguments.includes(`--deski-window-mode=${mode}`));
  const dotWindow = () => inMode('dot');
  const panelWindow = () => inMode('panel');
  return { ...state, state, errors, files, written, made, fullWindows, dotWindow, panelWindow, window: fullWindows()[0] };
}

/** A launch followed by the user opening the full window, which a launch no longer does by itself. */
async function bootFull(options) {
  const booted = await boot(options);
  booted.appHandlers.get('activate')();
  await flush();
  return { ...booted, window: booted.fullWindows()[0] };
}

const DISPLAYS = [
  { id: 1, workArea: { x: 0, y: 25, width: 1440, height: 875 } },
  { id: 2, workArea: { x: 1440, y: 0, width: 1920, height: 1080 } },
];
const DOT_FILE = '/userData/userData/dot.json';

// The frame metadata Electron provides for the trusted caller: the bundled
// renderer document, sitting at the top of its frame tree (no parent).
const rendererUrl = pathToFileURL(fileURLToPath(new URL('../src/renderer/index.html', import.meta.url))).href;
const trusted = { senderFrame: { url: rendererUrl, parent: null } };

// --- security policy -----------------------------------------------------

test('opens the window with a locked-down renderer', async () => {
  const { window } = await bootFull();

  const { contextIsolation, nodeIntegration, sandbox, webviewTag } = window.options.webPreferences;

  assert.deepEqual(
    { contextIsolation, nodeIntegration, sandbox, webviewTag },
    { contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false },
  );
});

test('gives the renderer only the built preload script', async () => {
  const { window } = await bootFull();

  assert.match(window.options.webPreferences.preload, /preload\/index\.cjs$/);
});

test('loads the bundled renderer page', async () => {
  const { window } = await bootFull();

  assert.match(window.loadedFile, /renderer\/index\.html$/);
});

test('denies opening new windows from the renderer', async () => {
  const { window } = await bootFull();

  assert.deepEqual(window.openHandler(), { action: 'deny' });
});

test('prevents the renderer from redirecting away from the page', async () => {
  const { window } = await bootFull();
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
  const { window } = await bootFull();
  let prevented = false;

  window.listeners.get('will-navigate')({ url, preventDefault: () => (prevented = true) });

  assert.equal(prevented, true);
});

// `location.reload()` raises will-navigate for the page's own URL. Denying it
// made the language change in Settings do nothing; reloading must stay allowed.
test('lets the renderer reload its own page', async () => {
  const { window } = await bootFull();
  let prevented = false;

  window.listeners.get('will-navigate')({ url: rendererUrl, preventDefault: () => (prevented = true) });

  assert.equal(prevented, false);
});

test('shifts the window that sent a window:move request from where it is', async () => {
  const { ipcHandlers, window } = await bootFull();
  const move = (offset) => ipcHandlers.get('window:move')({ ...trusted, sender: window.webContents }, offset);

  await move({ dx: 12, dy: -3 });
  await move({ dx: 5, dy: 5 });

  assert.deepEqual(window.position, [117, 52]);
});

test('ignores a window:move request from contents that belong to no window', async () => {
  const { ipcHandlers, window } = await bootFull();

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
  const { ipcHandlers, window } = await bootFull({ argv: ['--fake-api'] });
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
  // The first health request is the dot's own check at launch.
  assert.deepEqual(requests, [
    ['http://127.0.0.1:9999/api/v1/health', undefined],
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

  // The health request is the dot's own check at launch.
  assert.deepEqual(requests, [
    ['http://127.0.0.1:8000/api/v1/health', undefined],
    ['http://127.0.0.1:8000/api/v1/settings', undefined],
  ]);
});

test('--fake-api answers from the built-in stand-in and tells the renderer', async () => {
  const { ipcHandlers, window } = await bootFull({ argv: ['--fake-api'] });

  assert.deepEqual(window.options.webPreferences.additionalArguments, ['--deski-backend-mode=fake', '--deski-window-mode=full', '--deski-shortcut=Alt+Space']);
  assert.deepEqual(await ipcHandlers.get('settings:get')(trusted), {
    ok: true,
    data: { provider: 'openai', model: 'gpt-5' },
  });
});

test('live mode tells the renderer it talks to the real backend', async () => {
  const { window } = await bootFull();

  assert.deepEqual(window.options.webPreferences.additionalArguments, ['--deski-backend-mode=live', '--deski-window-mode=full', '--deski-shortcut=Alt+Space']);
});

// --- appearance ----------------------------------------------------------

test('shows the window only once it is ready to show', async () => {
  const { window } = await bootFull();
  assert.equal(window.shown, false);
  assert.equal(window.readyToShow.name, 'ready-to-show');

  window.readyToShow.handler();

  assert.equal(window.shown, true);
});

test('titles the window Deski and gives it the app icon, also in the macOS dock', async () => {
  const { window, dockIcon } = await bootFull({ platform: 'darwin' });

  assert.equal(window.options.title, 'Deski');
  assert.match(window.options.icon, /assets\/icon\.png$/);
  assert.equal(dockIcon, window.options.icon);
});

test('opens at a size that respects its own minimum', async () => {
  const { window } = await bootFull();
  const { width, height, minWidth, minHeight } = window.options;

  assert.ok(minWidth <= width && minHeight <= height);
});

test('matches the window background to the system theme so no flash appears before paint', async () => {
  const dark = await bootFull({ dark: true });
  const light = await bootFull({ dark: false });

  assert.notEqual(dark.window.options.backgroundColor, light.window.options.backgroundColor);
});

test.each([
  ['darwin', 'hiddenInset'],
  ['linux', 'default'],
  ['win32', 'default'],
])('uses the %s title bar style %s', async (platform, titleBarStyle) => {
  const { window } = await bootFull({ platform });

  assert.equal(window.options.titleBarStyle, titleBarStyle);
});

// --- launch: only the dot and the tray ------------------------------------

test('a launch where the dot opens shows only the dot and the tray', async () => {
  const { fullWindows, dotWindow, trays, errors } = await boot({ argv: ['--fake-api'] });

  assert.equal(fullWindows().length, 0);
  assert.equal(dotWindow().visibleNow, true);
  assert.equal(trays.length, 1);
  assert.deepEqual(errors, []);
});

test.each(['darwin', 'win32'])('a launch with the dot hidden shows nothing but the tray on %s', async (platform) => {
  const files = { [DOT_FILE]: JSON.stringify({ hidden: true }) };

  const { fullWindows, dotWindow, panelWindow, trays, shortcuts, state } = await boot({ platform, files, argv: ['--fake-api'] });

  assert.equal(fullWindows().length, 0);
  assert.notEqual(dotWindow().visibleNow, true);
  assert.equal(panelWindow(), undefined);
  assert.equal(trays.length, 1);
  assert.equal(shortcuts.length, 1);
  assert.equal(state.quits, 0);
});

test('a launch on Linux with the dot hidden opens the full window: trays are not guaranteed there', async () => {
  const files = { [DOT_FILE]: JSON.stringify({ hidden: true }) };

  const { fullWindows } = await boot({ platform: 'linux', files, argv: ['--fake-api'] });

  assert.equal(fullWindows().length, 1);
});

test('a launch where the dot is unavailable opens the full window', async () => {
  const { fullWindows } = await boot(wayland);

  assert.equal(fullWindows().length, 1);
});

test('the full window opens from the tray, and only once', async () => {
  const { trays, fullWindows } = await boot({ platform: 'linux', argv: ['--fake-api'] });

  trays[0].contextMenu.template[1].click();
  await flush();
  trays[0].contextMenu.template[1].click();
  await flush();

  assert.equal(fullWindows().length, 1);
  assert.equal(fullWindows()[0].focused, 1);
});

test('a Dock click opens the full window that the launch did not', async () => {
  const { appHandlers, fullWindows } = await boot({ argv: ['--fake-api'] });

  appHandlers.get('activate')();
  await flush();

  assert.equal(fullWindows().length, 1);
});

test('the panel expands into a full window that was never opened, on that chat', async () => {
  const { call, fullWindows, panelWindow } = await withPanel();
  assert.equal(fullWindows().length, 0);

  await call('panel:expand', { chatId: 'chat-9' });
  await flush();

  assert.equal(fullWindows().length, 1);
  assert.equal(panelWindow().visibleNow, false);
  assert.deepEqual(fullWindows()[0].sent.at(-1), ['chat:open', 'chat-9']);
});

test('the panel header actions and replies work while no full window exists', async () => {
  const { call, fullWindows, dotWindow, panelWindow, state } = await withPanel();

  assert.deepEqual(await call('dot:set-visibility', { visible: false }), { ok: true, data: { visible: false } });
  await call('panel:hide');
  await call('app:locale', { locale: 'es' });

  assert.equal(dotWindow().visibleNow, false);
  assert.equal(panelWindow().visibleNow, false);
  assert.equal(fullWindows().length, 0);
  assert.equal(state.quits, 0);
});

// --- lifecycle -----------------------------------------------------------

test('recreates the window on activate once the user closed it', async () => {
  const { appHandlers, fullWindows, window } = await bootFull();
  window.close();

  appHandlers.get('activate')();
  await flush();

  assert.equal(fullWindows().length, 1);
  assert.notEqual(fullWindows()[0], window);
});

test('does not open a second window on activate while one is open', async () => {
  const { appHandlers, fullWindows } = await boot();

  appHandlers.get('activate')();
  await flush();

  assert.equal(fullWindows().length, 1);
});

test('exits with code 1 when the window cannot be recreated on activate', async () => {
  const { state, appHandlers, window, exitCodes, errors } = await bootFull();
  state.loadFileError = new Error('gone');
  window.close();

  appHandlers.get('activate')();
  await flush();

  assert.deepEqual(errors, [['Unable to open Deski:', state.loadFileError]]);
  assert.deepEqual(exitCodes, [1]);
});

test('exits with code 1 and logs when startup fails', async () => {
  const failure = new Error('no renderer');

  const { exitCodes, errors } = await boot({ loadFileError: failure });

  // The dot fails first and the launch falls back to the full window, which fails too.
  assert.deepEqual(exitCodes, [1]);
  assert.deepEqual(errors, [['Unable to open the floating dot:', failure], ['Unable to open Deski:', failure]]);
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
    platform: 'linux', dark: false, ready: () => Promise.resolve(), loadFileError: failure, displays: DISPLAYS,
  });

  startDeski(electron, { argv: ['node', 'main'], platform: 'linux', env: {}, fetch, fs: { readFileSync() { throw new Error('none'); }, writeFileSync() {} } });
  await flush();

  assert.deepEqual(logged.mock.calls, [['Unable to open the floating dot:', failure], ['Unable to open Deski:', failure]]);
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

  assert.deepEqual(trays[0].contextMenu.template.map((item) => item.label), ['Abrir', 'Abrir ventana completa', 'Ocultar el punto', undefined, 'Abrir al iniciar sesión', undefined, 'Salir de Deski']);
});

test('opening the full window from the tray menu brings the open window to the front', async () => {
  const { trays, fullWindows, window } = await bootFull({ platform: 'linux' });
  window.minimized = true;

  trays[0].contextMenu.template[1].click();

  assert.equal(fullWindows().length, 1);
  assert.equal(window.minimized, false);
  assert.equal(window.shown, true);
  assert.equal(window.focused, 1);
});

test('opening the full window from the tray menu does not restore a window that is not minimized', async () => {
  const { trays, window } = await bootFull({ platform: 'linux' });

  trays[0].contextMenu.template[1].click();

  assert.equal(window.minimized, false);
  assert.equal(window.focused, 1);
});

test('the tray menu reopens the full window the user closed', async () => {
  const { trays, fullWindows, window } = await bootFull({ platform: 'linux' });
  window.close();

  trays[0].contextMenu.template[1].click();
  await flush();

  assert.equal(fullWindows().length, 1);
  assert.notEqual(fullWindows()[0], window);
});

test('quitting from the tray quits the app', async () => {
  const { trays, state } = await boot({ platform: 'linux' });

  trays[0].contextMenu.template[6].click();

  assert.equal(state.quits, 1);
});

test('removes the tray entry when the app is about to quit', async () => {
  const { appHandlers, trays } = await boot();

  appHandlers.get('will-quit')();

  assert.equal(trays[0].destroyed, true);
});

test('a window that cannot reopen from the tray is reported and exits', async () => {
  const { state, trays, window, exitCodes, errors } = await bootFull({ platform: 'linux' });
  state.loadFileError = new Error('gone');
  window.close();

  trays[0].contextMenu.template[1].click();
  await flush();

  assert.deepEqual(exitCodes, [1]);
  assert.equal(errors.length, 1);
});

// --- floating dot --------------------------------------------------------

const rendererFile = fileURLToPath(new URL('../src/renderer/index.html', import.meta.url));

test('opens the floating dot as a second window running the same renderer in dot mode', async () => {
  const { dotWindow, window } = await boot({ argv: ['--fake-api'] });

  const dot = dotWindow();
  assert.deepEqual(dot.options.webPreferences.additionalArguments, ['--deski-backend-mode=fake', '--deski-window-mode=dot', '--deski-shortcut=Alt+Space']);
  assert.equal(dot.loadedFile, rendererFile);
  assert.notEqual(dot, window);
  assert.equal(dot.inactiveShows, 1);
  assert.equal(dot.shown, false);
});

// S9: every window, whatever its mode, keeps the same hardening.
test('every window keeps the sandbox, isolation and navigation restrictions', async () => {
  const { windows, state } = await bootFull();
  state.shortcuts[0][1]();
  await flush();

  assert.equal(windows.length, 3);
  for (const window of windows) {
    const { contextIsolation, nodeIntegration, sandbox, webviewTag, preload } = window.options.webPreferences;
    assert.deepEqual({ contextIsolation, nodeIntegration, sandbox, webviewTag }, { contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false });
    assert.match(preload, /preload\/index\.cjs$/);
    assert.deepEqual(window.openHandler(), { action: 'deny' });
    const prevented = [];
    for (const [name, url] of [['will-redirect', undefined], ['will-navigate', 'https://evil.test/'], ['will-navigate', `${rendererUrl}?x=1`]]) {
      window.listeners.get(name)({ url, preventDefault: () => prevented.push(name) });
    }
    assert.deepEqual(prevented, ['will-redirect', 'will-navigate', 'will-navigate']);
    window.listeners.get('will-navigate')({ url: rendererUrl, preventDefault: () => assert.fail('reload must stay allowed') });
  }
});

test('IPC from the dot window passes the same trusted-sender check as the main window', async () => {
  const { ipcHandlers, dotWindow } = await boot({ argv: ['--fake-api'] });
  const sender = dotWindow().webContents;

  await assert.rejects(
    ipcHandlers.get('dot:activate')({ senderFrame: { url: 'file:///tmp/other.html', parent: null }, sender }),
    /Rejected IPC call on dot:activate/,
  );
  assert.deepEqual(await ipcHandlers.get('dot:activate')({ ...trusted, sender }), { ok: true, data: undefined });
});

test('opens the dot at the right edge of the primary display, vertically centered', async () => {
  const { dotWindow } = await boot();

  assert.deepEqual([dotWindow().options.x, dotWindow().options.y], [1356, 426]);
  assert.deepEqual([dotWindow().options.width, dotWindow().options.height], [72, 72]);
});

test('opens the dot where it was left, snapped to the nearest edge', async () => {
  const files = { [DOT_FILE]: JSON.stringify({ displayId: 2, positions: { 2: { x: 3000, y: 300 } } }) };

  const { dotWindow } = await boot({ files });

  assert.deepEqual([dotWindow().options.x, dotWindow().options.y], [3276, 300]);
});

test('a click on the dot opens the panel beside it, and a second click closes it', async () => {
  const { ipcHandlers, dotWindow, panelWindow, window } = await bootFull({ argv: ['--fake-api'] });
  const click = async () => {
    await ipcHandlers.get('dot:activate')({ ...trusted, sender: dotWindow().webContents });
    await flush();
  };

  await click();
  assert.equal(panelWindow().visibleNow, true);
  assert.deepEqual(panelWindow().position, [928, 142]);
  await click();

  assert.equal(panelWindow().visibleNow, false);
  assert.equal(window.focused, 0);
});

test('dot:activate from any other window is ignored, and so is its movement', async () => {
  const { ipcHandlers, window, written, panelWindow } = await bootFull({ argv: ['--fake-api'] });
  const sender = window.webContents;

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await ipcHandlers.get('dot:activate')({ ...trusted, sender });
    await ipcHandlers.get('window:move')({ ...trusted, sender }, { dx: 5, dy: 5 });
    vi.advanceTimersByTime(1000);
  } finally {
    vi.useRealTimers();
  }

  assert.equal(panelWindow(), undefined);
  assert.deepEqual(written, []);
});

test('a dot that has not moved for 300 ms snaps to the nearest edge and remembers its place on that display', async () => {
  const { ipcHandlers, dotWindow, written } = await boot({ argv: ['--fake-api'] });
  const dot = dotWindow();
  const move = (offset) => ipcHandlers.get('window:move')({ ...trusted, sender: dot.webContents }, offset);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await move({ dx: -1000, dy: -300 });
    vi.advanceTimersByTime(299);
    await move({ dx: -5, dy: 0 });
    vi.advanceTimersByTime(299);
    assert.deepEqual(dot.position, [351, 126]);
    vi.advanceTimersByTime(1);

    assert.deepEqual(dot.position, [351, 37]);
    assert.deepEqual(JSON.parse(written.at(-1)[1]), { hidden: false, displayId: 1, positions: { 1: { x: 351, y: 37 } } });
    assert.equal(written.at(-1)[0], DOT_FILE);
  } finally {
    vi.useRealTimers();
  }
});

test('the tray offers to hide the dot, and the choice survives a restart', async () => {
  const first = await boot({ platform: 'linux', argv: ['--fake-api'] });
  assert.equal(first.trays[0].contextMenu.template[2].label, 'Hide the dot');

  first.trays[0].contextMenu.template[2].click();

  assert.equal(first.dotWindow().hidden, 1);
  assert.equal(first.trays[0].contextMenu.template[2].label, 'Show the dot');
  const second = await boot({ platform: 'linux', argv: ['--fake-api'], files: first.files });
  assert.equal(second.dotWindow().inactiveShows, 0);
  assert.equal(second.trays[0].contextMenu.template[2].label, 'Show the dot');

  second.trays[0].contextMenu.template[2].click();

  assert.equal(second.dotWindow().inactiveShows, 1);
});

test('the dot shows working while a reply streams and attention when nobody was looking', async () => {
  const { ipcHandlers, dotWindow, window } = await bootFull({ argv: ['--fake-api'] });
  const dot = dotWindow();
  const sender = window.webContents;
  sender.isDestroyed = () => false;

  await ipcHandlers.get('chat:stream')({ ...trusted, sender }, { streamId: 's1', chat: { message: 'hi' }, locale: 'en' });

  assert.deepEqual(dot.sent.map(([, state]) => state), [
    { kind: 'idle', unread: 0 },
    { kind: 'working', unread: 0 },
    { kind: 'attention', unread: 1 },
  ]);
  assert.equal(dot.sent[0][0], 'dot:state');
});

test('a reply in the focused window is not counted as unread, and focusing a window clears the count', async () => {
  const { ipcHandlers, dotWindow, window } = await bootFull({ argv: ['--fake-api'] });
  const dot = dotWindow();
  window.webContents.isDestroyed = () => false;
  const stream = () => ipcHandlers.get('chat:stream')({ ...trusted, sender: window.webContents }, { streamId: 's1', chat: { message: 'hi' }, locale: 'en' });

  window.focusedNow = true;
  await stream();
  assert.equal(dot.sent.at(-1)[1].kind, 'idle');

  window.focusedNow = false;
  await stream();
  assert.equal(dot.sent.at(-1)[1].kind, 'attention');
  window.windowListeners.get('focus')();
  assert.deepEqual(dot.sent.at(-1)[1], { kind: 'idle', unread: 0 });
});

test('a reply that arrives after the main window closed counts as unread', async () => {
  const { ipcHandlers, dotWindow, window } = await bootFull({ argv: ['--fake-api'] });
  const sender = window.webContents;
  sender.isDestroyed = () => false;
  window.close();

  await ipcHandlers.get('chat:stream')({ ...trusted, sender }, { streamId: 's1', chat: { message: 'hi' }, locale: 'en' });

  assert.equal(dotWindow().sent.at(-1)[1].kind, 'attention');
});

test('the dot is offline when the backend cannot be reached at launch', async () => {
  const { dotWindow } = await boot();

  assert.deepEqual(dotWindow().sent.at(-1)[1], { kind: 'offline', unread: 0 });
});

test('clicking an offline dot retries the connection, and the dot recovers when the backend is back', async () => {
  let up = false;
  const fetchImpl = async () => {
    if (!up) throw new TypeError('fetch failed');
    return Response.json({ status: 'ok' });
  };
  const { ipcHandlers, dotWindow } = await boot({ fetchImpl });
  const dot = dotWindow();
  assert.equal(dot.sent.at(-1)[1].kind, 'offline');
  up = true;

  await ipcHandlers.get('dot:activate')({ ...trusted, sender: dot.webContents });
  await flush();

  assert.deepEqual(dot.sent.at(-1)[1], { kind: 'idle', unread: 0 });
});

test('clicking a dot that is not offline does not probe the backend', async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    return Response.json({ status: 'ok' });
  };
  const { ipcHandlers, dotWindow } = await boot({ fetchImpl });
  const before = requests.length;

  await ipcHandlers.get('dot:activate')({ ...trusted, sender: dotWindow().webContents });
  await flush();

  assert.equal(requests.length, before);
});

test('the fake backend never makes the dot look offline', async () => {
  const { dotWindow } = await boot({ argv: ['--fake-api'] });

  assert.deepEqual(dotWindow().sent.at(-1)[1], { kind: 'idle', unread: 0 });
});

test('a dot that cannot open is reported but does not take the app down', async () => {
  const failure = new Error('no renderer');

  const { exitCodes, errors, trays, fullWindows } = await boot({ argv: ['--fake-api'], dotLoadError: failure });

  assert.deepEqual(errors, [['Unable to open the floating dot:', failure]]);
  assert.deepEqual(exitCodes, []);
  assert.equal(fullWindows().length, 1);
  assert.equal(trays.length, 1);
});

test.each([
  ['darwin', true, false],
  ['darwin', false, false],
  ['win32', true, false],
  ['win32', false, false],
  ['linux', true, false],
  ['linux', false, true],
])('closing the full window on %s with the dot shown=%s quits=%s', async (platform, dotShown, quits) => {
  const files = { [DOT_FILE]: JSON.stringify({ hidden: !dotShown }) };
  const { window, state } = await bootFull({ platform, files, argv: ['--fake-api'] });

  window.close();

  assert.equal(state.quits, quits ? 1 : 0);
});

// --- compact panel and shortcut ------------------------------------------

test('registers Alt+Space on macOS and Linux and Ctrl+Alt+Space on Windows', async () => {
  const mac = await boot({ platform: 'darwin' });
  const linux = await boot({ platform: 'linux' });
  const win = await boot({ platform: 'win32' });

  assert.deepEqual([mac, linux, win].map(({ shortcuts }) => shortcuts[0][0]), ['Alt+Space', 'Alt+Space', 'Ctrl+Alt+Space']);
});

test('the shortcut toggles the panel, which opens lazily in its own hardened window', async () => {
  const { shortcuts, windows, panelWindow } = await bootFull({ argv: ['--fake-api'] });
  assert.equal(panelWindow(), undefined);

  shortcuts[0][1]();
  await flush();

  const panel = panelWindow();
  assert.equal(windows.length, 3);
  assert.deepEqual(panel.options.webPreferences.additionalArguments, ['--deski-backend-mode=fake', '--deski-window-mode=panel', '--deski-shortcut=Alt+Space']);
  assert.equal(panel.loadedFile, rendererFile);
  assert.equal(panel.visibleNow, true);

  shortcuts[0][1]();
  assert.equal(panel.visibleNow, false);
});

test('a shortcut that cannot be registered is reported, not fatal, and is not advertised to the renderer', async () => {
  const { errors, exitCodes, window, trays } = await bootFull({ shortcutTaken: true, platform: 'linux' });

  assert.deepEqual(errors, [['Unable to register the global shortcut Alt+Space; another app may be using it.']]);
  assert.deepEqual(exitCodes, []);
  assert.deepEqual(window.options.webPreferences.additionalArguments, ['--deski-backend-mode=live', '--deski-window-mode=full']);
  assert.equal('accelerator' in trays[0].contextMenu.template[0], false);
});

test('the tray menu shows the shortcut that was registered', async () => {
  const { trays } = await boot({ platform: 'linux' });

  assert.equal(trays[0].contextMenu.template[0].accelerator, 'Alt+Space');
});

test('releases the global shortcut when the app is about to quit', async () => {
  const { appHandlers, state } = await boot();

  appHandlers.get('will-quit')();

  assert.equal(state.shortcutsCleared, 1);
});

test('a click on the tray toggles the panel, and Open in its menu opens it', async () => {
  const mac = await boot({ platform: 'darwin', argv: ['--fake-api'] });

  mac.trays[0].handlers.get('click')();
  await flush();
  assert.equal(mac.panelWindow().visibleNow, true);

  const linux = await boot({ platform: 'linux', argv: ['--fake-api'] });
  linux.trays[0].contextMenu.template[0].click();
  await flush();
  assert.equal(linux.panelWindow().visibleNow, true);
});

test('with the dot hidden the panel opens at the right edge of the display, vertically centered', async () => {
  const files = { [DOT_FILE]: JSON.stringify({ hidden: true }) };
  const { shortcuts, panelWindow } = await boot({ files });

  shortcuts[0][1]();
  await flush();

  assert.deepEqual(panelWindow().position, [1008, 142]);
});

test('a panel that cannot open is reported and the app stays up', async () => {
  const { shortcuts, state, errors, exitCodes } = await boot();
  const failure = new Error('no renderer');
  state.loadFileError = failure;

  shortcuts[0][1]();
  await flush();

  assert.deepEqual(errors.at(-1), ['Unable to open the panel:', failure]);
  assert.deepEqual(exitCodes, []);
});

async function withPanel(options = { argv: ['--fake-api'] }, start = boot) {
  const booted = await start(options);
  booted.shortcuts[0][1]();
  await flush();
  const sender = booted.panelWindow().webContents;
  const call = (channel, payload) => booted.ipcHandlers.get(channel)({ ...trusted, sender }, payload);
  return { ...booted, sender, call };
}

const withPanelFull = (options = { argv: ['--fake-api'] }) => withPanel(options, bootFull);

test('panel:hide from the panel hides it', async () => {
  const { call, panelWindow } = await withPanel();

  await call('panel:hide');

  assert.equal(panelWindow().visibleNow, false);
});

test('panel:expand hides the panel and shows the full window on that chat', async () => {
  const { call, panelWindow, window } = await withPanelFull();
  window.minimized = true;

  await call('panel:expand', { chatId: 'chat-1' });
  await flush();

  assert.equal(panelWindow().visibleNow, false);
  assert.equal(window.minimized, false);
  assert.equal(window.focused, 1);
  assert.deepEqual(window.sent.at(-1), ['chat:open', 'chat-1']);
});

test('panel:expand reopens a closed full window and shows the chat once it has loaded', async () => {
  const { call, window, fullWindows } = await withPanelFull();
  window.close();

  await call('panel:expand', { chatId: null });
  await flush();

  assert.equal(fullWindows().length, 1);
  assert.deepEqual(fullWindows()[0].sent.at(-1), ['chat:open', null]);
});

test('panel:expand that cannot open the window is reported', async () => {
  const { call, state, window, exitCodes } = await withPanelFull();
  window.close();
  state.loadFileError = new Error('gone');

  await call('panel:expand', { chatId: null });
  await flush();

  assert.deepEqual(exitCodes, [1]);
});

test('panel:hold keeps the panel open through the focus a file picker takes, once', async () => {
  const { call, panelWindow } = await withPanel();
  const panel = panelWindow();

  await call('panel:hold', { held: true });
  panel.windowListeners.get('blur')();
  assert.equal(panel.visibleNow, true);
  panel.windowListeners.get('blur')();

  assert.equal(panel.visibleNow, false);
});

test('panel:fullscreen fills the work area of the panel display and answers the state; turning it off restores the frame', async () => {
  const { call, panelWindow } = await withPanel();
  const before = panelWindow().bounds;

  assert.deepEqual(await call('panel:fullscreen', { on: true }), { ok: true, data: { on: true } });
  assert.deepEqual(panelWindow().bounds, DISPLAYS[0].workArea);
  assert.deepEqual(await call('panel:fullscreen', { on: false }), { ok: true, data: { on: false } });

  assert.deepEqual(panelWindow().bounds, before);
});

test('panel:fullscreen from any other window changes nothing and answers the panel as it is', async () => {
  const { call, panelWindow, ipcHandlers, window } = await withPanelFull();
  const before = panelWindow().bounds;

  const result = await ipcHandlers.get('panel:fullscreen')({ ...trusted, sender: window.webContents }, { on: true });

  assert.deepEqual(result, { ok: true, data: { on: false } });
  assert.deepEqual(panelWindow().bounds, before);
  await call('panel:fullscreen', { on: true });
  const again = await ipcHandlers.get('panel:fullscreen')({ ...trusted, sender: window.webContents }, { on: false });
  assert.deepEqual(again, { ok: true, data: { on: true } });
});

test('dot:visibility answers whether the dot is shown', async () => {
  const shown = await bootFull({ argv: ['--fake-api'] });
  const hidden = await bootFull({ argv: ['--fake-api'], files: { [DOT_FILE]: JSON.stringify({ hidden: true }) } });
  const ask = (booted) => booted.ipcHandlers.get('dot:visibility')({ ...trusted, sender: booted.window.webContents });

  assert.deepEqual(await ask(shown), { ok: true, data: { visible: true } });
  assert.deepEqual(await ask(hidden), { ok: true, data: { visible: false } });
});

test('the eye button (dot:set-visibility from the panel) hides and shows the dot, saves it and relabels the tray', async () => {
  const { call, dotWindow, trays, written, panelWindow } = await withPanel({ platform: 'linux', argv: ['--fake-api'] });

  assert.deepEqual(await call('dot:set-visibility', { visible: false }), { ok: true, data: { visible: false } });

  assert.equal(dotWindow().hidden, 1);
  assert.equal(trays[0].contextMenu.template[2].label, 'Show the dot');
  assert.equal(JSON.parse(written.at(-1)[1]).hidden, true);
  assert.deepEqual(panelWindow().sent.at(-1), ['dot:visibility-changed', { visible: false }]);

  assert.deepEqual(await call('dot:set-visibility', { visible: true }), { ok: true, data: { visible: true } });

  assert.equal(dotWindow().inactiveShows, 2);
  assert.equal(trays[0].contextMenu.template[2].label, 'Hide the dot');
});

test('dot:set-visibility from any other window is ignored', async () => {
  const { ipcHandlers, window, dotWindow, written } = await bootFull({ argv: ['--fake-api'] });

  const result = await ipcHandlers.get('dot:set-visibility')({ ...trusted, sender: window.webContents }, { visible: false });

  assert.deepEqual(result, { ok: true, data: { visible: true } });
  assert.equal(dotWindow().hidden, 0);
  assert.deepEqual(written, []);
});

test('hiding the dot from the tray tells an open panel, so its eye button follows', async () => {
  const { trays, panelWindow } = await withPanel({ platform: 'linux', argv: ['--fake-api'] });

  trays[0].contextMenu.template[2].click();

  assert.deepEqual(panelWindow().sent, [['dot:visibility-changed', { visible: false }]]);
});

test('panel:hide, panel:expand and panel:hold from any other window are ignored', async () => {
  const { ipcHandlers, window, panelWindow, state } = await withPanelFull();
  const sender = window.webContents;
  const dotSender = state.windows.find((candidate) => candidate !== window && candidate !== panelWindow()).webContents;

  for (const from of [sender, dotSender]) {
    await ipcHandlers.get('panel:hide')({ ...trusted, sender: from });
    await ipcHandlers.get('panel:expand')({ ...trusted, sender: from }, { chatId: 'chat-1' });
    await ipcHandlers.get('panel:hold')({ ...trusted, sender: from }, { held: true });
  }
  await flush();

  assert.equal(panelWindow().visibleNow, true);
  assert.equal(window.focused, 0);
  assert.deepEqual(window.sent, []);
  panelWindow().windowListeners.get('blur')();
  assert.equal(panelWindow().visibleNow, false);
});

test('IPC from the panel passes the trusted-sender check', async () => {
  const { ipcHandlers, sender } = await withPanel();

  await assert.rejects(
    ipcHandlers.get('panel:hide')({ senderFrame: { url: 'file:///tmp/other.html', parent: null }, sender }),
    /Rejected IPC call on panel:hide/,
  );
});

test('a reply streamed while the panel is open is not unread, and opening the panel clears the count', async () => {
  const { ipcHandlers, shortcuts, dotWindow, window, panelWindow } = await bootFull({ argv: ['--fake-api'] });
  window.webContents.isDestroyed = () => false;
  const stream = () => ipcHandlers.get('chat:stream')({ ...trusted, sender: window.webContents }, { streamId: 's1', chat: { message: 'hi' }, locale: 'en' });

  await stream();
  assert.equal(dotWindow().sent.at(-1)[1].kind, 'attention');
  shortcuts[0][1]();
  await flush();
  assert.deepEqual(dotWindow().sent.at(-1)[1], { kind: 'idle', unread: 0 });

  await stream();
  assert.deepEqual(dotWindow().sent.at(-1)[1], { kind: 'idle', unread: 0 });
  assert.equal(panelWindow().visibleNow, true);
});

// --- Wayland: no positioning, no always-on-top --------------------------------

const wayland = { env: { XDG_SESSION_TYPE: 'wayland' }, platform: 'linux', argv: ['--fake-api'] };

test('on Wayland there is no floating dot and no panel, and no shortcut is registered', async () => {
  const { windows, shortcuts, dotWindow, panelWindow, errors, fullWindows } = await boot(wayland);

  assert.equal(dotWindow(), undefined);
  assert.equal(panelWindow(), undefined);
  assert.equal(windows.length, 1);
  assert.equal(fullWindows().length, 1);
  assert.deepEqual(shortcuts, []);
  assert.deepEqual(errors, []);
});

test('on Wayland the full window is told of no shortcut', async () => {
  const { window } = await boot(wayland);

  assert.deepEqual(window.options.webPreferences.additionalArguments, ['--deski-backend-mode=fake', '--deski-window-mode=full']);
});

test('on Wayland the tray offers only Open, which opens the full window, launch at login and Quit', async () => {
  const { trays, window } = await boot(wayland);
  window.minimized = true;

  const [open, separator, login, lastSeparator, quit] = trays[0].contextMenu.template;
  open.click();

  assert.deepEqual([open.label, separator.type, login.label, lastSeparator.type, quit.label], ['Open', 'separator', 'Launch at login', 'separator', 'Quit Deski']);
  assert.equal(window.minimized, false);
  assert.equal(window.focused, 1);
});

test('on Wayland closing the window quits, since a tray is not guaranteed there', async () => {
  const { window, state } = await boot(wayland);

  window.close();

  assert.equal(state.quits, 1);
});

test('on Wayland nothing probes the backend for a dot that is not there', async () => {
  const requests = [];
  await boot({ ...wayland, argv: [], fetchImpl: async (url) => (requests.push(url), Response.json({ status: 'ok' })) });

  assert.deepEqual(requests, []);
});

test('on a Wayland session forced onto X11 the dot and panel are back', async () => {
  const { dotWindow, shortcuts } = await boot({ ...wayland, argv: ['--fake-api', '--ozone-platform=x11'] });

  assert.ok(dotWindow());
  assert.equal(shortcuts.length, 1);
});

test('an X11 session keeps the dot', async () => {
  const { dotWindow } = await boot({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, argv: ['--fake-api'] });

  assert.ok(dotWindow());
});

// --- GNOME on Wayland runs under XWayland -----------------------------------------

const gnomeWayland = {
  platform: 'linux',
  env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME', DISPLAY: ':0' },
  argv: ['--fake-api'],
};

test('on GNOME Wayland with XWayland Deski restarts itself on X11 before doing anything else', async () => {
  const { state, windows, trays, ipcHandlers, shortcuts, exitCodes } = await boot(gnomeWayland);

  assert.deepEqual(state.relaunches, [{ args: ['main', '--fake-api', '--ozone-platform=x11'] }]);
  assert.equal(state.lockReleases, 1);
  assert.deepEqual(exitCodes, [0]);
  assert.deepEqual([windows.length, trays.length, ipcHandlers.size, shortcuts.length], [0, 0, 0, 0]);
});

test('once started on X11 (the flag is there) GNOME Wayland gets the dot, the panel and the shortcut', async () => {
  const { state, dotWindow, shortcuts, exitCodes } = await boot({ ...gnomeWayland, argv: ['--fake-api', '--ozone-platform=x11'] });

  assert.deepEqual(state.relaunches, []);
  assert.deepEqual(exitCodes, []);
  assert.ok(dotWindow());
  assert.equal(shortcuts.length, 1);
});

test('a second launch on GNOME Wayland only hands its arguments over: it does not restart on X11 first', async () => {
  const { state, exitCodes } = await boot({ ...gnomeWayland, lockAvailable: false });

  assert.equal(state.quits, 1);
  assert.deepEqual([state.relaunches, state.lockReleases, exitCodes], [[], 0, []]);
});

test('on Hyprland (native Wayland) there is no restart: the tray and the full window stay', async () => {
  const hyprland = { ...gnomeWayland, env: { ...gnomeWayland.env, HYPRLAND_INSTANCE_SIGNATURE: 'abc' } };

  const { state, dotWindow, shortcuts, fullWindows } = await boot(hyprland);

  assert.deepEqual(state.relaunches, []);
  assert.equal(dotWindow(), undefined);
  assert.deepEqual(shortcuts, []);
  assert.equal(fullWindows().length, 1);
});

// --- configurable shortcut ---------------------------------------------------

const SHORTCUT_FILE = '/userData/userData/shortcut.json';

test('registers the shortcut saved in the data folder instead of the default', async () => {
  const files = { [SHORTCUT_FILE]: JSON.stringify({ shortcut: 'Ctrl+Alt+K' }) };

  const { shortcuts, trays, window } = await bootFull({ platform: 'linux', files });

  assert.deepEqual(shortcuts.map(([accelerator]) => accelerator), ['Ctrl+Alt+K']);
  assert.equal(trays[0].contextMenu.template[0].accelerator, 'Ctrl+Alt+K');
  assert.ok(window.options.webPreferences.additionalArguments.includes('--deski-shortcut=Ctrl+Alt+K'));
});

test('shortcut:get tells a window the shortcut, the default and that shortcuts work', async () => {
  const { ipcHandlers, window } = await bootFull({ platform: 'win32' });

  const result = await ipcHandlers.get('shortcut:get')({ ...trusted, sender: window.webContents });

  assert.deepEqual(result, { ok: true, data: { shortcut: 'Ctrl+Alt+Space', default: 'Ctrl+Alt+Space', supported: true } });
});

test('shortcut:set applies a new shortcut live, saves it, and updates the tray and an open panel', async () => {
  const { call, shortcuts, state, trays, written, panelWindow } = await withPanel({ platform: 'linux', argv: ['--fake-api'] });

  const result = await call('shortcut:set', { shortcut: 'shift+alt+k' });

  assert.deepEqual(result, { ok: true, data: { saved: true, shortcut: 'Alt+Shift+K' } });
  assert.deepEqual(shortcuts.map(([accelerator]) => accelerator), ['Alt+Space', 'Alt+Shift+K']);
  assert.deepEqual(state.shortcutsReleased, ['Alt+Space']);
  assert.deepEqual(JSON.parse(written.at(-1)[1]), { shortcut: 'Alt+Shift+K' });
  assert.equal(written.at(-1)[0], SHORTCUT_FILE);
  assert.equal(trays[0].contextMenu.template[0].accelerator, 'Alt+Shift+K');
  assert.deepEqual(panelWindow().sent.at(-1), ['shortcut:changed', { shortcut: 'Alt+Shift+K' }]);
  // The new shortcut toggles the panel.
  shortcuts[1][1]();
  assert.equal(panelWindow().visibleNow, false);
});

test('shortcut:set refuses a shortcut the system or another app holds, and the old one keeps working', async () => {
  const { ipcHandlers, window, shortcuts, trays, written, state } = await bootFull({ platform: 'linux', takenShortcuts: ['Alt+K'] });

  const result = await ipcHandlers.get('shortcut:set')({ ...trusted, sender: window.webContents }, { shortcut: 'Alt+K' });

  assert.deepEqual(result, { ok: true, data: { saved: false, reason: 'taken' } });
  assert.deepEqual(shortcuts.map(([accelerator]) => accelerator), ['Alt+Space']);
  assert.deepEqual(state.shortcutsReleased, []);
  assert.equal(trays[0].contextMenu.template[0].accelerator, 'Alt+Space');
  assert.deepEqual(written.filter(([path]) => path === SHORTCUT_FILE), []);
});

test('shortcut:set from any window passes the same payload checks as every other channel', async () => {
  const { ipcHandlers, window } = await bootFull({ platform: 'linux' });

  const result = await ipcHandlers.get('shortcut:set')({ ...trusted, sender: window.webContents }, { shortcut: 42 });

  assert.deepEqual(result, { ok: false, error: { kind: 'invalid', status: null, detail: 'Invalid request' } });
});

test('on native Wayland shortcut:get says shortcuts are unsupported and shortcut:set refuses', async () => {
  const { ipcHandlers, window, shortcuts } = await boot(wayland);
  const call = (channel, payload) => ipcHandlers.get(channel)({ ...trusted, sender: window.webContents }, payload);

  assert.deepEqual(await call('shortcut:get'), { ok: true, data: { shortcut: null, default: 'Alt+Space', supported: false } });
  assert.deepEqual(await call('shortcut:set', { shortcut: 'Alt+K' }), { ok: true, data: { saved: false, reason: 'unsupported' } });
  assert.deepEqual(shortcuts, []);
});

// --- launch at login ---------------------------------------------------------

const loginItem = (booted) => booted.trays[0].contextMenu.template.find((item) => item.label === 'Launch at login');

test('the tray shows launch at login as it is on macOS, and changes it through Electron', async () => {
  const on = await boot({ platform: 'darwin', loginItem: { openAtLogin: true } });
  on.trays[0].handlers.get('right-click')();
  const item = on.trays[0].popup.template.find((entry) => entry.label === 'Launch at login');

  assert.equal(item.checked, true);
  item.click({ checked: false });

  assert.deepEqual(on.state.loginItemSets, [{ openAtLogin: false }]);
});

test('launch at login on Windows registers the executable, with the app folder while unpackaged', async () => {
  const dev = await boot({ platform: 'win32', packaged: false });
  const packaged = await boot({ platform: 'win32', packaged: true });
  for (const booted of [dev, packaged]) {
    booted.trays[0].handlers.get('right-click')();
    booted.trays[0].popup.template.find((entry) => entry.label === 'Launch at login').click({ checked: true });
  }

  assert.deepEqual(dev.state.loginItemSets, [{ openAtLogin: true, path: '/opt/Deski/deski', args: ['/app'] }]);
  assert.deepEqual(packaged.state.loginItemSets, [{ openAtLogin: true, path: '/opt/Deski/deski', args: [] }]);
});

test('launch at login on Linux writes and removes the XDG autostart entry', async () => {
  const booted = await boot({ platform: 'linux', packaged: true, env: { HOME: '/home/ana' } });
  const entry = '/home/ana/.config/autostart/deski.desktop';
  assert.equal(loginItem(booted).checked, false);

  loginItem(booted).click({ checked: true });

  assert.match(booted.files[entry], /Exec="\/opt\/Deski\/deski"/);
  assert.deepEqual(booted.made, ['/home/ana/.config/autostart']);
  assert.equal(loginItem(booted).checked, true);

  loginItem(booted).click({ checked: false });

  assert.equal(entry in booted.files, false);
  assert.equal(loginItem(booted).checked, false);
});

// --- single instance and --toggle -------------------------------------------

test('asks for the single-instance lock once, at launch', async () => {
  const { lockRequests } = await boot();

  assert.equal(lockRequests, 1);
});

test('a second launch that cannot get the lock quits at once and starts nothing', async () => {
  const { state, windows, trays, ipcHandlers } = await boot({ lockAvailable: false });

  assert.equal(state.quits, 1);
  assert.deepEqual([windows.length, trays.length, ipcHandlers.size], [0, 0, 0]);
});

test('a second launch without --toggle opens the full window, not the panel', async () => {
  const { appHandlers, panelWindow, fullWindows } = await boot({ argv: ['--fake-api'] });

  appHandlers.get('second-instance')({}, ['electron', '.'], '/cwd');
  await flush();

  assert.equal(fullWindows().length, 1);
  assert.equal(panelWindow(), undefined);
  appHandlers.get('second-instance')({}, ['electron', '.'], '/cwd');
  await flush();
  assert.equal(fullWindows().length, 1);
  assert.equal(fullWindows()[0].focused, 1);
});

test('a second launch with --toggle toggles the panel', async () => {
  const { appHandlers, panelWindow } = await boot({ argv: ['--fake-api'] });
  const second = async () => {
    appHandlers.get('second-instance')({}, ['electron', '.', '--toggle'], '/cwd');
    await flush();
  };

  await second();
  assert.equal(panelWindow().visibleNow, true);
  await second();

  assert.equal(panelWindow().visibleNow, false);
});

test('a first launch with --toggle opens the panel, and one without leaves it closed', async () => {
  const withToggle = await boot({ argv: ['--fake-api', '--toggle'] });
  const without = await boot({ argv: ['--fake-api'] });

  assert.equal(withToggle.panelWindow().visibleNow, true);
  assert.equal(withToggle.fullWindows().length, 0);
  assert.equal(without.panelWindow(), undefined);
});

test('without a panel (native Wayland) a second launch, or --toggle, brings the full window forward', async () => {
  const { appHandlers, window } = await boot(wayland);
  window.minimized = true;

  appHandlers.get('second-instance')({}, ['electron', '.', '--toggle'], '/cwd');
  await flush();

  assert.equal(window.minimized, false);
  assert.equal(window.focused, 1);
  appHandlers.get('second-instance')({}, ['electron', '.'], '/cwd');
  await flush();
  assert.equal(window.focused, 2);
});

test('a second launch before the app has finished starting waits for it', async () => {
  let ready;
  const booted = await boot({ argv: ['--fake-api'], ready: () => new Promise((resolve) => (ready = resolve)) });

  booted.appHandlers.get('second-instance')({}, ['electron', '.'], '/cwd');
  await flush();
  assert.equal(booted.panelWindow(), undefined);
  ready();
  await flush();

  assert.equal(booted.fullWindows().length, 1);
});

test('a second launch that cannot open the panel is reported and the app stays up', async () => {
  const { appHandlers, state, errors, exitCodes } = await boot({ argv: ['--fake-api'] });
  const failure = new Error('no renderer');
  state.loadFileError = failure;

  appHandlers.get('second-instance')({}, ['electron', '.', '--toggle'], '/cwd');
  await flush();

  assert.deepEqual(errors.at(-1), ['Unable to open the panel:', failure]);
  assert.deepEqual(exitCodes, []);
});

// --- tray language follows the app preference ----------------------------

const labelsOf = (tray) => tray.contextMenu.template.map((item) => item.label);

test('app:locale from a window relabels the tray live, whatever the system language is', async () => {
  const { ipcHandlers, window, trays } = await bootFull({ platform: 'linux', locale: 'en-US' });
  assert.equal(labelsOf(trays[0])[0], 'Open');

  const result = await ipcHandlers.get('app:locale')({ ...trusted, sender: window.webContents }, { locale: 'es' });

  assert.deepEqual(result, { ok: true, data: undefined });
  assert.deepEqual(labelsOf(trays[0]), ['Abrir', 'Abrir ventana completa', 'Ocultar el punto', undefined, 'Abrir al iniciar sesión', undefined, 'Salir de Deski']);
  assert.equal(trays[0].tooltip, 'Deski');
});

test('a language reported before the tray exists is what the tray starts with', async () => {
  let release;
  const loadGate = new Promise((resolve) => (release = resolve));
  const { ipcHandlers, dotWindow, trays } = await boot({ platform: 'linux', locale: 'en-US', loadGate });
  assert.equal(trays.length, 0);
  await ipcHandlers.get('app:locale')({ ...trusted, sender: dotWindow().webContents }, { locale: 'tr' });
  release();
  await flush();

  assert.equal(labelsOf(trays[0])[0], 'Aç');
});

test('app:locale rejects an unknown locale and an untrusted sender without changing the tray', async () => {
  const { ipcHandlers, window, trays } = await bootFull({ platform: 'linux', locale: 'en-US' });

  assert.deepEqual(await ipcHandlers.get('app:locale')({ ...trusted, sender: window.webContents }, { locale: 'de' }), { ok: false, error: { kind: 'invalid', status: null, detail: 'Invalid request' } });
  await assert.rejects(ipcHandlers.get('app:locale')({ senderFrame: { url: 'file:///tmp/other.html', parent: null }, sender: window.webContents }, { locale: 'es' }), /Rejected IPC call on app:locale/);

  assert.equal(labelsOf(trays[0])[0], 'Open');
});

// --- a dot click swaps the full window for the panel (S16) ---------------

/** A launch with the full window open, which tells main the chat it shows. */
async function withFullWindow(options = { argv: ['--fake-api'] }) {
  const booted = await bootFull(options);
  // The window shows itself once it has painted, which the fake only does when told.
  booted.window.readyToShow.handler();
  const report = (activity, sender = booted.window.webContents) => booted.ipcHandlers.get('window:activity')({ ...trusted, sender }, activity);
  const clickDot = async () => {
    await booted.ipcHandlers.get('dot:activate')({ ...trusted, sender: booted.dotWindow().webContents });
    await flush();
  };
  return { ...booted, report, clickDot };
}

test('a dot click while the full window is open closes it and shows the panel on the chat it had open', async () => {
  const { report, clickDot, window, panelWindow, fullWindows } = await withFullWindow();
  await report({ chatId: 'chat-7', busy: false });

  await clickDot();

  assert.equal(window.destroyed, true);
  assert.equal(fullWindows().length, 0);
  assert.equal(panelWindow().visibleNow, true);
  assert.deepEqual(panelWindow().position, [928, 142]);
  assert.deepEqual(panelWindow().sent.at(-1), ['chat:open', 'chat-7']);
});

test('the panel opens on a new chat when the full window showed none', async () => {
  const { report, clickDot, panelWindow } = await withFullWindow();
  await report({ chatId: null, busy: false });

  await clickDot();

  assert.deepEqual(panelWindow().sent.at(-1), ['chat:open', null]);
});

test('with the full window closed a dot click still toggles the panel, without telling it to open a chat', async () => {
  const { clickDot, window, panelWindow, report } = await withFullWindow();
  await report({ chatId: 'chat-7', busy: false });
  window.close();

  await clickDot();
  assert.equal(panelWindow().visibleNow, true);
  await clickDot();

  assert.equal(panelWindow().visibleNow, false);
  assert.deepEqual(panelWindow().sent.filter(([channel]) => channel === 'chat:open'), []);
});

test('a minimized full window does not count as open: the dot click toggles the panel and leaves it minimized', async () => {
  const { clickDot, window, panelWindow, report } = await withFullWindow();
  await report({ chatId: 'chat-7', busy: false });
  window.minimized = true;
  window.visibleNow = false;

  await clickDot();

  assert.equal(window.destroyed, false);
  assert.equal(window.minimized, true);
  assert.equal(panelWindow().visibleNow, true);
});

test('a reply still streaming in the full window finishes before the swap: the window hides now, the panel follows when it settles', async () => {
  const { report, clickDot, window, panelWindow } = await withFullWindow();
  await report({ chatId: 'chat-7', busy: true });

  await clickDot();
  assert.equal(window.visibleNow, false);
  assert.equal(window.destroyed, false);
  assert.equal(panelWindow(), undefined);
  await clickDot();
  assert.equal(panelWindow(), undefined);

  await report({ chatId: 'chat-7', busy: false });
  await flush();

  assert.equal(window.destroyed, true);
  assert.equal(panelWindow().visibleNow, true);
  assert.deepEqual(panelWindow().sent.at(-1), ['chat:open', 'chat-7']);
});

test('a report that still says streaming keeps the pending swap waiting', async () => {
  const { report, clickDot, window, panelWindow } = await withFullWindow();
  await report({ chatId: 'chat-7', busy: true });
  await clickDot();

  await report({ chatId: 'chat-8', busy: true });
  await flush();
  assert.equal(window.destroyed, false);
  await report({ chatId: 'chat-8', busy: false });
  await flush();

  assert.deepEqual(panelWindow().sent.at(-1), ['chat:open', 'chat-8']);
});

test('bringing the full window back before the reply settles cancels the swap', async () => {
  const { report, clickDot, window, panelWindow, trays } = await withFullWindow({ platform: 'linux', argv: ['--fake-api'] });
  await report({ chatId: 'chat-7', busy: true });
  await clickDot();

  trays[0].contextMenu.template[1].click();
  await flush();
  assert.equal(window.visibleNow, true);
  await report({ chatId: 'chat-7', busy: false });
  await flush();

  assert.equal(window.destroyed, false);
  assert.equal(panelWindow(), undefined);
});

test('a full window closed by the user while a swap waits drops the swap', async () => {
  const { report, clickDot, window, panelWindow } = await withFullWindow();
  await report({ chatId: 'chat-7', busy: true });
  await clickDot();
  window.close();

  await report({ chatId: 'chat-7', busy: false }, window.webContents);
  await flush();

  assert.equal(panelWindow(), undefined);
});

test('window:activity from any window but the full one is ignored', async () => {
  const { report, clickDot, window, dotWindow, panelWindow } = await withFullWindow();
  await report({ chatId: 'chat-7', busy: false });
  await report({ chatId: 'intruder', busy: true }, dotWindow().webContents);
  await report({ chatId: 'intruder', busy: true }, {});

  await clickDot();

  assert.equal(window.destroyed, true);
  assert.deepEqual(panelWindow().sent.at(-1), ['chat:open', 'chat-7']);
});

test('window:activity is refused from an untrusted frame and for an invalid report', async () => {
  const { ipcHandlers, window } = await withFullWindow();

  await assert.rejects(
    ipcHandlers.get('window:activity')({ senderFrame: { url: 'file:///tmp/other.html', parent: null }, sender: window.webContents }, { chatId: null, busy: false }),
    /Rejected IPC call on window:activity/,
  );
  assert.deepEqual(
    await ipcHandlers.get('window:activity')({ ...trusted, sender: window.webContents }, { chatId: 'a/b', busy: false }),
    { ok: false, error: { kind: 'invalid', status: null, detail: 'Invalid request' } },
  );
});

test('a swap whose panel cannot open is reported and the app stays up', async () => {
  const { report, clickDot, state, errors, exitCodes } = await withFullWindow();
  await report({ chatId: 'chat-7', busy: false });
  state.loadFileError = new Error('no renderer');

  await clickDot();

  assert.equal(errors.at(-1)[0], 'Unable to open the panel:');
  assert.deepEqual(exitCodes, []);
});

test('a reopened full window starts again from a new chat until it reports', async () => {
  const { report, clickDot, window, appHandlers, panelWindow, fullWindows } = await withFullWindow();
  await report({ chatId: 'chat-7', busy: false });
  window.close();
  appHandlers.get('activate')();
  await flush();
  fullWindows()[0].readyToShow.handler();

  await clickDot();

  assert.equal(fullWindows().length, 0);
  assert.deepEqual(panelWindow().sent.at(-1), ['chat:open', null]);
});

test.each([
  ['the tray', 'linux', ({ trays }) => trays[0].contextMenu.template[1].click()],
  ['a Dock click', 'darwin', ({ appHandlers }) => appHandlers.get('activate')()],
  ['a second launch', 'darwin', ({ appHandlers }) => appHandlers.get('second-instance')({}, ['electron', '.'], '/cwd')],
])('opening the full window from %s hides the panel', async (_name, platform, open) => {
  const booted = await bootFull({ platform, argv: ['--fake-api'] });
  booted.window.close();
  booted.shortcuts[0][1]();
  await flush();
  assert.equal(booted.panelWindow().visibleNow, true);

  open(booted);
  await flush();

  assert.equal(booted.panelWindow().visibleNow, false);
  assert.equal(booted.fullWindows().length, 1);
});

test('opening the full window while it is already open also hides the panel', async () => {
  const { shortcuts, appHandlers, panelWindow } = await withFullWindow();
  shortcuts[0][1]();
  await flush();

  appHandlers.get('activate')();
  await flush();

  assert.equal(panelWindow().visibleNow, false);
});
