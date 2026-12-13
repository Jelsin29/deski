import assert from 'node:assert/strict';
import { test } from 'vitest';
import { LIMITS } from '../src/shared/limits.ts';
import {
  parseChatId,
  parseChatRequest,
  parseChatStreamRequest,
  parseFullWindowActivity,
  parsePanelExpand,
  parseDotVisibility,
  parsePanelFullScreen,
  parsePanelHold,
  parseShortcutRequest,
  parseWindowOffset,
  parseDocumentRequest,
  parseSettingsPatch,
  parseTokenUpdate,
} from '../src/main/ipc-validation.ts';

test('accepts chat requests with or without a chat id', () => {
  assert.deepEqual(parseChatRequest({ message: 'Selam' }), { message: 'Selam', chat_id: null, document_ids: [] });
  assert.deepEqual(parseChatRequest({ message: 'Selam', chat_id: 'c1', document_ids: ['d1'] }), {
    message: 'Selam', chat_id: 'c1', document_ids: ['d1'],
  });
});

test('rejects blank, oversized or malformed chat requests', () => {
  assert.equal(parseChatRequest({ message: '   ' }), null);
  assert.equal(parseChatRequest({ message: 'x'.repeat(LIMITS.message + 1) }), null);
  assert.equal(parseChatRequest({ message: 'Selam', chat_id: 42 }), null);
  assert.equal(parseChatRequest({ message: 'Selam', document_ids: [''] }), null);
  assert.equal(parseChatRequest({ message: 'Selam', document_ids: 'd1' }), null);
  assert.equal(parseChatRequest({ message: 'Selam', document_ids: null }), null);
  assert.equal(parseChatRequest('Selam'), null);
});

test('requires a stream id around a valid chat request', () => {
  assert.deepEqual(parseChatStreamRequest({ streamId: 's1', chat: { message: 'Selam' }, locale: 'es' }), {
    streamId: 's1',
    chat: { message: 'Selam', chat_id: null, document_ids: [] },
    locale: 'es',
  });
  assert.equal(parseChatStreamRequest({ chat: { message: 'Selam' }, locale: 'es' }), null);
  assert.equal(parseChatStreamRequest({ streamId: 's1', chat: { message: '' }, locale: 'es' }), null);
});

test.each([undefined, null, 'de', 'EN', 7])('rejects a chat stream request whose locale is %s', (locale) => {
  assert.equal(parseChatStreamRequest({ streamId: 's1', chat: { message: 'Selam' }, locale }), null);
});

test.each([[{ dx: 10, dy: -20 }, { dx: 10, dy: -20 }], [{ dx: 0, dy: 0, extra: 1 }, { dx: 0, dy: 0 }]])('accepts the window offset %j', (input, expected) => {
  assert.deepEqual(parseWindowOffset(input), expected);
});

test.each([undefined, null, 'x', [], {}, { dx: 1 }, { dx: 1.5, dy: 0 }, { dx: NaN, dy: 0 }, { dx: '1', dy: 0 }, { dx: 0, dy: 10_001 }, { dx: -10_001, dy: 0 }])('rejects the window offset %j', (input) => {
  assert.equal(parseWindowOffset(input), null);
});

test('drops unknown fields so they never reach the backend', () => {
  assert.deepEqual(parseDocumentRequest({ document_name: 'a.txt', content: 'metin', path: '/etc' }), {
    document_name: 'a.txt',
    content: 'metin',
  });
});

test('requires at least one valid settings field', () => {
  assert.deepEqual(parseSettingsPatch({ provider: 'anthropic' }), { provider: 'anthropic' });
  assert.deepEqual(parseSettingsPatch({ model: 'gpt-5' }), { model: 'gpt-5' });
  assert.equal(parseSettingsPatch({}), null);
  assert.equal(parseSettingsPatch({ provider: 'claude' }), null);
  assert.equal(parseSettingsPatch({ provider: 'openai', model: '' }), null);
});

test('validates token updates by provider and key', () => {
  assert.deepEqual(parseTokenUpdate({ provider: 'openai', apiKey: 'k' }), { provider: 'openai', apiKey: 'k' });
  assert.equal(parseTokenUpdate({ provider: 'gemini', apiKey: 'k' }), null);
  assert.equal(parseTokenUpdate({ provider: 'openai', apiKey: ' ' }), null);
});

test('rejects non-record payloads, including arrays and null', () => {
  for (const input of [null, [], 'text', 7, undefined]) {
    assert.equal(parseDocumentRequest(input), null);
    assert.equal(parseSettingsPatch(input), null);
    assert.equal(parseTokenUpdate(input), null);
  }
});

test('rejects documents with a blank, oversized or missing name or content', () => {
  assert.equal(parseDocumentRequest({ content: 'metin' }), null);
  assert.equal(parseDocumentRequest({ document_name: 'x'.repeat(LIMITS.documentName + 1), content: 'metin' }), null);
  assert.equal(parseDocumentRequest({ document_name: 'a.txt' }), null);
  assert.equal(parseDocumentRequest({ document_name: 'a.txt', content: ' ' }), null);
  assert.equal(parseDocumentRequest({ document_name: 'a.txt', content: 'x'.repeat(LIMITS.documentContent + 1) }), null);
});

test('parses chat ids within bounds only', () => {
  assert.equal(parseChatId('c1'), 'c1');
  assert.equal(parseChatId(' '), null);
  assert.equal(parseChatId(5), null);
  assert.equal(parseChatId('x'.repeat(LIMITS.id + 1)), null);
});

test('rejects path-traversal or slash-containing ids across all IPC payloads', () => {
  for (const bad of ['.', '..', 'id/', 'a/b', 'a\\b']) {
    assert.equal(parseChatId(bad), null, bad);
    assert.equal(parseChatRequest({ message: 'Selam', chat_id: bad }), null, bad);
    assert.equal(parseChatRequest({ message: 'Selam', document_ids: [bad] }), null, bad);
    assert.equal(parseChatStreamRequest({ streamId: bad, chat: { message: 'Selam' }, locale: 'en' }), null, bad);
  }
});

test('rejects sparse document id lists and more ids than a turn may carry', () => {
  // eslint-disable-next-line no-sparse-arrays
  assert.equal(parseChatRequest({ message: 'Selam', document_ids: [, 'a'] }), null);
  const ids = (count) => Array.from({ length: count }, (_, index) => `d${index}`);
  assert.equal(parseChatRequest({ message: 'Selam', document_ids: ids(LIMITS.documentIds + 1) }), null);
  assert.equal(parseChatRequest({ message: 'Selam', document_ids: ids(10) }).document_ids.length, 10);
  assert.equal(LIMITS.documentIds, 10);
});

test('treats the whitespace the backend rejects as blank, including U+0085', () => {
  for (const blank of ['\u0085', '\u001f', ' \u0085  ']) {
    assert.equal(parseChatRequest({ message: blank }), null, JSON.stringify(blank));
    assert.equal(parseChatId(blank), null, JSON.stringify(blank));
  }
  assert.deepEqual(parseChatRequest({ message: '\u0085a' })?.message, '\u0085a');
});

test.each([
  [{ chatId: 'chat-1' }, { chatId: 'chat-1' }],
  [{ chatId: null }, { chatId: null }],
])('accepts the panel expand request %j', (input, expected) => {
  assert.deepEqual(parsePanelExpand(input), expected);
});

test.each([[undefined], [null], ['chat-1'], [{}], [{ chatId: '' }], [{ chatId: 'a/b' }], [{ chatId: 3 }], [[]]])(
  'rejects the panel expand request %j',
  (input) => {
    assert.equal(parsePanelExpand(input), null);
  },
);

test.each([[true], [false]])('accepts the panel hold request held=%s', (held) => {
  assert.deepEqual(parsePanelHold({ held, extra: 1 }), { held });
});

test.each([[undefined], [true], [{}], [{ held: 'true' }], [{ held: 1 }]])('rejects the panel hold request %j', (input) => {
  assert.equal(parsePanelHold(input), null);
});

test.each([[true], [false]])('accepts the panel full-screen request on=%s', (on) => {
  assert.deepEqual(parsePanelFullScreen({ on, extra: 1 }), { on });
});

test.each([[undefined], [true], [{}], [{ on: 'true' }], [{ on: 1 }], [{ held: true }]])('rejects the panel full-screen request %j', (input) => {
  assert.equal(parsePanelFullScreen(input), null);
});

test.each([[true], [false]])('accepts the dot visibility request visible=%s', (visible) => {
  assert.deepEqual(parseDotVisibility({ visible, extra: 1 }), { visible });
});

test.each([[undefined], [false], [{}], [{ visible: 'no' }], [{ visible: 0 }], [{ on: true }]])('rejects the dot visibility request %j', (input) => {
  assert.equal(parseDotVisibility(input), null);
});

test.each([['Alt+Space'], ['Ctrl+Shift+K'], ['x'.repeat(64)]])('accepts the shortcut request %j', (shortcut) => {
  assert.deepEqual(parseShortcutRequest({ shortcut, extra: 1 }), { shortcut });
});

test.each([[undefined], ['Alt+Space'], [{}], [{ shortcut: '' }], [{ shortcut: '   ' }], [{ shortcut: 5 }], [{ shortcut: null }], [{ shortcut: 'x'.repeat(65) }], [[]]])(
  'rejects the shortcut request %j',
  (input) => {
    assert.equal(parseShortcutRequest(input), null);
  },
);

test.each([
  [{ chatId: 'chat-1', busy: false }, { chatId: 'chat-1', busy: false }],
  [{ chatId: null, busy: true, extra: 1 }, { chatId: null, busy: true }],
])('accepts the full window activity %j', (input, expected) => {
  assert.deepEqual(parseFullWindowActivity(input), expected);
});

test.each([
  [undefined], [null], ['chat-1'], [{}], [{ chatId: 'chat-1' }], [{ busy: false }], [{ chatId: '', busy: false }],
  [{ chatId: 'a/b', busy: false }], [{ chatId: 3, busy: false }], [{ chatId: undefined, busy: false }], [{ chatId: 'chat-1', busy: 'no' }], [[]],
])('rejects the full window activity %j', (input) => {
  assert.equal(parseFullWindowActivity(input), null);
});
