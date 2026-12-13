// Electron's accelerator grammar, checked before anything is registered: a
// modifier list and one key joined by `+`, in any order. The saved spelling is
// normal (modifiers as `Ctrl+Alt+Shift+Super`, then the key), so a shortcut
// looks the same wherever it came from.

export type AcceleratorRefusal = 'invalid' | 'needs-modifier' | 'reserved';

export type Accelerator = { ok: true; accelerator: string } | { ok: false; reason: AcceleratorRefusal };

type Modifier = 'Ctrl' | 'Alt' | 'Shift' | 'Super';

const MODIFIER_ORDER: readonly Modifier[] = ['Ctrl', 'Alt', 'Shift', 'Super'];

/** Modifier spellings Electron accepts everywhere, lower case. */
const MODIFIERS: Record<string, Modifier> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  super: 'Super',
  meta: 'Super',
};

/** Keys with a name, lower case to Electron's spelling. */
const NAMED_KEYS: Record<string, string> = Object.fromEntries(
  [
    'Space', 'Tab', 'Capslock', 'Numlock', 'Scrolllock', 'Backspace', 'Delete', 'Insert', 'Return', 'Up', 'Down', 'Left',
    'Right', 'Home', 'End', 'PageUp', 'PageDown', 'Escape', 'Plus', 'VolumeUp', 'VolumeDown', 'VolumeMute',
    'MediaNextTrack', 'MediaPreviousTrack', 'MediaStop', 'MediaPlayPause', 'PrintScreen', 'numdec', 'numadd', 'numsub',
    'nummult', 'numdiv',
    ...Array.from({ length: 10 }, (_, digit) => `num${digit}`),
  ].map((name) => [name.toLowerCase(), name]),
);
const KEY_ALIASES: Record<string, string> = { enter: 'Return', esc: 'Escape' };

const PUNCTUATION = '~!@#$%^&*()_-=[]{};:\'"<>,./\\|?`';

/** The key's Electron spelling, or null when it is not one. */
function keyOf(token: string): string | null {
  const lower = token.toLowerCase();
  const named = NAMED_KEYS[lower] ?? KEY_ALIASES[lower];
  if (named !== undefined) return named;
  if (/^[a-z0-9]$/.test(lower)) return token.toUpperCase();
  const functionKey = /^f([1-9]|1\d|2[0-4])$/.exec(lower);
  if (functionKey !== null) return `F${functionKey[1]}`;
  return token.length === 1 && PUNCTUATION.includes(token) ? token : null;
}

/** The modifier a token names on this platform, or null when it is not one. */
function modifierOf(token: string, platform: NodeJS.Platform): Modifier | null {
  const lower = token.toLowerCase();
  if (lower === 'commandorcontrol' || lower === 'cmdorctrl') return platform === 'darwin' ? 'Super' : 'Ctrl';
  // Command is the macOS name of Super; other platforms do not have the key by that name.
  if (lower === 'command' || lower === 'cmd') return platform === 'darwin' ? 'Super' : null;
  return MODIFIERS[lower] ?? null;
}

/**
 * Checks `text` as a global shortcut for `platform` and returns it in its
 * normal spelling. It needs Ctrl, Alt or Super (Cmd on macOS) unless it is
 * F1 to F24, and Esc alone is refused: Esc is what cancels recording one.
 */
export function normalizeAccelerator(text: string, platform: NodeJS.Platform): Accelerator {
  const modifiers = new Set<Modifier>();
  let key: string | null = null;
  for (const raw of text.split('+')) {
    const token = raw.trim();
    const modifier = modifierOf(token, platform);
    if (modifier !== null) {
      modifiers.add(modifier);
      continue;
    }
    const named = keyOf(token);
    if (named === null || key !== null) return { ok: false, reason: 'invalid' };
    key = named;
  }
  if (key === null) return { ok: false, reason: 'invalid' };
  const withoutModifier = !modifiers.has('Ctrl') && !modifiers.has('Alt') && !modifiers.has('Super');
  if (key === 'Escape' && modifiers.size === 0) return { ok: false, reason: 'reserved' };
  if (withoutModifier && !/^F\d+$/.test(key)) return { ok: false, reason: 'needs-modifier' };
  const ordered = MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier));
  return { ok: true, accelerator: [...ordered, key].join('+') };
}
