import assert from 'node:assert/strict';
import { test } from 'vitest';
import { tr } from '../src/renderer/i18n/tr.ts';

test('formats attachment problems with the file name', () => {
  assert.equal(tr.attachments.tooLarge('a.txt'), 'a.txt çok büyük. En fazla 1 MB metin eklenebilir.');
  assert.equal(tr.attachments.notText('a.bin'), 'a.bin bir metin dosyası değil.');
  assert.equal(tr.attachments.empty('e.txt'), 'e.txt boş.');
  assert.equal(tr.attachments.unreadable('u.txt'), 'u.txt okunamadı.');
});

test('explains a reply stream that went silent', () => {
  assert.equal(tr.errors.streamTimeout, 'Backend yanıt vermeyi bıraktı. Bağlantıyı kontrol edip tekrar deneyin.');
});
