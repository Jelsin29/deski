import type { ApiResult, ChatResponse, Settings } from '../shared/deski-api.js';
import type { Locale } from '../shared/locale.ts';
import type { BackendClient } from './backend-client.ts';

// Development stand-in for the FastAPI services, enabled only with
// `npm run dev:fake`. It lets the UI be built and demonstrated (including
// streamed replies) before teammates wire the real services. The UI labels
// this mode as a demo, so its answers are never mistaken for real ones.

export interface FakeBackendOptions {
  /** Pause between streamed words; 0 in tests. */
  wordDelayMs?: number;
}

const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });

const wait = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

/** Splits text into words while keeping the whitespace, so chunks join back exactly. */
export function splitIntoChunks(text: string): string[] {
  return text.match(/\S+\s*|\s+/g) ?? [];
}

/** The demo reply's wording per UI language; the structure is the same in each. */
const DEMO_TEXT: Record<Locale, {
  title: string;
  yourMessage: string;
  documents: (names: string) => string;
  noDocuments: string;
  outro: string;
}> = {
  tr: {
    title: '**Demo yanıtı:** Bu metin, arayüzü denemek için sahte API tarafından akış (stream) olarak üretildi.',
    yourMessage: 'Mesajınız',
    documents: (names) => `Bu sohbete eklenen belgeler: ${names}.`,
    noDocuments: 'Bu sohbete henüz belge eklenmedi.',
    outro: 'Gerçek backend bağlandığında yanıtlar seçtiğiniz sağlayıcıdan gelecek:',
  },
  en: {
    title: '**Demo reply:** The fake API produced this text as a stream so you can try out the interface.',
    yourMessage: 'Your message',
    documents: (names) => `Documents attached to this chat: ${names}.`,
    noDocuments: 'No documents have been attached to this chat yet.',
    outro: 'Once the real backend is connected, replies will come from the provider you choose:',
  },
  es: {
    title: '**Respuesta de demostración:** La API simulada generó este texto como flujo (stream) para probar la interfaz.',
    yourMessage: 'Tu mensaje',
    documents: (names) => `Documentos adjuntos a este chat: ${names}.`,
    noDocuments: 'Aún no se han adjuntado documentos a este chat.',
    outro: 'Cuando se conecte el backend real, las respuestas vendrán del proveedor que elijas:',
  },
};

const PROVIDER_LIST = '- Anthropic (Claude)\n- OpenAI (GPT)\n- DeepSeek';

export function composeDemoReply(message: string, documentNames: readonly string[], locale: Locale): string {
  const text = DEMO_TEXT[locale];
  const quoted = message.length > 120 ? `${message.slice(0, 119)}…` : message;
  const documents = documentNames.length > 0
    ? text.documents(documentNames.map((name) => `\`${name}\``).join(', '))
    : text.noDocuments;

  return [
    text.title,
    `${text.yourMessage}: “${quoted}”`,
    documents,
    `${text.outro}\n${PROVIDER_LIST}`,
  ].join('\n\n');
}

export function createFakeBackendClient({ wordDelayMs = 35 }: FakeBackendOptions = {}): BackendClient {
  let settings: Settings = { provider: 'openai', model: 'gpt-5' };
  let documentCount = 0;
  let chatCount = 0;
  const configuredTokens = new Set<string>();
  const documentNames = new Map<string, string>();
  let messageCount = 0;

  function reply(
    message: string,
    chatId: string | null | undefined,
    documentIds: string[],
    locale: Locale,
  ): ChatResponse {
    const id = chatId ?? `demo-chat-${++chatCount}`;
    const documents = documentIds.flatMap((documentId) => {
      const name = documentNames.get(documentId);
      return name === undefined ? [] : [name];
    });
    return {
      chat_id: id,
      message_id: `demo-message-${++messageCount}`,
      message: composeDemoReply(message, documents, locale),
    };
  }

  return {
    health: async () => ok({ status: 'ok' }),
    async streamMessage({ message, chat_id, document_ids }, onDelta, locale) {
      const response = reply(message, chat_id, document_ids ?? [], locale);
      for (const chunk of splitIntoChunks(response.message)) {
        await wait(wordDelayMs);
        onDelta(chunk);
      }
      return ok(response);
    },
    async uploadDocument({ document_name }) {
      const documentId = `demo-document-${++documentCount}`;
      documentNames.set(documentId, document_name);
      return ok({ document_id: documentId, document_name });
    },
    async deleteDocument(documentId) {
      documentNames.delete(documentId);
      return ok(undefined);
    },
    getSettings: async () => ok(settings),
    async updateSettings(patch) {
      settings = { ...settings, ...patch };
      return ok(settings);
    },
    async saveToken({ provider }) {
      configuredTokens.add(provider);
      return ok({ provider, configured: true });
    },
    getTokenStatus: async () => ok((['anthropic', 'openai', 'deepseek'] as const).map((provider) => ({
      provider, configured: configuredTokens.has(provider),
    }))),
    listChats: async () => ok([]),
    getChatMessages: async () => ok([]),
    deleteChat: async () => ok(undefined),
  };
}
