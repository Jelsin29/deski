import type { ApiResult, ChatResponse, ChatSummary } from '../../../shared/deski-api.js';
import { errorMessage } from '../../api/error-message.ts';
import type { PendingAttachment } from '../documents/attachments.ts';
import type { ChatMessage } from './chat-history.ts';

// Pure decisions of one chat session. The time and id sources are passed in so
// the app shell stays a thin wiring layer and every rule is testable alone.

export interface Clock {
  now(): Date;
  newId(): string;
}

export type DeletionOutcome = 'deleted' | 'alreadyGone' | 'failed';

export function buildUserMessage(
  text: string,
  attachments: readonly PendingAttachment[],
  { now, newId }: Clock,
): ChatMessage {
  return {
    id: newId(),
    role: 'user',
    content: text,
    createdAt: now().toISOString(),
    attachments: attachments.map(({ name, size }) => ({ name, size })),
  };
}

export function replyFrom(result: ApiResult<ChatResponse>, { now, newId }: Clock): ChatMessage {
  const reply = { role: 'assistant' as const, createdAt: now().toISOString(), attachments: [] };
  return result.ok
    ? { ...reply, id: result.data.message_id, content: result.data.message }
    : { ...reply, id: newId(), content: errorMessage(result.error), failed: true };
}

/** Drops chats deleted in this session so a stale list cannot bring them back. */
export function visibleSummaries(
  summaries: readonly ChatSummary[],
  deletedRemoteIds: ReadonlySet<string>,
): ChatSummary[] {
  return summaries.filter(({ chat_id }) => !deletedRemoteIds.has(chat_id));
}

/**
 * A list merged while a reply is streaming could duplicate the in-flight chat:
 * the backend assigns its remote id during the stream.
 */
export const canMergeRemote = (pendingChatId: string | null): boolean => pendingChatId === null;

/** A 404 means the backend no longer has the chat, which is what a delete wants. */
export function deletionOutcome(result: ApiResult<void>): DeletionOutcome {
  if (result.ok) return 'deleted';
  return result.error.kind === 'failed' && result.error.status === 404 ? 'alreadyGone' : 'failed';
}
