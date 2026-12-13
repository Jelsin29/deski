import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createTray } from '../src/main/tray.ts';

const labels = { tooltip: 'Deski', openDeski: 'Open Deski', openFullWindow: 'Open full window', showDot: 'Show floating dot', hideDot: 'Hide floating dot', quit: 'Quit Deski' };

function setup(platform, dotVisible = true, shortcut = null) {
  const events = { created: [], handlers: new Map(), popups: [], contextMenu: undefined, destroyed: 0, tooltip: undefined };
  const calls = [];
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
    actions: { activate: () => calls.push('activate'), openFullWindow: () => calls.push('openFullWindow'), toggleDot: () => calls.push('toggleDot'), quit: () => calls.push('quit') },
  });
  return { events, calls, tray };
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
  assert.deepEqual(events.popups[0].template.map((item) => item.label), ['Open Deski', 'Open full window', 'Hide floating dot', undefined, 'Quit Deski']);
});

test('on Linux the menu is attached, since appindicator trays do not emit click', () => {
  const { events } = setup('linux');

  assert.equal(events.handlers.size, 0);
  assert.deepEqual(events.contextMenu.template.map((item) => item.label), ['Open Deski', 'Open full window', 'Hide floating dot', undefined, 'Quit Deski']);
});

test('the menu items run their actions and a separator splits quit from the rest', () => {
  const { events, calls } = setup('linux');
  const [open, full, toggleDot, separator, quit] = events.contextMenu.template;

  open.click();
  full.click();
  toggleDot.click();
  quit.click();

  assert.deepEqual(calls, ['activate', 'openFullWindow', 'toggleDot', 'quit']);
  assert.equal(separator.type, 'separator');
});

test('destroy removes the tray icon', () => {
  const { events, tray } = setup('darwin');

  tray.destroy();

  assert.equal(events.destroyed, 1);
});

test('offers to show the dot while it is hidden', () => {
  const { events } = setup('linux', false);

  assert.equal(events.contextMenu.template[2].label, 'Show floating dot');
});

test('Linux gets a fresh menu when the dot is shown or hidden', () => {
  const { events, tray } = setup('linux', true);

  tray.setDotVisible(false);

  assert.equal(events.contextMenu.template[2].label, 'Show floating dot');
});

test.each(['darwin', 'win32'])('%s opens the up-to-date menu on right click after the dot changed', (platform) => {
  const { events, tray } = setup(platform, true);

  tray.setDotVisible(false);
  events.handlers.get('right-click')();

  assert.equal(events.popups[0].template[2].label, 'Show floating dot');
  assert.equal(events.contextMenu, undefined);
});

test('shows the global shortcut next to Open Deski without registering a second one', () => {
  const { events } = setup('linux', true, 'Alt+Space');

  const [open] = events.contextMenu.template;

  assert.equal(open.accelerator, 'Alt+Space');
  assert.equal(open.registerAccelerator, false);
});

test('shows no shortcut when none could be registered', () => {
  const { events } = setup('linux', true, null);

  assert.equal('accelerator' in events.contextMenu.template[0], false);
});

test.each(['darwin', 'win32', 'linux'])('%s without floating windows offers only Open Deski and Quit', (platform) => {
  const { events } = setup(platform, null);
  const menu = platform === 'linux' ? events.contextMenu : (events.handlers.get('right-click')(), events.popups[0]);

  assert.deepEqual(menu.template.map((item) => item.label), ['Open Deski', undefined, 'Quit Deski']);
});

test('setting the dot on a tray that has none changes nothing', () => {
  const { events, tray } = setup('linux', null);

  tray.setDotVisible(true);

  assert.deepEqual(events.contextMenu.template.map((item) => item.label), ['Open Deski', undefined, 'Quit Deski']);
});
