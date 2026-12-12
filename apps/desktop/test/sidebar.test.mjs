import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createSidebar } from '../src/renderer/components/organisms/sidebar.ts';
import { installDom } from './support/dom.mjs';

// Local noon, so "today", "yesterday" and the week window do not depend on the time zone.
const NOW = new Date(2026, 10, 10, 12, 0);
const chatAt = (id, date) => ({ id, remoteId: null, title: `Sohbet ${id}`, updatedAt: date.toISOString(), messages: [] });
const state = (overrides = {}) => ({ chats: [], activeChatId: null, settingsOpen: false, ...overrides });

function mountSidebar(initial = state(), handlers = {}) {
  installDom();
  const sidebar = createSidebar(
    { onNewChat() {}, onSelectChat() {}, onDeleteChat() {}, onOpenSettings() {}, ...handlers },
    () => NOW,
  );
  sidebar.update(initial);
  return sidebar;
}

const labels = (sidebar) => [...sidebar.element.querySelectorAll('.chat-group__label')].map((node) => node.textContent);

test('groups chats under Bugün, Dün, Önceki 7 gün and Daha eski relative to the given clock', () => {
  const sidebar = mountSidebar(state({
    chats: [
      chatAt('older', new Date(2026, 9, 1)),
      chatAt('week', new Date(2026, 10, 5)),
      chatAt('yesterday', new Date(2026, 10, 9, 20)),
      chatAt('today', new Date(2026, 10, 10, 9)),
    ],
  }));

  assert.deepEqual(labels(sidebar), ['Bugün', 'Dün', 'Önceki 7 gün', 'Daha eski']);
});

test('the same chat moves to an older group when the clock moves on', () => {
  installDom();
  let now = NOW;
  const sidebar = createSidebar({ onNewChat() {}, onSelectChat() {}, onDeleteChat() {}, onOpenSettings() {} }, () => now);
  const chats = [chatAt('a', new Date(2026, 10, 10, 9))];
  sidebar.update(state({ chats }));
  assert.deepEqual(labels(sidebar), ['Bugün']);

  now = new Date(2026, 10, 11, 12);
  sidebar.update(state({ chats }));

  assert.deepEqual(labels(sidebar), ['Dün']);
});

test('says there is no history yet when there are no chats', () => {
  const sidebar = mountSidebar();

  assert.equal(sidebar.element.querySelector('.sidebar__empty').textContent, 'Henüz sohbet yok.');
  assert.equal(sidebar.element.querySelector('.chat-group'), null);
});

test('marks only the active chat as the current page', () => {
  const sidebar = mountSidebar(state({
    chats: [chatAt('a', new Date(2026, 10, 10, 9)), chatAt('b', new Date(2026, 10, 10, 8))],
    activeChatId: 'b',
  }));

  const current = [...sidebar.element.querySelectorAll('.chat-item__title')]
    .map((title) => [title.textContent, title.getAttribute('aria-current')]);

  assert.deepEqual(current, [['Sohbet a', null], ['Sohbet b', 'page']]);
  assert.equal(sidebar.element.querySelectorAll('.chat-item.is-active').length, 1);
});

test('highlights the settings button only while settings are open', () => {
  const sidebar = mountSidebar(state({ settingsOpen: true }));
  const button = sidebar.element.querySelector('.nav-button');
  assert.equal(button.classList.contains('is-active'), true);

  sidebar.update(state({ settingsOpen: false }));

  assert.equal(button.classList.contains('is-active'), false);
});

test('reports which chat the user selected or deleted', () => {
  const selected = [];
  const deleted = [];
  const sidebar = mountSidebar(state({ chats: [chatAt('a', new Date(2026, 10, 10, 9))] }), {
    onSelectChat: (id) => selected.push(id),
    onDeleteChat: (id) => deleted.push(id),
  });

  sidebar.element.querySelector('.chat-item__title').click();
  sidebar.element.querySelector('.chat-item__delete').click();

  assert.deepEqual([selected, deleted], [['a'], ['a']]);
});

test('groups by the current time when no clock is given', () => {
  installDom();
  const sidebar = createSidebar({ onNewChat() {}, onSelectChat() {}, onDeleteChat() {}, onOpenSettings() {} });

  sidebar.update(state({ chats: [chatAt('now', new Date())] }));

  assert.deepEqual(labels(sidebar), ['Bugün']);
});
