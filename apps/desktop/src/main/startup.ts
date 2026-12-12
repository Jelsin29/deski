import type * as Electron from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { BackendMode } from '../shared/deski-api.js';
import { createBackendClient } from './backend-client.ts';
import { createFakeBackendClient } from './fake-backend.ts';
import { registerIpcHandlers } from './ipc.ts';
import { mainLabels } from './labels.ts';
import { createTray } from './tray.ts';

/** The Electron members the main process uses, injected so tests can supply fakes. */
export type ElectronMain = Pick<
  typeof Electron,
  'app' | 'BrowserWindow' | 'nativeTheme' | 'session' | 'ipcMain' | 'Tray' | 'Menu' | 'nativeImage'
>;

/** Process-level inputs, injected for the same reason. */
export interface HostEnvironment {
  argv: readonly string[];
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  /** Where startup failures are reported; the console unless a host supplies its own. */
  log?: Pick<Console, 'error'>;
}

const resolve = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

const RENDERER_PATH = resolve('../renderer/index.html');
const PRELOAD_PATH = resolve('../preload/index.cjs');
const ICON_PATH = resolve('../../assets/icon.png');
const TRAY_TEMPLATE_PATH = resolve('../../assets/tray/trayTemplate.png');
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
  const { app, BrowserWindow, nativeTheme, session, ipcMain } = electron;
  const profileToken = host.env.DESKI_PROFILE_TOKEN;
  delete host.env.DESKI_PROFILE_TOKEN;
  // `npm run dev:fake` passes --fake-api to answer with the development stand-in.
  const backendMode: BackendMode = host.argv.includes('--fake-api') ? 'fake' : 'live';

  // The full window, while the user has it open.
  let mainWindow: Electron.BrowserWindow | null = null;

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
    const window = new BrowserWindow({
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
      webPreferences: {
        preload: PRELOAD_PATH,
        additionalArguments: [`--deski-backend-mode=${backendMode}`],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    });

    mainWindow = window;
    window.on('closed', () => {
      mainWindow = null;
    });
    window.once('ready-to-show', () => window.show());
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // A reload of the page itself (the language change relies on it) raises
    // will-navigate with the page's own URL; every other target stays denied.
    window.webContents.on('will-navigate', (event) => {
      if (event.url !== RENDERER_URL) event.preventDefault();
    });
    window.webContents.on('will-redirect', (event) => event.preventDefault());
    await window.loadFile(RENDERER_PATH);
  }

  function failStartup(error: unknown): void {
    (host.log ?? console).error('Unable to open Deski:', error);
    app.exit(1);
  }

  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
      callback(false);
    });
    session.defaultSession.setPermissionCheckHandler(() => false);
    registerIpcHandlers(
      backendMode === 'fake'
        ? createFakeBackendClient()
        : createBackendClient(loopbackBackendUrl(host.env.DESKI_BACKEND_URL), host.fetch, profileToken),
      ipcMain,
      RENDERER_URL,
      (sender, { dx, dy }) => {
        const window = BrowserWindow.fromWebContents(sender);
        if (window === null) return;
        const { x, y } = window.getBounds();
        window.setPosition(x + dx, y + dy);
      },
    );
    app.dock?.setIcon(ICON_PATH);
    await createWindow();
    const reopen = (): void => void openFullWindow().catch(failStartup);
    const tray = createTray(electron, {
      platform: host.platform,
      templateIconPath: TRAY_TEMPLATE_PATH,
      appIconPath: ICON_PATH,
      labels: mainLabels([app.getLocale()]),
      actions: { activate: reopen, quit: () => app.quit() },
    });
    app.on('will-quit', () => tray.destroy());
    app.on('activate', reopen);
  }).catch(failStartup);

  app.on('window-all-closed', () => {
    if (host.platform !== 'darwin') app.quit();
  });
}
