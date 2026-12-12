import type { ApiError } from '../../shared/deski-api.js';
import { tr } from '../i18n/tr.ts';

// The main process marks a reply stream that went silent with this detail
// (see src/main/backend-client.ts). It is our own marker, never backend data.
const STREAM_TIMEOUT_DETAIL = 'stream-idle-timeout';

/** Turns a bridge error into one sentence the user can understand. */
export function errorMessage(error: ApiError): string {
  const base = tr.errors[error.kind];
  if (error.kind === 'offline') return base;
  if (error.kind === 'failed' && error.status === null && error.detail === STREAM_TIMEOUT_DETAIL) {
    return tr.errors.streamTimeout;
  }
  const status = error.status === null ? '' : ` (${error.status})`;
  const detail = error.detail ? ` ${error.detail}` : '';
  return `${base}${status}${detail}`;
}
