const OZONE_PREFIXES = ['--ozone-platform=', '--ozone-platform-hint='];

/** The windowing backend Chromium was told to use, or undefined when it is left to the session. */
function chosenOzonePlatform(env: Record<string, string | undefined>, argv: readonly string[]): string | undefined {
  for (const argument of argv) {
    const prefix = OZONE_PREFIXES.find((candidate) => argument.startsWith(candidate));
    const value = prefix === undefined ? undefined : argument.slice(prefix.length);
    if (value !== undefined && value !== 'auto') return value;
  }
  const fromEnv = env.ELECTRON_OZONE_PLATFORM_HINT;
  return fromEnv === 'auto' ? undefined : fromEnv;
}

/**
 * Whether the app can place a window itself and keep it on top, which the
 * floating dot and the panel's position need. Wayland compositors forbid both,
 * so on a native Wayland session Deski falls back to the tray and the full
 * window. X11, XWayland, macOS and Windows are fine.
 */
export function supportsFloatingWindows(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  argv: readonly string[],
): boolean {
  if (platform !== 'linux') return true;
  const chosen = chosenOzonePlatform(env, argv);
  return chosen === undefined ? env.XDG_SESSION_TYPE !== 'wayland' : chosen !== 'wayland';
}
