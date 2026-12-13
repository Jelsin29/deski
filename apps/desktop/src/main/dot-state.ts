import type { ApiResult, ChatReply, DotState, HealthStatus } from '../shared/deski-api.js';

/** What the main process hears about the backend; the dot's state is derived from it. */
export interface BackendActivity {
  streamStarted(): void;
  /** `undefined` means the stream ended without a reply (the call threw). */
  streamSettled(reply: ChatReply | undefined): void;
  healthChecked(result: ApiResult<HealthStatus>): void;
}

export interface DotStateTracker extends BackendActivity {
  get(): DotState;
  /** Somebody looked at the replies: the unread count goes back to zero. */
  acknowledge(): void;
}

export interface DotStateOptions {
  /** True while a window the user is looking at shows the conversation. */
  isAttended(): boolean;
  onChange(state: DotState): void;
}

function unreachable(result: ApiResult<unknown> | ChatReply): boolean {
  return !result.ok && (result.error.kind === 'offline' || result.error.kind === 'timeout');
}

export function createDotState({ isAttended, onChange }: DotStateOptions): DotStateTracker {
  let streams = 0;
  let unread = 0;
  let offline = false;
  let current: DotState = { kind: 'idle', unread: 0 };

  function derive(): DotState {
    if (streams > 0) return { kind: 'working', unread };
    if (unread > 0) return { kind: 'attention', unread };
    return { kind: offline ? 'offline' : 'idle', unread };
  }

  function update(): void {
    const next = derive();
    if (next.kind === current.kind && next.unread === current.unread) return;
    current = next;
    onChange(next);
  }

  return {
    get: () => current,
    streamStarted() {
      streams += 1;
      update();
    },
    streamSettled(reply) {
      streams -= 1;
      if (reply !== undefined) offline = unreachable(reply);
      // A reply or an error nobody was there to see is what the badge counts.
      if (!isAttended()) unread += 1;
      update();
    },
    healthChecked(result) {
      offline = unreachable(result);
      update();
    },
    acknowledge() {
      unread = 0;
      update();
    },
  };
}
