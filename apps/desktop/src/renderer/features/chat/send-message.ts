import type { ApiResult, ChatReply, DeskiApi } from '../../../shared/deski-api.js';
import type { Locale } from '../../../shared/locale.ts';
import type { PendingAttachment } from '../documents/attachments.ts';
import { FAILED_REPLY } from './chat-session.ts';

export interface OutgoingMessage {
  chatId: string | null;
  text: string;
  attachments: readonly PendingAttachment[];
  /** The UI language, so the demo backend answers in it. */
  locale: Locale;
}

type ChatApi = Pick<DeskiApi, 'streamMessage' | 'uploadDocument' | 'deleteDocument'>;

/**
 * Uploads attachments first so they can be retrieved for the answer, then
 * streams the reply through `onDelta`. Stops at the first failure and reports
 * it, after deleting what this send uploaded: a failed turn must not leave
 * orphan documents behind. Documents from earlier turns are never touched.
 * A bridge call that throws counts as a failure: this always resolves.
 */
export async function sendMessage(
  api: ChatApi,
  outgoing: OutgoingMessage,
  onDelta: (delta: string) => void,
): Promise<ChatReply> {
  const documentIds: string[] = [];

  async function discardUploads<T extends ApiResult<unknown>>(failure: T): Promise<T> {
    // Best effort: the turn already failed, so a failed cleanup changes nothing.
    for (const id of documentIds) await api.deleteDocument(id).catch(() => undefined);
    return failure;
  }

  try {
    for (const attachment of outgoing.attachments) {
      const upload = await api.uploadDocument({
        document_name: attachment.name,
        content: attachment.content,
      });
      if (!upload.ok) return await discardUploads(upload);
      documentIds.push(upload.data.document_id);
    }
    const reply = await api.streamMessage(
      { message: outgoing.text, chat_id: outgoing.chatId, document_ids: documentIds },
      onDelta,
      outgoing.locale,
    );
    return reply.ok ? reply : await discardUploads(reply);
  } catch {
    return discardUploads(FAILED_REPLY);
  }
}
