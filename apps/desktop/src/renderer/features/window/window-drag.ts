import type { DeskiApi } from '../../../shared/deski-api.js';

type WindowMover = Pick<DeskiApi, 'moveWindow'>;

// Controls inside a drag area keep their own click behavior.
const INTERACTIVE = 'button, a, input, select, textarea, [role="radio"]';

/**
 * Lets the user drag the window by its `.titlebar-drag` headers: while the
 * primary button is held, the window follows the pointer.
 *
 * It sends the pointer's relative travel (`movementX/Y`), not its screen
 * position. Chromium derives `screenX/Y` from the window position it last
 * heard of plus the pointer's position inside the window, so while the window
 * itself is moving, absolute positions feed back into themselves and the
 * window runs away from the pointer.
 */
export function enableWindowDrag(document: Document, api: WindowMover): void {
  let dragging = false;

  document.addEventListener('mousedown', (event) => {
    const target = event.target as Element;
    dragging = event.button === 0 && target.closest('.titlebar-drag') !== null && target.closest(INTERACTIVE) === null;
  });

  document.addEventListener('mousemove', (event) => {
    if (!dragging) return;
    // The release can happen outside the window, where no mouseup reaches us.
    if (event.buttons === 0) {
      dragging = false;
      return;
    }
    const dx = Math.round(event.movementX);
    const dy = Math.round(event.movementY);
    // Best effort: a lost move only leaves the window where it is.
    if (dx !== 0 || dy !== 0) api.moveWindow({ dx, dy }).catch(() => undefined);
  });

  document.addEventListener('mouseup', () => {
    dragging = false;
  });
}
