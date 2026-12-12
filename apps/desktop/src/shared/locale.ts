// The UI languages. Shared because the renderer picks one and the main process
// must answer demo replies in it.
export const LOCALES = ['tr', 'en', 'es'] as const;
export type Locale = (typeof LOCALES)[number];

/** The first language tag whose base subtag is supported (`es-AR` is `es`), else English. */
export function localeFromTags(tags: readonly string[]): Locale {
  for (const tag of tags) {
    const base = tag.split('-')[0]!.toLowerCase();
    const match = LOCALES.find((locale) => locale === base);
    if (match) return match;
  }
  return 'en';
}
