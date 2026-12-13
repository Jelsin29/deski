import type { ChatReply, DeskiApi } from '../shared/deski-api.js';
import { errorMessage } from './api/error-message.ts';
import { panelHint } from './components/molecules/panel-hint.ts';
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
import { CHAT_STORAGE_KEY, createChatStore } from './features/chat/chat-store.ts';
import {
  buildUserMessage,
  canMergeRemote,
  deletionOutcome,
  IDLE,
  remoteIdOf,
  replyFrom,
  visibleSummaries,
  type Clock,
  type Turn,
} from './features/chat/chat-session.ts';
import { sendMessage } from './features/chat/send-message.ts';
import type { PendingAttachment } from './features/documents/attachments.ts';
import {
  THEME_STORAGE_KEY,
  loadThemePreference,
  resolveTheme,
  saveThemePreference,
  type ThemePreference,
} from './features/settings/theme.ts';
import {
  LANGUAGE_STORAGE_KEY,
  loadLanguagePreference,
  resolveLocale,
  saveLanguagePreference,
  type LanguagePreference,
} from './features/settings/language.ts';
import {
  PANEL_OPAQUE_STORAGE_KEY,
  loadPanelOpaque,
  savePanelOpaque,
} from './features/settings/panel-opacity.ts';
import { createPanelChrome } from './features/panel/panel-chrome.ts';
import { enableWindowDrag } from './features/window/window-drag.ts';
import { setLocale, t } from './i18n/index.ts';
import { createChatPage } from './pages/chat-page.ts';
import { createSettingsPage } from './pages/settings-page.ts';

type View = 'chat' | 'settings';

/** Environment the app reaches for; each member defaults to the browser's own. */
export interface AppEnvironment extends Partial<Clock> {
  confirm?(message: string): boolean;
  alert?(message: string): void;
  /** System language tags, most preferred first. */
  languages?: readonly string[];
  /** Rebuilds every view; called after the language changes. */
  reload?(): void;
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
  const reload = environment.reload ?? (() => win.location.reload());
  const languagePreference = loadLanguagePreference(storage);
  // The locale must be set before any view is built: views read it on creation.
  const locale = resolveLocale(languagePreference, environment.languages ?? win.navigator.languages);
  setLocale(locale);
  document.documentElement.lang = locale;
  // Main draws the tray in the language the user chose here, which only this process can read.
  ignoreFailure(api.reportLocale(locale));
  const chatStore = createChatStore(storage);
  let chats: Chat[] = chatStore.load();
  let activeChatId: string | null = null;
  let turn: Turn = IDLE;
  // The last chat and streaming state told to main, so only a change is reported.
  let reportedActivity: { chatId: string | null; busy: boolean } | null = null;
  // A language change made mid-reply reloads once that turn has settled.
  let reloadPending = false;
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
  // Orphaned remote chats whose backend delete failed: retried after the next
  // successful sync and whenever the window regains focus, until one succeeds.
  // They stay in deletedRemoteIds, so they never reappear.
  const undeletedOrphanIds = new Set<string>();

  // Theme
  const systemDark = win.matchMedia('(prefers-color-scheme: dark)');
  let themePreference = loadThemePreference(storage);
  const applyTheme = (): void => {
    document.documentElement.dataset.theme = resolveTheme(themePreference, systemDark.matches);
  };
  systemDark.addEventListener('change', applyTheme);
  document.documentElement.dataset.platform = api.platform;
  applyTheme();
  // Panel opacity: translucent unless the user chose otherwise.
  const applyPanelOpaque = (opaque: boolean): void => {
    if (opaque) document.documentElement.dataset.panelOpaque = 'true';
    else delete document.documentElement.dataset.panelOpaque;
  };
  applyPanelOpaque(loadPanelOpaque(storage));
  const panelMode = api.windowMode === 'panel';
  if (panelMode) document.documentElement.dataset.window = 'panel';
  // Only macOS hides the native title bar, so only there do the headers move the
  // window; the panel has no title bar and is placed by main, not dragged.
  if (api.platform === 'darwin' && !panelMode) enableWindowDrag(document, api);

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
      // The panel hides when it loses focus, which a native picker would cause.
      onFilePicker: panelMode ? (open) => ignoreFailure(api.holdPanel(open)) : undefined,
    },
    api.backendMode,
  );
  const settingsPage = createSettingsPage(api, {
    theme: themePreference,
    language: languagePreference,
    panelOpaque: loadPanelOpaque(storage),
    onBack: () => showChat(activeChatId),
    onThemeChange: changeTheme,
    onLanguageChange: changeLanguage,
    onPanelOpaqueChange: changePanelOpaque,
  });
  const panel = panelMode
    ? {
        header: createPanelChrome(document, api, {
          newChat: () => showChat(null),
          openSettings,
          activeChatId: () => activeChatId,
        }),
        footer: panelHint(api.platform, api.shortcut),
      }
    : null;
  // The hint always shows the shortcut that works now, whoever changed it.
  if (panel) {
    api.onShortcutChange((shortcut) => {
      const next = panelHint(api.platform, shortcut);
      next.hidden = view !== 'chat';
      panel.footer.replaceWith(next);
      panel.footer = next;
    });
  }
  const shell = panel
    ? h('div', { className: 'app app--panel' }, [
        h('main', { className: 'app__main' }, [panel.header.element, chatPage.element, settingsPage.element, panel.footer]),
      ])
    : h('div', { className: 'app' }, [
        sidebar.element,
        h('main', { className: 'app__main' }, [chatPage.element, settingsPage.element]),
      ]);
  root.replaceChildren(shell);
  render();
  // Chats saved by another window (the panel, the full window) appear here
  // once nothing is streaming: a list merged mid-reply would lose the turn.
  win.addEventListener('storage', (event) => {
    if (event.key === CHAT_STORAGE_KEY && canMergeRemote(turn)) {
      chats = chatStore.load();
      render();
    }
  });
  // Theme and language are shared by every window: a change made in another
  // one applies the theme now and reloads for the language once no reply streams.
  win.addEventListener('storage', (event) => {
    if (event.key === THEME_STORAGE_KEY) {
      themePreference = loadThemePreference(storage);
      settingsPage.showTheme(themePreference);
      applyTheme();
    } else if (event.key === PANEL_OPAQUE_STORAGE_KEY) {
      const opaque = loadPanelOpaque(storage);
      settingsPage.showPanelOpaque(opaque);
      applyPanelOpaque(opaque);
    } else if (event.key === LANGUAGE_STORAGE_KEY && loadLanguagePreference(storage) !== languagePreference) {
      reloadPending = true;
      reloadWhenIdle();
    }
  });
  api.onOpenChat((chatId) => {
    chats = chatStore.load();
    showChat(chatId);
  });
  if (api.backendMode === 'live') {
    retryRemoteSync();
    // The backend may start after the app. Each refocus retries once, which
    // is bounded and meaningful (the user returned to the app).
    win.addEventListener('focus', () => {
      retryRemoteSync();
      void retryOrphanDeletions();
    });
  }

  /** Window calls are best effort: a lost one leaves the window as it is. */
  function ignoreFailure(call: Promise<unknown>): void {
    void call.catch(() => undefined);
  }

  function findChat(chatId: string | null): Chat | null {
    return chats.find((chat) => chat.id === chatId) ?? null;
  }

  /** Main swaps the full window for the panel on a dot click: it needs this window's chat and whether a reply is in flight. */
  function reportActivity(): void {
    if (api.windowMode !== 'full') return;
    const activity = { chatId: activeChatId, busy: turn.kind === 'streaming' };
    if (reportedActivity?.chatId === activity.chatId && reportedActivity.busy === activity.busy) return;
    reportedActivity = activity;
    ignoreFailure(api.reportFullActivity(activity));
  }

  function render(): void {
    reportActivity();
    sidebar.update({
      chats,
      activeChatId: view === 'chat' ? activeChatId : null,
      settingsOpen: view === 'settings',
    });
    chatPage.element.hidden = view !== 'chat';
    if (panel) panel.footer.hidden = view !== 'chat';
    settingsPage.element.hidden = view !== 'settings';
    chatPage.render({
      chat: findChat(activeChatId),
      streaming: turn.kind === 'streaming' && isStreamingVisible(turn.chatId) ? turn.text : null,
      busy: turn.kind === 'streaming',
    });
  }

  /** Streamed text is only drawn while its chat is open in the chat view. */
  function isStreamingVisible(chatId: string): boolean {
    return view === 'chat' && activeChatId === chatId;
  }

  function startTurn(chatId: string): void {
    turn = { kind: 'streaming', chatId, text: '' };
  }

  function settleTurn(): void {
    turn = IDLE;
  }

  function appendToTurn(delta: string): void {
    if (turn.kind !== 'streaming') return;
    turn = { ...turn, text: turn.text + delta };
    if (isStreamingVisible(turn.chatId)) chatPage.updateStream(turn.text);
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
    if (chat?.remoteId && !(turn.kind === 'streaming' && turn.chatId === chat.id)) void loadRemoteMessages(chat.id, chat.remoteId);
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
      if (!result.ok || !canMergeRemote(turn)) return;
      remoteSynced = true;
      chats = mergeRemoteChats(chats, visibleSummaries(result.data, deletedRemoteIds));
      chatStore.save(chats);
      render();
      void retryOrphanDeletions();
    } finally {
      remoteSyncInFlight = false;
    }
  }

  /** One more attempt per orphan the backend could not delete earlier; a failure keeps it pending. */
  async function retryOrphanDeletions(): Promise<void> {
    const remoteIds = [...undeletedOrphanIds];
    undeletedOrphanIds.clear();
    await Promise.all(remoteIds.map(deleteOrphan));
  }

  async function deleteOrphan(remoteId: string): Promise<void> {
    // A bridge call that throws is just another failed attempt: keep the id pending.
    const result = await api.deleteChat(remoteId).catch(() => null);
    if (result === null || (!result.ok && deletionOutcome(result) === 'failed')) {
      undeletedOrphanIds.add(remoteId);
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

  function changePanelOpaque(opaque: boolean): void {
    savePanelOpaque(storage, opaque);
    applyPanelOpaque(opaque);
  }

  function changeLanguage(language: LanguagePreference): void {
    saveLanguagePreference(storage, language);
    reloadPending = true;
    reloadWhenIdle();
  }

  /** Reloading mid-reply would drop the streamed text, so it waits for the turn. */
  function reloadWhenIdle(): void {
    if (reloadPending && turn.kind !== 'streaming') reload();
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
    if (!chat || !confirm(t.sidebar.confirmDelete(chat.title))) return;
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
  async function discardOrphanedChat(remoteId: string | null): Promise<void> {
    if (remoteId === null || deletedRemoteIds.has(remoteId)) return;
    deletedRemoteIds.add(remoteId);
    if (api.backendMode !== 'live') return;
    await deleteOrphan(remoteId);
  }

  /**
   * Files the reply under its chat. The returned promise settles when an
   * orphaned chat's cleanup has; everything else is done synchronously.
   */
  function recordReply(chatId: string, reply: ChatReply): Promise<void> {
    const chat = findChat(chatId);
    const remoteId = remoteIdOf(reply);
    if (!chat) return discardOrphanedChat(remoteId);
    const answered = appendMessage(chat, replyFrom(reply, clock));
    saveChat(remoteId === null ? answered : withRemoteId(answered, remoteId));
    return Promise.resolve();
  }

  async function submitMessage(text: string, attachments: PendingAttachment[]): Promise<void> {
    const userMessage = buildUserMessage(text, attachments, clock);
    const chat = appendMessage(
      findChat(activeChatId) ?? createChat(clock.newId(), text, new Date(userMessage.createdAt)),
      userMessage,
    );
    saveChat(chat);
    activeChatId = chat.id;
    startTurn(chat.id);
    render();

    let reply: ChatReply;
    try {
      reply = await sendMessage(api, { chatId: chat.remoteId, text, attachments, locale }, appendToTurn);
    } finally {
      settleTurn();
    }

    const cleanedUp = recordReply(chat.id, reply);
    render();
    // The orphan's delete outcome must be known before the sync below may
    // retry it.
    await cleanedUp;
    reloadWhenIdle();
    // A sync that completed while this turn was in flight was discarded;
    // resume the initial load once the turn settles.
    retryRemoteSync();
  }
}
