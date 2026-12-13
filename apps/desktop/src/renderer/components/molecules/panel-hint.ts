import { h } from '../../dom.ts';
import { expandKeys, shortcutKeys } from '../../features/panel/shortcut-keys.ts';
import { t } from '../../i18n/index.ts';
import { keyCaps as keys } from './key-caps.ts';

/**
 * The footer under the composer: the global shortcut (when one is registered)
 * and the chord that opens the full window.
 */
export function panelHint(platform: string, shortcut: string | null): HTMLElement {
  return h('p', { className: 'panel-hint' }, [
    ...(shortcut === null
      ? []
      : [...keys(shortcutKeys(shortcut, platform)), ` ${t.panel.hintToggle} `, h('span', { text: '·', attrs: { 'aria-hidden': 'true' } }), ' ']),
    ...keys(expandKeys(platform)),
    ` ${t.panel.hintExpand}`,
  ]);
}
