import type * as Electron from 'electron';
import type * as NodeFs from 'node:fs';
import { join } from 'node:path';

/** Whether Deski starts when the user logs in, and the way to change it. */
export interface LaunchAtLogin {
  isEnabled(): boolean;
  /** Best effort: a failure is reported and the setting stays as it was. */
  setEnabled(enabled: boolean): void;
}

export interface LoginItemOptions {
  app: Pick<Electron.App, 'getLoginItemSettings' | 'setLoginItemSettings'>;
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  fs: Pick<typeof NodeFs, 'existsSync' | 'mkdirSync' | 'writeFileSync' | 'rmSync'>;
  /** The executable that starts the app (Electron's own while the app is not packaged). */
  execPath: string;
  /** The app folder, which an unpackaged Electron needs on its command line. */
  appPath: string;
  isPackaged: boolean;
  log: Pick<Console, 'error'>;
}

/** A word of the Exec key: quoted, with the characters the desktop entry specification reserves escaped. */
const execWord = (word: string): string => `"${word.replace(/[\\"`$]/g, '\\$&').replace(/%/g, '%%')}"`;

/**
 * Launch at login. macOS and Windows have it in Electron
 * (`setLoginItemSettings`); Linux has no such thing, so an XDG autostart entry
 * (`$XDG_CONFIG_HOME/autostart/deski.desktop`) is written and removed instead.
 */
export function createLaunchAtLogin({ app, platform, env, fs, execPath, appPath, isPackaged, log }: LoginItemOptions): LaunchAtLogin {
  const failed = (error: unknown): void => log.error('Unable to change launch at login:', error);

  if (platform !== 'linux') {
    // Windows registers a command line, which an unpackaged Electron needs the app folder on.
    const query = platform === 'win32' ? { path: execPath, args: isPackaged ? [] : [appPath] } : {};
    return {
      isEnabled: () => app.getLoginItemSettings(query).openAtLogin,
      setEnabled(enabled) {
        try {
          app.setLoginItemSettings({ ...query, openAtLogin: enabled });
        } catch (error) {
          failed(error);
        }
      },
    };
  }

  const configHome = env.XDG_CONFIG_HOME ?? (env.HOME === undefined ? undefined : join(env.HOME, '.config'));
  const folder = configHome === undefined ? undefined : join(configHome, 'autostart');
  const entry = folder === undefined ? undefined : join(folder, 'deski.desktop');
  const exec = (isPackaged ? [execPath] : [execPath, appPath]).map(execWord).join(' ');
  const contents = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Deski',
    `Exec=${exec}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
  return {
    isEnabled: () => entry !== undefined && fs.existsSync(entry),
    setEnabled(enabled) {
      if (folder === undefined || entry === undefined) {
        log.error('Unable to change launch at login: no config folder (set HOME or XDG_CONFIG_HOME).');
        return;
      }
      try {
        if (enabled) {
          fs.mkdirSync(folder, { recursive: true });
          fs.writeFileSync(entry, contents, 'utf8');
        } else {
          fs.rmSync(entry, { force: true });
        }
      } catch (error) {
        failed(error);
      }
    },
  };
}
