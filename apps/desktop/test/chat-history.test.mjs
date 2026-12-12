import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  appendMessage,
  createChat,
  deriveTitle,
  groupByRecency,
  mergeRemoteChats,
  withRemoteMessages,
  withRemoteId,
} from '../src/renderer/features/chat/chat-history.ts';

const chatAt = (id, updatedAt) => ({ ...createChat(id, id, new Date(updatedAt)), updatedAt });

test('derives a single-line, length-limited title from the first message', () => {
  assert.equal(deriveTitle('  Merhaba   dünya \nikinci satır'), 'Merhaba dünya');
  const title = deriveTitle('a'.repeat(80));
  assert.equal(title.length, 48);
  assert.ok(title.endsWith('…'));
});

test('adds remote chats without duplicating locally known conversations', () => {
  const local = withRemoteId(chatAt('local', '2026-11-10T10:00:00Z'), 'remote');
  const merged = mergeRemoteChats([local], [
    { chat_id: 'remote', title: 'Updated', updated_at: '2026-11-11T10:00:00Z' },
    { chat_id: 'other', title: 'Other', updated_at: '2026-11-09T10:00:00Z' },
  ]);
  assert.deepEqual(merged.map(({ id }) => id), ['local', 'other']);
  assert.equal(merged[0].title, 'Updated');
  const loaded = withRemoteMessages(merged[1], [{
    message_id: 'm1', role: 'user', content: 'Hello', created_at: '2026-11-09T10:00:00Z',
    documents: [{ document_id: 'd1', document_name: 'note.txt' }],
  }]);
  assert.deepEqual(loaded.messages[0].attachments, [{ name: 'note.txt', size: 0 }]);
});

test('appending a message returns a new chat and updates its timestamp', () => {
  const chat = createChat('c1', 'Selam', new Date('2026-11-10T10:00:00Z'));
  const message = { id: 'm1', role: 'user', content: 'Selam', createdAt: '2026-11-10T10:05:00.000Z', attachments: [] };

  const updated = appendMessage(chat, message);

  assert.equal(chat.messages.length, 0);
  assert.deepEqual(updated.messages, [message]);
  assert.equal(updated.updatedAt, message.createdAt);
  assert.equal(withRemoteId(updated, 'r1').remoteId, 'r1');
});

test('groups chats by recency, newest first, without empty groups', () => {
  const now = new Date(2026, 10, 10, 15, 0);
  const chats = [
    chatAt('older', new Date(2026, 9, 1).toISOString()),
    chatAt('today-early', new Date(2026, 10, 10, 9, 0).toISOString()),
    chatAt('today-late', new Date(2026, 10, 10, 14, 0).toISOString()),
    chatAt('yesterday', new Date(2026, 10, 9, 20, 0).toISOString()),
  ];

  const groups = groupByRecency(chats, now).map(({ group, chats: grouped }) => [group, grouped.map(({ id }) => id)]);

  assert.deepEqual(groups, [
    ['today', ['today-late', 'today-early']],
    ['yesterday', ['yesterday']],
    ['older', ['older']],
  ]);
});

test('puts chats from the last week in their own group between yesterday and older', () => {
  const now = new Date(2026, 10, 10, 15, 0);
  const chats = [
    chatAt('older', new Date(2026, 10, 2, 10, 0).toISOString()),
    chatAt('last-week', new Date(2026, 10, 5, 10, 0).toISOString()),
    chatAt('yesterday', new Date(2026, 10, 9, 10, 0).toISOString()),
  ];

  const groups = groupByRecency(chats, now).map(({ group, chats: grouped }) => [group, grouped.map(({ id }) => id)]);

  assert.deepEqual(groups, [
    ['yesterday', ['yesterday']],
    ['previous7Days', ['last-week']],
    ['older', ['older']],
  ]);
});

test('has no groups without chats', () => {
  assert.deepEqual(groupByRecency([], new Date(2026, 10, 10)), []);
});

test('derives an empty title from blank text', () => {
  assert.equal(deriveTitle('  \n '), '');
});

test('keeps a local chat timestamp that is newer than the backend summary', () => {
  const local = withRemoteId(chatAt('local', '2026-11-12T10:00:00Z'), 'remote');
  const [merged] = mergeRemoteChats([local], [
    { chat_id: 'remote', title: 'Stale', updated_at: '2026-11-10T10:00:00Z' },
  ]);
  assert.equal(merged.title, 'Stale');
  assert.equal(merged.updatedAt, local.updatedAt);
});

test('merging adds backend-only chats as empty conversations and keeps local drafts', () => {
  const draft = chatAt('draft', '2026-11-08T10:00:00Z');
  const merged = mergeRemoteChats([draft], [
    { chat_id: 'r1', title: 'Remote', updated_at: '2026-11-09T10:00:00Z' },
  ]);
  assert.deepEqual(merged.map(({ id }) => id), ['r1', 'draft']);
  assert.deepEqual(merged[0], {
    id: 'r1', remoteId: 'r1', title: 'Remote', updatedAt: '2026-11-09T10:00:00Z', messages: [],
  });
  assert.equal(merged[1], draft);
});

test('merging refreshes title and newer timestamp but keeps local messages', () => {
  const message = { id: 'm1', role: 'user', content: 'Hi', createdAt: '2026-11-10T10:00:00Z', attachments: [] };
  const local = withRemoteId(appendMessage(chatAt('c', '2026-11-10T09:00:00Z'), message), 'r');
  const [merged] = mergeRemoteChats([local], [{ chat_id: 'r', title: 'New', updated_at: '2026-11-12T10:00:00Z' }]);
  assert.equal(merged.title, 'New');
  assert.equal(merged.updatedAt, '2026-11-12T10:00:00Z');
  assert.deepEqual(merged.messages, [message]);
  assert.equal(merged.id, 'c');
});

test('merging does not mutate its inputs', () => {
  const local = [withRemoteId(chatAt('c', '2026-11-10T09:00:00Z'), 'r')];
  const before = structuredClone(local);
  mergeRemoteChats(local, [{ chat_id: 'r', title: 'New', updated_at: '2026-11-12T10:00:00Z' }]);
  assert.deepEqual(local, before);
});
