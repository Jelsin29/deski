import type {
  ApiError,
  ApiResult,
  ChatRequest,
  ChatResponse,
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

export const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8000';

// Model replies can be slow; a hung backend must still release the UI. For
// SSE replies this bounds the time to the first byte and, because the wait
// restarts on every received byte, the silence between two chunks — never the
// whole stream, which may legitimately run long while it keeps progressing.
const REQUEST_TIMEOUT_MS = 120_000;

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface BackendClient {
  health(): Promise<ApiResult<HealthStatus>>;
  streamMessage(request: ChatRequest, onDelta: (delta: string) => void): Promise<ApiResult<ChatResponse>>;
  uploadDocument(request: DocumentRequest): Promise<ApiResult<DocumentResponse>>;
  getSettings(): Promise<ApiResult<Settings>>;
  updateSettings(patch: SettingsPatch): Promise<ApiResult<Settings>>;
  saveToken(update: TokenUpdate): Promise<ApiResult<TokenResponse>>;
  getTokenStatus(): Promise<ApiResult<TokenResponse[]>>;
  listChats(): Promise<ApiResult<ChatSummary[]>>;
  getChatMessages(chatId: string): Promise<ApiResult<HistoryMessage[]>>;
  deleteChat(chatId: string): Promise<ApiResult<void>>;
}

/** Talks to the local FastAPI backend; `fetchImpl` is injectable for tests. */
export function createBackendClient(
  baseUrl: string = DEFAULT_BACKEND_URL,
  fetchImpl: typeof fetch = fetch,
  profileToken?: string,
): BackendClient {
  const authorization: Record<string, string> = profileToken
    ? { Authorization: `Bearer ${profileToken}` }
    : {};
  async function request<T>(method: HttpMethod, path: string, body?: unknown): Promise<ApiResult<T>> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/api/v1${path}`, {
        method,
        headers: {
          ...(path === '/health' ? {} : authorization),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return unreachable();
    }

    if (response.status === 204) return { ok: true, data: undefined as T };
    const payload: unknown = await response.json().catch(() => null);
    if (response.ok) return { ok: true, data: payload as T };
    return { ok: false, error: toApiError(response.status, payload) };
  }

  async function streamMessage(
    chat: ChatRequest,
    onDelta: (delta: string) => void,
  ): Promise<ApiResult<ChatResponse>> {
    // Unlike the plain request above, the stream owns its deadline so the wait
    // can restart on progress instead of ending the whole reply. One deadline
    // covers the fetch, an error-body read and the wait for the first byte;
    // only received body bytes restart it.
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restartDeadline = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    };
    // A deadline we armed ourselves is a timeout; any other error means the
    // backend could not be reached at all.
    const interrupted = (): ApiResult<never> => (controller.signal.aborted ? timedOut() : unreachable());
    restartDeadline();
    try {
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}/api/v1/chat/stream`, {
          method: 'POST',
          headers: { ...authorization, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify(chat),
          signal: controller.signal,
        });
      } catch {
        return interrupted();
      }
      if (!response.ok) {
        // An aborted read leaves `null`: the error keeps its classification by
        // status with an empty detail.
        const payload: unknown = await response.json().catch(() => null);
        return { ok: false, error: toApiError(response.status, payload) };
      }
      if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        return streamFailure();
      }

      const reader = response.body.getReader();
      try {
        return await readReply(reader, onDelta, restartDeadline);
      } catch {
        return interrupted();
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    health: () => request('GET', '/health'),
    streamMessage,
    uploadDocument: (document) => request('POST', '/documents', document),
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
// A read error rejects: the connection broke.
async function readReply(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onDelta: (delta: string) => void,
  restartDeadline: () => void,
): Promise<ApiResult<ChatResponse>> {
  let chatId: string | null = null;
  let message = '';
  for await (const frame of sseEvents(reader, restartDeadline)) {
    if (frame === null) return streamFailure();
    const { event, data } = frame;
    if (event === 'error') return streamFailure(typeof data.detail === 'string' ? data.detail : null);

    if (chatId === null) {
      if (event !== 'start' || typeof data.chat_id !== 'string') return streamFailure();
      chatId = data.chat_id;
    } else if (event === 'delta' && typeof data.text === 'string') {
      message += data.text;
      onDelta(data.text);
    } else if (event === 'done' && typeof data.message_id === 'string') {
      return { ok: true, data: { chat_id: chatId, message_id: data.message_id, message } };
    } else {
      return streamFailure();
    }
  }
  // The stream ended without done.
  return streamFailure();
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
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop()!; // the last piece is incomplete until its blank line arrives
    for (const frame of frames) yield parseEvent(frame);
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

function streamFailure(detail: string | null = null): ApiResult<never> {
  return { ok: false, error: { kind: 'failed', status: null, detail } };
}

function unreachable(): ApiResult<never> {
  return { ok: false, error: { kind: 'offline', status: null, detail: null } };
}

function timedOut(): ApiResult<never> {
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
