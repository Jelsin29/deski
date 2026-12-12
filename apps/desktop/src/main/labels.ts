import { localeFromTags, type Locale } from '../shared/locale.ts';

/** Text the main process shows itself (tray, menus); the renderer has its own catalogs. */
export interface MainLabels {
  tooltip: string;
  openDeski: string;
  quit: string;
}

const LABELS: Record<Locale, MainLabels> = {
  tr: { tooltip: 'Deski', openDeski: 'Deski’yi aç', quit: 'Deski’den çık' },
  en: { tooltip: 'Deski', openDeski: 'Open Deski', quit: 'Quit Deski' },
  es: { tooltip: 'Deski', openDeski: 'Abrir Deski', quit: 'Salir de Deski' },
};

/** Labels in the first supported system language, English otherwise. */
export function mainLabels(systemLanguages: readonly string[]): MainLabels {
  return LABELS[localeFromTags(systemLanguages)];
}
