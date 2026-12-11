import assert from 'node:assert/strict';
import { test } from 'vitest';
import { JSDOM } from 'jsdom';
import { createMessageList } from '../src/renderer/components/organisms/message-list.ts';

function mount() {
  const { window } = new JSDOM('<!doctype html><body></body>');
  globalThis.document = window.document;
  globalThis.Node = window.Node;
  return createMessageList();
}

function scrollMetrics(element, { scrollHeight, clientHeight, scrollTop }) {
  Object.defineProperty(element, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(element, 'clientHeight', { value: clientHeight, configurable: true });
  element.scrollTop = scrollTop;
}

const chat = { messages: [{ id: 'm1', role: 'user', content: 'Selam', createdAt: 'x', attachments: [] }] };

test('shows the greeting only when there is nothing to show', () => {
  const list = mount();

  list.render(null, null);
  assert.ok(list.element.querySelector('.empty-state'));
  assert.equal(list.element.classList.contains('is-empty'), true);

  list.render(chat, null);
  assert.equal(list.element.querySelector('.empty-state'), null);
  assert.equal(list.element.classList.contains('is-empty'), false);
  assert.match(list.element.textContent, /Selam/);

  list.render(null, '');
  assert.equal(list.element.querySelector('.empty-state'), null);
  assert.ok(list.element.querySelector('.typing'));
});

test('updating a stream when no reply is arriving changes nothing', () => {
  const list = mount();
  list.render(chat, null);
  const before = list.element.innerHTML;

  list.updateStream('görünmemeli');

  assert.equal(list.element.innerHTML, before);
});

test('streamed text replaces the typing indicator', () => {
  const list = mount();
  list.render(chat, '');

  list.updateStream('Yanıt **kalın**');

  assert.equal(list.element.querySelector('.typing'), null);
  assert.equal(list.element.querySelector('.is-streaming strong').textContent, 'kalın');
});

test('follows new text only while the reader is near the bottom', () => {
  const list = mount();
  list.render(chat, '');

  scrollMetrics(list.element, { scrollHeight: 1000, clientHeight: 400, scrollTop: 560 });
  list.updateStream('yakın');
  assert.equal(list.element.scrollTop, 1000);

  scrollMetrics(list.element, { scrollHeight: 1000, clientHeight: 400, scrollTop: 100 });
  list.updateStream('uzak');
  assert.equal(list.element.scrollTop, 100);
});
