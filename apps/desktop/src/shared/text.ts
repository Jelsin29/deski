// Python's `str.isspace()` / regex `\S` decide what the backend calls blank.
// JavaScript's `trim()` differs (it also drops U+FEFF but keeps U+001C–U+001F
// and U+0085), so the desktop uses this one definition on both sides.
const BLANK = /^[\t-\r\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/;

export function isBlank(value: string): boolean {
  return BLANK.test(value);
}
