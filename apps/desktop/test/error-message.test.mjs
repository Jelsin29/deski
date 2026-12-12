import assert from 'node:assert/strict';
import { test } from 'vitest';
import { errorMessage } from '../src/renderer/api/error-message.ts';

const error = (kind, status = null, detail = null) => ({ kind, status, detail });

test.each([
  ['offline without extras', error('offline'), "Backend'e ulaşılamıyor. Sunucunun çalıştığından emin olun."],
  ['offline ignores status and detail', error('offline', 500, 'Boom'), "Backend'e ulaşılamıyor. Sunucunun çalıştığından emin olun."],
  ['timeout', error('timeout'), 'Backend yanıt vermeyi bıraktı. Bağlantıyı kontrol edip tekrar deneyin.'],
  ['unavailable with status and detail', error('unavailable', 503, 'Chat service unavailable'), 'Bu servis henüz hazır değil. (503) Chat service unavailable'],
  ['unavailable without extras', error('unavailable'), 'Bu servis henüz hazır değil.'],
  ['invalid with a status only', error('invalid', 422), 'İstek geçersiz. (422)'],
  ['failed without extras', error('failed'), 'Beklenmeyen bir hata oluştu.'],
  ['failed with a detail only', error('failed', null, 'Boom'), 'Beklenmeyen bir hata oluştu. Boom'],
  ['failed with status and detail', error('failed', 500, 'Boom'), 'Beklenmeyen bir hata oluştu. (500) Boom'],
])('describes %s as one sentence for the user', (_name, apiError, expected) => {
  assert.equal(errorMessage(apiError), expected);
});
