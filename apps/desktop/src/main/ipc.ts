import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import type {
  ApiResult,
  ChatChunkEvent,
  ChatReply,
  ChatStreamChunk,
  IpcChannel,
  IpcContract,
  WindowOffset,
} from '../shared/deski-api.js';
import type { BackendClient } from './backend-client.ts';
import type { BackendActivity } from './dot-state.ts';
import {
  parseChatStreamRequest,
  parseChatId,
  parseDocumentId,
  parseDocumentRequest,
  parsePanelExpand,
  parsePanelHold,
  parseSettingsPatch,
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
  dropDot(sender: WebContents): void;
  hidePanel(sender: WebContents): void;
  expandPanel(sender: WebContents, chatId: string | null): void;
  holdPanel(sender: WebContents, held: boolean): void;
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
  handle('dot:drop', noPayload, async (_request, event) => {
    host.dropDot(event.sender);
    return { ok: true, data: undefined };
  });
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
}
