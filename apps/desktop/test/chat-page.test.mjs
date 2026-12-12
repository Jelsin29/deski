import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createChatPage } from '../src/renderer/pages/chat-page.ts';
import { installDom } from './support/dom.mjs';
import { flush } from './support/mount-app.mjs';

function mountChatPage(backendMode = 'live') {
  const window = installDom();
  const page = createChatPage({ onSubmit() {}, onToggleSidebar() {} }, backendMode);
  window.document.body.append(page.element);
  return { window, page: page.element };
}

function dragEvent(window, type, { files = true, relatedTarget = null, dataTransfer } = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  event.relatedTarget = relatedTarget;
  event.dataTransfer = dataTransfer === undefined ? { types: files ? ['Files'] : ['text/plain'], files: [] } : dataTransfer;
  return event;
}

test('dragging files over the chat shows the drop overlay', () => {
  const { window, page } = mountChatPage();
  const overlay = window.document.querySelector('.drop-overlay');
  assert.equal(overlay.hidden, true);

  const event = dragEvent(window, 'dragover');
  page.dispatchEvent(event);

  assert.equal(event.defaultPrevented, true);
  assert.equal(overlay.hidden, false);
});

test('dragging something that is not a file, or nothing at all, leaves the overlay hidden', () => {
  const { window, page } = mountChatPage();
  const overlay = window.document.querySelector('.drop-overlay');

  const text = dragEvent(window, 'dragover', { files: false });
  const bare = dragEvent(window, 'dragover', { dataTransfer: null });
  page.dispatchEvent(text);
  page.dispatchEvent(bare);

  assert.deepEqual([text.defaultPrevented, bare.defaultPrevented], [false, false]);
  assert.equal(overlay.hidden, true);
});

test('the overlay hides when the drag leaves the page but not when it moves within it', () => {
  const { window, page } = mountChatPage();
  const overlay = window.document.querySelector('.drop-overlay');
  page.dispatchEvent(dragEvent(window, 'dragover'));

  page.dispatchEvent(dragEvent(window, 'dragleave', { relatedTarget: page.querySelector('.composer') }));
  assert.equal(overlay.hidden, false);

  page.dispatchEvent(dragEvent(window, 'dragleave', { relatedTarget: window.document.body }));
  assert.equal(overlay.hidden, true);
  page.dispatchEvent(dragEvent(window, 'dragover'));
  page.dispatchEvent(dragEvent(window, 'dragleave', { relatedTarget: null }));
  assert.equal(overlay.hidden, true);
});

test('dropping files attaches them to the composer and hides the overlay', async () => {
  const { window, page } = mountChatPage();
  const overlay = window.document.querySelector('.drop-overlay');
  page.dispatchEvent(dragEvent(window, 'dragover'));

  const drop = dragEvent(window, 'drop', { dataTransfer: { types: ['Files'], files: [new File(['x'], 'dropped.md')] } });
  page.dispatchEvent(drop);
  await flush();

  assert.equal(drop.defaultPrevented, true);
  assert.equal(overlay.hidden, true);
  assert.equal(window.document.querySelector('.attachment-chip__name').textContent, 'dropped.md');
});

test('dropping something without a data transfer attaches nothing', async () => {
  const { window, page } = mountChatPage();

  page.dispatchEvent(dragEvent(window, 'drop', { dataTransfer: null }));
  await flush();

  assert.equal(window.document.querySelectorAll('.attachment-chip').length, 0);
  assert.equal(window.document.querySelector('.drop-overlay').hidden, true);
});

test.each([
  ['fake', true],
  ['live', false],
])('with the %s backend the demo badge is shown: %s', (backendMode, shown) => {
  const { page } = mountChatPage(backendMode);

  assert.equal(page.querySelector('.demo-badge') !== null, shown);
});
