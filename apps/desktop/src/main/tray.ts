import type * as Electron from 'electron';
import type { MainLabels } from './labels.ts';

export type TrayElectron = Pick<typeof Electron, 'Tray' | 'Menu' | 'nativeImage'>;

export interface TrayActions {
  /** The primary gesture: a click on the entry, or its first menu item. */
  activate(): void;
  quit(): void;
}

export interface TrayOptions {
  platform: NodeJS.Platform;
  /** Black-and-alpha glyph named `*Template.png`, with an `@2x` sibling, for the macOS menu bar. */
  templateIconPath: string;
  /** Full-color icon for the other platforms. */
  appIconPath: string;
  labels: MainLabels;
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
  { platform, templateIconPath, appIconPath, labels, actions }: TrayOptions,
): Electron.Tray {
  let icon: Electron.NativeImage;
  if (platform === 'darwin') {
    icon = nativeImage.createFromPath(templateIconPath);
    icon.setTemplateImage(true);
  } else {
    icon = nativeImage.createFromPath(appIconPath).resize(COLOR_TRAY_SIZE);
  }
  const tray = new Tray(icon);
  tray.setToolTip(labels.tooltip);
  const menu = Menu.buildFromTemplate([
    { label: labels.openDeski, click: actions.activate },
    { type: 'separator' },
    { label: labels.quit, click: actions.quit },
  ]);
  if (platform === 'linux') {
    tray.setContextMenu(menu);
  } else {
    tray.on('click', actions.activate);
    tray.on('right-click', () => tray.popUpContextMenu(menu));
  }
  return tray;
}
