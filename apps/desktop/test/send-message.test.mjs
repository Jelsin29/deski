import assert from 'node:assert/strict';
import { test } from 'vitest';
import { sendMessage } from '../src/renderer/features/chat/send-message.ts';

const attachment = { id: 'a1', name: 'not.txt', size: 7, content: 'Merhaba' };

const STREAM_OK = { ok: true, data: { chat_id: 'c1', message: 'Yanıt' } };
const OFFLINE = { ok: false, error: { kind: 'offline', status: null, detail: null } };

function fakeApi(uploadResult = { ok: true, data: { document_id: 'd1', document_name: 'not.txt' } }, streamResult = STREAM_OK) {
  const calls = [];
  return {
    calls,
    uploadDocument: async (request) => { calls.push(['upload', request]); return uploadResult; },
    streamMessage: async (request, onDelta, locale) => {
      calls.push(['send', request, locale]);
      onDelta('Yan');
      onDelta('ıt');
      return streamResult;
    },
    deleteDocument: async (id) => { calls.push(['delete', id]); return { ok: false, error: OFFLINE.error }; },
  };
}

/** Uploads succeed as d1, d2, ... until `failAt` (1-based), which fails. */
function numberedUploads(failAt = Infinity) {
  let count = 0;
  return async () => {
    count += 1;
    return count === failAt
      ? OFFLINE
      : { ok: true, data: { document_id: `d${count}`, document_name: 'n.txt' } };
  };
}

test('uploads attachments before streaming the reply with their document ids', async () => {
  const api = fakeApi();

  await sendMessage(api, { chatId: null, text: 'Özetle', attachments: [attachment], locale: 'en' }, () => {});

  assert.deepEqual(api.calls, [
    ['upload', { document_name: 'not.txt', content: 'Merhaba' }],
    ['send', { message: 'Özetle', chat_id: null, document_ids: ['d1'] }, 'en'],
  ]);
});

test('passes each streamed delta on and returns the final reply', async () => {
  const deltas = [];

  const result = await sendMessage(fakeApi(), { chatId: 'c1', text: 'Selam', attachments: [], locale: 'en' }, (delta) => deltas.push(delta));

  assert.deepEqual(deltas, ['Yan', 'ıt']);
  assert.deepEqual(result, { ok: true, data: { chat_id: 'c1', message: 'Yanıt' } });
});

test('reports an upload failure as the result', async () => {
  const failure = { ok: false, error: { kind: 'unavailable', status: 503, detail: 'Document service unavailable' } };

  const result = await sendMessage(fakeApi(failure), { chatId: 'c1', text: 'Özetle', attachments: [attachment], locale: 'en' }, () => {});

  assert.deepEqual(result, failure);
});

test('does not send the message when an upload fails', async () => {
  const api = fakeApi({ ok: false, error: { kind: 'offline', status: null, detail: null } });

  await sendMessage(api, { chatId: 'c1', text: 'Özetle', attachments: [attachment], locale: 'en' }, () => {});

  assert.deepEqual(api.calls.map(([step]) => step), ['upload']);
});

const two = [attachment, { ...attachment, id: 'a2' }];

test('deletes every document uploaded in this send when the stream fails', async () => {
  const api = fakeApi(undefined, OFFLINE);
  api.uploadDocument = numberedUploads();

  const result = await sendMessage(api, { chatId: 'c1', text: 'Özetle', attachments: two, locale: 'en' }, () => {});

  assert.deepEqual(result, OFFLINE);
  assert.deepEqual(api.calls, [['send', { message: 'Özetle', chat_id: 'c1', document_ids: ['d1', 'd2'] }, 'en'], ['delete', 'd1'], ['delete', 'd2']]);
});

test('deletes the documents already uploaded when a later upload fails', async () => {
  const api = fakeApi();
  api.uploadDocument = numberedUploads(2);

  const result = await sendMessage(api, { chatId: 'c1', text: 'Özetle', attachments: two, locale: 'en' }, () => {});

  assert.deepEqual(result, OFFLINE);
  assert.deepEqual(api.calls, [['delete', 'd1']]);
});

test('still reports the failure and deletes the rest when a delete rejects', async () => {
  const api = fakeApi(undefined, OFFLINE);
  api.uploadDocument = numberedUploads();
  const deleted = [];
  api.deleteDocument = async (id) => {
    deleted.push(id);
    throw new Error('ipc closed');
  };

  const result = await sendMessage(api, { chatId: 'c1', text: 'Özetle', attachments: two, locale: 'en' }, () => {});

  assert.deepEqual(result, OFFLINE);
  assert.deepEqual(deleted, ['d1', 'd2']);
});

test('deletes nothing when the reply succeeds', async () => {
  const api = fakeApi();

  await sendMessage(api, { chatId: 'c1', text: 'Özetle', attachments: [attachment], locale: 'en' }, () => {});

  assert.deepEqual(api.calls.map(([step]) => step), ['upload', 'send']);
});

test('deletes nothing when a failed send had no uploads', async () => {
  const api = fakeApi(undefined, OFFLINE);

  assert.deepEqual(await sendMessage(api, { chatId: 'c1', text: 'Selam', attachments: [], locale: 'en' }, () => {}), OFFLINE);

  assert.deepEqual(api.calls.map(([step]) => step), ['send']);
});
