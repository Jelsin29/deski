import type { DeskiApi, DotState } from '../../../shared/deski-api.js';
import { brandMark } from '../../components/atoms/brand-mark.ts';
import { h } from '../../dom.ts';
import { setLocale, t } from '../../i18n/index.ts';
import { loadLanguagePreference, resolveLocale } from '../settings/language.ts';
import { THEME_STORAGE_KEY, loadThemePreference, resolveTheme } from '../settings/theme.ts';

type DotApi = Pick<DeskiApi, 'moveWindow' | 'activateDot' | 'onDotState' | 'reportLocale'>;

/** Pointer travel under which a press is still a click, in pixels. */
const DRAG_THRESHOLD = 4;
const MAX_BADGE = 99;
const MARK_SIZE = 66;

/**
 * Draws the floating dot: the brand mark in a disc, as a button whose ring,
 * badge and grey-out show the state main sends. A press that travels past a few
 * pixels drags the window (by relative pointer travel, like the macOS headers,
 * since absolute screen positions feed back while the window moves; main snaps
 * the dot to an edge once it has rested); a click activates the dot.
 */
export function createDotView(
  root: HTMLElement,
  api: DotApi,
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  systemLanguages: readonly string[],
): void {
  const document = root.ownerDocument;
  const win = document.defaultView!;
  const locale = resolveLocale(loadLanguagePreference(storage), systemLanguages);
  setLocale(locale);
  document.documentElement.lang = locale;
  document.documentElement.dataset.window = 'dot';
  // The dot is always open, so it is the window that tells main the language even with no other window.
  void api.reportLocale(locale).catch(() => undefined);
  const systemDark = win.matchMedia('(prefers-color-scheme: dark)');
  let preference = loadThemePreference(storage);
  const applyTheme = (): void => {
    document.documentElement.dataset.theme = resolveTheme(preference, systemDark.matches);
  };
  systemDark.addEventListener('change', applyTheme);
  // A theme chosen in another window applies here too.
  win.addEventListener('storage', (event) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    preference = loadThemePreference(storage);
    applyTheme();
  });
  applyTheme();

  // Best effort: a lost call only leaves the dot where it is or the click unanswered.
  const ignoreFailure = (call: Promise<unknown>): void => void call.catch(() => undefined);

  const badge = h('span', { className: 'dot__badge', attrs: { hidden: true, 'aria-hidden': 'true' } });
  const button = h(
    'button',
    {
      className: 'dot',
      attrs: { type: 'button' },
      on: {
        mousedown: (event) => {
          pressed = event.button === 0;
          dragged = false;
          pendingX = 0;
          pendingY = 0;
        },
        click: () => {
          if (!dragged) ignoreFailure(api.activateDot());
        },
      },
    },
    [brandMark(MARK_SIZE), badge],
  );

  let pressed = false;
  let dragged = false;
  let pendingX = 0;
  let pendingY = 0;

  function release(): void {
    pressed = false;
  }

  document.addEventListener('mousemove', (event) => {
    if (!pressed) return;
    // The release can happen outside the window, where no mouseup reaches us.
    if (event.buttons === 0) {
      release();
      return;
    }
    pendingX += Math.round(event.movementX);
    pendingY += Math.round(event.movementY);
    dragged ||= Math.abs(pendingX) + Math.abs(pendingY) > DRAG_THRESHOLD;
    if (dragged && (pendingX !== 0 || pendingY !== 0)) {
      ignoreFailure(api.moveWindow({ dx: pendingX, dy: pendingY }));
      pendingX = 0;
      pendingY = 0;
    }
  });
  document.addEventListener('mouseup', release);

  function render({ kind, unread }: DotState): void {
    button.className = kind === 'idle' ? 'dot' : `dot dot--${kind}`;
    badge.hidden = kind !== 'attention' && kind !== 'offline';
    badge.className = kind === 'offline' ? 'dot__badge dot__badge--off' : 'dot__badge';
    badge.textContent = kind === 'offline' ? '×' : unread > MAX_BADGE ? `${MAX_BADGE}+` : String(unread);
    const labels = { idle: t.dot.idle, working: t.dot.working, attention: t.dot.attention(unread), offline: t.dot.offline };
    button.setAttribute('aria-label', labels[kind]);
  }

  render({ kind: 'idle', unread: 0 });
  api.onDotState(render);
  root.replaceChildren(button);
}
