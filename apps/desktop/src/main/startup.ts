import type * as Electron from 'electron';
import type * as NodeFs from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { BackendMode, ChatOpenEvent, DotVisibilityEvent, WindowMode } from '../shared/deski-api.js';
import { createBackendClient } from './backend-client.ts';
import { createDot } from './dot.ts';
import { createDotState } from './dot-state.ts';
import { createFakeBackendClient } from './fake-backend.ts';
import { registerIpcHandlers } from './ipc.ts';
import { mainLabels } from './labels.ts';
import { createSecureWindow } from './secure-window.ts';
import { createPanel } from './panel.ts';
import { supportsFloatingWindows } from './platform.ts';
import { registerPanelShortcut } from './shortcut.ts';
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
  /** The file system, for the small state file in the app's data folder. */
  fs: Pick<typeof NodeFs, 'readFileSync' | 'writeFileSync'>;
  /** Where startup failures are reported; the console unless a host supplies its own. */
  log?: Pick<Console, 'error'>;
}

const resolve = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

const RENDERER_PATH = resolve('../renderer/index.html');
const PRELOAD_PATH = resolve('../preload/index.cjs');
const ICON_PATH = resolve('../../assets/icon.png');
const TRAY_TEMPLATE_PATH = resolve('../../assets/tray/trayTemplate.png');
const CHAT_OPEN: ChatOpenEvent = 'chat:open';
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
  const profileToken = host.env.DESKI_PROFILE_TOKEN;
  delete host.env.DESKI_PROFILE_TOKEN;
  // `npm run dev:fake` passes --fake-api to answer with the development stand-in.
  const backendMode: BackendMode = host.argv.includes('--fake-api') ? 'fake' : 'live';

  const log = host.log ?? console;
  // Wayland cannot place a window or keep it on top: without the dot and the
  // panel, the tray and the full window are what is left.
  const floating = supportsFloatingWindows(host.platform, host.env, host.argv);
  // Known once the shortcut is registered, which happens before any panel opens.
  let shortcut: string | null = null;
  const secureWindow = (mode: WindowMode, options: Electron.BrowserWindowConstructorOptions) =>
    createSecureWindow(
      { BrowserWindow, preloadPath: PRELOAD_PATH, rendererUrl: RENDERER_URL, backendMode, shortcut: () => shortcut },
      mode,
      options,
    );

  // The full window, while the user has it open.
  let mainWindow: Electron.BrowserWindow | null = null;

  const dot = createDot({
    screen,
    platform: host.platform,
    // Resolved on first use: the data folder is only known once the app is ready.
    file: {
      read: () => dotFile().read(),
      write: (text) => dotFile().write(text),
    },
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

  /** Shows the full window, bringing the open one to the front or creating it. */
  async function openFullWindow(): Promise<void> {
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    await createWindow();
  }

  async function createWindow(): Promise<void> {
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
      // Linux trays are not guaranteed to exist, so without the dot there would
      // be nothing left to bring Deski back from; macOS and Windows keep running.
      if (host.platform === 'linux' && !(floating && dot.isVisible())) app.quit();
    });
    window.on('focus', dotState.acknowledge);
    window.once('ready-to-show', () => window.show());
    await window.loadFile(RENDERER_PATH);
  }

  let dotStateFile: StateFile | undefined;
  function dotFile(): StateFile {
    dotStateFile ??= createStateFile(host.fs, join(app.getPath('userData'), 'dot.json'), log);
    return dotStateFile;
  }

  function failStartup(error: unknown): void {
    log.error('Unable to open Deski:', error);
    app.exit(1);
  }

  app.whenReady().then(async () => {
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
    const reopen = (): void => void openFullWindow().catch(failStartup);
    const togglePanel = floating
      ? (): void => void panel.toggle().catch((error: unknown) => log.error('Unable to open the panel:', error))
      : reopen;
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
        togglePanel();
      },
      dotVisible: dot.isVisible,
      setDotVisible: (sender, visible) => {
        if (panel.owns(sender)) setDotVisible(visible);
        return dot.isVisible();
      },
      hidePanel: (sender) => {
        if (panel.owns(sender)) panel.hide();
      },
      expandPanel: (sender, chatId) => {
        if (!panel.owns(sender)) return;
        panel.hide();
        void openFullWindow()
          .then(() => mainWindow?.webContents.send(CHAT_OPEN, chatId))
          .catch(failStartup);
      },
      holdPanel: (sender, held) => {
        if (panel.owns(sender)) panel.hold(held);
      },
      setPanelFullScreen: (sender, on) => (panel.owns(sender) ? panel.setFullScreen(on) : panel.isFullScreen()),
      activity: dotState,
    });
    app.dock?.setIcon(ICON_PATH);
    if (floating) shortcut = registerPanelShortcut(globalShortcut, host.platform, togglePanel, log);
    await createWindow();
    if (floating) {
      // The dot is a convenience: failing to open it must not take the app down.
      await dot.open().catch((error: unknown) => log.error('Unable to open the floating dot:', error));
      checkBackend();
    }
    const tray = createTray(electron, {
      platform: host.platform,
      templateIconPath: TRAY_TEMPLATE_PATH,
      appIconPath: ICON_PATH,
      labels: mainLabels([app.getLocale()]),
      dotVisible: floating ? dot.isVisible() : null,
      shortcut,
      actions: {
        activate: togglePanel,
        openFullWindow: reopen,
        toggleDot: () => setDotVisible(!dot.isVisible()),
        quit: () => app.quit(),
      },
    });
    dotVisibilityListeners.push(tray.setDotVisible);
    app.on('will-quit', () => {
      tray.destroy();
      globalShortcut.unregisterAll();
    });
    app.on('activate', reopen);
  }).catch(failStartup);

  app.on('window-all-closed', () => {
    if (host.platform !== 'darwin') app.quit();
  });
}
