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

test('is always healthy', async () => {
  assert.deepEqual(await instantClient().health(), { ok: true, data: { status: 'ok' } });
});

test('starts with no chats and no messages', async () => {
  const client = instantClient();

  assert.deepEqual(await client.listChats(), { ok: true, data: [] });
  assert.deepEqual(await client.getChatMessages('c1'), { ok: true, data: [] });
  assert.deepEqual(await client.deleteChat('c1'), { ok: true, data: undefined });
});

test('keeps both messages of a streamed turn so the chat can be read back', async () => {
  const client = instantClient();
  const upload = await client.uploadDocument({ document_name: 'notlar.md', content: 'x' });

  const reply = await send(client, { message: 'Draft a launch checklist.', chat_id: null, document_ids: [upload.data.document_id] }, 'en');

  const history = await client.getChatMessages(reply.data.chat_id);
  assert.equal(history.ok, true);
  assert.deepEqual(history.data.map(({ role, content }) => [role, content]), [
    ['user', 'Draft a launch checklist.'],
    ['assistant', reply.data.message],
  ]);
  assert.equal(history.data[1].message_id, reply.data.message_id);
  assert.deepEqual(history.data[0].documents, [{ document_id: upload.data.document_id, document_name: 'notlar.md' }]);
  assert.deepEqual(history.data[1].documents, []);
  assert.ok(history.data.every(({ created_at }) => !Number.isNaN(Date.parse(created_at))));
});

test('appends follow-up turns to the same chat and lists it once, most recent first', async () => {
  const client = instantClient();
  const first = await send(client, { message: 'Bir\nikinci satır', chat_id: null });
  const other = await send(client, { message: 'Başka', chat_id: null });
  await send(client, { message: 'Devam', chat_id: first.data.chat_id });

  const history = await client.getChatMessages(first.data.chat_id);
  const list = await client.listChats();

  assert.deepEqual(history.data.map(({ role }) => role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(list.data.map(({ chat_id }) => chat_id), [first.data.chat_id, other.data.chat_id]);
  assert.equal(list.data[0].title, 'Bir');
  assert.ok(list.data[0].updated_at >= list.data[0].created_at);
});

test('titles a long first message with an ellipsis', async () => {
  const client = instantClient();
  await send(client, { message: 'u'.repeat(100), chat_id: null });

  const { data } = await client.listChats();

  assert.equal(data[0].title, `${'u'.repeat(47)}…`);
});

test('adopts a chat id it has not seen before', async () => {
  const client = instantClient();

  await send(client, { message: 'Selam', chat_id: 'elsewhere' });

  assert.deepEqual((await client.listChats()).data.map(({ chat_id }) => chat_id), ['elsewhere']);
});

test('forgets a deleted chat and leaves the others alone', async () => {
  const client = instantClient();
  const first = await send(client, { message: 'Bir', chat_id: null });
  const second = await send(client, { message: 'İki', chat_id: null });

  assert.deepEqual(await client.deleteChat(first.data.chat_id), { ok: true, data: undefined });

  assert.deepEqual((await client.listChats()).data.map(({ chat_id }) => chat_id), [second.data.chat_id]);
  assert.deepEqual((await client.getChatMessages(first.data.chat_id)).data, []);
  assert.equal((await client.getChatMessages(second.data.chat_id)).data.length, 2);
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
