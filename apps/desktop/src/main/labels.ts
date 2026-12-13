import { localeFromTags, type Locale } from '../shared/locale.ts';

/** Text the main process shows itself (tray, menus); the renderer has its own catalogs. */
export interface MainLabels {
  tooltip: string;
  openDeski: string;
  openFullWindow: string;
  showDot: string;
  hideDot: string;
  quit: string;
}

const LABELS: Record<Locale, MainLabels> = {
  tr: { tooltip: 'Deski', openDeski: 'Deski’yi aç', openFullWindow: 'Tam pencereyi aç', showDot: 'Yüzen noktayı göster', hideDot: 'Yüzen noktayı gizle', quit: 'Deski’den çık' },
  en: { tooltip: 'Deski', openDeski: 'Open Deski', openFullWindow: 'Open full window', showDot: 'Show floating dot', hideDot: 'Hide floating dot', quit: 'Quit Deski' },
  es: { tooltip: 'Deski', openDeski: 'Abrir Deski', openFullWindow: 'Abrir ventana completa', showDot: 'Mostrar el punto flotante', hideDot: 'Ocultar el punto flotante', quit: 'Salir de Deski' },
};

/** Labels in the first supported system language, English otherwise. */
export function mainLabels(systemLanguages: readonly string[]): MainLabels {
  return LABELS[localeFromTags(systemLanguages)];
}
