import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, session, Tray } from 'electron';
import { startDeski } from './startup.ts';

// Composition root: the only place that touches the real Electron module and
// process globals. Everything else receives them as arguments.
startDeski(
  { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, session, Tray },
  { argv: process.argv, platform: process.platform, env: process.env, fetch },
);
