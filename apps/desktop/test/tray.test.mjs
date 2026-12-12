import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createTray } from '../src/main/tray.ts';

const labels = { tooltip: 'Deski', openDeski: 'Open Deski', quit: 'Quit Deski' };

function setup(platform) {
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
    actions: { activate: () => calls.push('activate'), quit: () => calls.push('quit') },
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
  assert.deepEqual(events.popups[0].template.map((item) => item.label), ['Open Deski', undefined, 'Quit Deski']);
});

test('on Linux the menu is attached, since appindicator trays do not emit click', () => {
  const { events } = setup('linux');

  assert.equal(events.handlers.size, 0);
  assert.deepEqual(events.contextMenu.template.map((item) => item.label), ['Open Deski', undefined, 'Quit Deski']);
});

test('the menu items run their actions and a separator splits quit from the rest', () => {
  const { events, calls } = setup('linux');
  const [open, separator, quit] = events.contextMenu.template;

  open.click();
  quit.click();

  assert.deepEqual(calls, ['activate', 'quit']);
  assert.equal(separator.type, 'separator');
});

test('destroy removes the tray icon', () => {
  const { events, tray } = setup('darwin');

  tray.destroy();

  assert.equal(events.destroyed, 1);
});
