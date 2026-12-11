import { JSDOM } from 'jsdom';
import { createApp } from '../../src/renderer/app.ts';

/**
 * Mounts the renderer in a fresh jsdom window with a scriptable bridge API.
 * `overrides` replaces bridge methods; `storage` pre-fills localStorage.
 */
export function mountApp(overrides = {}, { storage = {}, confirm = () => true } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
    url: 'http://localhost',
  });
  const { window } = dom;
  const systemTheme = {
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
  window.matchMedia = () => systemTheme;
  window.confirm = confirm;
  const alerts = [];
  window.alert = (message) => alerts.push(message);
  for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.Node = window.Node;

  const calls = { messages: [], settings: [], tokens: [], deleted: [], alerts };
  const api = {
    platform: 'darwin',
    backendMode: 'fake',
    checkHealth: async () => ({ ok: true, data: { status: 'ok' } }),
    getSettings: async () => ({ ok: true, data: { provider: 'openai', model: 'gpt-4o' } }),
    updateSettings: async (patch) => {
      calls.settings.push(patch);
      return { ok: true, data: patch };
    },
    getTokenStatus: async () => ({ ok: true, data: [] }),
    listChats: async () => ({ ok: true, data: [] }),
    deleteChat: async (chatId) => {
      calls.deleted.push(chatId);
      return { ok: true, data: undefined };
    },
    getChatMessages: async () => ({
      ok: true,
      data: [
        { message_id: 'user-1', role: 'user', content: 'Merhaba', created_at: new Date().toISOString(), documents: [] },
        { message_id: 'reply-1', role: 'assistant', content: 'Yanıt', created_at: new Date().toISOString(), documents: [] },
      ],
    }),
    saveToken: async (value) => {
      calls.tokens.push(value);
      return { ok: true, data: { provider: value.provider, configured: true } };
    },
    streamMessage: async (request, onDelta) => {
      calls.messages.push(request);
      onDelta('Yanıt');
      return { ok: true, data: { chat_id: 'remote-1', message_id: 'reply-1', message: 'Yanıt' } };
    },
    ...overrides,
  };
  createApp(window.document.getElementById('app'), api, window.localStorage);
  return { window, calls, systemTheme };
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
