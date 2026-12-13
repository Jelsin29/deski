import { localeFromTags, type Locale } from '../shared/locale.ts';
import { en } from '../renderer/i18n/en.ts';
import { es } from '../renderer/i18n/es.ts';
import { tr, type Messages } from '../renderer/i18n/tr.ts';

/**
 * Text the main process shows itself (tray, menus). It lives in the same
 * catalogs as the renderer's strings, under `tray`, so every user-facing word
 * is in one place and the three locales cannot drift apart.
 */
export type MainLabels = Messages['tray'];

const CATALOGS: Record<Locale, Messages> = { tr, en, es };

/** Labels in the first supported system language, English otherwise. */
export function mainLabels(systemLanguages: readonly string[]): MainLabels {
  return CATALOGS[localeFromTags(systemLanguages)].tray;
}
