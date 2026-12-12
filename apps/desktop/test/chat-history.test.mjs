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
const message = (overrides = {}) => ({
  id: 'm1', role: 'user', content: 'Selam', createdAt: '2026-11-10T10:05:00.000Z', attachments: [], ...overrides,
});
const groupsOf = (chats, now) =>
  groupByRecency(chats, now).map(({ group, chats: grouped }) => [group, grouped.map(({ id }) => id)]);
const NOW = new Date(2026, 10, 10, 15, 0);

// --- titles --------------------------------------------------------------

test('a title is the first line with its whitespace collapsed', () => {
  assert.equal(deriveTitle('  Merhaba   dünya \nikinci satır'), 'Merhaba dünya');
});

test('a long title is cut to 48 characters and ends with an ellipsis', () => {
  const title = deriveTitle('a'.repeat(80));

  assert.equal(title.length, 48);
  assert.ok(title.endsWith('…'));
});

test('blank text derives an empty title', () => {
  assert.equal(deriveTitle('  \n '), '');
});

// --- chat lifecycle ------------------------------------------------------

test('a new chat starts empty, untied to a remote chat, titled from its first message', () => {
  const chat = createChat('c1', 'Selam dünya', new Date('2026-11-10T10:00:00Z'));

  assert.deepEqual(chat, {
    id: 'c1', remoteId: null, title: 'Selam dünya', updatedAt: '2026-11-10T10:00:00.000Z', messages: [],
  });
});

test('appending a message leaves the original chat untouched', () => {
  const chat = createChat('c1', 'Selam', new Date('2026-11-10T10:00:00Z'));

  appendMessage(chat, message());

  assert.equal(chat.messages.length, 0);
});

test('appending a message adds it at the end and moves the chat timestamp to it', () => {
  const chat = createChat('c1', 'Selam', new Date('2026-11-10T10:00:00Z'));
  const added = message();

  const updated = appendMessage(chat, added);

  assert.deepEqual(updated.messages, [added]);
  assert.equal(updated.updatedAt, added.createdAt);
});

test('tying a chat to a remote id keeps everything else', () => {
  const chat = createChat('c1', 'Selam', new Date('2026-11-10T10:00:00Z'));

  assert.deepEqual(withRemoteId(chat, 'r1'), { ...chat, remoteId: 'r1' });
});

test('remote messages become chat messages with attachments of unknown size', () => {
  const chat = chatAt('c', '2026-11-09T10:00:00Z');

  const loaded = withRemoteMessages(chat, [{
    message_id: 'm1', role: 'user', content: 'Hello', created_at: '2026-11-09T10:00:00Z',
    documents: [{ document_id: 'd1', document_name: 'note.txt' }],
  }]);

  assert.deepEqual(loaded.messages, [{
    id: 'm1', role: 'user', content: 'Hello', createdAt: '2026-11-09T10:00:00Z',
    attachments: [{ name: 'note.txt', size: 0 }],
  }]);
});

test('remote messages keep trailing failed turns with the user message they answered', () => {
  const local = (id, role, failed) => ({ id, role, content: id, createdAt: '2026-11-09T11:00:00Z', attachments: [], ...(failed ? { failed } : {}) });
  const chat = {
    ...chatAt('c', '2026-11-09T11:00:00Z'),
    messages: [local('u1', 'user'), local('r1', 'assistant'), local('u2', 'user'), local('f2', 'assistant', true), local('u3', 'user'), local('f3', 'assistant', true)],
  };

  const loaded = withRemoteMessages(chat, [
    { message_id: 'u1', role: 'user', content: 'Hello', created_at: '2026-11-09T10:00:00Z', documents: [] },
  ]);

  assert.deepEqual(loaded.messages.map(({ id }) => id), ['u1', 'u2', 'f2', 'u3', 'f3']);
});

test('remote messages replace everything when the last local message did not fail', () => {
  const local = { id: 'u9', role: 'user', content: 'x', createdAt: '2026-11-09T11:00:00Z', attachments: [] };
  const chat = { ...chatAt('c', '2026-11-09T11:00:00Z'), messages: [local] };

  assert.deepEqual(withRemoteMessages(chat, []).messages, []);
});

// --- merging backend chats -----------------------------------------------

test('merging does not duplicate a conversation the user already has locally', () => {
  const local = withRemoteId(chatAt('local', '2026-11-10T10:00:00Z'), 'remote');

  const merged = mergeRemoteChats([local], [
    { chat_id: 'remote', title: 'Updated', updated_at: '2026-11-11T10:00:00Z' },
    { chat_id: 'other', title: 'Other', updated_at: '2026-11-09T10:00:00Z' },
  ]);

  assert.deepEqual(merged.map(({ id }) => id), ['local', 'other']);
});

test('merging refreshes the title of a known conversation', () => {
  const local = withRemoteId(chatAt('local', '2026-11-10T10:00:00Z'), 'remote');

  const [merged] = mergeRemoteChats([local], [{ chat_id: 'remote', title: 'Updated', updated_at: '2026-11-11T10:00:00Z' }]);

  assert.equal(merged.title, 'Updated');
});

test('merging keeps a local timestamp that is newer than the backend summary', () => {
  const local = withRemoteId(chatAt('local', '2026-11-12T10:00:00Z'), 'remote');

  const [merged] = mergeRemoteChats([local], [{ chat_id: 'remote', title: 'Stale', updated_at: '2026-11-10T10:00:00Z' }]);

  assert.equal(merged.updatedAt, local.updatedAt);
});

test('merging takes a backend timestamp that is newer than the local one', () => {
  const local = withRemoteId(chatAt('c', '2026-11-10T09:00:00Z'), 'r');

  const [merged] = mergeRemoteChats([local], [{ chat_id: 'r', title: 'New', updated_at: '2026-11-12T10:00:00Z' }]);

  assert.equal(merged.updatedAt, '2026-11-12T10:00:00Z');
});

test('merging keeps the local messages and id of a refreshed conversation', () => {
  const kept = message({ createdAt: '2026-11-10T10:00:00Z' });
  const local = withRemoteId(appendMessage(chatAt('c', '2026-11-10T09:00:00Z'), kept), 'r');

  const [merged] = mergeRemoteChats([local], [{ chat_id: 'r', title: 'New', updated_at: '2026-11-12T10:00:00Z' }]);

  assert.deepEqual([merged.id, merged.messages], ['c', [kept]]);
});

test('merging adds a backend-only chat as an empty conversation', () => {
  const [added] = mergeRemoteChats([], [{ chat_id: 'r1', title: 'Remote', updated_at: '2026-11-09T10:00:00Z' }]);

  assert.deepEqual(added, {
    id: 'r1', remoteId: 'r1', title: 'Remote', updatedAt: '2026-11-09T10:00:00Z', messages: [],
  });
});

test('merging keeps local drafts, newest chats first', () => {
  const draft = chatAt('draft', '2026-11-08T10:00:00Z');

  const merged = mergeRemoteChats([draft], [{ chat_id: 'r1', title: 'Remote', updated_at: '2026-11-09T10:00:00Z' }]);

  assert.deepEqual(merged.map(({ id }) => id), ['r1', 'draft']);
  assert.equal(merged[1], draft);
});

test('merging does not mutate its inputs', () => {
  const local = [withRemoteId(chatAt('c', '2026-11-10T09:00:00Z'), 'r')];
  const before = structuredClone(local);

  mergeRemoteChats(local, [{ chat_id: 'r', title: 'New', updated_at: '2026-11-12T10:00:00Z' }]);

  assert.deepEqual(local, before);
});

// --- recency groups ------------------------------------------------------

test('has no groups without chats', () => {
  assert.deepEqual(groupByRecency([], new Date(2026, 10, 10)), []);
});

test('chats updated earlier today come first within today, newest first', () => {
  const groups = groupsOf([
    chatAt('today-early', new Date(2026, 10, 10, 9, 0).toISOString()),
    chatAt('today-late', new Date(2026, 10, 10, 14, 0).toISOString()),
  ], NOW);

  assert.deepEqual(groups, [['today', ['today-late', 'today-early']]]);
});

test('a chat from the evening before is yesterday', () => {
  assert.deepEqual(groupsOf([chatAt('y', new Date(2026, 10, 9, 20, 0).toISOString())], NOW), [['yesterday', ['y']]]);
});

test('a chat from the last week is in its own group', () => {
  assert.deepEqual(groupsOf([chatAt('w', new Date(2026, 10, 5, 10, 0).toISOString())], NOW), [['previous7Days', ['w']]]);
});

test('a chat from more than a week ago is older', () => {
  assert.deepEqual(groupsOf([chatAt('o', new Date(2026, 10, 2, 10, 0).toISOString())], NOW), [['older', ['o']]]);
});

test('groups appear in order from today to older and empty groups are omitted', () => {
  const groups = groupsOf([
    chatAt('older', new Date(2026, 9, 1).toISOString()),
    chatAt('today', new Date(2026, 10, 10, 9, 0).toISOString()),
    chatAt('yesterday', new Date(2026, 10, 9, 20, 0).toISOString()),
  ], NOW);

  assert.deepEqual(groups.map(([group]) => group), ['today', 'yesterday', 'older']);
});
