import type {
  ChatRequest,
  ChatStreamRequest,
  DocumentRequest,
  DotVisibilityRequest,
  FullWindowActivity,
  LocaleReport,
  PanelExpandRequest,
  PanelFullScreenRequest,
  PanelHoldRequest,
  Provider,
  SettingsPatch,
  ShortcutRequest,
  TokenUpdate,
  WindowOffset,
} from '../shared/deski-api.js';
import { LOCALES, type Locale } from '../shared/locale.ts';
import { LIMITS } from '../shared/limits.ts';
import { isBlank } from '../shared/text.ts';

// The renderer is untrusted from the main process' point of view, so every
// IPC payload is checked here before it is forwarded to the backend.

const PROVIDERS: readonly Provider[] = ['openai', 'anthropic', 'deepseek'];

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength && !isBlank(value);
}

function isSafeId(value: unknown): value is string {
  return (
    isText(value, LIMITS.id) &&
    !value.includes('/') &&
    !value.includes('\\') &&
    value !== '.' &&
    value !== '..'
  );
}

export function parseChatId(input: unknown): string | null {
  return isSafeId(input) ? input : null;
}

export const parseDocumentId = parseChatId;

function isProvider(value: unknown): value is Provider {
  return PROVIDERS.includes(value as Provider);
}

// `Array.from` turns holes into undefined, which `every` would otherwise skip.
function isIdList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= LIMITS.documentIds &&
    Array.from(value).every(isSafeId)
  );
}

export function parseChatRequest(input: unknown): ChatRequest | null {
  if (!isRecord(input) || !isText(input.message, LIMITS.message)) return null;
  const chatId = input.chat_id ?? null;
  if (chatId !== null && !isSafeId(chatId)) return null;
  const documentIds = input.document_ids === undefined ? [] : input.document_ids;
  if (!isIdList(documentIds)) return null;
  return { message: input.message, chat_id: chatId, document_ids: documentIds };
}

export function parseChatStreamRequest(input: unknown): ChatStreamRequest | null {
  if (!isRecord(input) || !isSafeId(input.streamId)) return null;
  const chat = parseChatRequest(input.chat);
  if (chat === null || !LOCALES.includes(input.locale as Locale)) return null;
  return { streamId: input.streamId, chat, locale: input.locale as Locale };
}

// One pointer event never travels this far; the bound keeps a compromised
// renderer from flinging the window somewhere unreachable in a single call.
const MAX_OFFSET = 10_000;

const isOffset = (value: unknown): value is number =>
  Number.isInteger(value) && Math.abs(value as number) <= MAX_OFFSET;

export function parseWindowOffset(input: unknown): WindowOffset | null {
  if (!isRecord(input) || !isOffset(input.dx) || !isOffset(input.dy)) return null;
  return { dx: input.dx, dy: input.dy };
}

export function parsePanelExpand(input: unknown): PanelExpandRequest | null {
  if (!isRecord(input)) return null;
  if (input.chatId === null) return { chatId: null };
  return isSafeId(input.chatId) ? { chatId: input.chatId } : null;
}

export function parseFullWindowActivity(input: unknown): FullWindowActivity | null {
  if (!isRecord(input) || typeof input.busy !== 'boolean') return null;
  if (input.chatId === null) return { chatId: null, busy: input.busy };
  return isSafeId(input.chatId) ? { chatId: input.chatId, busy: input.busy } : null;
}

export function parsePanelHold(input: unknown): PanelHoldRequest | null {
  return isRecord(input) && typeof input.held === 'boolean' ? { held: input.held } : null;
}

export function parsePanelFullScreen(input: unknown): PanelFullScreenRequest | null {
  return isRecord(input) && typeof input.on === 'boolean' ? { on: input.on } : null;
}

export function parseLocaleReport(input: unknown): LocaleReport | null {
  return isRecord(input) && LOCALES.includes(input.locale as Locale) ? { locale: input.locale as Locale } : null;
}

export function parseDotVisibility(input: unknown): DotVisibilityRequest | null {
  return isRecord(input) && typeof input.visible === 'boolean' ? { visible: input.visible } : null;
}

/** An accelerator is a few short words joined by `+`; the bound only keeps absurd payloads out of the parser. */
const MAX_SHORTCUT_LENGTH = 64;

export function parseShortcutRequest(input: unknown): ShortcutRequest | null {
  return isRecord(input) && isText(input.shortcut, MAX_SHORTCUT_LENGTH) ? { shortcut: input.shortcut } : null;
}

export function parseDocumentRequest(input: unknown): DocumentRequest | null {
  if (!isRecord(input)) return null;
  const { document_name: name, content } = input;
  if (!isText(name, LIMITS.documentName) || !isText(content, LIMITS.documentContent)) return null;
  return { document_name: name, content };
}

export function parseSettingsPatch(input: unknown): SettingsPatch | null {
  if (!isRecord(input)) return null;
  const patch: SettingsPatch = {};
  if (input.provider !== undefined) {
    if (!isProvider(input.provider)) return null;
    patch.provider = input.provider;
  }
  if (input.model !== undefined) {
    if (!isText(input.model, LIMITS.model)) return null;
    patch.model = input.model;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

export function parseTokenUpdate(input: unknown): TokenUpdate | null {
  if (!isRecord(input) || !isProvider(input.provider) || !isText(input.apiKey, LIMITS.apiKey)) {
    return null;
  }
  return { provider: input.provider, apiKey: input.apiKey };
}
