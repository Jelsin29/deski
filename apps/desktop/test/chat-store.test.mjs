import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatStore } from '../src/renderer/features/chat/chat-store.ts';

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
}

const chat = { id: 'c1', remoteId: null, title: 'Selam', createdAt: 'x', updatedAt: 'x', messages: [] };

test('round-trips saved chats', () => {
  const store = createChatStore(memoryStorage());
  store.save([chat]);
  assert.deepEqual(store.load(), [chat]);
});

test('starts empty when storage is missing or corrupted', () => {
  assert.deepEqual(createChatStore(memoryStorage()).load(), []);
  assert.deepEqual(createChatStore(memoryStorage({ 'deski.chats.v1': '{oops' })).load(), []);
});

test('skips entries that are not chats', () => {
  const storage = memoryStorage({ 'deski.chats.v1': JSON.stringify([chat, { id: 3 }, null]) });
  assert.deepEqual(createChatStore(storage).load(), [chat]);
});

test('treats stored data that is not a list as empty', () => {
  assert.deepEqual(createChatStore(memoryStorage({ 'deski.chats.v1': '{"id":"c1"}' })).load(), []);
});

test('logs and keeps running when saving fails', (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const failure = new Error('quota exceeded');
  const store = createChatStore({
    getItem: () => null,
    setItem: () => {
      throw failure;
    },
  });

  assert.doesNotThrow(() => store.save([chat]));

  assert.deepEqual(logged.mock.calls.map((call) => call.arguments), [['Unable to save chat history:', failure]]);
});
