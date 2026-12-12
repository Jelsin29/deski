import { h } from '../../dom.ts';
import { expandKeys, shortcutKeys } from '../../features/panel/shortcut-keys.ts';
import { t } from '../../i18n/index.ts';

const kbd = (key: string): HTMLElement => h('span', { className: 'kbd', text: key });

function keys(caps: readonly string[]): (HTMLElement | string)[] {
  return caps.flatMap((key, index) => (index === 0 ? [kbd(key)] : [' ', kbd(key)]));
}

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
