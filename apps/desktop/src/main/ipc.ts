import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import type {
  ApiResult,
  ChatChunkEvent,
  ChatReply,
  ChatStreamChunk,
  FullWindowActivity,
  IpcChannel,
  IpcContract,
  LocaleReport,
  ShortcutInfo,
  ShortcutOutcome,
  WindowOffset,
} from '../shared/deski-api.js';
import type { BackendClient } from './backend-client.ts';
import type { BackendActivity } from './dot-state.ts';
import {
  parseChatStreamRequest,
  parseChatId,
  parseDocumentId,
  parseDocumentRequest,
  parseDotVisibility,
  parseFullWindowActivity,
  parseLocaleReport,
  parsePanelExpand,
  parsePanelFullScreen,
  parsePanelHold,
  parseSettingsPatch,
  parseShortcutRequest,
  parseTokenUpdate,
  parseWindowOffset,
} from './ipc-validation.ts';

type Request<C extends IpcChannel> = IpcContract[C]['request'];
type Response<C extends IpcChannel> = IpcContract[C]['response'];

const INVALID_REQUEST: ApiResult<never> = {
  ok: false,
  error: { kind: 'invalid', status: null, detail: 'Invalid request' },
};

const noPayload = (): undefined => undefined;

/** What the window layer does for the renderer, and what it wants to hear about the backend. */
export interface WindowHost {
  moveWindow(sender: WebContents, offset: WindowOffset): void;
  activateDot(sender: WebContents): void;
  /** The global shortcut and whether it can be changed here. */
  shortcutInfo(): ShortcutInfo;
  /** Applies a new global shortcut live. */
  setShortcut(shortcut: string): ShortcutOutcome;
  /** Whether the user wants the dot shown. */
  dotVisible(): boolean;
  /** Hides or shows the dot on behalf of the panel; answers the resulting state. */
  setDotVisible(sender: WebContents, visible: boolean): boolean;
  /** A window reports the language it shows; the tray follows it. */
  setLocale(locale: LocaleReport['locale']): void;
  hidePanel(sender: WebContents): void;
  expandPanel(sender: WebContents, chatId: string | null): void;
  holdPanel(sender: WebContents, held: boolean): void;
  /** The full window reports its chat and whether a reply streams in it. */
  reportFullActivity(sender: WebContents, activity: FullWindowActivity): void;
  /** Fills the panel's display or restores its frame; answers the resulting state. */
  setPanelFullScreen(sender: WebContents, on: boolean): boolean;
  activity: BackendActivity;
}

export function registerIpcHandlers(
  backend: BackendClient,
  ipcMain: Pick<IpcMain, 'handle'>,
  rendererUrl: string,
  host: WindowHost,
): void {
  // Only our own bundled page (loaded from the exact renderer URL startup.ts
  // passes in), at the top level of its frame tree, may call the bridge.
  // Other file:// documents and child frames of any page may not.
  function isTrustedSender(event: IpcMainInvokeEvent): boolean {
    // senderFrame is absent or null when the frame has navigated or died.
    const frame: IpcMainInvokeEvent['senderFrame'] | undefined = event.senderFrame;
    return frame != null && frame.parent === null && frame.url === rendererUrl;
  }

  function handle<C extends IpcChannel>(
    channel: C,
    parse: (input: unknown) => Request<C> | null,
    run: (request: Request<C>, event: IpcMainInvokeEvent) => Promise<Response<C>>,
  ): void {
    ipcMain.handle(channel, async (event, input: unknown) => {
      if (!isTrustedSender(event)) throw new Error(`Rejected IPC call on ${channel}`);
      const request = parse(input);
      return request === null ? INVALID_REQUEST : run(request, event);
    });
  }

  handle('backend:health', noPayload, async () => {
    const result = await backend.health();
    host.activity.healthChecked(result);
    return result;
  });
  handle('chat:stream', parseChatStreamRequest, async ({ streamId, chat, locale }, event) => {
    host.activity.streamStarted();
    let reply: ChatReply | undefined;
    try {
      reply = await backend.streamMessage(chat, (delta) => {
        // The window may close while a reply is still streaming.
        if (event.sender.isDestroyed()) return;
        const chunk: ChatStreamChunk = { streamId, delta };
        const channel: ChatChunkEvent = 'chat:chunk';
        event.sender.send(channel, chunk);
      }, locale);
      return reply;
    } finally {
      host.activity.streamSettled(reply);
    }
  });
  handle('documents:upload', parseDocumentRequest, (request) => backend.uploadDocument(request));
  handle('documents:delete', parseDocumentId, (id) => backend.deleteDocument(id));
  handle('settings:get', noPayload, () => backend.getSettings());
  handle('settings:update', parseSettingsPatch, (patch) => backend.updateSettings(patch));
  handle('tokens:save', parseTokenUpdate, (update) => backend.saveToken(update));
  handle('tokens:status', noPayload, () => backend.getTokenStatus());
  handle('chats:list', noPayload, () => backend.listChats());
  handle('chats:messages', parseChatId, (id) => backend.getChatMessages(id));
  handle('chats:delete', parseChatId, (id) => backend.deleteChat(id));
  handle('window:move', parseWindowOffset, async (offset, event) => {
    host.moveWindow(event.sender, offset);
    return { ok: true, data: undefined };
  });
  handle('dot:activate', noPayload, async (_request, event) => {
    host.activateDot(event.sender);
    return { ok: true, data: undefined };
  });
  handle('dot:visibility', noPayload, async () => ({ ok: true, data: { visible: host.dotVisible() } }));
  handle('dot:set-visibility', parseDotVisibility, async ({ visible }, event) => ({
    ok: true,
    data: { visible: host.setDotVisible(event.sender, visible) },
  }));
  handle('panel:hide', noPayload, async (_request, event) => {
    host.hidePanel(event.sender);
    return { ok: true, data: undefined };
  });
  handle('panel:expand', parsePanelExpand, async ({ chatId }, event) => {
    host.expandPanel(event.sender, chatId);
    return { ok: true, data: undefined };
  });
  handle('panel:hold', parsePanelHold, async ({ held }, event) => {
    host.holdPanel(event.sender, held);
    return { ok: true, data: undefined };
  });
  handle('window:activity', parseFullWindowActivity, async (activity, event) => {
    host.reportFullActivity(event.sender, activity);
    return { ok: true, data: undefined };
  });
  handle('app:locale', parseLocaleReport, async ({ locale }) => {
    host.setLocale(locale);
    return { ok: true, data: undefined };
  });
  handle('shortcut:get', noPayload, async () => ({ ok: true, data: host.shortcutInfo() }));
  handle('shortcut:set', parseShortcutRequest, async ({ shortcut }) => ({ ok: true, data: host.setShortcut(shortcut) }));
  handle('panel:fullscreen', parsePanelFullScreen, async ({ on }, event) => ({
    ok: true,
    data: { on: host.setPanelFullScreen(event.sender, on) },
  }));
}
