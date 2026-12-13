// Contract between the Electron main process, the preload bridge and the
// renderer. Types only: every process imports it, none of them bundles it.
import type { components } from '@deski/api-types';
import type { Locale } from './locale.ts';

type Schemas = components['schemas'];

export type Provider = Schemas['Provider'];
export type ChatRequest = Schemas['ChatRequest'];
export type ChatResponse = Schemas['ChatResponse'];
export type ChatSummary = Schemas['ChatSummary'];
export type HistoryMessage = Schemas['HistoryMessage'];
export type DocumentRequest = Schemas['DocumentRequest'];
export type DocumentResponse = Schemas['DocumentResponse'];
export type Settings = Schemas['SettingsResponse'];
export type SettingsPatch = Schemas['SettingsPatch'];
export type TokenResponse = Schemas['TokenResponse'];

export interface HealthStatus {
  status: string;
}

/**
 * Asks the main process to stream a reply; chunks carry the same stream id.
 * `locale` is the UI language, so the demo backend can answer in it.
 */
export interface ChatStreamRequest {
  streamId: string;
  chat: ChatRequest;
  locale: Locale;
}

/** How far to shift the window from where it is now, in screen pixels. */
export interface WindowOffset {
  dx: number;
  dy: number;
}

/** Which chat the panel was showing when the user expanded it; null is a conversation with no chat yet. */
export interface PanelExpandRequest {
  chatId: string | null;
}

/**
 * What the full window tells main about itself: the chat it shows (null: a new
 * one, not saved yet) and whether a reply is streaming in it. A dot click
 * reads it to carry that chat over to the panel without cutting a reply off.
 */
export interface FullWindowActivity {
  chatId: string | null;
  busy: boolean;
}

export interface PanelHoldRequest {
  held: boolean;
}

/** Fill the work area of the panel's display (`on`), or give the panel its normal frame back. */
export interface PanelFullScreenRequest {
  on: boolean;
}

/** What the panel is now: full screen or not. */
export interface PanelFullScreen {
  on: boolean;
}

export interface ShortcutRequest {
  shortcut: string;
}

/**
 * Why a shortcut was not applied: it is not a valid accelerator (`invalid`),
 * has no Cmd, Alt or Ctrl (`needs-modifier`), is Esc alone (`reserved`), is held
 * by the system or another app (`taken`), cannot exist here (`unsupported`:
 * native Wayland), or could not be saved (`unsaved`).
 */
export type ShortcutRefusal = 'invalid' | 'needs-modifier' | 'reserved' | 'taken' | 'unsupported' | 'unsaved';

export type ShortcutOutcome = { saved: true; shortcut: string } | { saved: false; reason: ShortcutRefusal };

/** What a window needs to show the shortcut setting. */
export interface ShortcutInfo {
  /** The shortcut that toggles the panel now, or null when none is registered. */
  shortcut: string | null;
  /** The platform's default. */
  default: string;
  /** False where the desktop owns global shortcuts (native Wayland). */
  supported: boolean;
}

/**
 * The language a window shows. Main cannot read the renderer's `localStorage`,
 * so each window reports its resolved locale for the text main draws itself (the tray).
 */
export interface LocaleReport {
  locale: Locale;
}

export interface DotVisibilityRequest {
  visible: boolean;
}

/** Whether the floating dot is shown (the remembered choice). */
export interface DotVisibility {
  visible: boolean;
}

export interface ChatStreamChunk {
  streamId: string;
  delta: string;
}

/**
 * Which surface a window is: the `full` app window, the compact quick-chat
 * `panel`, or the small floating `dot`. Main passes it to the preload.
 */
export type WindowMode = 'full' | 'panel' | 'dot';

/**
 * What the floating dot shows: `working` while a reply streams, `attention`
 * when replies or errors arrived while nobody was looking (`unread` counts
 * them), `offline` when the backend cannot be reached, `idle` otherwise.
 */
export type DotStateKind = 'idle' | 'working' | 'attention' | 'offline';

export interface DotState {
  kind: DotStateKind;
  unread: number;
}

/** `fake` means the development stand-in API answers instead of FastAPI. */
export type BackendMode = 'live' | 'fake';

export interface TokenUpdate {
  provider: Provider;
  apiKey: string;
}

/**
 * Why a backend call failed, in terms the UI can act on:
 * - offline: the backend could not be reached at all
 * - timeout: the backend went silent past the deadline
 * - unavailable: the backend answered 503 (the operation is unavailable)
 * - invalid: the request was rejected by validation
 * - failed: any other error response
 */
export type ApiErrorKind = 'offline' | 'timeout' | 'unavailable' | 'invalid' | 'failed';

export interface ApiError {
  kind: ApiErrorKind;
  status: number | null;
  detail: string | null;
}

export interface ApiFailure {
  ok: false;
  error: ApiError;
}

/** IPC cannot carry rich exceptions, so every call resolves to a result. */
export type ApiResult<T> = { ok: true; data: T } | ApiFailure;

/**
 * The outcome of a streamed reply. A stream that fails after `start` names the
 * chat the backend already created, so the next turn can continue in it.
 */
export type ChatReply = { ok: true; data: ChatResponse } | (ApiFailure & { chatId?: string });

/** Request and response payload for every IPC channel. */
export interface IpcContract {
  'backend:health': { request: undefined; response: ApiResult<HealthStatus> };
  'chat:stream': { request: ChatStreamRequest; response: ChatReply };
  'documents:upload': { request: DocumentRequest; response: ApiResult<DocumentResponse> };
  'documents:delete': { request: string; response: ApiResult<void> };
  'settings:get': { request: undefined; response: ApiResult<Settings> };
  'settings:update': { request: SettingsPatch; response: ApiResult<Settings> };
  'tokens:save': { request: TokenUpdate; response: ApiResult<TokenResponse> };
  'tokens:status': { request: undefined; response: ApiResult<TokenResponse[]> };
  'chats:list': { request: undefined; response: ApiResult<ChatSummary[]> };
  'chats:messages': { request: string; response: ApiResult<HistoryMessage[]> };
  'chats:delete': { request: string; response: ApiResult<void> };
  'window:move': { request: WindowOffset; response: ApiResult<void> };
  'dot:activate': { request: undefined; response: ApiResult<void> };
  'dot:visibility': { request: undefined; response: ApiResult<DotVisibility> };
  'dot:set-visibility': { request: DotVisibilityRequest; response: ApiResult<DotVisibility> };
  'panel:hide': { request: undefined; response: ApiResult<void> };
  'panel:expand': { request: PanelExpandRequest; response: ApiResult<void> };
  'panel:hold': { request: PanelHoldRequest; response: ApiResult<void> };
  'window:activity': { request: FullWindowActivity; response: ApiResult<void> };
  'app:locale': { request: LocaleReport; response: ApiResult<void> };
  'shortcut:get': { request: undefined; response: ApiResult<ShortcutInfo> };
  'shortcut:set': { request: ShortcutRequest; response: ApiResult<ShortcutOutcome> };
  'panel:fullscreen': { request: PanelFullScreenRequest; response: ApiResult<PanelFullScreen> };
}

export type IpcChannel = keyof IpcContract;

/** Main → renderer event carrying one streamed piece of a reply. */
export type ChatChunkEvent = 'chat:chunk';

/** Main → full window event: show this chat (null: a new one). */
export type ChatOpenEvent = 'chat:open';

/** Main → dot window event carrying the state to draw. */
export type DotStateEvent = 'dot:state';

/** Main → panel event: the dot was hidden or shown (from the tray). */
export type DotVisibilityEvent = 'dot:visibility-changed';

/** Main → panel event: the global shortcut changed (null: none is registered). */
export type ShortcutChangeEvent = 'shortcut:changed';

/** The narrow API that the preload script exposes as `window.deski`. */
export interface DeskiApi {
  readonly platform: string;
  readonly backendMode: BackendMode;
  readonly windowMode: WindowMode;
  /** The global shortcut that toggles the panel, or null when it could not be registered. */
  readonly shortcut: string | null;
  checkHealth(): Promise<ApiResult<HealthStatus>>;
  /** Calls `onDelta` for every piece of the reply, then resolves with the full reply. */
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
  /** Shifts the window; used by the macOS headers, whose native drag regions do not work. */
  moveWindow(offset: WindowOffset): Promise<ApiResult<void>>;
  /** The floating dot was clicked. */
  activateDot(): Promise<ApiResult<void>>;
  /** Hides the panel (Escape). */
  hidePanel(): Promise<ApiResult<void>>;
  /** Opens the full window on this chat and hides the panel. */
  expandPanel(chatId: string | null): Promise<ApiResult<void>>;
  /** The full window tells main its chat and whether a reply streams; main ignores any other window. */
  reportFullActivity(activity: FullWindowActivity): Promise<ApiResult<void>>;
  /** Tells main a file picker is open, so the focus it takes does not hide the panel. */
  holdPanel(held: boolean): Promise<ApiResult<void>>;
  /** Fills the panel's display work area, or restores its frame; resolves with the resulting state. */
  setPanelFullScreen(on: boolean): Promise<ApiResult<PanelFullScreen>>;
  /** Whether the floating dot is shown. */
  getDotVisibility(): Promise<ApiResult<DotVisibility>>;
  /** Hides or shows the floating dot (and remembers it); resolves with the resulting state. */
  setDotVisibility(visible: boolean): Promise<ApiResult<DotVisibility>>;
  /** The global shortcut, the platform default, and whether shortcuts work in this session. */
  getShortcut(): Promise<ApiResult<ShortcutInfo>>;
  /** Applies a new global shortcut live; resolves with whether it was saved or why not. */
  setShortcut(shortcut: string): Promise<ApiResult<ShortcutOutcome>>;
  /** Tells main the language this window resolved, so the tray menu follows the app preference. */
  reportLocale(locale: Locale): Promise<ApiResult<void>>;
  /** Calls `listener` with each chat main asks this window to show; returns how to stop. */
  onOpenChat(listener: (chatId: string | null) => void): () => void;
  /** Calls `listener` with every dot state main sends; returns how to stop. */
  onDotState(listener: (state: DotState) => void): () => void;
  /** Calls `listener` with the new shortcut whenever it changes (null: none is registered); returns how to stop. */
  onShortcutChange(listener: (shortcut: string | null) => void): () => void;
  /** Calls `listener` whenever the dot is hidden or shown from outside the panel; returns how to stop. */
  onDotVisibility(listener: (visible: boolean) => void): () => void;
}
