// Whether the compact panel is solid instead of translucent is a per-device UI
// preference, stored locally like the theme. Translucent is the default.
export const PANEL_OPAQUE_STORAGE_KEY = 'deski.panelOpaque';

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Only an explicit `true` makes the panel opaque; anything else keeps it translucent. */
export function loadPanelOpaque(storage: KeyValueStorage): boolean {
  return storage.getItem(PANEL_OPAQUE_STORAGE_KEY) === 'true';
}

export function savePanelOpaque(storage: KeyValueStorage, opaque: boolean): void {
  storage.setItem(PANEL_OPAQUE_STORAGE_KEY, String(opaque));
}
