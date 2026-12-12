import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createComposer } from '../src/renderer/components/organisms/composer.ts';
import { LIMITS } from '../src/shared/limits.ts';
import { installDom } from './support/dom.mjs';
import { flush, mountApp, send } from './support/mount-app.mjs';

const upload = (calls) => async (request) => {
  calls.push(request);
  return { ok: true, data: { document_id: `doc-${calls.length}`, document_name: request.document_name } };
};

function chooseFiles(window, files) {
  const fileInput = window.document.querySelector('input[type="file"]');
  Object.defineProperty(fileInput, 'files', { value: files, configurable: true });
  fileInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  return flush();
}

function type(window, text) {
  const input = window.document.querySelector('.composer__input');
  input.value = text;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  return input;
}

function press(window, input, init) {
  const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  input.dispatchEvent(event);
  return event;
}

test('Enter sends the trimmed message and prevents the newline', async () => {
  const { window, calls } = mountApp();
  const input = type(window, '  Merhaba  ');

  const event = press(window, input, { key: 'Enter' });
  await flush();

  assert.equal(event.defaultPrevented, true);
  assert.equal(calls.messages.length, 1);
  assert.equal(calls.messages[0].message, 'Merhaba');
  assert.equal(input.value, '');
  assert.equal(window.document.querySelector('.composer__send').disabled, true);
});

test('Shift+Enter, IME composition and other keys never send', async () => {
  const { window, calls } = mountApp();
  const input = type(window, 'Merhaba');

  const shifted = press(window, input, { key: 'Enter', shiftKey: true });
  const composing = press(window, input, { key: 'Enter', isComposing: true });
  const other = press(window, input, { key: 'a' });
  await flush();

  assert.deepEqual([shifted, composing, other].map((event) => event.defaultPrevented), [false, false, false]);
  assert.equal(calls.messages.length, 0);
  assert.equal(input.value, 'Merhaba');
});

test('submitting an empty or whitespace-only message sends nothing', async () => {
  const { window, calls } = mountApp();

  await send(window, '   ');
  press(window, window.document.querySelector('.composer__input'), { key: 'Enter' });
  await flush();

  assert.equal(calls.messages.length, 0);
  assert.ok(window.document.querySelector('.empty-state'));
});

test('does not send a second message while a reply is arriving', async () => {
  let finish;
  const { window, calls } = mountApp({
    streamMessage: (request) => {
      calls.messages.push(request);
      return new Promise((resolve) => { finish = resolve; });
    },
  });
  await send(window, 'Birinci');

  const input = type(window, 'İkinci');
  assert.equal(window.document.querySelector('.composer__send').disabled, true);
  press(window, input, { key: 'Enter' });
  await flush();
  assert.equal(calls.messages.length, 1);

  finish({ ok: true, data: { chat_id: 'r1', message_id: 'm1', message: 'Tamam' } });
  await flush();
  assert.equal(window.document.querySelector('.composer__send').disabled, false);
});

test('the paperclip opens the file picker', () => {
  const { window } = mountApp();
  const fileInput = window.document.querySelector('input[type="file"]');
  let opened = 0;
  fileInput.click = () => { opened += 1; };

  window.document.querySelector('button[aria-label="Dosya ekle"]').click();

  assert.equal(opened, 1);
  assert.equal(fileInput.multiple, true);
});

test('chosen files appear as chips, can be removed, and are uploaded with the message', async () => {
  const uploads = [];
  const { window, calls } = mountApp({ uploadDocument: upload(uploads) });
  const { document } = window;
  const files = [new File(['bir'], 'a.txt'), new File(['iki'], 'b.txt')];

  await chooseFiles(window, files);
  assert.deepEqual(
    [...document.querySelectorAll('.attachment-chip__name')].map((node) => node.textContent),
    ['a.txt', 'b.txt'],
  );
  assert.equal(document.querySelector('.attachment-chip__size').textContent, '3 B');
  assert.equal(document.querySelector('.composer__attachments').hidden, false);

  document.querySelector('button[aria-label="a.txt dosyasını kaldır"]').click();
  assert.deepEqual([...document.querySelectorAll('.attachment-chip__name')].map((node) => node.textContent), ['b.txt']);

  await send(window, 'Özetle');
  assert.deepEqual(uploads, [{ document_name: 'b.txt', content: 'iki' }]);
  assert.deepEqual(calls.messages[0].document_ids, ['doc-1']);
  assert.equal(document.querySelector('.composer__attachments').hidden, true);
  assert.equal(document.querySelectorAll('.composer__attachments .attachment-chip').length, 0);
  assert.equal(document.querySelector('.message--user .attachment-chip__name').textContent, 'b.txt');
});

test('removing the last chip hides the attachment row', async () => {
  const { window } = mountApp();
  await chooseFiles(window, [new File(['bir'], 'a.txt')]);

  window.document.querySelector('button[aria-label="a.txt dosyasını kaldır"]').click();

  assert.equal(window.document.querySelector('.composer__attachments').hidden, true);
});

test('explains why a file was rejected and clears the explanation after sending', async () => {
  const { window } = mountApp({ uploadDocument: upload([]) });
  const { document } = window;
  const binary = new File([new Uint8Array([1, 0, 2])], 'logo.png');
  const good = new File(['içerik'], 'not.txt');

  await chooseFiles(window, [binary, good]);

  assert.deepEqual(
    [...document.querySelectorAll('.composer__problems .notice')].map((node) => node.textContent),
    ['logo.png bir metin dosyası değil.'],
  );
  assert.equal(document.querySelectorAll('.composer__attachments .attachment-chip').length, 1);

  await send(window, 'Selam');
  assert.equal(document.querySelectorAll('.composer__problems .notice').length, 0);
});

test('a file picker that reports no files adds nothing', async () => {
  const { window } = mountApp();

  await chooseFiles(window, null);

  assert.equal(window.document.querySelectorAll('.attachment-chip').length, 0);
  assert.equal(window.document.querySelector('.composer__attachments').hidden, true);
});

test('gives every chosen file the id the injected generator provides', async () => {
  const window = installDom();
  const submitted = [];
  let counter = 0;
  const composer = createComposer({ onSubmit: (_text, attachments) => submitted.push(attachments) }, () => `id-${++counter}`);

  await composer.addFiles([new File(['bir'], 'a.txt'), new File(['iki'], 'b.txt')]);
  const input = composer.element.querySelector('.composer__input');
  input.value = 'Selam';
  input.dispatchEvent(new window.Event('input'));
  composer.element.dispatchEvent(new window.Event('submit', { cancelable: true }));

  assert.deepEqual(submitted[0].map(({ id, name }) => [id, name]), [['id-1', 'a.txt'], ['id-2', 'b.txt']]);
});

const unreadable = { name: 'locked.txt', size: 10, text: async () => { throw new Error('denied'); } };
const oversized = { name: 'dump.txt', size: LIMITS.documentContent * 4 + 1, text: async () => '' };

test.each([
  ['a binary file', new File([new Uint8Array([1, 0, 2])], 'logo.png'), 'logo.png bir metin dosyası değil.'],
  ['an empty file', new File(['  '], 'bos.txt'), 'bos.txt boş.'],
  ['a file too large to hold a document', oversized, 'dump.txt çok büyük. En fazla 1 MB metin eklenebilir.'],
  ['a file that cannot be read', unreadable, 'locked.txt okunamadı.'],
])('explains in Turkish why %s was not attached', async (_name, file, expected) => {
  const { window } = mountApp();

  await chooseFiles(window, [file]);

  assert.deepEqual(
    [...window.document.querySelectorAll('.composer__problems .notice')].map((node) => node.textContent),
    [expected],
  );
});

test('limits the message box to the length the main process accepts', () => {
  const { window } = mountApp();

  assert.equal(window.document.querySelector('.composer__input').maxLength, LIMITS.message);
});

test('a message made only of U+0085 cannot be sent', async () => {
  const { window, calls } = mountApp();
  const input = type(window, '\u0085');

  press(window, input, { key: 'Enter' });
  await flush();

  assert.equal(window.document.querySelector('.composer__send').disabled, true);
  assert.equal(calls.messages.length, 0);
});

const problemTexts = (window) =>
  [...window.document.querySelectorAll('.composer__problems .notice')].map((node) => node.textContent);

test('refuses attachments beyond the ten a message may carry', async () => {
  const { window } = mountApp({ uploadDocument: upload([]) });
  const files = Array.from({ length: LIMITS.documentIds + 1 }, (_, index) => new File(['x'], `f${index}.txt`));

  await chooseFiles(window, files);

  assert.equal(window.document.querySelectorAll('.composer__attachments .attachment-chip').length, 10);
  assert.deepEqual(problemTexts(window), ['f10.txt eklenemedi. Bir mesaja en fazla 10 dosya eklenebilir.']);
});

test('refuses an attachment that would push the message past the aggregate document limit', async () => {
  const { window } = mountApp({ uploadDocument: upload([]) });
  const half = 'a'.repeat(LIMITS.attachedCharacters / 2);

  await chooseFiles(window, [new File([half], 'a.txt'), new File([half], 'b.txt'), new File(['b'], 'c.txt')]);

  assert.deepEqual(
    [...window.document.querySelectorAll('.attachment-chip__name')].map((node) => node.textContent),
    ['a.txt', 'b.txt'],
  );
  assert.deepEqual(problemTexts(window), [
    'c.txt eklenemedi. Bir mesajdaki belgelerin toplamı en fazla 1 MB metin olabilir.',
  ]);
});
