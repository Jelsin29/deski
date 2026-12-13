import type * as Electron from 'electron';
import { panelAlone, panelBesideDot, PANEL_SIZE, restoreFrame, type Point, type Rectangle } from './placement.ts';

export interface PanelOptions {
  screen: Pick<Electron.Screen, 'getCursorScreenPoint' | 'getDisplayNearestPoint' | 'getDisplayMatching'>;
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
  isFullScreen(): boolean;
  /**
   * Fills the work area of the panel's display, or restores the frame from
   * before. Returns the resulting state: false when there is no window.
   */
  setFullScreen(on: boolean): boolean;
  /** Sends an event to the panel's renderer, if it exists. */
  send(channel: string, payload: unknown): void;
}

// A click on the dot or the tray first blurs the panel, which hides it, and
// only then arrives as a click. Within this window it is the same gesture.
const BLUR_CLICK_WINDOW_MS = 300;

/**
 * The compact quick-chat window: created on first use, hidden on Esc or blur.
 * It sits beside the dot; with the dot hidden it returns to where it was last
 * hidden, or opens at the right edge of the display under the pointer.
 */
export function createPanel({ screen, platform, dotBounds, openWindow, now, onShown }: PanelOptions): Panel {
  let window: Electron.BrowserWindow | null = null;
  let opening: Promise<Electron.BrowserWindow> | null = null;
  let held = false;
  let hiddenByBlurAt = Number.NEGATIVE_INFINITY;
  /** The frame before full screen; null while the panel is not full screen. */
  let frameBefore: Rectangle | null = null;
  /** Where the panel was last hidden, outside full screen. */
  let lastHiddenAt: Point | null = null;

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
      ...(platform === 'darwin'
        ? {
            // A panel can take the keyboard without activating the app, so it
            // does not drag the full window forward and lose the focus it just took.
            type: 'panel',
            // Translucent, and still so while another window has the focus.
            vibrancy: 'hud',
            visualEffectState: 'active',
          }
        : {}),
      show: false,
    });
    panel.on('closed', () => {
      window = null;
      frameBefore = null;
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
      hide(panel);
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

  /** Hides the window, remembering where it was unless it fills the screen. */
  function hide(panel: Electron.BrowserWindow): void {
    if (frameBefore === null) {
      const { x, y } = panel.getBounds();
      lastHiddenAt = { x, y };
    }
    panel.hide();
  }

  function place(panel: Electron.BrowserWindow): void {
    // A full-screen panel stays where it fills the screen.
    if (frameBefore !== null) return;
    const dot = dotBounds();
    const workArea = screen.getDisplayNearestPoint(
      dot === null ? screen.getCursorScreenPoint() : { x: dot.x, y: dot.y },
    ).workArea;
    const { x, y } =
      dot === null ? panelAlone(lastHiddenAt, PANEL_SIZE, workArea) : panelBesideDot(dot, PANEL_SIZE, workArea);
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
    hide() {
      if (window !== null) hide(window);
    },
    isVisible: () => window?.isVisible() ?? false,
    hold(next) {
      held = next;
    },
    owns: (contents) => window !== null && window.webContents === contents,
    isFullScreen: () => frameBefore !== null,
    setFullScreen(on) {
      if (window === null || on === (frameBefore !== null)) return frameBefore !== null;
      if (frameBefore === null) {
        frameBefore = window.getBounds();
        window.setBounds(screen.getDisplayMatching(frameBefore).workArea);
      } else {
        window.setBounds(restoreFrame(frameBefore, screen.getDisplayMatching(frameBefore).workArea));
        frameBefore = null;
      }
      return frameBefore !== null;
    },
    send(channel, payload) {
      window?.webContents.send(channel, payload);
    },
  };
  return panel;
}
