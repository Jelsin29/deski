import type * as Electron from 'electron';

/** Alt+Space opens Deski like a launcher; Windows reserves it for the window menu, so it adds Ctrl. */
export function shortcutFor(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'Ctrl+Alt+Space' : 'Alt+Space';
}

/**
 * Registers the global shortcut that toggles the panel and returns it, or
 * null when it could not be registered (another app holds it, or the system
 * refuses): that is reported, and Deski carries on with the tray and the dot.
 */
export function registerPanelShortcut(
  globalShortcut: Pick<Electron.GlobalShortcut, 'register'>,
  platform: NodeJS.Platform,
  toggle: () => void,
  log: Pick<Console, 'error'>,
): string | null {
  const accelerator = shortcutFor(platform);
  try {
    if (globalShortcut.register(accelerator, toggle)) return accelerator;
    log.error(`Unable to register the global shortcut ${accelerator}; another app may be using it.`);
  } catch (error) {
    log.error(`Unable to register the global shortcut ${accelerator}:`, error);
  }
  return null;
}
