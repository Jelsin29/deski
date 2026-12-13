import type { ApiResult, DeskiApi, DotVisibility, PanelFullScreen } from '../../../shared/deski-api.js';
import { createPanelHeader, type PanelHeader } from '../../components/organisms/panel-header.ts';

type PanelApi = Pick<
  DeskiApi,
  | 'platform'
  | 'backendMode'
  | 'hidePanel'
  | 'expandPanel'
  | 'setPanelFullScreen'
  | 'getDotVisibility'
  | 'setDotVisibility'
  | 'onDotVisibility'
>;

export interface PanelActions {
  newChat(): void;
  openSettings(): void;
  /** The chat to continue in the full window; null before the first message. */
  activeChatId(): string | null;
}

/** Window calls are best effort: a lost one leaves the window as it is. */
function ignoreFailure(call: Promise<unknown>): void {
  void call.catch(() => undefined);
}

/**
 * The compact panel's own controls: the header and the keys that work while
 * the panel has focus. Escape goes, in order, to whatever inside the panel
 * already handled it (left alone), then to leaving full screen, then to hiding
 * the panel. Command (Ctrl elsewhere) with Enter opens the full window, with N
 * starts a chat, and with Shift+F toggles full screen.
 */
export function createPanelChrome(document: Document, api: PanelApi, actions: PanelActions): PanelHeader {
  let fullScreen = false;
  let dotVisible = true;
  const header = createPanelHeader(
    {
      onNewChat: actions.newChat,
      onSettings: actions.openSettings,
      onToggleDot: () => {
        void api.setDotVisibility(!dotVisible).then(applyDotVisibility).catch(() => undefined);
      },
      onToggleFullScreen: () => requestFullScreen(!fullScreen),
      onExpand: () => ignoreFailure(api.expandPanel(actions.activeChatId())),
      onHide: () => ignoreFailure(api.hidePanel()),
    },
    api.backendMode,
  );

  function applyDotVisibility(result: ApiResult<DotVisibility>): void {
    if (result.ok) showDot(result.data.visible);
  }

  function showDot(visible: boolean): void {
    dotVisible = visible;
    header.setDotVisible(visible);
  }

  function requestFullScreen(on: boolean): void {
    void api.setPanelFullScreen(on).then(applyFullScreen).catch(() => undefined);
  }

  function applyFullScreen(result: ApiResult<PanelFullScreen>): void {
    if (!result.ok) return;
    fullScreen = result.data.on;
    document.documentElement.toggleAttribute('data-fullscreen', fullScreen);
    header.setFullScreen(fullScreen);
  }

  ignoreFailure(api.getDotVisibility().then(applyDotVisibility));
  api.onDotVisibility(showDot);

  const fullScreenModifier = (pressed: KeyboardEvent): boolean =>
    api.platform === 'darwin' ? pressed.metaKey : pressed.ctrlKey;

  // Capture phase: these chords must win over the composer, which would send the draft.
  document.addEventListener(
    'keydown',
    (pressed) => {
      const chord = pressed.metaKey || pressed.ctrlKey;
      const letter = pressed.key.toLowerCase();
      if (chord && pressed.key === 'Enter') {
        pressed.preventDefault();
        pressed.stopPropagation();
        ignoreFailure(api.expandPanel(actions.activeChatId()));
      } else if (chord && letter === 'n') {
        pressed.preventDefault();
        actions.newChat();
      } else if (fullScreenModifier(pressed) && pressed.shiftKey && letter === 'f') {
        pressed.preventDefault();
        requestFullScreen(!fullScreen);
      }
    },
    true,
  );
  // Bubble phase, so an Escape that something inside the panel already handled arrives marked.
  document.addEventListener('keydown', (pressed) => {
    if (pressed.key !== 'Escape' || pressed.defaultPrevented) return;
    pressed.preventDefault();
    if (fullScreen) requestFullScreen(false);
    else ignoreFailure(api.hidePanel());
  });
  return header;
}
