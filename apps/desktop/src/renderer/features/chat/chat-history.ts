import type { ChatSummary, HistoryMessage } from '../../../shared/deski-api.js';

// Pure chat model operations. Every function returns new objects so the UI
// can compare and persist snapshots safely.

export type Role = 'user' | 'assistant';

export interface AttachmentInfo {
  name: string;
  size: number;
}

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  createdAt: string;
  attachments: AttachmentInfo[];
  /** Set when the message describes a failed request instead of a reply. */
  failed?: boolean;
}

export interface Chat {
  id: string;
  /** Identifier assigned by the backend after the first reply. */
  remoteId: string | null;
  title: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export type RecencyGroup = 'today' | 'yesterday' | 'previous7Days' | 'older';

export interface ChatGroup {
  group: RecencyGroup;
  chats: Chat[];
}

const TITLE_MAX_LENGTH = 48;
const DAY_MS = 24 * 60 * 60 * 1000;

export function deriveTitle(text: string): string {
  // split always yields at least one element.
  const firstLine = text.trim().split('\n')[0]!;
  const singleSpaced = firstLine.replace(/\s+/g, ' ').trim();
  return singleSpaced.length > TITLE_MAX_LENGTH
    ? `${singleSpaced.slice(0, TITLE_MAX_LENGTH - 1).trimEnd()}…`
    : singleSpaced;
}

export function createChat(id: string, firstMessage: string, now: Date): Chat {
  const timestamp = now.toISOString();
  return {
    id,
    remoteId: null,
    title: deriveTitle(firstMessage),
    updatedAt: timestamp,
    messages: [],
  };
}

export function appendMessage(chat: Chat, message: ChatMessage): Chat {
  return { ...chat, updatedAt: message.createdAt, messages: [...chat.messages, message] };
}

export function withRemoteId(chat: Chat, remoteId: string): Chat {
  return { ...chat, remoteId };
}

const later = (a: string, b: string): string => (a > b ? a : b);

function refreshed(chat: Chat, summary: ChatSummary): Chat {
  return { ...chat, title: summary.title, updatedAt: later(chat.updatedAt, summary.updated_at) };
}

function fromSummary(summary: ChatSummary): Chat {
  return {
    id: summary.chat_id,
    remoteId: summary.chat_id,
    title: summary.title,
    updatedAt: summary.updated_at,
    messages: [],
  };
}

/** Keep local drafts while adding conversations found on the backend. */
export function mergeRemoteChats(local: readonly Chat[], summaries: readonly ChatSummary[]): Chat[] {
  const merged = [...local];
  for (const summary of summaries) {
    const index = merged.findIndex((chat) => chat.remoteId === summary.chat_id);
    if (index >= 0) merged[index] = refreshed(merged[index]!, summary);
    else merged.push(fromSummary(summary));
  }
  return sortByRecent(merged);
}

/**
 * Turns at the end that failed exist only locally (the backend stored no reply
 * for them); each is a user message followed by its failed answer.
 */
function trailingFailedTurns(messages: readonly ChatMessage[]): ChatMessage[] {
  let start = messages.length;
  while (start >= 2 && messages[start - 1]!.failed) start -= 2;
  return messages.slice(start);
}

export function withRemoteMessages(chat: Chat, messages: readonly HistoryMessage[]): Chat {
  const remote = messages.map((message) => ({
    id: message.message_id,
    role: message.role,
    content: message.content,
    createdAt: message.created_at,
    attachments: message.documents.map((document) => ({ name: document.document_name, size: 0 })),
  }));
  return { ...chat, messages: [...remote, ...trailingFailedTurns(chat.messages)] };
}

export function sortByRecent(chats: readonly Chat[]): Chat[] {
  return [...chats].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function recencyOf(updatedAt: string, startOfToday: number): RecencyGroup {
  const time = Date.parse(updatedAt);
  if (time >= startOfToday) return 'today';
  if (time >= startOfToday - DAY_MS) return 'yesterday';
  if (time >= startOfToday - 7 * DAY_MS) return 'previous7Days';
  return 'older';
}

/** Groups chats like the sidebar shows them, newest first, empty groups omitted. */
export function groupByRecency(chats: readonly Chat[], now: Date): ChatGroup[] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const order: RecencyGroup[] = ['today', 'yesterday', 'previous7Days', 'older'];
  const groups: Record<RecencyGroup, Chat[]> = { today: [], yesterday: [], previous7Days: [], older: [] };

  for (const chat of sortByRecent(chats)) {
    groups[recencyOf(chat.updatedAt, startOfToday)].push(chat);
  }
  return order
    .map((group) => ({ group, chats: groups[group] }))
    .filter(({ chats: grouped }) => grouped.length > 0);
}
