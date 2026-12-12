// The UI languages. Shared because the renderer picks one and the main process
// must answer demo replies in it.
export const LOCALES = ['tr', 'en', 'es'] as const;
export type Locale = (typeof LOCALES)[number];
