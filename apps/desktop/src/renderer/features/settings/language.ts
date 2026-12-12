// Language is a per-device UI preference, stored locally like the theme.
export type Locale = 'tr' | 'en' | 'es';
export type LanguagePreference = 'system' | Locale;

const STORAGE_KEY = 'deski.language';
export const LOCALES: readonly Locale[] = ['tr', 'en', 'es'];
export const LANGUAGE_PREFERENCES: readonly LanguagePreference[] = ['system', ...LOCALES];
/** Each language is labelled in its own name so it can be found from any locale. */
export const LANGUAGE_NAMES: Record<Locale, string> = { tr: 'Türkçe', en: 'English', es: 'Español' };

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function loadLanguagePreference(storage: KeyValueStorage): LanguagePreference {
  const stored = storage.getItem(STORAGE_KEY);
  return LANGUAGE_PREFERENCES.find((preference) => preference === stored) ?? 'system';
}

export function saveLanguagePreference(storage: KeyValueStorage, preference: LanguagePreference): void {
  storage.setItem(STORAGE_KEY, preference);
}

/** `system` picks the first system language whose base subtag is supported (`es-AR` -> `es`), else English. */
export function resolveLocale(preference: LanguagePreference, systemLanguages: readonly string[]): Locale {
  if (preference !== 'system') return preference;
  for (const language of systemLanguages) {
    const base = language.split('-')[0]!.toLowerCase();
    const match = LOCALES.find((locale) => locale === base);
    if (match) return match;
  }
  return 'en';
}
