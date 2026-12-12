import assert from 'node:assert/strict';
import { test } from 'vitest';
import { sendMessage } from '../src/renderer/features/chat/send-message.ts';

const attachment = { id: 'a1', name: 'not.txt', size: 7, content: 'Merhaba' };

function fakeApi(uploadResult = { ok: true, data: { document_id: 'd1', document_name: 'not.txt' } }) {
  const calls = [];
  return {
    calls,
    uploadDocument: async (request) => { calls.push(['upload', request]); return uploadResult; },
    streamMessage: async (request, onDelta) => {
      calls.push(['send', request]);
      onDelta('Yan');
      onDelta('ıt');
      return { ok: true, data: { chat_id: 'c1', message: 'Yanıt' } };
    },
  };
}

test('uploads attachments before streaming the reply with their document ids', async () => {
  const api = fakeApi();

  await sendMessage(api, { chatId: null, text: 'Özetle', attachments: [attachment] }, () => {});

  assert.deepEqual(api.calls, [
    ['upload', { document_name: 'not.txt', content: 'Merhaba' }],
    ['send', { message: 'Özetle', chat_id: null, document_ids: ['d1'] }],
  ]);
});

test('passes each streamed delta on and returns the final reply', async () => {
  const deltas = [];

  const result = await sendMessage(fakeApi(), { chatId: 'c1', text: 'Selam', attachments: [] }, (delta) => deltas.push(delta));

  assert.deepEqual(deltas, ['Yan', 'ıt']);
  assert.deepEqual(result, { ok: true, data: { chat_id: 'c1', message: 'Yanıt' } });
});

test('reports an upload failure as the result', async () => {
  const failure = { ok: false, error: { kind: 'unavailable', status: 503, detail: 'Document service unavailable' } };

  const result = await sendMessage(fakeApi(failure), { chatId: 'c1', text: 'Özetle', attachments: [attachment] }, () => {});

  assert.deepEqual(result, failure);
});

test('does not send the message when an upload fails', async () => {
  const api = fakeApi({ ok: false, error: { kind: 'offline', status: null, detail: null } });

  await sendMessage(api, { chatId: 'c1', text: 'Özetle', attachments: [attachment] }, () => {});

  assert.deepEqual(api.calls.map(([step]) => step), ['upload']);
});
