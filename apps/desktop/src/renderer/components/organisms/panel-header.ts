import type { BackendMode } from '../../../shared/deski-api.js';
import { h } from '../../dom.ts';
import { t } from '../../i18n/index.ts';
import { brandMark } from '../atoms/brand-mark.ts';
import { iconButton } from '../atoms/icon-button.ts';

export interface PanelHeaderHandlers {
  onNewChat(): void;
  onExpand(): void;
  onClose(): void;
}

/** The compact panel's header: the mark, the name, the demo badge, and its three actions. */
export function createPanelHeader(handlers: PanelHeaderHandlers, backendMode: BackendMode): HTMLElement {
  return h('header', { className: 'panel-header' }, [
    brandMark(22),
    h('span', { className: 'panel-header__title', text: t.app.name }),
    backendMode === 'fake' &&
      h('span', { className: 'demo-badge', text: t.chat.demoBadge, attrs: { title: t.chat.demoHint } }),
    h('span', { className: 'panel-header__spacer' }),
    iconButton({ icon: 'newChat', label: t.sidebar.newChat, onClick: handlers.onNewChat }),
    iconButton({ icon: 'expand', label: t.panel.expand, onClick: handlers.onExpand }),
    iconButton({ icon: 'close', label: t.panel.close, onClick: handlers.onClose }),
  ]);
}
