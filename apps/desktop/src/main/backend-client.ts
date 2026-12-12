import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  ApiError,
  ApiFailure,
  ApiResult,
  ChatReply,
  ChatRequest,
  ChatSummary,
  HistoryMessage,
  DocumentRequest,
  DocumentResponse,
  HealthStatus,
  Settings,
  SettingsPatch,
  TokenResponse,
  TokenUpdate,
} from '../shared/deski-api.js';
import type { Locale } from '../shared/locale.ts';

export const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8000';

// Model replies can be slow; a hung backend must still release the UI. For
// SSE replies this bounds the time to the first byte and, because the wait
// restarts on every received byte, the silence between two chunks — never the
// whole stream, which may legitimately run long while it keeps progressing.
// A plain request is bounded as a whole: connecting and reading its body.
const REQUEST_TIMEOUT_MS = 120_000;

// The backend's largest frame is a 100,000-character delta, which JSON escaping
// can grow sixfold; a frame still unterminated beyond this is not from it.
const MAX_FRAME_CHARS = 1_048_576;

function isEventStream(contentType: string | null): boolean {
  return contentType?.split(';')[0]!.trim().toLowerCase() === 'text/event-stream';
}

export interface BackendClientOptions {
  /** Deadline for one request, or for the silence inside a stream. */
  timeoutMs?: number;
}

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface BackendClient {
  health(): Promise<ApiResult<HealthStatus>>;
  /** `locale` is the UI language; only the demo backend uses it, a real model answers in the user's own. */
  streamMessage(request: ChatRequest, onDelta: (delta: string) => void, locale: Locale): Promise<ChatReply>;
  uploadDocument(request: DocumentRequest): Promise<ApiResult<DocumentResponse>>;
  deleteDocument(documentId: string): Promise<ApiResult<void>>;
  getSettings(): Promise<ApiResult<Settings>>;
  updateSettings(patch: SettingsPatch): Promise<ApiResult<Settings>>;
  saveToken(update: TokenUpdate): Promise<ApiResult<TokenResponse>>;
  getTokenStatus(): Promise<ApiResult<TokenResponse[]>>;
  listChats(): Promise<ApiResult<ChatSummary[]>>;
  getChatMessages(chatId: string): Promise<ApiResult<HistoryMessage[]>>;
  deleteChat(chatId: string): Promise<ApiResult<void>>;
}

/** An abortable wait: `restart` re-arms it, `stop` disarms it, `expired` tells whether it fired. */
function createDeadline(timeoutMs: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    signal: controller.signal,
    restart(): void {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), timeoutMs);
    },
    stop(): void {
      clearTimeout(timer);
    },
    get expired(): boolean {
      return controller.signal.aborted;
    },
  };
}

/** Verifies the backend's HMAC proof for a fresh challenge without revealing `token`. */
function hasValidProof(token: string, challenge: string, headerValue: string | null): boolean {
  if (!headerValue) return false;
  const expected = Buffer.from(
    createHmac('sha256', token).update(`deski-server-proof:${challenge}`).digest('base64url'),
  );
  const actual = Buffer.from(headerValue);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Talks to the local FastAPI backend; `fetchImpl` is injectable for tests. */
export function createBackendClient(
  baseUrl: string = DEFAULT_BACKEND_URL,
  fetchImpl: typeof fetch = fetch,
  profileToken?: string,
  { timeoutMs = REQUEST_TIMEOUT_MS }: BackendClientOptions = {},
): BackendClient {
  const authorization: Record<string, string> = profileToken
    ? { Authorization: `Bearer ${profileToken}` }
    : {};
  let verified = false;

  async function ensureVerified(signal: AbortSignal): Promise<boolean> {
    if (!profileToken || verified) return true;
    const challenge = randomBytes(32).toString('base64url');
    try {
      const response = await fetchImpl(`${baseUrl}/api/v1/health`, {
        method: 'GET',
        headers: { 'X-Deski-Challenge': challenge },
        redirect: 'error',
        signal,
      });
      if (response.ok && hasValidProof(profileToken, challenge, response.headers.get('x-deski-server-proof'))) {
        verified = true;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async function request<T>(method: HttpMethod, path: string, body?: unknown): Promise<ApiResult<T>> {
    const deadline = createDeadline(timeoutMs);
    deadline.restart();
    try {
      if (path !== '/health' && !(await ensureVerified(deadline.signal))) {
        return deadline.expired ? timedOut() : unreachable();
      }
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}/api/v1${path}`, {
          method,
          headers: {
            ...(path === '/health' ? {} : authorization),
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: 'error',
          signal: deadline.signal,
        });
      } catch {
        verified = false;
        return deadline.expired ? timedOut() : unreachable();
      }

      if (response.status === 204) return { ok: true, data: undefined as T };
      const payload: unknown = await response.json().catch(() => null);
      if (deadline.expired) return timedOut();
      if (response.ok) return { ok: true, data: payload as T };
      return { ok: false, error: toApiError(response.status, payload) };
    } finally {
      deadline.stop();
    }
  }

  async function streamMessage(
    chat: ChatRequest,
    onDelta: (delta: string) => void,
  ): Promise<ChatReply> {
    // The stream restarts its deadline on progress instead of ending the whole
    // reply. One deadline covers the fetch, an error-body read and the wait
    // for the first byte; only received body bytes restart it.
    const deadline = createDeadline(timeoutMs);
    // A deadline we armed ourselves is a timeout; any other error means the
    // backend could not be reached at all.
    const interrupted = (): ApiFailure => (deadline.expired ? timedOut() : unreachable());
    deadline.restart();
    try {
      if (!(await ensureVerified(deadline.signal))) return interrupted();
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}/api/v1/chat/stream`, {
          method: 'POST',
          headers: { ...authorization, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify(chat),
          redirect: 'error',
          signal: deadline.signal,
        });
      } catch {
        verified = false;
        return interrupted();
      }
      if (!response.ok) {
        // An aborted read leaves `null`: the error keeps its classification by
        // status with an empty detail.
        const payload: unknown = await response.json().catch(() => null);
        return { ok: false, error: toApiError(response.status, payload) };
      }
      if (!response.body || !isEventStream(response.headers.get('content-type'))) {
        return streamFailure();
      }

      const reader = response.body.getReader();
      try {
        return await readReply(reader, onDelta, deadline.restart, interrupted);
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } finally {
      deadline.stop();
    }
  }

  return {
    health: () => request('GET', '/health'),
    streamMessage,
    uploadDocument: (document) => request('POST', '/documents', document),
    deleteDocument: (documentId) => request('DELETE', `/documents/${encodeURIComponent(documentId)}`),
    getSettings: () => request('GET', '/settings'),
    updateSettings: (patch) => request('PATCH', '/settings', patch),
    saveToken: ({ provider, apiKey }) =>
      request('PUT', `/tokens/${encodeURIComponent(provider)}`, { api_key: apiKey }),
    getTokenStatus: () => request('GET', '/tokens'),
    listChats: () => request('GET', '/chats'),
    getChatMessages: (chatId) => request('GET', `/chats/${encodeURIComponent(chatId)}/messages`),
    deleteChat: (chatId) => request('DELETE', `/chats/${encodeURIComponent(chatId)}`),
  };
}

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

// Applies the reply protocol: one start, any number of deltas, then done or error.
// A read error means the connection broke and is reported through `interrupted`.
// Once start arrived, every failure names the chat the backend created for it.
async function readReply(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onDelta: (delta: string) => void,
  restartDeadline: () => void,
  interrupted: () => ApiFailure,
): Promise<ChatReply> {
  let chatId: string | null = null;
  let message = '';
  const failed = (failure: ApiFailure): ChatReply => (chatId === null ? failure : { ...failure, chatId });
  try {
    for await (const frame of sseEvents(reader, restartDeadline)) {
      if (frame === null) return failed(streamFailure());
      const { event, data } = frame;
      if (event === 'error') return failed(streamFailure(typeof data.detail === 'string' ? data.detail : null));

      if (chatId === null) {
        if (event !== 'start' || typeof data.chat_id !== 'string') return failed(streamFailure());
        chatId = data.chat_id;
      } else if (event === 'delta' && typeof data.text === 'string') {
        message += data.text;
        onDelta(data.text);
      } else if (event === 'done' && typeof data.message_id === 'string') {
        return { ok: true, data: { chat_id: chatId, message_id: data.message_id, message } };
      } else {
        return failed(streamFailure());
      }
    }
  } catch {
    return failed(interrupted());
  }
  // The stream ended without done.
  return failed(streamFailure());
}

// Splits the byte stream into SSE events; yields null for a malformed one.
// Every received chunk is progress, so it restarts the idle deadline.
async function* sseEvents(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onProgress: () => void,
): AsyncGenerator<SseEvent | null> {
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) return;
    onProgress();
    // A CR at the end of a chunk is normalized once its LF arrives.
    buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll('\r\n', '\n');
    const frames = buffer.split('\n\n');
    buffer = frames.pop()!; // the last piece is incomplete until its blank line arrives
    for (const frame of frames) yield parseEvent(frame);
    if (buffer.length > MAX_FRAME_CHARS) return yield null;
  }
}

function parseEvent(frame: string): SseEvent | null {
  const [eventLine, dataLine] = frame.split('\n');
  if (!eventLine?.startsWith('event: ') || !dataLine?.startsWith('data: ')) return null;
  try {
    const data: unknown = JSON.parse(dataLine.slice('data: '.length));
    if (typeof data !== 'object' || data === null) return null;
    return { event: eventLine.slice('event: '.length), data: data as Record<string, unknown> };
  } catch {
    return null;
  }
}

function streamFailure(detail: string | null = null): ApiFailure {
  return { ok: false, error: { kind: 'failed', status: null, detail } };
}

function unreachable(): ApiFailure {
  return { ok: false, error: { kind: 'offline', status: null, detail: null } };
}

function timedOut(): ApiFailure {
  return { ok: false, error: { kind: 'timeout', status: null, detail: null } };
}

export function toApiError(status: number, payload: unknown): ApiError {
  const detail = readDetail(payload);
  if (status === 503) return { kind: 'unavailable', status, detail };
  if (status === 400 || status === 422) return { kind: 'invalid', status, detail };
  return { kind: 'failed', status, detail };
}

// FastAPI uses a string detail for handled errors and a list for validation.
function readDetail(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || !('detail' in payload)) return null;
  return typeof payload.detail === 'string' ? payload.detail : null;
}
