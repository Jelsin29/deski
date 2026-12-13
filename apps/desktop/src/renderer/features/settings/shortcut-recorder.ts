// Turns a key press into the accelerator it would be. It reads the physical
// key (`code`), so Option+K on macOS is `Alt+K`, not the symbol it types.

export type Recorded =
  | { kind: 'shortcut'; accelerator: string }
  /** Esc on its own: the user gave up. */
  | { kind: 'cancel' }
  /** Only a modifier, or a key with no accelerator name: keep waiting. */
  | { kind: 'pending' };

const KEY_BY_CODE: Record<string, string> = {
  Space: 'Space',
  Enter: 'Return',
  NumpadEnter: 'Return',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Escape',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

function keyOf(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter !== null) return letter[1]!;
  const digit = /^Digit(\d)$/.exec(code);
  if (digit !== null) return digit[1]!;
  return /^F(?:[1-9]|1\d|2[0-4])$/.test(code) ? code : (KEY_BY_CODE[code] ?? null);
}

export function recordKey(pressed: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): Recorded {
  const key = keyOf(pressed.code);
  if (key === null) return { kind: 'pending' };
  const modifiers = [
    pressed.ctrlKey && 'Ctrl',
    pressed.altKey && 'Alt',
    pressed.shiftKey && 'Shift',
    pressed.metaKey && 'Super',
  ].filter((modifier): modifier is string => modifier !== false);
  if (key === 'Escape' && modifiers.length === 0) return { kind: 'cancel' };
  return { kind: 'shortcut', accelerator: [...modifiers, key].join('+') };
}
