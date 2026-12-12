import type { ApiError, ApiResult, ChatResponse, DeskiApi } from '../shared/deski-api.js';
import { errorMessage } from './api/error-message.ts';
import { createSidebar } from './components/organisms/sidebar.ts';
import { h } from './dom.ts';
import {
  appendMessage,
  createChat,
  mergeRemoteChats,
  withRemoteMessages,
  withRemoteId,
  type Chat,
  type ChatMessage,
} from './features/chat/chat-history.ts';
import { createChatStore } from './features/chat/chat-store.ts';
import { sendMessage } from './features/chat/send-message.ts';
import type { PendingAttachment } from './features/documents/attachments.ts';
import {
  loadThemePreference,
  resolveTheme,
  saveThemePreference,
  type ThemePreference,
} from './features/settings/theme.ts';
import { tr } from './i18n/tr.ts';
import { createChatPage } from './pages/chat-page.ts';
import { createSettingsPage } from './pages/settings-page.ts';

type View = 'chat' | 'settings';

const isAlreadyGone = (error: ApiError): boolean => error.kind === 'failed' && error.status === 404;

function replyFrom(result: ApiResult<ChatResponse>): ChatMessage {
  const reply = { role: 'assistant' as const, createdAt: new Date().toISOString(), attachments: [] };
  return result.ok
    ? { ...reply, id: result.data.message_id, content: result.data.message }
    : { ...reply, id: crypto.randomUUID(), content: errorMessage(result.error), failed: true };
}

/** Owns application state and connects the pages to the bridge API. */
export function createApp(root: HTMLElement, api: DeskiApi, storage: Storage): void {
  const chatStore = createChatStore(storage);
  let chats: Chat[] = chatStore.load();
  let activeChatId: string | null = null;
  let pendingChatId: string | null = null;
  let streamingText = '';
  let view: View = 'chat';
  // True once backend chat summaries were loaded successfully; the focus
  // retries below stop after that.
  let remoteSynced = false;
  // True while one chat-list read is outstanding: the focus retry coalesces
  // with it instead of starting a concurrent read.
  let remoteSyncInFlight = false;
  // Remote chats deleted in this session: a stale later sync must not
  // reintroduce them.
  const deletedRemoteIds = new Set<string>();

  // Theme
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  let themePreference = loadThemePreference(storage);
  const applyTheme = (): void => {
    document.documentElement.dataset.theme = resolveTheme(themePreference, systemDark.matches);
  };
  systemDark.addEventListener('change', applyTheme);
  document.documentElement.dataset.platform = api.platform;
  applyTheme();

  // Views
  const sidebar = createSidebar({
    onNewChat: () => showChat(null),
    onSelectChat: (chatId) => showChat(chatId),
    onDeleteChat: (chatId) => void deleteChat(chatId),
    onOpenSettings: openSettings,
  });
  const chatPage = createChatPage(
    {
      onSubmit: (text, attachments) => void submitMessage(text, attachments),
      onToggleSidebar: () => shell.classList.toggle('is-sidebar-collapsed'),
    },
    api.backendMode,
  );
  const settingsPage = createSettingsPage(api, {
    theme: themePreference,
    onBack: () => showChat(activeChatId),
    onThemeChange: changeTheme,
  });
  const shell = h('div', { className: 'app' }, [
    sidebar.element,
    h('main', { className: 'app__main' }, [chatPage.element, settingsPage.element]),
  ]);
  root.replaceChildren(shell);
  render();
  if (api.backendMode === 'live') {
    retryRemoteSync();
    // The backend may start after the app. Each refocus retries once, which
    // is bounded and meaningful (the user returned to the app).
    window.addEventListener('focus', retryRemoteSync);
  }

  function findChat(chatId: string | null): Chat | null {
    return chats.find((chat) => chat.id === chatId) ?? null;
  }

  function render(): void {
    sidebar.update({
      chats,
      activeChatId: view === 'chat' ? activeChatId : null,
      settingsOpen: view === 'settings',
    });
    chatPage.element.hidden = view !== 'chat';
    settingsPage.element.hidden = view !== 'settings';
    chatPage.render({
      chat: findChat(activeChatId),
      streaming: pendingChatId !== null && pendingChatId === activeChatId ? streamingText : null,
      busy: pendingChatId !== null,
    });
  }

  function saveChat(chat: Chat): void {
    chats = [chat, ...chats.filter(({ id }) => id !== chat.id)];
    chatStore.save(chats);
  }

  function showChat(chatId: string | null): void {
    activeChatId = chatId;
    view = 'chat';
    render();
    chatPage.focusComposer();
    const chat = findChat(chatId);
    if (chat?.remoteId && pendingChatId !== chat.id) void loadRemoteMessages(chat.id, chat.remoteId);
  }

  /** Loads the chat list again until it has loaded successfully once. */
  function retryRemoteSync(): void {
    if (api.backendMode === 'live' && !remoteSynced) void loadRemoteChats();
  }

  async function loadRemoteChats(): Promise<void> {
    if (remoteSyncInFlight) return;
    remoteSyncInFlight = true;
    try {
      const result = await api.listChats();
      // A stale list merged while a reply is streaming could duplicate the
      // in-flight chat: the backend assigns its remote id during the stream.
      if (!result.ok || pendingChatId !== null) return;
      remoteSynced = true;
      const summaries = result.data.filter(({ chat_id }) => !deletedRemoteIds.has(chat_id));
      chats = mergeRemoteChats(chats, summaries);
      chatStore.save(chats);
      render();
    } finally {
      remoteSyncInFlight = false;
    }
  }

  async function loadRemoteMessages(chatId: string, remoteId: string): Promise<void> {
    const result = await api.getChatMessages(remoteId);
    // The chat may have been deleted or started streaming while this loaded.
    const chat = findChat(chatId);
    if (!result.ok || !chat || pendingChatId === chatId) return;
    saveChat(withRemoteMessages(chat, result.data));
    render();
  }

  function openSettings(): void {
    view = 'settings';
    render();
    void settingsPage.open();
  }

  function changeTheme(theme: ThemePreference): void {
    themePreference = theme;
    saveThemePreference(storage, theme);
    applyTheme();
  }

  /**
   * Removing only the local copy without backend confirmation would let the
   * next sync reimport the chat, so a failure keeps it and says why. A 404
   * means the chat is already gone.
   */
  async function confirmRemoteDeletion(remoteId: string): Promise<boolean> {
    const result = await api.deleteChat(remoteId);
    if (!result.ok && !isAlreadyGone(result.error)) {
      window.alert(errorMessage(result.error));
      return false;
    }
    deletedRemoteIds.add(remoteId);
    return true;
  }

  async function deleteChat(chatId: string): Promise<void> {
    const chat = findChat(chatId);
    if (!chat || !window.confirm(tr.sidebar.confirmDelete(chat.title))) return;
    if (chat.remoteId && api.backendMode === 'live' && !(await confirmRemoteDeletion(chat.remoteId))) return;
    chats = chats.filter(({ id }) => id !== chatId);
    chatStore.save(chats);
    if (activeChatId === chatId) activeChatId = null;
    render();
  }

  function recordReply(chatId: string, result: ApiResult<ChatResponse>): void {
    const chat = findChat(chatId);
    if (!chat) return; // deleted while waiting for the reply
    const answered = appendMessage(chat, replyFrom(result));
    saveChat(result.ok ? withRemoteId(answered, result.data.chat_id) : answered);
  }

  async function submitMessage(text: string, attachments: PendingAttachment[]): Promise<void> {
    const sentAt = new Date();
    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
      createdAt: sentAt.toISOString(),
      attachments: attachments.map(({ name, size }) => ({ name, size })),
    };
    const chat = appendMessage(findChat(activeChatId) ?? createChat(crypto.randomUUID(), text, sentAt), userMessage);
    saveChat(chat);
    activeChatId = chat.id;
    pendingChatId = chat.id;
    streamingText = '';
    render();

    const result = await sendMessage(api, { chatId: chat.remoteId, text, attachments }, (delta) => {
      streamingText += delta;
      if (view === 'chat' && activeChatId === chat.id) chatPage.updateStream(streamingText);
    });
    pendingChatId = null;

    recordReply(chat.id, result);
    render();
    // A sync that completed while this turn was in flight was discarded;
    // resume the initial load once the turn settles.
    retryRemoteSync();
  }
}
