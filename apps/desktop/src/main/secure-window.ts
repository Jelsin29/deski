import type * as Electron from 'electron';
import type { BackendMode, WindowMode } from '../shared/deski-api.js';

export interface SecureWindowConfig {
  BrowserWindow: typeof Electron.BrowserWindow;
  preloadPath: string;
  /** The exact URL of the only document a window may show; reloading it stays allowed. */
  rendererUrl: string;
  backendMode: BackendMode;
}

/**
 * Creates a window with the app's hardening, whatever surface it is: a
 * sandboxed, context-isolated renderer with no Node.js and no webviews, and
 * every new window, redirect and navigation away from the page denied. The
 * caller loads the page. `mode` tells the preload which surface this is.
 */
export function createSecureWindow(
  { BrowserWindow, preloadPath, rendererUrl, backendMode }: SecureWindowConfig,
  mode: WindowMode,
  options: Electron.BrowserWindowConstructorOptions,
): Electron.BrowserWindow {
  const window = new BrowserWindow({
    ...options,
    webPreferences: {
      preload: preloadPath,
      additionalArguments: [`--deski-backend-mode=${backendMode}`, `--deski-window-mode=${mode}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // A reload of the page itself (the language change relies on it) raises
  // will-navigate with the page's own URL; every other target stays denied.
  window.webContents.on('will-navigate', (event) => {
    if (event.url !== rendererUrl) event.preventDefault();
  });
  window.webContents.on('will-redirect', (event) => event.preventDefault());
  return window;
}
