// Sandboxed preloads must be CommonJS, hence the .cts extension. They also
// cannot load local modules, so everything lives in this one file.
import { contextBridge, ipcRenderer, type IpcRenderer, type IpcRendererEvent } from 'electron';
import type {
  ChatChunkEvent,
  ChatStreamChunk,
  DeskiApi,
  DotState,
  DotStateEvent,
  IpcChannel,
  IpcContract,
  WindowMode,
} from '../shared/deski-api.js';

const CHAT_CHUNK: ChatChunkEvent = 'chat:chunk';
const DOT_STATE: DotStateEvent = 'dot:state';
const WINDOW_MODES: readonly WindowMode[] = ['full', 'panel', 'dot'];

/** The mode main passed with `--deski-window-mode=`; anything unknown is the full window. */
function windowModeOf(argv: readonly string[]): WindowMode {
  const prefix = '--deski-window-mode=';
  const value = argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
  return WINDOW_MODES.find((mode) => mode === value) ?? 'full';
}

export interface PreloadEnvironment {
  argv: readonly string[];
  platform: NodeJS.Platform;
  /** Tags one stream so concurrent replies never mix their chunks. */
  newStreamId(): string;
}

/** Builds the bridge from named operations only, never exposing `ipcRenderer` itself. */
export function createDeskiApi(
  ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>,
  { argv, platform, newStreamId }: PreloadEnvironment,
): DeskiApi {
  function invoke<C extends IpcChannel>(
    channel: C,
    request?: IpcContract[C]['request'],
  ): Promise<IpcContract[C]['response']> {
    return ipc.invoke(channel, request);
  }

  return {
    platform,
    backendMode: argv.includes('--deski-backend-mode=fake') ? 'fake' : 'live',
    windowMode: windowModeOf(argv),
    checkHealth: () => invoke('backend:health'),
    async streamMessage(chat, onDelta, locale) {
      const streamId = newStreamId();
      const onChunk = (_event: IpcRendererEvent, chunk: ChatStreamChunk): void => {
        if (chunk.streamId === streamId) onDelta(chunk.delta);
      };
      ipc.on(CHAT_CHUNK, onChunk);
      try {
        return await invoke('chat:stream', { streamId, chat, locale });
      } finally {
        ipc.removeListener(CHAT_CHUNK, onChunk);
      }
    },
    uploadDocument: (request) => invoke('documents:upload', request),
    deleteDocument: (documentId) => invoke('documents:delete', documentId),
    getSettings: () => invoke('settings:get'),
    updateSettings: (patch) => invoke('settings:update', patch),
    saveToken: (update) => invoke('tokens:save', update),
    getTokenStatus: () => invoke('tokens:status'),
    listChats: () => invoke('chats:list'),
    getChatMessages: (chatId) => invoke('chats:messages', chatId),
    deleteChat: (chatId) => invoke('chats:delete', chatId),
    moveWindow: (offset) => invoke('window:move', offset),
    activateDot: () => invoke('dot:activate'),
    dropDot: () => invoke('dot:drop'),
    onDotState(listener) {
      const onState = (_event: IpcRendererEvent, state: DotState): void => listener(state);
      ipc.on(DOT_STATE, onState);
      return () => void ipc.removeListener(DOT_STATE, onState);
    },
  };
}

contextBridge.exposeInMainWorld(
  'deski',
  createDeskiApi(ipcRenderer, {
    argv: process.argv,
    platform: process.platform,
    newStreamId: () => crypto.randomUUID(),
  }),
);
