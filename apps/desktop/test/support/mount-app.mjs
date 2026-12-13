import { createApp } from '../../src/renderer/app.ts';
import { installDom } from './dom.mjs';

/** The clock every mounted app sees unless a test passes its own. */
export const FIXED_NOW = new Date('2026-11-10T12:00:00Z');

/** Stand-in for the OS color scheme query the app subscribes to. */
function createSystemTheme() {
  return {
    matches: false,
    listeners: [],
    addEventListener(_type, listener) {
      this.listeners.push(listener);
    },
    /** Simulates the operating system switching between light and dark. */
    set(dark) {
      this.matches = dark;
      this.listeners.forEach((listener) => listener());
    },
  };
}

/** A scriptable bridge that records what the app asked of it. */
function createBridge(calls, overrides) {
  return {
    platform: 'darwin',
    backendMode: 'fake',
    windowMode: 'full',
    shortcut: null,
    reportLocale: async (locale) => {
      calls.reported.push(locale);
      return { ok: true, data: undefined };
    },
    reportFullActivity: async (activity) => {
      calls.activity.push(activity);
      return { ok: true, data: undefined };
    },
    hidePanel: async () => {
      calls.panel.push(['hide']);
      return { ok: true, data: undefined };
    },
    expandPanel: async (chatId) => {
      calls.panel.push(['expand', chatId]);
      return { ok: true, data: undefined };
    },
    holdPanel: async (held) => {
      calls.panel.push(['hold', held]);
      return { ok: true, data: undefined };
    },
    setPanelFullScreen: async (on) => {
      calls.panel.push(['fullscreen', on]);
      return { ok: true, data: { on } };
    },
    getDotVisibility: async () => ({ ok: true, data: { visible: true } }),
    setDotVisibility: async (visible) => {
      calls.dot.push(visible);
      return { ok: true, data: { visible } };
    },
    onDotVisibility: (listener) => {
      calls.dotVisibility.push(listener);
      return () => {};
    },
    getShortcut: async () => ({ ok: true, data: { shortcut: 'Alt+Space', default: 'Alt+Space', supported: true } }),
    setShortcut: async (shortcut) => {
      calls.shortcuts.push(shortcut);
      return { ok: true, data: { saved: true, shortcut } };
    },
    onShortcutChange: (listener) => {
      calls.shortcutChange.push(listener);
      return () => {};
    },
    onOpenChat: (listener) => {
      calls.openChat.push(listener);
      return () => {};
    },
    checkHealth: async () => ({ ok: true, data: { status: 'ok' } }),
    getSettings: async () => ({ ok: true, data: { provider: 'openai', model: 'gpt-4o' } }),
    updateSettings: async (patch) => {
      calls.settings.push(patch);
      return { ok: true, data: patch };
    },
    getTokenStatus: async () => ({ ok: true, data: [] }),
    listChats: async () => ({ ok: true, data: [] }),
    deleteDocument: async () => ({ ok: true, data: undefined }),
    deleteChat: async (chatId) => {
      calls.deleted.push(chatId);
      return { ok: true, data: undefined };
    },
    getChatMessages: async () => ({
      ok: true,
      data: [
        { message_id: 'user-1', role: 'user', content: 'Merhaba', created_at: FIXED_NOW.toISOString(), documents: [] },
        { message_id: 'reply-1', role: 'assistant', content: 'Yanıt', created_at: FIXED_NOW.toISOString(), documents: [] },
      ],
    }),
    saveToken: async (value) => {
      calls.tokens.push(value);
      return { ok: true, data: { provider: value.provider, configured: true } };
    },
    moveWindow: async (position) => {
      calls.moves.push(position);
      return { ok: true, data: undefined };
    },
    streamMessage: async (request, onDelta, locale) => {
      calls.messages.push(request);
      calls.locales.push(locale);
      onDelta('Yanıt');
      return { ok: true, data: { chat_id: 'remote-1', message_id: 'reply-1', message: 'Yanıt' } };
    },
    ...overrides,
  };
}

/**
 * Mounts the whole renderer in a fresh jsdom window with a scriptable bridge.
 * `overrides` replaces bridge methods; `storage` pre-fills localStorage;
 * `now` fixes the clock the sidebar groups chats by; `languages` are the system
 * languages (Turkish unless a test says otherwise); `reload` replaces the window reload. `remount` starts a new
 * app instance that finds the data the first one persisted.
 */
export function mountApp(overrides = {}, { storage = {}, confirm = () => true, now = () => FIXED_NOW, languages = ['tr'], reload = () => {} } = {}) {
  const window = installDom();
  const systemTheme = createSystemTheme();
  window.matchMedia = () => systemTheme;
  for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);

  const alerts = [];
  const calls = { messages: [], locales: [], moves: [], settings: [], tokens: [], deleted: [], alerts, panel: [], openChat: [], dot: [], dotVisibility: [], shortcuts: [], shortcutChange: [], reported: [], activity: [] };
  createApp(window.document.getElementById('app'), createBridge(calls, overrides), window.localStorage, {
    confirm,
    alert: (message) => alerts.push(message),
    now,
    languages,
    reload,
  });
  const persisted = () => Object.fromEntries(Object.entries(window.localStorage));
  return {
    window,
    calls,
    systemTheme,
    remount: (nextOverrides = overrides) => mountApp(nextOverrides, { storage: persisted(), confirm, now, languages, reload }),
  };
}

export const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Types into the composer and submits it like a user would. */
export async function send(window, text) {
  const input = window.document.querySelector('.composer__input');
  input.value = text;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  window.document.querySelector('.composer').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
}
