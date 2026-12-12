import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createChatStore } from '../src/renderer/features/chat/chat-store.ts';

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
}

const chat = { id: 'c1', remoteId: null, title: 'Selam', updatedAt: 'x', messages: [] };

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

test('still loads chats stored with the removed createdAt field', () => {
  const stored = { ...chat, createdAt: '2026-11-10T10:00:00.000Z' };
  const storage = memoryStorage({ 'deski.chats.v1': JSON.stringify([stored]) });
  assert.deepEqual(createChatStore(storage).load(), [stored]);
});

test('treats stored data that is not a list as empty', () => {
  assert.deepEqual(createChatStore(memoryStorage({ 'deski.chats.v1': '{"id":"c1"}' })).load(), []);
});

test('logs and keeps running when saving fails', () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const failure = new Error('quota exceeded');
  const store = createChatStore({
    getItem: () => null,
    setItem: () => {
      throw failure;
    },
  });

  assert.doesNotThrow(() => store.save([chat]));

  assert.deepEqual(logged.mock.calls, [['Unable to save chat history:', failure]]);
});

test('drops stored messages that are not well formed and keeps the valid ones', () => {
  const valid = { id: 'm1', role: 'assistant', content: 'Yanıt', createdAt: 'x', attachments: [{ name: 'a.txt', size: 1 }] };
  const broken = [
    { ...valid, id: 5 },
    { ...valid, content: null },
    { ...valid, createdAt: 3 },
    { ...valid, role: 'system' },
    { ...valid, attachments: undefined },
    'metin',
    null,
  ];
  const storage = memoryStorage({ 'deski.chats.v1': JSON.stringify([{ ...chat, messages: [valid, ...broken] }]) });

  assert.deepEqual(createChatStore(storage).load(), [{ ...chat, messages: [valid] }]);
});
