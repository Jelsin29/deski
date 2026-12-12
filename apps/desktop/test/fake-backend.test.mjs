import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createFakeBackendClient, splitIntoChunks } from '../src/main/fake-backend.ts';

const instantClient = () => createFakeBackendClient({ wordDelayMs: 0 });
const send = (client, request, locale = 'tr') => client.streamMessage(request, () => {}, locale);

/** Runs `scenario` under fake timers and always restores the real ones. */
async function withFakeTimers(scenario) {
  vi.useFakeTimers();
  try {
    await scenario();
  } finally {
    vi.useRealTimers();
  }
}

test('splits text into word chunks that join back exactly', () => {
  const text = 'Merhaba  dünya,\n\n- madde';

  assert.deepEqual(splitIntoChunks(text), ['Merhaba  ', 'dünya,\n\n', '- ', 'madde']);
  assert.equal(splitIntoChunks(text).join(''), text);
});

test('splits empty text into no chunks', () => {
  assert.deepEqual(splitIntoChunks(''), []);
});

test('assigns sequential message ids across the streams of one client', async () => {
  const client = instantClient();

  const first = await send(client, { message: 'Bir', chat_id: null });
  const second = await send(client, { message: 'İki', chat_id: first.data.chat_id });

  assert.deepEqual([first.data.message_id, second.data.message_id], ['demo-message-1', 'demo-message-2']);
});

test('numbers message ids per client', async () => {
  await send(instantClient(), { message: 'Bir', chat_id: null });

  const fresh = await send(instantClient(), { message: 'Yeni', chat_id: null });

  assert.equal(fresh.data.message_id, 'demo-message-1');
});

test('streams exactly the text it then returns as the reply', async () => {
  let streamed = '';

  const reply = await instantClient().streamMessage({ message: 'İki', chat_id: null }, (delta) => { streamed += delta; }, 'tr');

  assert.equal(streamed, reply.data.message);
  assert.match(reply.data.message, /Demo yanıtı/);
});

test('mentions only documents attached to the current turn and keeps the chat id', async () => {
  const client = instantClient();
  const upload = await client.uploadDocument({ document_name: 'notlar.md', content: 'içerik' });

  const first = await send(client, { message: 'Özetle', chat_id: null, document_ids: [upload.data.document_id] });
  const second = await send(client, { message: 'Devam', chat_id: first.data.chat_id });

  assert.match(first.data.message, /`notlar\.md`/);
  assert.doesNotMatch(second.data.message, /`notlar\.md`/);
  assert.equal(second.data.chat_id, first.data.chat_id);
});

test('ignores unknown document ids and says no documents were added', async () => {
  const reply = await send(instantClient(), { message: 'Selam', chat_id: null, document_ids: ['missing'] });

  assert.match(reply.data.message, /henüz belge eklenmedi/);
});

test('quotes a message longer than 120 characters truncated with an ellipsis', async () => {
  const reply = await send(instantClient(), { message: 'a'.repeat(121), chat_id: null });

  assert.match(reply.data.message, new RegExp(`“${'a'.repeat(119)}…”`));
});

test('quotes a message of exactly 120 characters whole', async () => {
  const reply = await send(instantClient(), { message: 'b'.repeat(120), chat_id: null });

  assert.match(reply.data.message, new RegExp(`“${'b'.repeat(120)}”`));
});

test.each([
  ['tr', /Demo yanıtı/, /Mesajınız: “Selam”/],
  ['en', /Demo reply/, /Your message: “Selam”/],
  ['es', /Respuesta de demostración/, /Tu mensaje: “Selam”/],
])('writes the demo reply in the %s UI language', async (locale, title, quoted) => {
  const reply = await send(instantClient(), { message: 'Selam', chat_id: null }, locale);

  assert.match(reply.data.message, title);
  assert.match(reply.data.message, quoted);
});

test.each([
  ['tr', 'Bu sohbete eklenen belgeler: `notlar.md`.', 'Bu sohbete henüz belge eklenmedi.'],
  ['en', 'Documents attached to this chat: `notlar.md`.', 'No documents have been attached to this chat yet.'],
  ['es', 'Documentos adjuntos a este chat: `notlar.md`.', 'Aún no se han adjuntado documentos a este chat.'],
])('names attached documents in the %s UI language', async (locale, withDocuments, withoutDocuments) => {
  const client = instantClient();
  const upload = await client.uploadDocument({ document_name: 'notlar.md', content: 'x' });

  const attached = await send(client, { message: 'a', document_ids: [upload.data.document_id] }, locale);
  const none = await send(client, { message: 'a' }, locale);

  assert.ok(attached.data.message.includes(withDocuments), attached.data.message);
  assert.ok(none.data.message.includes(withoutDocuments), none.data.message);
});

test.each(['tr', 'en', 'es'])('streams the same %s reply it returns', async (locale) => {
  let streamed = '';

  const reply = await instantClient().streamMessage({ message: 'Selam' }, (delta) => { streamed += delta; }, locale);

  assert.equal(streamed, reply.data.message);
});

test('keeps settings in memory', async () => {
  const client = instantClient();
  assert.deepEqual(await client.getSettings(), { ok: true, data: { provider: 'openai', model: 'gpt-5' } });

  const updated = await client.updateSettings({ provider: 'deepseek', model: 'deepseek-flash' });

  assert.deepEqual(updated, { ok: true, data: { provider: 'deepseek', model: 'deepseek-flash' } });
  assert.deepEqual(await client.getSettings(), updated);
});

test('reports a saved token as configured', async () => {
  assert.deepEqual(await instantClient().saveToken({ provider: 'openai', apiKey: 'k' }), {
    ok: true,
    data: { provider: 'openai', configured: true },
  });
});

test('reports token status per provider, configured only for the saved one', async () => {
  const client = instantClient();
  await client.saveToken({ provider: 'openai', apiKey: 'k' });

  assert.deepEqual(await client.getTokenStatus(), {
    ok: true,
    data: [
      { provider: 'anthropic', configured: false },
      { provider: 'openai', configured: true },
      { provider: 'deepseek', configured: false },
    ],
  });
});

test('forgets a deleted document so later replies no longer mention it', async () => {
  const client = instantClient();
  const { data } = await client.uploadDocument({ document_name: 'not.txt', content: 'x' });

  assert.deepEqual(await client.deleteDocument(data.document_id), { ok: true, data: undefined });

  const reply = await client.streamMessage({ message: 'Selam', document_ids: [data.document_id] }, () => {}, 'tr');
  assert.match(reply.data.message, /henüz belge eklenmedi/);
});

test('has no chat history to list, read or delete and is always healthy', async () => {
  const client = instantClient();

  assert.deepEqual(await client.listChats(), { ok: true, data: [] });
  assert.deepEqual(await client.getChatMessages('c1'), { ok: true, data: [] });
  assert.deepEqual(await client.deleteChat('c1'), { ok: true, data: undefined });
  assert.deepEqual(await client.health(), { ok: true, data: { status: 'ok' } });
});

test('waits the configured delay before each streamed chunk', async () => {
  await withFakeTimers(async () => {
    const deltas = [];
    const pending = createFakeBackendClient({ wordDelayMs: 100 })
      .streamMessage({ message: 'Selam', chat_id: null }, (delta) => deltas.push(delta), 'tr');

    await vi.advanceTimersByTimeAsync(99);
    assert.equal(deltas.length, 0);

    await vi.advanceTimersByTimeAsync(1);
    assert.equal(deltas.length, 1);

    await vi.advanceTimersByTimeAsync(100_000);
    const reply = await pending;
    assert.equal(deltas.join(''), reply.data.message);
  });
});

test('paces chunks 35 ms apart by default', async () => {
  await withFakeTimers(async () => {
    const deltas = [];
    const pending = createFakeBackendClient().streamMessage({ message: 'Selam', chat_id: null }, (delta) => deltas.push(delta), 'tr');

    await vi.advanceTimersByTimeAsync(34);
    assert.equal(deltas.length, 0);

    await vi.advanceTimersByTimeAsync(1);
    assert.equal(deltas.length, 1);

    await vi.advanceTimersByTimeAsync(100_000);
    await pending;
  });
});
