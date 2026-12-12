import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  buildUserMessage,
  canMergeRemote,
  deletionOutcome,
  replyFrom,
  visibleSummaries,
} from '../src/renderer/features/chat/chat-session.ts';

const clock = (id = 'id-1') => ({ now: () => new Date('2026-11-10T10:00:00Z'), newId: () => id });
const failure = (kind, status = null, detail = null) => ({ ok: false, error: { kind, status, detail } });

test('a user message carries the text, the id and the send time from the clock', () => {
  const message = buildUserMessage('Selam', [], clock('m1'));

  assert.deepEqual(message, {
    id: 'm1', role: 'user', content: 'Selam', createdAt: '2026-11-10T10:00:00.000Z', attachments: [],
  });
});

test('a user message keeps only the name and size of its attachments', () => {
  const pending = [{ id: 'a1', name: 'not.txt', size: 7, content: 'secret text' }];

  const message = buildUserMessage('Özetle', pending, clock());

  assert.deepEqual(message.attachments, [{ name: 'not.txt', size: 7 }]);
});

test('a successful result becomes an assistant reply with the backend message id', () => {
  const result = { ok: true, data: { chat_id: 'c1', message_id: 'm9', message: 'Yanıt' } };

  assert.deepEqual(replyFrom(result, clock('unused')), {
    id: 'm9', role: 'assistant', content: 'Yanıt', createdAt: '2026-11-10T10:00:00.000Z', attachments: [],
  });
});

test('a failed result becomes a failed assistant message with a generated id and readable text', () => {
  const reply = replyFrom(failure('unavailable', 503, 'Chat service unavailable'), clock('gen-1'));

  assert.deepEqual(reply, {
    id: 'gen-1', role: 'assistant', createdAt: '2026-11-10T10:00:00.000Z', attachments: [], failed: true,
    content: 'Bu servis henüz hazır değil. (503) Chat service unavailable',
  });
});

test('a successful reply does not consume a generated id', () => {
  let generated = 0;
  const newId = () => { generated += 1; return 'x'; };

  replyFrom({ ok: true, data: { chat_id: 'c', message_id: 'm', message: '' } }, { now: () => new Date(), newId });

  assert.equal(generated, 0);
});

test('visible summaries leave out chats deleted in this session', () => {
  const summaries = [
    { chat_id: 'a', title: 'A', updated_at: 'x' },
    { chat_id: 'b', title: 'B', updated_at: 'y' },
  ];

  assert.deepEqual(visibleSummaries(summaries, new Set(['a'])).map(({ chat_id }) => chat_id), ['b']);
});

test('visible summaries keep everything when nothing was deleted', () => {
  const summaries = [{ chat_id: 'a', title: 'A', updated_at: 'x' }];

  assert.deepEqual(visibleSummaries(summaries, new Set()), summaries);
});

test.each([
  ['while a reply is streaming', { kind: 'streaming', chatId: 'c1', text: '' }, false],
  ['when no reply is pending', { kind: 'idle' }, true],
])('a remote chat list may be merged %s', (_name, turn, expected) => {
  assert.equal(canMergeRemote(turn), expected);
});

test.each([
  ['a confirmed delete', { ok: true, data: undefined }, 'deleted'],
  ['a backend that no longer knows the chat (404)', failure('failed', 404), 'alreadyGone'],
  ['an offline backend', failure('offline'), 'failed'],
  ['a 500 rejection', failure('failed', 500, 'Boom'), 'failed'],
  ['a 404 that is not a plain failure', failure('invalid', 404), 'failed'],
])('%s is a "%s" outcome', (_name, result, expected) => {
  assert.equal(deletionOutcome(result), expected);
});
