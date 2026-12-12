import type { ApiResult, ChatResponse, DeskiApi } from '../shared/deski-api.js';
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
} from './features/chat/chat-history.ts';
import { createChatStore } from './features/chat/chat-store.ts';
import {
  buildUserMessage,
  canMergeRemote,
  deletionOutcome,
  replyFrom,
  visibleSummaries,
  type Clock,
} from './features/chat/chat-session.ts';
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

/** Environment the app reaches for; each member defaults to the browser's own. */
export interface AppEnvironment extends Partial<Clock> {
  confirm?(message: string): boolean;
  alert?(message: string): void;
}

/** Owns application state and connects the pages to the bridge API. */
export function createApp(
  root: HTMLElement,
  api: DeskiApi,
  storage: Storage,
  environment: AppEnvironment = {},
): void {
  const document = root.ownerDocument;
  const win = document.defaultView!;
  const clock: Clock = {
    now: environment.now ?? (() => new Date()),
    newId: environment.newId ?? (() => crypto.randomUUID()),
  };
  const confirm = environment.confirm ?? ((message: string) => win.confirm(message));
  const alert = environment.alert ?? ((message: string) => win.alert(message));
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
  const systemDark = win.matchMedia('(prefers-color-scheme: dark)');
  let themePreference = loadThemePreference(storage);
  const applyTheme = (): void => {
    document.documentElement.dataset.theme = resolveTheme(themePreference, systemDark.matches);
  };
  systemDark.addEventListener('change', applyTheme);
  document.documentElement.dataset.platform = api.platform;
  applyTheme();

  // Views
  const sidebar = createSidebar(
    {
      onNewChat: () => showChat(null),
      onSelectChat: (chatId) => showChat(chatId),
      onDeleteChat: (chatId) => void deleteChat(chatId),
      onOpenSettings: openSettings,
    },
    clock.now,
  );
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
    win.addEventListener('focus', retryRemoteSync);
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
      if (!result.ok || !canMergeRemote(pendingChatId)) return;
      remoteSynced = true;
      chats = mergeRemoteChats(chats, visibleSummaries(result.data, deletedRemoteIds));
      chatStore.save(chats);
      render();
    } finally {
      remoteSyncInFlight = false;
    }
  }

  async function loadRemoteMessages(chatId: string, remoteId: string): Promise<void> {
    const requestedWith = findChat(chatId)?.messages;
    const result = await api.getChatMessages(remoteId);
    // The chat may have been deleted, or a turn may have changed its messages,
    // while this loaded; either way the result is stale.
    const chat = findChat(chatId);
    if (!result.ok || !chat || chat.messages !== requestedWith) return;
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
    if (!result.ok && deletionOutcome(result) === 'failed') {
      alert(errorMessage(result.error));
      return false;
    }
    deletedRemoteIds.add(remoteId);
    return true;
  }

  async function deleteChat(chatId: string): Promise<void> {
    const chat = findChat(chatId);
    if (!chat || !confirm(tr.sidebar.confirmDelete(chat.title))) return;
    if (chat.remoteId && api.backendMode === 'live' && !(await confirmRemoteDeletion(chat.remoteId))) return;
    chats = chats.filter(({ id }) => id !== chatId);
    chatStore.save(chats);
    if (activeChatId === chatId) activeChatId = null;
    render();
  }

  /**
   * A chat deleted while its first reply streamed had no remote id to delete;
   * the backend persisted it anyway and names it in the reply.
   */
  async function discardOrphanedChat(result: ApiResult<ChatResponse>): Promise<void> {
    if (!result.ok || deletedRemoteIds.has(result.data.chat_id)) return;
    deletedRemoteIds.add(result.data.chat_id);
    if (api.backendMode === 'live') await api.deleteChat(result.data.chat_id);
  }

  function recordReply(chatId: string, result: ApiResult<ChatResponse>): void {
    const chat = findChat(chatId);
    if (!chat) {
      void discardOrphanedChat(result);
      return;
    }
    const answered = appendMessage(chat, replyFrom(result, clock));
    saveChat(result.ok ? withRemoteId(answered, result.data.chat_id) : answered);
  }

  async function submitMessage(text: string, attachments: PendingAttachment[]): Promise<void> {
    const userMessage = buildUserMessage(text, attachments, clock);
    const chat = appendMessage(
      findChat(activeChatId) ?? createChat(clock.newId(), text, new Date(userMessage.createdAt)),
      userMessage,
    );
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
