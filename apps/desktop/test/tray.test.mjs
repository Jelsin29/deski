import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createTray } from '../src/main/tray.ts';

const labels = { tooltip: 'Deski', open: 'Open', openFullWindow: 'Open full window', showDot: 'Show the dot', hideDot: 'Hide the dot', launchAtLogin: 'Launch at login', quit: 'Quit Deski' };

function setup(platform, dotVisible = true, shortcut = null, { loginEnabled = false } = {}) {
  const events = { created: [], handlers: new Map(), popups: [], contextMenu: undefined, destroyed: 0, tooltip: undefined };
  const calls = [];
  const login = { enabled: loginEnabled, changes: [], refuses: false };
  const image = (path) => ({
    path,
    resized: undefined,
    template: undefined,
    resize(size) {
      this.resized = size;
      return this;
    },
    setTemplateImage(flag) {
      this.template = flag;
    },
  });
  class FakeTray {
    constructor(icon) {
      events.created.push(icon);
    }

    setToolTip(text) {
      events.tooltip = text;
    }

    setContextMenu(menu) {
      events.contextMenu = menu;
    }

    on(name, handler) {
      events.handlers.set(name, handler);
    }

    popUpContextMenu(menu) {
      events.popups.push(menu);
    }

    destroy() {
      events.destroyed += 1;
    }
  }
  const electron = {
    Tray: FakeTray,
    Menu: { buildFromTemplate: (template) => ({ template }) },
    nativeImage: { createFromPath: image },
  };
  const tray = createTray(electron, {
    platform,
    templateIconPath: '/assets/tray/trayTemplate.png',
    appIconPath: '/assets/icon.png',
    labels,
    dotVisible,
    shortcut,
    launchAtLogin: {
      isEnabled: () => login.enabled,
      setEnabled: (enabled) => {
        login.changes.push(enabled);
        if (!login.refuses) login.enabled = enabled;
      },
    },
    actions: { activate: () => calls.push('activate'), openFullWindow: () => calls.push('openFullWindow'), toggleDot: () => calls.push('toggleDot'), quit: () => calls.push('quit') },
  });
  return { events, calls, tray, login };
}

test('macOS uses the monochrome template image so the menu bar can tint it', () => {
  const { events } = setup('darwin');

  assert.equal(events.created[0].path, '/assets/tray/trayTemplate.png');
  assert.equal(events.created[0].template, true);
  assert.equal(events.created[0].resized, undefined);
});

test.each(['win32', 'linux'])('%s uses the app icon at tray size, since only macOS has template images', (platform) => {
  const { events } = setup(platform);

  assert.equal(events.created[0].path, '/assets/icon.png');
  assert.deepEqual(events.created[0].resized, { width: 32, height: 32 });
  assert.equal(events.created[0].template, undefined);
});

test('names the entry with the tooltip', () => {
  assert.equal(setup('darwin').events.tooltip, 'Deski');
});

test.each(['darwin', 'win32'])('on %s a click activates and a right click opens the menu', (platform) => {
  const { events, calls } = setup(platform);

  events.handlers.get('click')();
  assert.deepEqual(calls, ['activate']);
  assert.equal(events.contextMenu, undefined);

  events.handlers.get('right-click')();
  assert.equal(events.popups.length, 1);
  assert.deepEqual(events.popups[0].template.map((item) => item.label), ['Open', 'Open full window', 'Hide the dot', undefined, 'Launch at login', undefined, 'Quit Deski']);
});

test('on Linux the menu is attached, since appindicator trays do not emit click', () => {
  const { events } = setup('linux');

  assert.equal(events.handlers.size, 0);
  assert.deepEqual(events.contextMenu.template.map((item) => item.label), ['Open', 'Open full window', 'Hide the dot', undefined, 'Launch at login', undefined, 'Quit Deski']);
});

test('the menu items run their actions, and separators set launch at login and quit apart', () => {
  const { events, calls } = setup('linux');
  const [open, full, toggleDot, separator, , lastSeparator, quit] = events.contextMenu.template;

  open.click();
  full.click();
  toggleDot.click();
  quit.click();

  assert.deepEqual(calls, ['activate', 'openFullWindow', 'toggleDot', 'quit']);
  assert.equal(separator.type, 'separator');
  assert.equal(lastSeparator.type, 'separator');
});

test('destroy removes the tray icon', () => {
  const { events, tray } = setup('darwin');

  tray.destroy();

  assert.equal(events.destroyed, 1);
});

test('offers to show the dot while it is hidden', () => {
  const { events } = setup('linux', false);

  assert.equal(events.contextMenu.template[2].label, 'Show the dot');
});

test('Linux gets a fresh menu when the dot is shown or hidden', () => {
  const { events, tray } = setup('linux', true);

  tray.setDotVisible(false);

  assert.equal(events.contextMenu.template[2].label, 'Show the dot');
});

test.each(['darwin', 'win32'])('%s opens the up-to-date menu on right click after the dot changed', (platform) => {
  const { events, tray } = setup(platform, true);

  tray.setDotVisible(false);
  events.handlers.get('right-click')();

  assert.equal(events.popups[0].template[2].label, 'Show the dot');
  assert.equal(events.contextMenu, undefined);
});

test('shows the global shortcut next to Open without registering a second one', () => {
  const { events } = setup('linux', true, 'Alt+Space');

  const [open] = events.contextMenu.template;

  assert.equal(open.accelerator, 'Alt+Space');
  assert.equal(open.registerAccelerator, false);
});

test('shows no shortcut when none could be registered', () => {
  const { events } = setup('linux', true, null);

  assert.equal('accelerator' in events.contextMenu.template[0], false);
});

test.each(['darwin', 'win32', 'linux'])('%s without floating windows offers Open, launch at login and Quit only', (platform) => {
  const { events } = setup(platform, null);
  const menu = platform === 'linux' ? events.contextMenu : (events.handlers.get('right-click')(), events.popups[0]);

  assert.deepEqual(menu.template.map((item) => item.label), ['Open', undefined, 'Launch at login', undefined, 'Quit Deski']);
});

test('setting the dot on a tray that has none changes nothing', () => {
  const { events, tray } = setup('linux', null);

  tray.setDotVisible(true);

  assert.deepEqual(events.contextMenu.template.map((item) => item.label), ['Open', undefined, 'Launch at login', undefined, 'Quit Deski']);
});

// --- launch at login, and a menu that is always up to date ------------------

const loginItem = (menu) => menu.template.find((item) => item.label === 'Launch at login');

test.each(['darwin', 'win32'])('%s menu has Launch at login as a check item that shows the current setting', (platform) => {
  const off = setup(platform, true, null, { loginEnabled: false });
  const on = setup(platform, true, null, { loginEnabled: true });
  off.events.handlers.get('right-click')();
  on.events.handlers.get('right-click')();

  assert.deepEqual([loginItem(off.events.popups[0]).type, loginItem(off.events.popups[0]).checked], ['checkbox', false]);
  assert.deepEqual([loginItem(on.events.popups[0]).type, loginItem(on.events.popups[0]).checked], ['checkbox', true]);
});

test('choosing Launch at login changes the setting to what the check item now shows', () => {
  const { events, login } = setup('linux');

  loginItem(events.contextMenu).click({ checked: true });
  loginItem(events.contextMenu).click({ checked: false });

  assert.deepEqual(login.changes, [true, false]);
});

test('Linux shows what the setting really is after a change, even when it could not be applied', () => {
  const { events, login } = setup('linux');
  login.refuses = true;

  loginItem(events.contextMenu).click({ checked: true });

  assert.equal(loginItem(events.contextMenu).checked, false);
});

test.each(['darwin', 'win32'])('%s opens a menu built from the current dot, shortcut and login setting each time', (platform) => {
  const { events, tray, login } = setup(platform, true, 'Alt+Space');
  tray.setShortcut('Ctrl+Alt+K');
  login.enabled = true;

  events.handlers.get('right-click')();

  const [open] = events.popups[0].template;
  assert.equal(open.accelerator, 'Ctrl+Alt+K');
  assert.equal(loginItem(events.popups[0]).checked, true);
});

test('Linux gets a fresh menu when the shortcut changes, and drops it when there is none', () => {
  const { events, tray } = setup('linux', true, 'Alt+Space');

  tray.setShortcut('Ctrl+Alt+K');
  assert.equal(events.contextMenu.template[0].accelerator, 'Ctrl+Alt+K');
  tray.setShortcut(null);

  assert.equal('accelerator' in events.contextMenu.template[0], false);
});

const spanish = { tooltip: 'Deski', open: 'Abrir', openFullWindow: 'Abrir ventana completa', showDot: 'Mostrar el punto', hideDot: 'Ocultar el punto', launchAtLogin: 'Abrir al iniciar sesión', quit: 'Salir de Deski' };

test('Linux relabels its attached menu and tooltip when the language changes, keeping the state it shows', () => {
  const { events, tray, login } = setup('linux', false, 'Alt+Space', { loginEnabled: true });

  tray.setLabels({ ...spanish, tooltip: 'Deski ES' });

  assert.equal(events.tooltip, 'Deski ES');
  assert.deepEqual(events.contextMenu.template.map((item) => item.label), ['Abrir', 'Abrir ventana completa', 'Mostrar el punto', undefined, 'Abrir al iniciar sesión', undefined, 'Salir de Deski']);
  assert.equal(events.contextMenu.template[0].accelerator, 'Alt+Space');
  assert.equal(login.enabled, true);
});

test.each(['darwin', 'win32'])('%s builds the next menu it opens with the new language', (platform) => {
  const { events, tray } = setup(platform);

  tray.setLabels(spanish);
  events.handlers.get('right-click')();

  assert.deepEqual(events.popups[0].template.map((item) => item.label), ['Abrir', 'Abrir ventana completa', 'Ocultar el punto', undefined, 'Abrir al iniciar sesión', undefined, 'Salir de Deski']);
});
