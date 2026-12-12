import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test, vi } from 'vitest';
import { createBackendClient, toApiError } from '../src/main/backend-client.ts';

const BASE = 'http://backend.test';
const SSE = { headers: { 'Content-Type': 'text/event-stream' } };
const enc = new TextEncoder();
const FAILED = { ok: false, error: { kind: 'failed', status: null, detail: null } };
const OFFLINE = { ok: false, error: { kind: 'offline', status: null, detail: null } };
const TIMEOUT_FAILURE = { ok: false, error: { kind: 'timeout', status: null, detail: null } };
const STREAM_START = 'event: start\ndata: {"chat_id":"c1"}\n\n';
const STREAM_DONE = 'event: done\ndata: {"message_id":"m1"}\n\n';
// Short deadline so timing tests do not depend on the production value.
const DEADLINE = 1_000;

/** Answers every request with one JSON response and records what was asked. */
function fakeFetch(status, body) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

/** Answers every request with an event stream and records what was asked. */
function fakeStreamFetch(body) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(body, SSE);
  };
  return { calls, fetchImpl };
}

const sseResponse = (body) => new Response(body, SSE);
const client = (fetchImpl, options) => createBackendClient(BASE, fetchImpl, undefined, options);
const stream = (fetchImpl, options) => client(fetchImpl, options).streamMessage({ message: 'Selam' }, () => {});
const unreachable = async () => {
  throw new TypeError('fetch failed');
};

/** A fetch that never answers until its request is aborted, like a hung backend. */
const hungFetch = (_url, init) => new Promise((_resolve, reject) => {
  init.signal.addEventListener('abort', () => reject(new Error('This operation was aborted')), { once: true });
});

// Sends `first` (if any) and then goes silent until its fetch signal aborts,
// the way a real fetch breaks the response body when a deadline fires.
const stallingBody = (signal, first) => new ReadableStream({
  start(controller) {
    if (first) controller.enqueue(enc.encode(first));
  },
  pull() {
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('This operation was aborted')), { once: true });
    });
  },
});

/** Runs `scenario` under fake timers and always restores the real ones. */
async function withFakeTimers(scenario) {
  vi.useFakeTimers();
  try {
    await scenario();
  } finally {
    vi.useRealTimers();
  }
}

// --- request shape -------------------------------------------------------

test('streams chat requests as JSON to the versioned API', async () => {
  const { calls, fetchImpl } = fakeStreamFetch(STREAM_START + STREAM_DONE);

  await client(fetchImpl).streamMessage({ message: 'Selam', chat_id: null }, () => {});

  assert.equal(calls[0].url, `${BASE}/api/v1/chat/stream`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Accept, 'text/event-stream');
  assert.equal(calls[0].init.body, JSON.stringify({ message: 'Selam', chat_id: null }));
});

const serverProofFor = (token, headers) =>
  createHmac('sha256', token).update(`deski-server-proof:${headers['X-Deski-Challenge']}`).digest('base64url');

test('sends the local profile bearer to protected API routes after verifying the backend, but not to health', async () => {
  const calls = [];
  const token = 'local-profile-token';
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, redirect: init.redirect });
    if (url.endsWith('/health')) {
      const challenge = init.headers?.['X-Deski-Challenge'];
      const headers = challenge ? { 'X-Deski-Server-Proof': serverProofFor(token, init.headers) } : {};
      return Response.json({ status: 'ok' }, { headers });
    }
    if (url.endsWith('/chat/stream')) return sseResponse(STREAM_START + STREAM_DONE);
    return Response.json([]);
  };
  const authorized = createBackendClient(BASE, fetchImpl, token);

  await authorized.health();
  await authorized.getSettings();
  await authorized.streamMessage({ message: 'Selam' }, () => {});

  assert.deepEqual(
    calls.map(({ url, headers, redirect }) => [url, headers?.Authorization, redirect]),
    [
      [`${BASE}/api/v1/health`, undefined, 'error'],
      [`${BASE}/api/v1/health`, undefined, 'error'],
      [`${BASE}/api/v1/settings`, `Bearer ${token}`, 'error'],
      [`${BASE}/api/v1/chat/stream`, `Bearer ${token}`, 'error'],
    ],
  );
});

test('never sends credentials, keys, or chat payloads to an unverified backend', async () => {
  const scenarios = [
    ['missing proof', async () => Response.json({ status: 'ok' })],
    ['wrong proof', async () => Response.json({ status: 'ok' }, { headers: { 'X-Deski-Server-Proof': 'wrong' } })],
    ['unhealthy status', async () => new Response(null, { status: 503 })],
    ['network error', unreachable],
  ];

  for (const [label, reply] of scenarios) {
    const calls = [];
    const authorized = createBackendClient(BASE, async (url, init) => {
      calls.push({ url, init });
      return reply(url, init);
    }, 'local-profile-token');

    const saveResult = await authorized.saveToken({ provider: 'openai', apiKey: 'sk-secret' });
    const streamResult = await authorized.streamMessage({ message: 'secret' }, () => {});

    assert.equal(saveResult.ok, false, label);
    assert.equal(saveResult.error.kind, 'offline', label);
    assert.equal(streamResult.ok, false, label);
    assert.equal(streamResult.error.kind, 'offline', label);
    assert.ok(calls.every(({ url, init }) => url === `${BASE}/api/v1/health` && !init.headers?.Authorization), label);
  }
});

test('reports timeout when backend verification hangs on plain or streaming requests', async () => {
  const authorized = createBackendClient(BASE, hungFetch, 'local-profile-token', { timeoutMs: 20 });

  assert.deepEqual(await authorized.getSettings(), TIMEOUT_FAILURE);
  assert.deepEqual(await authorized.streamMessage({ message: 'Selam' }, () => {}), TIMEOUT_FAILURE);
});

test('re-verifies the backend after a transport error on a protected request', async () => {
  const token = 'local-profile-token';
  const calls = [];
  let failNext = false;
  const fetchImpl = async (url, init) => {
    calls.push(url);
    if (url.endsWith('/health')) {
      return Response.json({ status: 'ok' }, { headers: { 'X-Deski-Server-Proof': serverProofFor(token, init.headers) } });
    }
    if (failNext) {
      failNext = false;
      throw new TypeError('connection reset');
    }
    if (url.endsWith('/chat/stream')) return sseResponse(STREAM_START + STREAM_DONE);
    return Response.json({ provider: 'openai', model: 'gpt-5' });
  };
  const authorized = createBackendClient(BASE, fetchImpl, token);

  assert.equal((await authorized.getSettings()).ok, true);
  failNext = true;
  assert.deepEqual(await authorized.getSettings(), OFFLINE);
  assert.equal((await authorized.getSettings()).ok, true);
  failNext = true;
  assert.deepEqual(await authorized.streamMessage({ message: 'Selam' }, () => {}), OFFLINE);
  assert.equal((await authorized.streamMessage({ message: 'Selam' }, () => {})).ok, true);
  assert.equal(calls.filter((url) => url.endsWith('/health')).length, 3);
});

test('saves tokens under the provider path with the backend field name', async () => {
  const { calls, fetchImpl } = fakeFetch(200, { provider: 'openai', configured: true });

  await client(fetchImpl).saveToken({ provider: 'openai', apiKey: 'secret' });

  assert.equal(calls[0].url, `${BASE}/api/v1/tokens/openai`);
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[0].init.body, JSON.stringify({ api_key: 'secret' }));
});

test('uploads documents with POST', async () => {
  const { calls, fetchImpl } = fakeFetch(200, { ok: true });

  await client(fetchImpl).uploadDocument({ name: 'a.txt', content: 'hi' });

  assert.equal(calls[0].url, `${BASE}/api/v1/documents`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, JSON.stringify({ name: 'a.txt', content: 'hi' }));
});

test('deletes a document with DELETE and accepts the empty 204 answer', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init.method, init.body]);
    return new Response(null, { status: 204 });
  };

  assert.deepEqual(await client(fetchImpl).deleteDocument('doc/1'), { ok: true, data: undefined });

  assert.deepEqual(calls, [[`${BASE}/api/v1/documents/doc%2F1`, 'DELETE', undefined]]);
});

test('reports a document still attached to a chat as failed with the backend detail', async () => {
  const { fetchImpl } = fakeFetch(409, { detail: 'Document is attached to a chat' });

  assert.deepEqual(await client(fetchImpl).deleteDocument('d1'), {
    ok: false,
    error: { kind: 'failed', status: 409, detail: 'Document is attached to a chat' },
  });
});

test('patches settings with PATCH', async () => {
  const { calls, fetchImpl } = fakeFetch(200, { ok: true });

  await client(fetchImpl).updateSettings({ model: 'x' });

  assert.equal(calls[0].url, `${BASE}/api/v1/settings`);
  assert.equal(calls[0].init.method, 'PATCH');
  assert.equal(calls[0].init.body, JSON.stringify({ model: 'x' }));
});

test('reads settings with GET', async () => {
  const { calls, fetchImpl } = fakeFetch(200, { model: 'x' });

  const result = await client(fetchImpl).getSettings();

  assert.deepEqual(result, { ok: true, data: { model: 'x' } });
  assert.equal(calls[0].url, `${BASE}/api/v1/settings`);
  assert.equal(calls[0].init.method, 'GET');
});

test('reads history and token metadata and accepts an empty delete response', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init.method]);
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json([]);
  };
  const backend = client(fetchImpl);

  assert.deepEqual(await backend.listChats(), { ok: true, data: [] });
  assert.deepEqual(await backend.getChatMessages('id/1'), { ok: true, data: [] });
  assert.deepEqual(await backend.getTokenStatus(), { ok: true, data: [] });
  assert.deepEqual(await backend.deleteChat('id/1'), { ok: true, data: undefined });
  assert.deepEqual(calls, [
    [`${BASE}/api/v1/chats`, 'GET'],
    [`${BASE}/api/v1/chats/id%2F1/messages`, 'GET'],
    [`${BASE}/api/v1/tokens`, 'GET'],
    [`${BASE}/api/v1/chats/id%2F1`, 'DELETE'],
  ]);
});

// --- reading replies -----------------------------------------------------

test('reads SSE frames across network chunks and returns the assembled reply', async () => {
  const frames = `${STREAM_START}event: delta\ndata: {"text":"Tam "}\n\nevent: delta\ndata: {"text":"yanıt"}\n\n${STREAM_DONE}`;
  const chunks = [frames.slice(0, 37), frames.slice(37, 75), frames.slice(75)];
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
      controller.close();
    },
  });
  const deltas = [];

  const result = await client(async () => sseResponse(body))
    .streamMessage({ message: 'Selam' }, (delta) => deltas.push(delta));

  assert.deepEqual(result, { ok: true, data: { chat_id: 'c1', message_id: 'm1', message: 'Tam yanıt' } });
  assert.deepEqual(deltas, ['Tam ', 'yanıt']);
});

test('reports a stream error without accepting a partial reply', async () => {
  const body = `${STREAM_START}event: delta\ndata: {"text":"Yarım"}\n\nevent: error\ndata: {"detail":"Chat stream failed"}\n\n`;
  const deltas = [];

  const result = await client(async () => sseResponse(body))
    .streamMessage({ message: 'Selam' }, (delta) => deltas.push(delta));

  assert.deepEqual(deltas, ['Yarım']);
  assert.deepEqual(result, { ok: false, error: { kind: 'failed', status: null, detail: 'Chat stream failed' }, chatId: 'c1' });
});

test('rejects a stream that ends before done', async () => {
  assert.deepEqual(await stream(async () => sseResponse(STREAM_START)), { ...FAILED, chatId: 'c1' });
});

test('classifies a streaming endpoint 503 as unavailable', async () => {
  const { fetchImpl } = fakeFetch(503, { detail: 'Chat service unavailable' });

  assert.deepEqual(await stream(fetchImpl), {
    ok: false,
    error: { kind: 'unavailable', status: 503, detail: 'Chat service unavailable' },
  });
});

test('reports an unreachable streaming endpoint as offline', async () => {
  assert.deepEqual(await stream(unreachable), OFFLINE);
});

test('treats a successful response that is not an event stream as a failure', async () => {
  assert.deepEqual(await stream(async () => Response.json({ chat_id: 'c1' })), FAILED);
});

test('treats a successful event-stream response without a body as a failure', async () => {
  assert.deepEqual(await stream(async () => new Response(null, SSE)), FAILED);
});

test('treats a successful response without a content type as a failure', async () => {
  assert.deepEqual(await stream(async () => new Response('x', { status: 200, headers: {} })), FAILED);
});

test('falls back to an empty detail when a streaming error body is not JSON', async () => {
  const result = await stream(async () => new Response('boom', { status: 500 }));

  assert.deepEqual(result, { ok: false, error: { kind: 'failed', status: 500, detail: null } });
});

test.each([
  ['a frame without an event line', 'data: {"chat_id":"c1"}\n\n'],
  ['a frame without a data line', 'event: start\n\n'],
  ['data that is not JSON', 'event: start\ndata: {oops\n\n'],
  ['data that is not an object', 'event: start\ndata: 5\n\n'],
  ['null data', 'event: start\ndata: null\n\n'],
  ['an unknown event', 'event: ping\ndata: {}\n\n'],
  ['a start without a chat id', 'event: start\ndata: {}\n\n'],
  ['a start with a non-string chat id', 'event: start\ndata: {"chat_id":1}\n\n'],
  ['a delta before start', 'event: delta\ndata: {"text":"x"}\n\n'],
  ['a done before start', STREAM_DONE],
  ['an error without a string detail', 'event: error\ndata: {"detail":5}\n\n'],
])('rejects a malformed stream: %s', async (_name, body) => {
  assert.deepEqual(await stream(async () => sseResponse(body)), FAILED);
});

test.each([
  ['a second start', `${STREAM_START}event: start\ndata: {"chat_id":"c2"}\n\n`],
  ['a delta without text', `${STREAM_START}event: delta\ndata: {}\n\n`],
  ['a done without a message id', `${STREAM_START}event: done\ndata: {}\n\n`],
])('rejects a malformed stream after start: %s', async (_name, body) => {
  assert.deepEqual(await stream(async () => sseResponse(body)), { ...FAILED, chatId: 'c1' });
});

test('reports a stream that breaks while reading as offline', async () => {
  const broken = new ReadableStream({
    pull() {
      throw new Error('connection reset');
    },
  });

  assert.deepEqual(await stream(async () => sseResponse(broken)), OFFLINE);
});

// A failure after `start` names the chat the backend already created.
test.each([
  ['an error event', `${STREAM_START}event: error\ndata: {"detail":"boom"}\n\n`, 'boom'],
  ['an unknown event', `${STREAM_START}event: ping\ndata: {}\n\n`, null],
])('reports the chat id when %s follows start', async (_name, body, detail) => {
  assert.deepEqual(await stream(async () => sseResponse(body)), {
    ...FAILED,
    error: { kind: 'failed', status: null, detail },
    chatId: 'c1',
  });
});

test('reports the chat id when the connection breaks after start', async () => {
  const broken = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(STREAM_START));
    },
    pull() {
      throw new Error('connection reset');
    },
  });

  assert.deepEqual(await stream(async () => sseResponse(broken)), { ...OFFLINE, chatId: 'c1' });
});

test('returns the reply even when cancelling the finished stream fails', async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(STREAM_START + STREAM_DONE));
    },
    cancel() {
      throw new Error('cancel refused');
    },
  });

  assert.deepEqual(await stream(async () => sseResponse(body)), {
    ok: true,
    data: { chat_id: 'c1', message_id: 'm1', message: '' },
  });
});

// --- plain request failures ----------------------------------------------

test('reports network failures as offline', async () => {
  assert.deepEqual(await client(unreachable).health(), OFFLINE);
});

test('treats a non-JSON success body as an empty payload', async () => {
  const html = async () => new Response('<html>', { status: 200 });

  assert.deepEqual(await client(html).health(), { ok: true, data: null });
});

test('keeps the error status when the error body is not JSON', async () => {
  const bad = async () => new Response('oops', { status: 500 });

  assert.deepEqual(await client(bad).health(), { ok: false, error: { kind: 'failed', status: 500, detail: null } });
});

test.each([
  [503, { detail: 'Down' }, { kind: 'unavailable', status: 503, detail: 'Down' }],
  [400, { detail: 'Bad request' }, { kind: 'invalid', status: 400, detail: 'Bad request' }],
  [422, { detail: [{ msg: 'bad' }] }, { kind: 'invalid', status: 422, detail: null }],
  [404, { detail: 'Not found' }, { kind: 'failed', status: 404, detail: 'Not found' }],
  [500, null, { kind: 'failed', status: 500, detail: null }],
])('classifies status %i as %j', (status, payload, expected) => {
  assert.deepEqual(toApiError(status, payload), expected);
});

// --- deadlines -----------------------------------------------------------

test('a plain request that gets no answer within the deadline is a timeout', async () => {
  const result = await client(hungFetch, { timeoutMs: 20 }).health();

  assert.deepEqual(result, TIMEOUT_FAILURE);
});

test('a plain request whose body stalls past the deadline is a timeout', async () => {
  const stalledBody = (_url, init) => new Response(stallingBody(init.signal), { status: 200 });

  assert.deepEqual(await client(stalledBody, { timeoutMs: 20 }).health(), TIMEOUT_FAILURE);
});

test('a plain request that answers in time is not cut and leaves no timer behind', async () => {
  await withFakeTimers(async () => {
    const { fetchImpl } = fakeFetch(200, { status: 'ok' });

    const result = await client(fetchImpl, { timeoutMs: DEADLINE }).health();

    assert.deepEqual(result, { ok: true, data: { status: 'ok' } });
    assert.equal(vi.getTimerCount(), 0);
  });
});

test('a failed plain request leaves no timer behind', async () => {
  await withFakeTimers(async () => {
    await client(unreachable, { timeoutMs: DEADLINE }).health();

    assert.equal(vi.getTimerCount(), 0);
  });
});

test('the default deadline for a plain request is two minutes', async () => {
  await withFakeTimers(async () => {
    const outcome = { settled: false };
    const promise = client(hungFetch).health().then((value) => {
      outcome.settled = true;
      return value;
    });

    await vi.advanceTimersByTimeAsync(119_999);
    assert.equal(outcome.settled, false);

    await vi.advanceTimersByTimeAsync(1);
    assert.deepEqual(await promise, TIMEOUT_FAILURE);
  });
});

// The stream deadline is inactivity-based: the wait restarts on every received
// byte, so a progressing stream may outlive one deadline in total.
test('keeps a stream alive while it keeps producing deltas beyond one deadline', async () => {
  await withFakeTimers(async () => {
    const result = await stream(async (_url, init) => new Response(new ReadableStream({
      async start(controller) {
        const script = [
          [0, STREAM_START],
          [DEADLINE / 2, 'event: delta\ndata: {"text":"bir "}\n\n'],
          [DEADLINE / 2, 'event: delta\ndata: {"text":"iki "}\n\n'],
          [DEADLINE / 2, 'event: delta\ndata: {"text":"üç "}\n\n'],
          [DEADLINE / 2, STREAM_DONE],
        ];
        for (const [waitMs, chunk] of script) {
          if (waitMs > 0) await vi.advanceTimersByTimeAsync(waitMs);
          if (init.signal.aborted) {
            controller.error(new Error('This operation was aborted'));
            return;
          }
          controller.enqueue(enc.encode(chunk));
        }
        controller.close();
      },
    }), SSE), { timeoutMs: DEADLINE });

    assert.deepEqual(result, { ok: true, data: { chat_id: 'c1', message_id: 'm1', message: 'bir iki üç ' } });
  });
});

test('cuts a stream that stops sending data and reports it as a timeout', async () => {
  await withFakeTimers(async () => {
    const promise = stream(
      (_url, init) => new Response(stallingBody(init.signal, STREAM_START), SSE),
      { timeoutMs: DEADLINE },
    );

    await vi.advanceTimersByTimeAsync(DEADLINE);

    assert.deepEqual(await promise, { ...TIMEOUT_FAILURE, chatId: 'c1' });
  });
});

test('cuts a stream whose connection never opens and reports it as a timeout', async () => {
  await withFakeTimers(async () => {
    const promise = stream(hungFetch, { timeoutMs: DEADLINE });

    await vi.advanceTimersByTimeAsync(DEADLINE);

    assert.deepEqual(await promise, TIMEOUT_FAILURE);
  });
});

// 2xx headers alone must not grant a second full wait: the deadline armed
// before the fetch keeps running until the first body byte, and only real
// progress after that restarts it.
test('cuts delayed headers plus a stalled body at one deadline from the request start', async () => {
  await withFakeTimers(async () => {
    const outcome = { settled: false };
    const promise = stream((_url, init) => new Promise((resolve, reject) => {
      const reveal = setTimeout(() => resolve(new Response(stallingBody(init.signal), SSE)), DEADLINE - 1);
      init.signal.addEventListener('abort', () => {
        clearTimeout(reveal);
        reject(new Error('This operation was aborted'));
      }, { once: true });
    }), { timeoutMs: DEADLINE }).then((value) => {
      outcome.settled = true;
      return value;
    });

    await vi.advanceTimersByTimeAsync(DEADLINE - 1);
    assert.equal(outcome.settled, false, 'headers alone must not restart the deadline');

    await vi.advanceTimersByTimeAsync(1);
    assert.deepEqual(await promise, TIMEOUT_FAILURE);
  });
});

test('keeps the same deadline over delayed headers and the first byte, then restarts on progress', async () => {
  await withFakeTimers(async () => {
    const promise = stream(async (_url, init) => {
      await vi.advanceTimersByTimeAsync(DEADLINE / 2); // slow headers, still inside the window
      return new Response(new ReadableStream({
        async start(controller) {
          await vi.advanceTimersByTimeAsync(DEADLINE / 2 - 1); // first byte just before the deadline
          if (init.signal.aborted) {
            controller.error(new Error('This operation was aborted'));
            return;
          }
          controller.enqueue(enc.encode(STREAM_START));
          await vi.advanceTimersByTimeAsync(DEADLINE); // silence a full window long after progress
          controller.enqueue(enc.encode('event: delta\ndata: {"text":"merhaba"}\n\n'));
          controller.enqueue(enc.encode(STREAM_DONE));
          controller.close();
        },
      }), SSE);
    }, { timeoutMs: DEADLINE });

    assert.deepEqual(await promise, { ok: true, data: { chat_id: 'c1', message_id: 'm1', message: 'merhaba' } });
  });
});

// The deadline also bounds the error-body read after the headers arrived. A
// backend that sends a non-2xx status but withholds the body must still be
// cut, keeping the classification by status.
test.each([
  [503, { ok: false, error: { kind: 'unavailable', status: 503, detail: null } }],
  [500, { ok: false, error: { kind: 'failed', status: 500, detail: null } }],
])('cuts a stalled HTTP %i response body and keeps the status classification', async (status, expected) => {
  await withFakeTimers(async () => {
    const outcome = { settled: false };
    const promise = stream((_url, init) => new Response(stallingBody(init.signal), { status }), { timeoutMs: DEADLINE })
      .then((value) => {
        outcome.settled = true;
        return value;
      });

    // A real stall: the body never produces bytes, so nothing but the
    // deadline armed before the fetch can end the wait.
    await vi.advanceTimersByTimeAsync(DEADLINE - 1);
    assert.equal(outcome.settled, false, 'the error body must stay pending under the deadline');

    await vi.advanceTimersByTimeAsync(1);
    assert.deepEqual(await promise, expected);
  });
});

// --- stream framing and content type --------------------------------------------

test('accepts CRLF frame separators, even when a chunk splits the pair', async () => {
  const crlf = (text) => text.replaceAll('\n', '\r\n');
  const frames = crlf(STREAM_START + 'event: delta\ndata: {"text":"Selam"}\n\n' + STREAM_DONE);
  const split = frames.indexOf('\r\n\r\n') + 3; // between the CR and LF of the first pair
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(frames.slice(0, split)));
      controller.enqueue(enc.encode(frames.slice(split)));
      controller.close();
    },
  });

  const result = await stream(async () => sseResponse(body));

  assert.deepEqual(result, { ok: true, data: { chat_id: 'c1', message_id: 'm1', message: 'Selam' } });
});

test('fails the stream when an unterminated frame outgrows the bound', async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(STREAM_START));
      controller.enqueue(enc.encode(`event: delta\ndata: ${'a'.repeat(1_048_576)}`));
      // The stream stays open: only the bound can end it.
    },
  });

  assert.deepEqual(await stream(async () => sseResponse(body)), { ...FAILED, chatId: 'c1' });
});

test('accepts the event-stream media type with parameters and rejects look-alikes', async () => {
  const withType = (type) => async () =>
    new Response(STREAM_START + STREAM_DONE, { headers: { 'Content-Type': type } });

  const ok = await stream(withType('Text/Event-Stream; charset=utf-8'));

  assert.equal(ok.ok, true);
  assert.deepEqual(await stream(withType('text/event-streaming')), FAILED);
  assert.deepEqual(await stream(withType('application/json; x=text/event-stream')), FAILED);
});
