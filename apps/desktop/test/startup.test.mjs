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
function createFakeElectron({ platform, dark, ready, loadFileError, dotLoadError, locale = 'en-US', displays }) {
  const state = {
    trays: [],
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
    }

    getBounds() {
      return this.bounds;
    }

    setPosition(x, y) {
      this.position = [x, y];
      this.bounds = { ...this.bounds, x, y };
    }

    isFocused() {
      return this.focusedNow;
    }

    showInactive() {
      this.inactiveShows += 1;
    }

    hide() {
      this.hidden += 1;
    }

    setVisibleOnAllWorkspaces(...args) {
      this.workspaces = args;
    }

    async loadFile(path) {
      if (state.loadFileError) throw state.loadFileError;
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
    screen: {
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
  files = {},
  displays = DISPLAYS,
  ready = () => Promise.resolve(),
} = {}) {
  const { electron, state } = createFakeElectron({ platform, dark, ready, loadFileError, dotLoadError, locale, displays });
  const errors = [];
  const written = [];
  const fs = {
    readFileSync: (path) => {
      if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files[path];
    },
    writeFileSync: (path, text) => {
      files[path] = text;
      written.push([path, text]);
    },
  };
  startDeski(electron, {
    argv: ['node', 'main', ...argv],
    platform,
    env,
    fetch: fetchImpl,
    fs,
    log: { error: (...args) => errors.push(args) },
  });
  await flush();
  const fullWindows = () => state.windows.filter((window) => window.options.webPreferences.additionalArguments.includes('--deski-window-mode=full'));
  const dotWindow = () => state.windows.find((window) => window.options.webPreferences.additionalArguments.includes('--deski-window-mode=dot'));
  return { ...state, state, errors, files, written, fullWindows, dotWindow, window: fullWindows()[0] };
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
  const { ipcHandlers, window } = await boot({ argv: ['--fake-api'] });

  assert.deepEqual(window.options.webPreferences.additionalArguments, ['--deski-backend-mode=fake', '--deski-window-mode=full']);
  assert.deepEqual(await ipcHandlers.get('settings:get')(trusted), {
    ok: true,
    data: { provider: 'openai', model: 'gpt-5' },
  });
});

test('live mode tells the renderer it talks to the real backend', async () => {
  const { window } = await boot();

  assert.deepEqual(window.options.webPreferences.additionalArguments, ['--deski-backend-mode=live', '--deski-window-mode=full']);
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
  const { appHandlers, fullWindows, window } = await boot();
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
  const { state, appHandlers, window, exitCodes, errors } = await boot();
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
    platform: 'linux', dark: false, ready: () => Promise.resolve(), loadFileError: failure, displays: DISPLAYS,
  });

  startDeski(electron, { argv: ['node', 'main'], platform: 'linux', env: {}, fetch, fs: { readFileSync() { throw new Error('none'); }, writeFileSync() {} } });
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

  assert.deepEqual(trays[0].contextMenu.template.map((item) => item.label), ['Abrir Deski', 'Ocultar el punto flotante', undefined, 'Salir de Deski']);
});

test('activating the tray brings the open window to the front', async () => {
  const { trays, fullWindows, window } = await boot();
  window.minimized = true;

  trays[0].handlers.get('click')();

  assert.equal(fullWindows().length, 1);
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
  const { trays, fullWindows, window } = await boot();
  window.close();

  trays[0].handlers.get('click')();
  await flush();

  assert.equal(fullWindows().length, 1);
  assert.notEqual(fullWindows()[0], window);
});

test('quitting from the tray quits the app', async () => {
  const { trays, state } = await boot({ platform: 'linux' });

  trays[0].contextMenu.template[3].click();

  assert.equal(state.quits, 1);
});

test('removes the tray entry when the app is about to quit', async () => {
  const { appHandlers, trays } = await boot();

  appHandlers.get('will-quit')();

  assert.equal(trays[0].destroyed, true);
});

test('a window that cannot reopen from the tray is reported and exits', async () => {
  const { state, trays, window, exitCodes, errors } = await boot();
  state.loadFileError = new Error('gone');
  window.close();

  trays[0].handlers.get('click')();
  await flush();

  assert.deepEqual(exitCodes, [1]);
  assert.equal(errors.length, 1);
});

// --- floating dot --------------------------------------------------------

const rendererFile = fileURLToPath(new URL('../src/renderer/index.html', import.meta.url));

test('opens the floating dot as a second window running the same renderer in dot mode', async () => {
  const { dotWindow, window } = await boot({ argv: ['--fake-api'] });

  const dot = dotWindow();
  assert.deepEqual(dot.options.webPreferences.additionalArguments, ['--deski-backend-mode=fake', '--deski-window-mode=dot']);
  assert.equal(dot.loadedFile, rendererFile);
  assert.notEqual(dot, window);
  assert.equal(dot.inactiveShows, 1);
  assert.equal(dot.shown, false);
});

// S9: every window, whatever its mode, keeps the same hardening.
test('every window keeps the sandbox, isolation and navigation restrictions', async () => {
  const { windows } = await boot();

  assert.equal(windows.length, 2);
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
  assert.deepEqual(await ipcHandlers.get('dot:drop')({ ...trusted, sender }), { ok: true, data: undefined });
});

test('opens the dot in the default bottom-right corner of the primary display', async () => {
  const { dotWindow } = await boot();

  assert.deepEqual([dotWindow().options.x, dotWindow().options.y], [1344, 804]);
  assert.deepEqual([dotWindow().options.width, dotWindow().options.height], [72, 72]);
});

test('opens the dot where it was left', async () => {
  const files = { [DOT_FILE]: JSON.stringify({ displayId: 2, positions: { 2: { x: 3000, y: 300 } } }) };

  const { dotWindow } = await boot({ files });

  assert.deepEqual([dotWindow().options.x, dotWindow().options.y], [3000, 300]);
});

test('a click on the dot opens the full window', async () => {
  const { ipcHandlers, dotWindow, window } = await boot({ argv: ['--fake-api'] });

  await ipcHandlers.get('dot:activate')({ ...trusted, sender: dotWindow().webContents });

  assert.equal(window.focused, 1);
});

test('dot:activate and dot:drop from any other window are ignored', async () => {
  const { ipcHandlers, window, written } = await boot({ argv: ['--fake-api'] });
  const sender = window.webContents;

  await ipcHandlers.get('dot:activate')({ ...trusted, sender });
  await ipcHandlers.get('dot:drop')({ ...trusted, sender });

  assert.equal(window.focused, 0);
  assert.deepEqual(written, []);
});

test('dropping the dot snaps it to an edge and remembers its place on that display', async () => {
  const { ipcHandlers, dotWindow, written } = await boot({ argv: ['--fake-api'] });
  const dot = dotWindow();
  const move = (offset) => ipcHandlers.get('window:move')({ ...trusted, sender: dot.webContents }, offset);

  await move({ dx: -1000, dy: -300 });
  await ipcHandlers.get('dot:drop')({ ...trusted, sender: dot.webContents });

  assert.deepEqual(dot.position, [8, 504]);
  assert.deepEqual(JSON.parse(written.at(-1)[1]), { hidden: false, displayId: 1, positions: { 1: { x: 8, y: 504 } } });
  assert.equal(written.at(-1)[0], DOT_FILE);
});

test('the tray offers to hide the dot, and the choice survives a restart', async () => {
  const first = await boot({ platform: 'linux', argv: ['--fake-api'] });
  assert.equal(first.trays[0].contextMenu.template[1].label, 'Hide floating dot');

  first.trays[0].contextMenu.template[1].click();

  assert.equal(first.dotWindow().hidden, 1);
  assert.equal(first.trays[0].contextMenu.template[1].label, 'Show floating dot');
  const second = await boot({ platform: 'linux', argv: ['--fake-api'], files: first.files });
  assert.equal(second.dotWindow().inactiveShows, 0);
  assert.equal(second.trays[0].contextMenu.template[1].label, 'Show floating dot');

  second.trays[0].contextMenu.template[1].click();

  assert.equal(second.dotWindow().inactiveShows, 1);
});

test('the dot shows working while a reply streams and attention when nobody was looking', async () => {
  const { ipcHandlers, dotWindow, window } = await boot({ argv: ['--fake-api'] });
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
  const { ipcHandlers, dotWindow, window } = await boot({ argv: ['--fake-api'] });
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
  const { ipcHandlers, dotWindow, window } = await boot({ argv: ['--fake-api'] });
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
  const { window, state } = await boot({ platform, files, argv: ['--fake-api'] });

  window.close();

  assert.equal(state.quits, quits ? 1 : 0);
});
