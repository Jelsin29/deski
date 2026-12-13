import type * as Electron from 'electron';
import type * as NodeFs from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { BackendMode, ChatOpenEvent, DotVisibilityEvent, FullWindowActivity, ShortcutChangeEvent, WindowMode } from '../shared/deski-api.js';
import { createBackendClient } from './backend-client.ts';
import { createDot } from './dot.ts';
import { createDotState } from './dot-state.ts';
import { createFakeBackendClient } from './fake-backend.ts';
import { registerIpcHandlers } from './ipc.ts';
import { mainLabels } from './labels.ts';
import type { Locale } from '../shared/locale.ts';
import { createSecureWindow } from './secure-window.ts';
import { createPanel } from './panel.ts';
import { planDisplay, X11_FLAG } from './platform.ts';
import { createShortcutController } from './shortcut.ts';
import { createLaunchAtLogin } from './login-item.ts';
import { createStateFile, type StateFile } from './state-file.ts';
import { createTray } from './tray.ts';

/** The Electron members the main process uses, injected so tests can supply fakes. */
export type ElectronMain = Pick<
  typeof Electron,
  'app' | 'BrowserWindow' | 'nativeTheme' | 'session' | 'ipcMain' | 'Tray' | 'Menu' | 'nativeImage' | 'screen' | 'globalShortcut'
>;

/** Process-level inputs, injected for the same reason. */
export interface HostEnvironment {
  argv: readonly string[];
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  /** The file system: the small state files in the app's data folder, and the Linux autostart entry. */
  fs: Pick<typeof NodeFs, 'readFileSync' | 'writeFileSync' | 'existsSync' | 'mkdirSync' | 'rmSync'>;
  /** The executable that started the app, which launch at login registers. */
  execPath: string;
  /** Where startup failures are reported; the console unless a host supplies its own. */
  log?: Pick<Console, 'error'>;
}

const resolve = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

const RENDERER_PATH = resolve('../renderer/index.html');
const PRELOAD_PATH = resolve('../preload/index.cjs');
const ICON_PATH = resolve('../../assets/icon.png');
const TRAY_TEMPLATE_PATH = resolve('../../assets/tray/trayTemplate.png');
/** What `deski --toggle` passes, and what a desktop shortcut runs where the app cannot register its own. */
const TOGGLE_FLAG = '--toggle';
const CHAT_OPEN: ChatOpenEvent = 'chat:open';
const SHORTCUT_CHANGED: ShortcutChangeEvent = 'shortcut:changed';
const DOT_VISIBILITY: DotVisibilityEvent = 'dot:visibility-changed';
// The exact URL the renderer document is served from; IPC is bound to it.
const RENDERER_URL = pathToFileURL(RENDERER_PATH).href;

/** Validates the configured backend address; returns its origin, or undefined when none is set. */
export function loopbackBackendUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  // Never include the raw setting in startup diagnostics.
  const invalid = 'DESKI_BACKEND_URL must be a loopback HTTP(S) address.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(invalid);
  }
  // Only a bare address is accepted: no credentials, path, query or fragment.
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.href !== `${url.origin}/`) {
    throw new Error(invalid);
  }
  return url.origin;
}

export function startDeski(electron: ElectronMain, host: HostEnvironment): void {
  const { app, BrowserWindow, nativeTheme, session, ipcMain, screen, globalShortcut } = electron;
  // One Deski runs at a time: a second launch hands its arguments to the first and exits.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  const display = planDisplay(host.platform, host.env, host.argv);
  if (display.needsX11) {
    // Chromium picks its windowing backend before any script runs, so the
    // flag only counts on a new process. The lock goes back first: the new
    // one is the instance that keeps it.
    app.releaseSingleInstanceLock();
    app.relaunch({ args: [...host.argv.slice(1), X11_FLAG] });
    app.exit(0);
    return;
  }
  const profileToken = host.env.DESKI_PROFILE_TOKEN;
  delete host.env.DESKI_PROFILE_TOKEN;
  // `npm run dev:fake` passes --fake-api to answer with the development stand-in.
  const backendMode: BackendMode = host.argv.includes('--fake-api') ? 'fake' : 'live';

  const log = host.log ?? console;
  // Native Wayland cannot place a window or keep it on top: without the dot and
  // the panel, the tray and the full window are what is left.
  const { floating } = display;
  const stateFiles = new Map<string, StateFile>();
  /** A small JSON file in the app's data folder, which is only known once the app is ready. */
  const stateFile = (name: string): StateFile => ({
    read: () => stateFileNamed(name).read(),
    write: (text) => stateFileNamed(name).write(text),
  });
  function stateFileNamed(name: string): StateFile {
    let file = stateFiles.get(name);
    if (file === undefined) {
      file = createStateFile(host.fs, join(app.getPath('userData'), name), log);
      stateFiles.set(name, file);
    }
    return file;
  }

  // Whoever changes the shortcut tells these, so the panel's hint and the tray never drift from it.
  const shortcutListeners: Array<(shortcut: string | null) => void> = [
    (shortcut) => panel.send(SHORTCUT_CHANGED, { shortcut }),
  ];
  const shortcutController = createShortcutController({
    globalShortcut,
    platform: host.platform,
    supported: floating,
    file: stateFile('shortcut.json'),
    toggle: () => togglePanel(),
    log,
    onChange: (shortcut) => shortcutListeners.forEach((listener) => listener(shortcut)),
  });
  const secureWindow = (mode: WindowMode, options: Electron.BrowserWindowConstructorOptions) =>
    createSecureWindow(
      { BrowserWindow, preloadPath: PRELOAD_PATH, rendererUrl: RENDERER_URL, backendMode, shortcut: shortcutController.current },
      mode,
      options,
    );

  // The language the app preference resolved to, as reported by a window; until
  // one reports, the tray falls back to the system language.
  let reportedLocale: Locale | null = null;
  const trayLabels = () => mainLabels(reportedLocale === null ? [app.getLocale()] : [reportedLocale]);
  // Set once the tray exists; a language reported later relabels it.
  let relabelTray: ((labels: ReturnType<typeof mainLabels>) => void) | null = null;

  // The full window, while the user has it open.
  let mainWindow: Electron.BrowserWindow | null = null;
  // What the full window last reported: its chat, and whether a reply streams in it.
  let fullActivity: FullWindowActivity = { chatId: null, busy: false };
  // A dot click found a reply still streaming in the full window: it is hidden and
  // closes, handing its chat to the panel, once that reply has been saved.
  let swapPending = false;

  const dot = createDot({
    screen,
    platform: host.platform,
    file: stateFile('dot.json'),
    openWindow: async (options) => {
      const window = secureWindow('dot', options);
      await window.loadFile(RENDERER_PATH);
      return window;
    },
    schedule: (callback, delay) => {
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    },
  });
  const panel = createPanel({
    screen,
    platform: host.platform,
    dotBounds: dot.bounds,
    openWindow: async (options) => {
      const window = secureWindow('panel', options);
      await window.loadFile(RENDERER_PATH);
      return window;
    },
    now: Date.now,
    onShown: () => dotState.acknowledge(),
  });
  const dotState = createDotState({
    // Replies are "seen" while the user has the full window or the panel in front of them.
    isAttended: () => (mainWindow?.isFocused() ?? false) || panel.isVisible(),
    onChange: dot.setState,
  });

  const reopen = (): void => void openFullWindow().catch(failStartup);
  // Without floating windows there is no panel: the full window is what opens.
  const panelFailed = (error: unknown): void => log.error('Unable to open the panel:', error);
  const showPanel = floating ? (): void => void panel.show().catch(panelFailed) : reopen;
  const togglePanel = floating ? (): void => void panel.toggle().catch(panelFailed) : reopen;

  /** Shows the full window, bringing the open one to the front or creating it. */
  async function openFullWindow(): Promise<void> {
    // The panel and the full window are never shown together, and the user asked for this one.
    panel.hide();
    swapPending = false;
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    await createWindow();
  }

  /** Whether the user can see the full window; a minimized one is not open for this purpose. */
  const fullWindowShown = (): boolean => mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isVisible();

  /** A dot click with the full window open: it goes away and the panel takes over its chat. */
  function swapForPanel(): void {
    if (fullActivity.busy) {
      // Closing now would drop the reply that is still arriving: the window hides, and the swap finishes when it settles.
      swapPending = true;
      mainWindow?.hide();
      return;
    }
    swapPending = false;
    const { chatId } = fullActivity;
    mainWindow?.close();
    void panel.show().then(() => panel.send(CHAT_OPEN, chatId)).catch(panelFailed);
  }

  async function createWindow(): Promise<void> {
    fullActivity = { chatId: null, busy: false };
    const window = secureWindow('full', {
      width: 1120,
      height: 760,
      minWidth: 720,
      minHeight: 520,
      title: 'Deski',
      icon: ICON_PATH,
      show: false,
      // Matches the theme background so no white flash appears before paint.
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#17171a' : '#ffffff',
      titleBarStyle: host.platform === 'darwin' ? 'hiddenInset' : 'default',
    });

    mainWindow = window;
    window.on('closed', () => {
      mainWindow = null;
      swapPending = false;
      // Linux trays are not guaranteed to exist, so without the dot there would
      // be nothing left to bring Deski back from; macOS and Windows keep running.
      if (host.platform === 'linux' && !(floating && dot.isVisible())) app.quit();
    });
    window.on('focus', dotState.acknowledge);
    window.once('ready-to-show', () => window.show());
    await window.loadFile(RENDERER_PATH);
  }

  function failStartup(error: unknown): void {
    log.error('Unable to open Deski:', error);
    app.exit(1);
  }

  const started = app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
      callback(false);
    });
    session.defaultSession.setPermissionCheckHandler(() => false);
    const backend =
      backendMode === 'fake'
        ? createFakeBackendClient()
        : createBackendClient(loopbackBackendUrl(host.env.DESKI_BACKEND_URL), host.fetch, profileToken);
    // Whoever shows the dot (the tray, the panel) tells these, so they never drift apart.
    const dotVisibilityListeners: Array<(visible: boolean) => void> = [
      (visible) => panel.send(DOT_VISIBILITY, { visible }),
    ];
    const setDotVisible = (visible: boolean): void => {
      dot.setVisible(visible);
      dotVisibilityListeners.forEach((listener) => listener(dot.isVisible()));
    };
    const checkBackend = (): void => void backend.health().then(dotState.healthChecked);
    registerIpcHandlers(backend, ipcMain, RENDERER_URL, {
      moveWindow: (sender, { dx, dy }) => {
        const window = BrowserWindow.fromWebContents(sender);
        if (window === null) return;
        const { x, y } = window.getBounds();
        window.setPosition(x + dx, y + dy);
        // The dot snaps to an edge once it has stopped moving.
        if (dot.owns(sender)) dot.moved();
      },
      activateDot: (sender) => {
        if (!dot.owns(sender)) return;
        // An offline dot promises to retry the connection when it is clicked.
        if (dotState.get().kind === 'offline') checkBackend();
        // A swap that waits for a reply owns the dot until it finishes.
        if (swapPending) return;
        if (fullWindowShown()) swapForPanel();
        else togglePanel();
      },
      dotVisible: dot.isVisible,
      setDotVisible: (sender, visible) => {
        if (panel.owns(sender)) setDotVisible(visible);
        return dot.isVisible();
      },
      setLocale: (locale) => {
        reportedLocale = locale;
        relabelTray?.(trayLabels());
      },
      hidePanel: (sender) => {
        if (panel.owns(sender)) panel.hide();
      },
      expandPanel: (sender, chatId) => {
        if (!panel.owns(sender)) return;
        void openFullWindow()
          .then(() => mainWindow?.webContents.send(CHAT_OPEN, chatId))
          .catch(failStartup);
      },
      reportFullActivity: (sender, activity) => {
        if (mainWindow === null || mainWindow.isDestroyed() || sender !== mainWindow.webContents) return;
        fullActivity = activity;
        if (swapPending && !activity.busy) swapForPanel();
      },
      shortcutInfo: shortcutController.info,
      setShortcut: shortcutController.set,
      holdPanel: (sender, held) => {
        if (panel.owns(sender)) panel.hold(held);
      },
      setPanelFullScreen: (sender, on) => (panel.owns(sender) ? panel.setFullScreen(on) : panel.isFullScreen()),
      activity: dotState,
    });
    app.dock?.setIcon(ICON_PATH);
    shortcutController.start();
    let dotOpened = false;
    if (floating) {
      // The dot is a convenience: failing to open it must not take the app down.
      dotOpened = await dot
        .open()
        .then(() => true, (error: unknown) => {
          log.error('Unable to open the floating dot:', error);
          return false;
        });
      checkBackend();
    }
    // A launch that opened the dot shows only the dot and the tray; the full window
    // opens on demand. Without a dot, or where a hidden dot would leave no visible
    // way back in (Linux trays are not guaranteed), the full window is what opens.
    if (!dotOpened || (host.platform === 'linux' && !dot.isVisible())) await createWindow();
    const tray = createTray(electron, {
      platform: host.platform,
      templateIconPath: TRAY_TEMPLATE_PATH,
      appIconPath: ICON_PATH,
      labels: trayLabels(),
      dotVisible: floating ? dot.isVisible() : null,
      shortcut: shortcutController.current(),
      launchAtLogin: createLaunchAtLogin({
        app,
        platform: host.platform,
        env: host.env,
        fs: host.fs,
        execPath: host.execPath,
        appPath: app.getAppPath(),
        isPackaged: app.isPackaged,
        log,
      }),
      actions: {
        activate: togglePanel,
        openFullWindow: reopen,
        toggleDot: () => setDotVisible(!dot.isVisible()),
        quit: () => app.quit(),
      },
    });
    relabelTray = tray.setLabels;
    dotVisibilityListeners.push(tray.setDotVisible);
    shortcutListeners.push(tray.setShortcut);
    app.on('will-quit', () => {
      tray.destroy();
      globalShortcut.unregisterAll();
    });
    app.on('activate', reopen);
    // A first launch with --toggle opens the panel once the app is up.
    if (host.argv.includes(TOGGLE_FLAG)) showPanel();
  }).catch(failStartup);

  // A second launch's arguments: --toggle toggles the panel, anything else opens the full window.
  app.on('second-instance', (_event, argv) => {
    void started.then(argv.includes(TOGGLE_FLAG) ? togglePanel : reopen);
  });

  app.on('window-all-closed', () => {
    if (host.platform !== 'darwin') app.quit();
  });
}
