import type * as Electron from 'electron';
import type { ShortcutInfo, ShortcutOutcome } from '../shared/deski-api.js';
import { normalizeAccelerator } from './accelerator.ts';
import type { StateFile } from './state-file.ts';

/** Alt+Space opens Deski like a launcher; Windows reserves it for the window menu, so it adds Ctrl. */
export function shortcutFor(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'Ctrl+Alt+Space' : 'Alt+Space';
}

export interface ShortcutOptions {
  globalShortcut: Pick<Electron.GlobalShortcut, 'register' | 'unregister'>;
  platform: NodeJS.Platform;
  supported: boolean;
  /** Where the chosen shortcut is remembered. */
  file: StateFile;
  toggle: () => void;
  log: Pick<Console, 'error'>;
  /** Told the new shortcut after one was applied, so the tray can show it. */
  onChange: (shortcut: string) => void;
}

export interface ShortcutController {
  /** Registers the saved shortcut, or the default; failing to is reported, not fatal. */
  start(): void;
  current(): string | null;
  info(): ShortcutInfo;
  /**
   * Applies a new shortcut live: it is bound first, then saved, and only then
   * is the old one released, so a refusal leaves everything as it was.
   */
  set(text: string): ShortcutOutcome;
}

/** The saved shortcut in its normal spelling, or null when there is none or it is no longer valid. */
function savedShortcut(text: string | undefined, platform: NodeJS.Platform): string | null {
  if (text === undefined) return null;
  let stored: unknown;
  try {
    stored = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof stored !== 'object' || stored === null) return null;
  const { shortcut } = stored as Record<string, unknown>;
  if (typeof shortcut !== 'string') return null;
  const checked = normalizeAccelerator(shortcut, platform);
  return checked.ok ? checked.accelerator : null;
}

/** Owns the one global shortcut that toggles the panel. */
export function createShortcutController({
  globalShortcut,
  platform,
  supported,
  file,
  toggle,
  log,
  onChange,
}: ShortcutOptions): ShortcutController {
  const fallback = shortcutFor(platform);
  let current: string | null = null;

  const controller: ShortcutController = {
    start() {
      if (!supported) return;
      const accelerator = savedShortcut(file.read(), platform) ?? fallback;
      try {
        if (globalShortcut.register(accelerator, toggle)) {
          current = accelerator;
        } else {
          log.error(`Unable to register the global shortcut ${accelerator}; another app may be using it.`);
        }
      } catch (error) {
        log.error(`Unable to register the global shortcut ${accelerator}:`, error);
      }
    },
    current: () => current,
    info: () => ({ shortcut: current, default: fallback, supported }),
    set(text) {
      if (!supported) return { saved: false, reason: 'unsupported' };
      const checked = normalizeAccelerator(text, platform);
      if (!checked.ok) return { saved: false, reason: checked.reason };
      const { accelerator } = checked;
      if (accelerator === current) return { saved: true, shortcut: accelerator };
      try {
        if (!globalShortcut.register(accelerator, toggle)) return { saved: false, reason: 'taken' };
      } catch {
        return { saved: false, reason: 'invalid' };
      }
      if (!file.write(JSON.stringify({ shortcut: accelerator }))) {
        globalShortcut.unregister(accelerator);
        return { saved: false, reason: 'unsaved' };
      }
      if (current !== null) globalShortcut.unregister(current);
      current = accelerator;
      onChange(accelerator);
      return { saved: true, shortcut: accelerator };
    },
  };
  return controller;
}
