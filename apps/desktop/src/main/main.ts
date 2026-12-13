import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, screen, session, Tray } from 'electron';
import fs from 'node:fs';
import { startDeski } from './startup.ts';

// Composition root: the only place that touches the real Electron module and
// process globals. Everything else receives them as arguments.
startDeski(
  { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, screen, session, Tray },
  { argv: process.argv, platform: process.platform, env: process.env, fetch, fs, execPath: process.execPath },
);
