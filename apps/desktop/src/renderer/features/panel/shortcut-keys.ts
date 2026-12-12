// How the keys of the panel's shortcuts are drawn: macOS uses symbols.

const MAC_SYMBOLS: Record<string, string> = { Alt: '⌥', Ctrl: '⌃' };

/** The key caps of an Electron accelerator such as `Ctrl+Alt+Space`. */
export function shortcutKeys(accelerator: string, platform: string): string[] {
  return accelerator.split('+').map((key) => (platform === 'darwin' ? (MAC_SYMBOLS[key] ?? key) : key));
}

/** The chord that opens the full window from the panel. */
export function expandKeys(platform: string): string[] {
  return [platform === 'darwin' ? '⌘' : 'Ctrl', '↵'];
}
