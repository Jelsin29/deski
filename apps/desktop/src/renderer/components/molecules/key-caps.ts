import { h } from '../../dom.ts';

const kbd = (key: string): HTMLElement => h('span', { className: 'kbd', text: key });

/** Key caps side by side, separated by a space so they also read as text. */
export function keyCaps(caps: readonly string[]): (HTMLElement | string)[] {
  return caps.flatMap((key, index) => (index === 0 ? [kbd(key)] : [' ', kbd(key)]));
}
