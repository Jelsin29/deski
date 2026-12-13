import type * as Electron from 'electron';
import type { MainLabels } from './labels.ts';
import type { LaunchAtLogin } from './login-item.ts';

export type TrayElectron = Pick<typeof Electron, 'Tray' | 'Menu' | 'nativeImage'>;

export interface TrayActions {
  /** The primary gesture: a click on the entry, or its first menu item. */
  activate(): void;
  openFullWindow(): void;
  toggleDot(): void;
  quit(): void;
}

/** The tray entry, which has to be kept alive and told when what its menu shows changes. */
export interface TrayHandle {
  /** Changes the dot item between "Hide the dot" and "Show the dot". */
  setDotVisible(visible: boolean): void;
  /** The shortcut shown beside Open; null when there is none. */
  setShortcut(shortcut: string | null): void;
  /** Switches the menu and tooltip to another language. */
  setLabels(labels: MainLabels): void;
  destroy(): void;
}

export interface TrayOptions {
  platform: NodeJS.Platform;
  /** Black-and-alpha glyph named `*Template.png`, with an `@2x` sibling, for the macOS menu bar. */
  templateIconPath: string;
  /** Full-color icon for the other platforms. */
  appIconPath: string;
  labels: MainLabels;
  /**
   * Whether the floating dot is shown, or null when this system cannot float
   * windows (Wayland): then the menu offers neither the dot nor a second way
   * to the full window, which Open already is.
   */
  dotVisible: boolean | null;
  /** The registered global shortcut, shown beside Open; null when there is none. */
  shortcut: string | null;
  launchAtLogin: LaunchAtLogin;
  actions: TrayActions;
}

// Windows and Linux panels are light or dark independently of the app, and have
// no template images, so a black or white glyph could vanish. The colored app
// icon reads on both.
const COLOR_TRAY_SIZE = { width: 32, height: 32 };

/**
 * The system tray entry. On macOS and Windows a click activates and a right
 * click opens the menu, built when it opens so it is always current; on Linux
 * appindicator trays emit no click and only see a menu that is set again, so
 * the menu is attached and set again whenever something it shows changes.
 */
export function createTray(
  { Tray, Menu, nativeImage }: TrayElectron,
  { platform, templateIconPath, appIconPath, labels: initialLabels, dotVisible, shortcut, launchAtLogin, actions }: TrayOptions,
): TrayHandle {
  let icon: Electron.NativeImage;
  if (platform === 'darwin') {
    icon = nativeImage.createFromPath(templateIconPath);
    icon.setTemplateImage(true);
  } else {
    icon = nativeImage.createFromPath(appIconPath).resize(COLOR_TRAY_SIZE);
  }
  let labels = initialLabels;
  const tray = new Tray(icon);
  tray.setToolTip(labels.tooltip);

  const floating = dotVisible !== null;
  let dotShown = dotVisible ?? false;
  let accelerator = shortcut;
  const buildMenu = (): Electron.Menu =>
    Menu.buildFromTemplate([
      {
        label: labels.open,
        click: actions.activate,
        // Only displayed: the shortcut itself is registered globally, once.
        ...(accelerator === null ? {} : { accelerator, registerAccelerator: false }),
      },
      ...(floating
        ? [
            { label: labels.openFullWindow, click: actions.openFullWindow },
            { label: dotShown ? labels.hideDot : labels.showDot, click: actions.toggleDot },
          ]
        : []),
      { type: 'separator' },
      {
        label: labels.launchAtLogin,
        type: 'checkbox',
        checked: launchAtLogin.isEnabled(),
        click: ({ checked }) => {
          launchAtLogin.setEnabled(checked);
          refresh();
        },
      },
      { type: 'separator' },
      { label: labels.quit, click: actions.quit },
    ]);
  const refresh = (): void => {
    if (platform === 'linux') tray.setContextMenu(buildMenu());
  };
  refresh();
  if (platform !== 'linux') {
    tray.on('click', actions.activate);
    tray.on('right-click', () => tray.popUpContextMenu(buildMenu()));
  }
  return {
    setDotVisible(visible) {
      if (!floating) return;
      dotShown = visible;
      refresh();
    },
    setShortcut(next) {
      accelerator = next;
      refresh();
    },
    setLabels(next) {
      labels = next;
      tray.setToolTip(labels.tooltip);
      refresh();
    },
    destroy: () => tray.destroy(),
  };
}
