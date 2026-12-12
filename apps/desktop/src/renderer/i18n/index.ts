import type { Locale } from '../features/settings/language.ts';
import { en } from './en.ts';
import { es } from './es.ts';
import { tr, type Messages } from './tr.ts';

export type { Messages };

const CATALOGS: Record<Locale, Messages> = { tr, en, es };

/**
 * The strings of the active locale. This is a live binding: views read it when
 * they are built, so `setLocale` must run before the first view is created.
 */
export let t: Messages = tr;

export function setLocale(locale: Locale): void {
  t = CATALOGS[locale];
}
