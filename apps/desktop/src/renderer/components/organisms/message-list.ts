import { h } from '../../dom.ts';
import type { Chat } from '../../features/chat/chat-history.ts';
import { t } from '../../i18n/index.ts';
import { brandMark } from '../atoms/brand-mark.ts';
import { messageItem, streamingMessage, type StreamingMessage } from '../molecules/message-item.ts';

// Follow new text only while the reader is already near the bottom.
const STICK_TO_BOTTOM_PX = 80;

export interface MessageListView {
  element: HTMLElement;
  /** `streamingText` is null when no reply is arriving for this chat. */
  render(chat: Chat | null, streamingText: string | null): void;
  /** Updates only the arriving reply instead of rebuilding the list. */
  updateStream(text: string): void;
}

function emptyState(): HTMLElement {
  return h('div', { className: 'empty-state' }, [
    brandMark(56),
    h('h2', { className: 'empty-state__title', text: t.chat.greeting }),
    h('p', { className: 'empty-state__hint', text: t.chat.greetingHint }),
  ]);
}

function startStreaming(text: string): StreamingMessage {
  const message = streamingMessage();
  message.setText(text);
  return message;
}

export function createMessageList(): MessageListView {
  const content = h('div', { className: 'message-list__content' });
  const element = h('div', { className: 'message-list', attrs: { 'aria-live': 'polite' } }, [content]);
  let streaming: StreamingMessage | null = null;

  const isNearBottom = (): boolean =>
    element.scrollHeight - element.scrollTop - element.clientHeight < STICK_TO_BOTTOM_PX;

  const scrollToBottom = (): void => {
    element.scrollTop = element.scrollHeight;
  };

  function render(chat: Chat | null, streamingText: string | null): void {
    const messages = chat?.messages ?? [];
    const isEmpty = messages.length === 0 && streamingText === null;

    streaming = streamingText === null ? null : startStreaming(streamingText);

    element.classList.toggle('is-empty', isEmpty);
    content.replaceChildren(
      ...(isEmpty ? [emptyState()] : messages.map(messageItem)),
      ...(streaming ? [streaming.element] : []),
    );
    scrollToBottom();
  }

  function updateStream(text: string): void {
    if (!streaming) return;
    const follow = isNearBottom();
    streaming.setText(text);
    if (follow) scrollToBottom();
  }

  return { element, render, updateStream };
}
