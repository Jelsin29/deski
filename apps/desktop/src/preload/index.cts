// Sandboxed preloads must be CommonJS, hence the .cts extension. They also
// cannot load local modules, so everything lives in this one file.
import { contextBridge, ipcRenderer, type IpcRenderer, type IpcRendererEvent } from 'electron';
import type {
  ChatChunkEvent,
  ChatOpenEvent,
  ChatStreamChunk,
  DeskiApi,
  DotState,
  DotStateEvent,
  DotVisibilityEvent,
  ShortcutChangeEvent,
  IpcChannel,
  IpcContract,
  WindowMode,
} from '../shared/deski-api.js';

const CHAT_CHUNK: ChatChunkEvent = 'chat:chunk';
const DOT_STATE: DotStateEvent = 'dot:state';
const CHAT_OPEN: ChatOpenEvent = 'chat:open';
const SHORTCUT_CHANGED: ShortcutChangeEvent = 'shortcut:changed';
const DOT_VISIBILITY: DotVisibilityEvent = 'dot:visibility-changed';
const SHORTCUT_PREFIX = '--deski-shortcut=';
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
    shortcut: argv.find((argument) => argument.startsWith(SHORTCUT_PREFIX))?.slice(SHORTCUT_PREFIX.length) ?? null,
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
    hidePanel: () => invoke('panel:hide'),
    expandPanel: (chatId) => invoke('panel:expand', { chatId }),
    holdPanel: (held) => invoke('panel:hold', { held }),
    reportFullActivity: (activity) => invoke('window:activity', activity),
    setPanelFullScreen: (on) => invoke('panel:fullscreen', { on }),
    reportLocale: (locale) => invoke('app:locale', { locale }),
    getShortcut: () => invoke('shortcut:get'),
    setShortcut: (shortcut) => invoke('shortcut:set', { shortcut }),
    getDotVisibility: () => invoke('dot:visibility'),
    setDotVisibility: (visible) => invoke('dot:set-visibility', { visible }),
    onOpenChat(listener) {
      const onOpen = (_event: IpcRendererEvent, chatId: string | null): void => listener(chatId);
      ipc.on(CHAT_OPEN, onOpen);
      return () => void ipc.removeListener(CHAT_OPEN, onOpen);
    },
    onDotState(listener) {
      const onState = (_event: IpcRendererEvent, state: DotState): void => listener(state);
      ipc.on(DOT_STATE, onState);
      return () => void ipc.removeListener(DOT_STATE, onState);
    },
    onShortcutChange(listener) {
      const onChange = (_event: IpcRendererEvent, change: { shortcut: string | null }): void => listener(change.shortcut);
      ipc.on(SHORTCUT_CHANGED, onChange);
      return () => void ipc.removeListener(SHORTCUT_CHANGED, onChange);
    },
    onDotVisibility(listener) {
      const onVisibility = (_event: IpcRendererEvent, change: { visible: boolean }): void => listener(change.visible);
      ipc.on(DOT_VISIBILITY, onVisibility);
      return () => void ipc.removeListener(DOT_VISIBILITY, onVisibility);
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
