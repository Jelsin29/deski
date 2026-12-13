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

/** The argument that puts Chromium on X11 (XWayland on a Wayland session). */
export const X11_FLAG = '--ozone-platform=x11';

export interface DisplayPlan {
  /**
   * Whether the app can place a window itself and keep it on top, which the
   * floating dot, the panel's position and the global shortcut need. Native
   * Wayland forbids all three, so there Deski falls back to the tray and the
   * full window. X11, XWayland, macOS and Windows are fine.
   */
  floating: boolean;
  /**
   * The session is GNOME-style Wayland with XWayland available and nothing
   * chose a backend: Deski has to start again on X11 to get the dot, the
   * panel and the shortcut. Chromium reads its windowing backend before any
   * script runs, so the flag has to be on the command line of a new process.
   */
  needsX11: boolean;
}

const isHyprland = (env: Record<string, string | undefined>): boolean =>
  Boolean(env.HYPRLAND_INSTANCE_SIGNATURE) || (env.XDG_CURRENT_DESKTOP ?? '').toLowerCase().split(':').includes('hyprland');

/**
 * How Deski will draw on this system. On a Wayland session that is not
 * Hyprland and has XWayland (`DISPLAY` set) it runs under XWayland, as on X11.
 * Native Wayland (Hyprland, a session without XWayland, or a backend chosen on
 * the command line or in `ELECTRON_OZONE_PLATFORM_HINT`) gets the fallback.
 */
export function planDisplay(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  argv: readonly string[],
): DisplayPlan {
  if (platform !== 'linux') return { floating: true, needsX11: false };
  const chosen = chosenOzonePlatform(env, argv);
  if (chosen !== undefined) return { floating: chosen !== 'wayland', needsX11: false };
  if (env.XDG_SESSION_TYPE !== 'wayland') return { floating: true, needsX11: false };
  const xwayland = !isHyprland(env) && Boolean(env.DISPLAY);
  return { floating: xwayland, needsX11: xwayland };
}
