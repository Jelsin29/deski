import type * as Electron from 'electron';
import type { MainLabels } from './labels.ts';

export type TrayElectron = Pick<typeof Electron, 'Tray' | 'Menu' | 'nativeImage'>;

export interface TrayActions {
  /** The primary gesture: a click on the entry, or its first menu item. */
  activate(): void;
  openFullWindow(): void;
  toggleDot(): void;
  quit(): void;
}

/** The tray entry, which has to be kept alive and told when the dot changes. */
export interface TrayHandle {
  /** Changes the dot item between "Hide" and "Show". */
  setDotVisible(visible: boolean): void;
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
   * to the full window, which Open Deski already is.
   */
  dotVisible: boolean | null;
  /** The registered global shortcut, shown beside Open Deski; null when there is none. */
  shortcut: string | null;
  actions: TrayActions;
}

// Windows and Linux panels are light or dark independently of the app, and have
// no template images, so a black or white glyph could vanish. The colored app
// icon reads on both.
const COLOR_TRAY_SIZE = { width: 32, height: 32 };

/**
 * The system tray entry. On macOS and Windows a click activates and a right
 * click opens the menu; on Linux appindicator trays emit no click, so the menu
 * is attached and opens on any click.
 */
export function createTray(
  { Tray, Menu, nativeImage }: TrayElectron,
  { platform, templateIconPath, appIconPath, labels, dotVisible, shortcut, actions }: TrayOptions,
): TrayHandle {
  let icon: Electron.NativeImage;
  if (platform === 'darwin') {
    icon = nativeImage.createFromPath(templateIconPath);
    icon.setTemplateImage(true);
  } else {
    icon = nativeImage.createFromPath(appIconPath).resize(COLOR_TRAY_SIZE);
  }
  const tray = new Tray(icon);
  tray.setToolTip(labels.tooltip);

  const floating = dotVisible !== null;
  const buildMenu = (dotShown: boolean): Electron.Menu =>
    Menu.buildFromTemplate([
      {
        label: labels.openDeski,
        click: actions.activate,
        // Only displayed: the shortcut itself is registered globally, once.
        ...(shortcut === null ? {} : { accelerator: shortcut, registerAccelerator: false }),
      },
      ...(floating
        ? [
            { label: labels.openFullWindow, click: actions.openFullWindow },
            { label: dotShown ? labels.hideDot : labels.showDot, click: actions.toggleDot },
          ]
        : []),
      { type: 'separator' },
      { label: labels.quit, click: actions.quit },
    ]);
  let menu = buildMenu(dotVisible ?? false);
  if (platform === 'linux') {
    tray.setContextMenu(menu);
  } else {
    tray.on('click', actions.activate);
    tray.on('right-click', () => tray.popUpContextMenu(menu));
  }
  return {
    setDotVisible(visible) {
      if (!floating) return;
      menu = buildMenu(visible);
      // Appindicator trays only see a menu that is set again.
      if (platform === 'linux') tray.setContextMenu(menu);
    },
    destroy: () => tray.destroy(),
  };
}
