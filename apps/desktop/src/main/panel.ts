import type * as Electron from 'electron';
import { panelBesideDot, panelInCorner, PANEL_SIZE, type Rectangle } from './placement.ts';

export interface PanelOptions {
  screen: Pick<Electron.Screen, 'getCursorScreenPoint' | 'getDisplayNearestPoint'>;
  platform: NodeJS.Platform;
  /** Where the visible dot is, or null when there is none to sit beside. */
  dotBounds(): Rectangle | null;
  /** Opens a window in panel mode with the app's usual hardening and loads the renderer into it. */
  openWindow(options: Electron.BrowserWindowConstructorOptions): Promise<Electron.BrowserWindow>;
  now(): number;
  /** The panel came to the front: its replies are being looked at. */
  onShown(): void;
}

export interface Panel {
  toggle(): Promise<void>;
  show(): Promise<void>;
  hide(): void;
  isVisible(): boolean;
  /** A file picker is open (true) or closed (false): the focus it takes must not hide the panel. */
  hold(held: boolean): void;
  owns(contents: Electron.WebContents): boolean;
}

// A click on the dot or the tray first blurs the panel, which hides it, and
// only then arrives as a click. Within this window it is the same gesture.
const BLUR_CLICK_WINDOW_MS = 300;

/** The compact quick-chat window: created on first use, hidden on Esc or blur. */
export function createPanel({ screen, platform, dotBounds, openWindow, now, onShown }: PanelOptions): Panel {
  let window: Electron.BrowserWindow | null = null;
  let opening: Promise<Electron.BrowserWindow> | null = null;
  let held = false;
  let hiddenByBlurAt = Number.NEGATIVE_INFINITY;

  async function create(): Promise<Electron.BrowserWindow> {
    const panel = await openWindow({
      ...PANEL_SIZE,
      title: 'Deski',
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // On macOS a panel can take the keyboard without activating the app, so it
      // does not drag the full window forward and lose the focus it just took.
      ...(platform === 'darwin' ? { type: 'panel' } : {}),
      show: false,
    });
    panel.on('closed', () => {
      window = null;
    });
    panel.on('focus', () => {
      held = false;
    });
    panel.on('blur', () => {
      if (held) {
        // The picker took the focus; the next loss of focus is a real one.
        held = false;
        return;
      }
      hiddenByBlurAt = now();
      panel.hide();
    });
    if (platform === 'darwin') {
      panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    }
    return panel;
  }

  async function ensureWindow(): Promise<Electron.BrowserWindow> {
    if (window !== null) return window;
    opening ??= create().finally(() => {
      opening = null;
    });
    window = await opening;
    return window;
  }

  function place(panel: Electron.BrowserWindow): void {
    const dot = dotBounds();
    const workArea = screen.getDisplayNearestPoint(
      dot === null ? screen.getCursorScreenPoint() : { x: dot.x, y: dot.y },
    ).workArea;
    const { x, y } = dot === null ? panelInCorner(PANEL_SIZE, workArea) : panelBesideDot(dot, PANEL_SIZE, workArea);
    panel.setPosition(Math.round(x), Math.round(y));
  }

  const panel: Panel = {
    async show() {
      const target = await ensureWindow();
      place(target);
      target.show();
      target.focus();
      onShown();
    },
    async toggle() {
      if (panel.isVisible()) panel.hide();
      else if (now() - hiddenByBlurAt >= BLUR_CLICK_WINDOW_MS) await panel.show();
    },
    hide: () => window?.hide(),
    isVisible: () => window?.isVisible() ?? false,
    hold(next) {
      held = next;
    },
    owns: (contents) => window !== null && window.webContents === contents,
  };
  return panel;
}
