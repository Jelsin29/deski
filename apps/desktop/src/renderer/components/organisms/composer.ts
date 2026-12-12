import { LIMITS } from '../../../shared/limits.ts';
import { isBlank } from '../../../shared/text.ts';
import { h } from '../../dom.ts';
import {
  ACCEPTED_FILE_TYPES,
  findAdmissionProblem,
  readAttachment,
  type AttachmentResult,
  type PendingAttachment,
} from '../../features/documents/attachments.ts';
import { t } from '../../i18n/index.ts';
import { iconButton } from '../atoms/icon-button.ts';
import { attachmentChip } from '../molecules/attachment-chip.ts';
import { notice } from '../molecules/notice.ts';

const MAX_INPUT_HEIGHT_PX = 200;

export interface ComposerHandlers {
  onSubmit(text: string, attachments: PendingAttachment[]): void;
  /** The native file picker opened (true) or closed by a choice or a cancel (false). */
  onFilePicker?(open: boolean): void;
}

export interface ComposerView {
  element: HTMLElement;
  setBusy(busy: boolean): void;
  addFiles(files: Iterable<File>): Promise<void>;
  focus(): void;
}

export function createComposer(
  handlers: ComposerHandlers,
  newId: () => string = () => crypto.randomUUID(),
): ComposerView {
  let attachments: PendingAttachment[] = [];
  let busy = false;
  // Files being read: sending now would leave them out of the message.
  let reading = 0;

  const textarea = h('textarea', {
    className: 'composer__input',
    attrs: {
      rows: '1',
      maxlength: String(LIMITS.message),
      placeholder: t.chat.placeholder,
      'aria-label': t.chat.placeholder,
    },
    on: { input: onInput, keydown: onKeydown },
  });
  const fileInput = h('input', {
    className: 'visually-hidden',
    attrs: { type: 'file', multiple: true, accept: ACCEPTED_FILE_TYPES, tabindex: '-1', 'aria-hidden': 'true' },
    on: { change: onFilesChosen, cancel: () => handlers.onFilePicker?.(false) },
  });
  const chips = h('div', { className: 'composer__attachments', attrs: { hidden: true } });
  const problems = h('div', { className: 'composer__problems' });
  const sendButton = iconButton({ icon: 'arrowUp', label: t.chat.send, type: 'submit', className: 'composer__send' });

  const element = h(
    'form',
    { className: 'composer', on: { submit: (event) => { event.preventDefault(); submit(); } } },
    [
      problems,
      h('div', { className: 'composer__box' }, [
        chips,
        textarea,
        h('div', { className: 'composer__actions' }, [
          iconButton({ icon: 'paperclip', label: t.chat.attach, onClick: openFilePicker }),
          fileInput,
          sendButton,
        ]),
      ]),
      h('p', { className: 'composer__hint', text: t.chat.disclaimer }),
    ],
  );

  function canSend(): boolean {
    return !busy && reading === 0 && !isBlank(textarea.value);
  }

  function syncSendButton(): void {
    sendButton.disabled = !canSend();
  }

  function resizeInput(): void {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, MAX_INPUT_HEIGHT_PX)}px`;
  }

  function onInput(): void {
    resizeInput();
    syncSendButton();
  }

  function onKeydown(event: KeyboardEvent): void {
    // isComposing keeps Enter usable for IME candidate selection.
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  function openFilePicker(): void {
    handlers.onFilePicker?.(true);
    fileInput.click();
  }

  function onFilesChosen(): void {
    handlers.onFilePicker?.(false);
    void addFiles(fileInput.files ?? []);
    fileInput.value = ''; // Allows choosing the same file again.
  }

  function showProblems(messages: string[]): void {
    problems.replaceChildren(...messages.map((message) => notice('error', message)));
  }

  function renderAttachments(): void {
    chips.hidden = attachments.length === 0;
    chips.replaceChildren(
      ...attachments.map((attachment) =>
        attachmentChip({
          name: attachment.name,
          size: attachment.size,
          onRemove: () => {
            attachments = attachments.filter(({ id }) => id !== attachment.id);
            renderAttachments();
          },
        }),
      ),
    );
  }

  function submit(): void {
    if (!canSend()) return;
    handlers.onSubmit(textarea.value.trim(), attachments);
    attachments = [];
    textarea.value = '';
    renderAttachments();
    showProblems([]);
    resizeInput();
    syncSendButton();
  }

  async function addFiles(files: Iterable<File>): Promise<void> {
    reading += 1;
    syncSendButton();
    let results: AttachmentResult[];
    try {
      results = await Promise.all(Array.from(files, (file) => readAttachment(file, newId())));
    } finally {
      reading -= 1;
      syncSendButton();
    }
    const messages: string[] = [];
    for (const result of results) {
      const problem = result.ok ? findAdmissionProblem(attachments, result.attachment) : result.problem;
      if (result.ok && problem === null) attachments = [...attachments, result.attachment];
      else messages.push(t.attachments[problem!](result.ok ? result.attachment.name : result.name));
    }
    renderAttachments();
    showProblems(messages);
    syncSendButton();
  }

  function setBusy(value: boolean): void {
    busy = value;
    syncSendButton();
  }

  syncSendButton();
  return { element, setBusy, addFiles, focus: () => textarea.focus() };
}
