import type { BackendMode } from '../../../shared/deski-api.js';
import { h } from '../../dom.ts';
import { t } from '../../i18n/index.ts';
import { brandMark } from '../atoms/brand-mark.ts';
import { iconButton, setIconButton } from '../atoms/icon-button.ts';

export interface PanelHeaderHandlers {
  onNewChat(): void;
  onSettings(): void;
  onToggleDot(): void;
  onToggleFullScreen(): void;
  onExpand(): void;
  onHide(): void;
}

export interface PanelHeader {
  element: HTMLElement;
  /** The eye hides the dot while it is shown, and shows it again while it is hidden. */
  setDotVisible(visible: boolean): void;
  /** The full-screen button turns into a way back while the panel fills the screen. */
  setFullScreen(on: boolean): void;
}

/** The compact panel's header: the mark, the name, the demo badge, and its icon buttons with tooltips. */
export function createPanelHeader(handlers: PanelHeaderHandlers, backendMode: BackendMode): PanelHeader {
  const dotButton = iconButton({ icon: 'eye', label: t.panel.hideDot, onClick: handlers.onToggleDot });
  const fullScreenButton = iconButton({ icon: 'maximize', label: t.panel.fullScreen, onClick: handlers.onToggleFullScreen });
  const element = h('header', { className: 'panel-header' }, [
    brandMark(22),
    h('span', { className: 'panel-header__title', text: t.app.name }),
    backendMode === 'fake' &&
      h('span', { className: 'demo-badge', text: t.chat.demoBadge, attrs: { title: t.chat.demoHint } }),
    h('span', { className: 'panel-header__spacer' }),
    iconButton({ icon: 'newChat', label: t.sidebar.newChat, onClick: handlers.onNewChat }),
    iconButton({ icon: 'settings', label: t.panel.settings, onClick: handlers.onSettings }),
    dotButton,
    fullScreenButton,
    iconButton({ icon: 'expand', label: t.panel.expand, onClick: handlers.onExpand }),
    iconButton({ icon: 'close', label: t.panel.hide, onClick: handlers.onHide }),
  ]);
  return {
    element,
    setDotVisible: (visible) =>
      setIconButton(dotButton, visible ? 'eye' : 'eyeOff', visible ? t.panel.hideDot : t.panel.showDot),
    setFullScreen: (on) =>
      setIconButton(fullScreenButton, on ? 'minimize' : 'maximize', on ? t.panel.exitFullScreen : t.panel.fullScreen),
  };
}
