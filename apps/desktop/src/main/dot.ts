import type * as Electron from 'electron';
import type { DotState, DotStateEvent } from '../shared/deski-api.js';
import {
  parseDotMemory,
  rememberHidden,
  rememberPosition,
  startPlacement,
  type DotMemory,
} from './dot-memory.ts';
import { DOT_WINDOW_SIZE, snapToEdge, type Rectangle } from './placement.ts';
import type { StateFile } from './state-file.ts';

export type DotScreen = Pick<Electron.Screen, 'getAllDisplays' | 'getPrimaryDisplay' | 'getDisplayMatching' | 'on'>;

export interface DotOptions {
  screen: DotScreen;
  platform: NodeJS.Platform;
  /** Where the position and the hidden choice are remembered. */
  file: StateFile;
  /** Opens a window in dot mode with the app's usual hardening and loads the renderer into it. */
  openWindow(options: Electron.BrowserWindowConstructorOptions): Promise<Electron.BrowserWindow>;
  /** Runs `callback` after `delay` ms; the returned function cancels it. */
  schedule(callback: () => void, delay: number): () => void;
}

export interface Dot {
  open(): Promise<void>;
  /** Whether the user wants the dot shown (the remembered choice). */
  isVisible(): boolean;
  setVisible(visible: boolean): void;
  setState(state: DotState): void;
  /** Where the dot is on screen, or null while it is hidden or not open. */
  bounds(): Rectangle | null;
  /** Whether these web contents are the dot's own. */
  owns(contents: Electron.WebContents): boolean;
  /**
   * The user moved the dot. Once it has not moved for 300 ms the drag is over:
   * the dot snaps to the nearest edge and remembers where it rests.
   */
  moved(): void;
}

/** How long the dot must stay still before a drag counts as finished. */
export const DRAG_SETTLE_MS = 300;

const STATE_EVENT: DotStateEvent = 'dot:state';

/** The small frameless, transparent, always-on-top window that carries the mark. */
export function createDot({ screen, platform, file, openWindow, schedule }: DotOptions): Dot {
  let memory: DotMemory = parseDotMemory(undefined);
  let window: Electron.BrowserWindow | null = null;
  let state: DotState = { kind: 'idle', unread: 0 };
  let cancelSettle: (() => void) | null = null;

  const persist = (): void => void file.write(JSON.stringify(memory));
  const send = (): void => window?.webContents.send(STATE_EVENT, state);

  /** Brings the dot back to an edge of the screen after a display was removed or resized. */
  function keepOnScreen(): void {
    if (window === null) return;
    const bounds = window.getBounds();
    const { x, y } = snapToEdge(bounds, DOT_WINDOW_SIZE, screen.getDisplayMatching(bounds).workArea);
    window.setPosition(Math.round(x), Math.round(y));
  }

  /** Snaps the dot to the nearest edge of its display and remembers where it rests. */
  function settle(): void {
    cancelSettle = null;
    if (window === null) return;
    const bounds = window.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const { x, y } = snapToEdge(bounds, DOT_WINDOW_SIZE, display.workArea);
    window.setPosition(Math.round(x), Math.round(y));
    memory = rememberPosition(memory, display.id, { x: Math.round(x), y: Math.round(y) });
    persist();
  }

  return {
    async open() {
      memory = parseDotMemory(file.read());
      const displays = screen.getAllDisplays().map(({ id, workArea }) => ({ id, workArea }));
      const { position } = startPlacement(memory, displays, screen.getPrimaryDisplay().id);
      const dot = await openWindow({
        ...DOT_WINDOW_SIZE,
        ...position,
        title: 'Deski',
        frame: false,
        transparent: true,
        hasShadow: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        // A click on the dot must not pull focus from the app the user is in.
        focusable: false,
        show: false,
      });
      window = dot;
      dot.on('closed', () => {
        window = null;
      });
      // Keep the dot over full-screen apps and in every Space, without
      // turning Deski into a dock-less accessory app.
      if (platform === 'darwin') {
        dot.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      }
      screen.on('display-removed', keepOnScreen);
      screen.on('display-metrics-changed', keepOnScreen);
      send();
      if (!memory.hidden) dot.showInactive();
    },
    isVisible: () => !memory.hidden,
    setVisible(visible) {
      memory = rememberHidden(memory, !visible);
      persist();
      if (visible) window?.showInactive();
      else window?.hide();
    },
    setState(next) {
      state = next;
      send();
    },
    bounds: () => (window !== null && !memory.hidden ? window.getBounds() : null),
    owns: (contents) => window !== null && window.webContents === contents,
    moved() {
      if (window === null) return;
      cancelSettle?.();
      cancelSettle = schedule(settle, DRAG_SETTLE_MS);
    },
  };
}
