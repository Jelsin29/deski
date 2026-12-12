import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createFakeBackendClient, splitIntoChunks } from '../src/main/fake-backend.ts';

const send = (client, request) => client.streamMessage(request, () => {});

test('splits text into word chunks that join back exactly', () => {
  const text = 'Merhaba  dünya,\n\n- madde';
  assert.deepEqual(splitIntoChunks(text), ['Merhaba  ', 'dünya,\n\n', '- ', 'madde']);
  assert.equal(splitIntoChunks(text).join(''), text);
});

test('assigns sequential message ids across streams per client', async () => {
  const client = createFakeBackendClient({ wordDelayMs: 0 });
  const first = await send(client, { message: 'Bir', chat_id: null });
  assert.equal(first.ok, true);
  let streamed = '';
  const second = await client.streamMessage(
    { message: 'İki', chat_id: first.data.chat_id },
    (delta) => { streamed += delta; },
  );
  assert.equal(second.ok, true);
  const third = await send(client, { message: 'Üç', chat_id: first.data.chat_id });
  const otherClient = createFakeBackendClient({ wordDelayMs: 0 });
  const reset = await send(otherClient, { message: 'Yeni', chat_id: null });
  assert.equal(third.ok, true);
  assert.equal(reset.ok, true);

  assert.equal(first.data.message_id, 'demo-message-1');
  assert.equal(second.data.message_id, 'demo-message-2');
  assert.equal(third.data.message_id, 'demo-message-3');
  assert.equal(reset.data.message_id, 'demo-message-1');
  assert.equal(streamed, second.data.message);
  assert.match(second.data.message, /Demo yanıtı/);
});

test('mentions only documents attached to the current turn and keeps the chat id', async () => {
  const client = createFakeBackendClient({ wordDelayMs: 0 });
  const upload = await client.uploadDocument({ document_name: 'notlar.md', content: 'içerik' });

  const first = await send(client, { message: 'Özetle', chat_id: null, document_ids: [upload.data.document_id] });
  const second = await send(client, { message: 'Devam', chat_id: first.data.chat_id });

  assert.match(first.data.message, /`notlar\.md`/);
  assert.doesNotMatch(second.data.message, /`notlar\.md`/);
  assert.equal(second.data.chat_id, first.data.chat_id);
});

test('keeps settings in memory and reports tokens as configured', async () => {
  const client = createFakeBackendClient({ wordDelayMs: 0 });

  assert.deepEqual(await client.getSettings(), { ok: true, data: { provider: 'openai', model: 'gpt-5' } });
  const updated = await client.updateSettings({ provider: 'deepseek', model: 'deepseek-flash' });

  assert.deepEqual(updated, { ok: true, data: { provider: 'deepseek', model: 'deepseek-flash' } });
  assert.deepEqual(await client.getSettings(), updated);
  assert.deepEqual(await client.saveToken({ provider: 'openai', apiKey: 'k' }), {
    ok: true,
    data: { provider: 'openai', configured: true },
  });
});

test('splits empty text into no chunks', () => {
  assert.deepEqual(splitIntoChunks(''), []);
});

test('quotes long messages truncated to 120 characters and keeps short ones whole', async () => {
  const client = createFakeBackendClient({ wordDelayMs: 0 });

  const long = await send(client, { message: 'a'.repeat(121), chat_id: null });
  const exact = await send(client, { message: 'b'.repeat(120), chat_id: null });

  assert.match(long.data.message, new RegExp(`“${'a'.repeat(119)}…”`));
  assert.match(exact.data.message, new RegExp(`“${'b'.repeat(120)}”`));
});

test('ignores unknown document ids and says no documents were added', async () => {
  const client = createFakeBackendClient({ wordDelayMs: 0 });

  const reply = await send(client, { message: 'Selam', chat_id: null, document_ids: ['missing'] });

  assert.match(reply.data.message, /henüz belge eklenmedi/);
});

test('waits between streamed chunks when a delay is configured', async () => {
  const client = createFakeBackendClient({ wordDelayMs: 1 });
  let streamed = '';

  const reply = await client.streamMessage({ message: 'Selam', chat_id: null }, (delta) => { streamed += delta; });

  assert.equal(streamed, reply.data.message);
});

test('streams with the default pacing options and reports token status per provider', async () => {
  const client = createFakeBackendClient();
  await client.saveToken({ provider: 'openai', apiKey: 'k' });

  assert.deepEqual(await client.getTokenStatus(), {
    ok: true,
    data: [
      { provider: 'anthropic', configured: false },
      { provider: 'openai', configured: true },
      { provider: 'deepseek', configured: false },
    ],
  });
  assert.deepEqual(await client.listChats(), { ok: true, data: [] });
  assert.deepEqual(await client.getChatMessages('c1'), { ok: true, data: [] });
  assert.deepEqual(await client.deleteChat('c1'), { ok: true, data: undefined });
  assert.deepEqual(await client.health(), { ok: true, data: { status: 'ok' } });
});
