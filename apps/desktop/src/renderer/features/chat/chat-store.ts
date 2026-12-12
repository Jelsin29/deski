import type { Chat, ChatMessage } from './chat-history.ts';

// Keep drafts and local history available when backend history cannot be loaded.
export const CHAT_STORAGE_KEY = 'deski.chats.v1';

export interface ChatStore {
  load(): Chat[];
  save(chats: readonly Chat[]): void;
}

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

function isMessage(value: unknown): value is ChatMessage {
  if (typeof value !== 'object' || value === null) return false;
  const message = value as Partial<ChatMessage>;
  return (
    typeof message.id === 'string' &&
    typeof message.content === 'string' &&
    typeof message.createdAt === 'string' &&
    (message.role === 'user' || message.role === 'assistant') &&
    Array.isArray(message.attachments)
  );
}

/** A stored chat with its malformed messages dropped, or null when it is not a chat. */
function restoreChat(value: unknown): Chat | null {
  if (typeof value !== 'object' || value === null) return null;
  const chat = value as Partial<Chat>;
  if (
    typeof chat.id !== 'string' ||
    typeof chat.title !== 'string' ||
    typeof chat.updatedAt !== 'string' ||
    !Array.isArray(chat.messages)
  ) {
    return null;
  }
  return { ...chat, messages: chat.messages.filter(isMessage) } as Chat;
}

export function createChatStore(storage: KeyValueStorage): ChatStore {
  return {
    load() {
      try {
        const parsed: unknown = JSON.parse(storage.getItem(CHAT_STORAGE_KEY) ?? '[]');
        return Array.isArray(parsed) ? parsed.map(restoreChat).filter((chat) => chat !== null) : [];
      } catch {
        // Corrupted data must not prevent the app from starting.
        return [];
      }
    },
    save(chats) {
      try {
        storage.setItem(CHAT_STORAGE_KEY, JSON.stringify(chats));
      } catch (error) {
        console.error('Unable to save chat history:', error);
      }
    },
  };
}
