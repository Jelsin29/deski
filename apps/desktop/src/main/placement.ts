// Pure screen geometry for the floating dot and, later, the panel beside it.

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rectangle extends Point, Size {}

/** The dot's window is a little larger than the 48 px mark so its ring and badge are not clipped. */
export const DOT_WINDOW_SIZE: Size = { width: 72, height: 72 };

const DEFAULT_MARGIN = 24;
const SNAP_MARGIN = 8;

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), Math.max(min, max));

/** Moves a window of `size` the shortest way that keeps it inside `workArea`. */
export function clampToWorkArea(point: Point, size: Size, workArea: Rectangle): Point {
  return {
    x: clamp(point.x, workArea.x, workArea.x + workArea.width - size.width),
    y: clamp(point.y, workArea.y, workArea.y + workArea.height - size.height),
  };
}

/** The first position: the bottom-right corner, where the design puts the dot. */
export function defaultDotPosition(workArea: Rectangle): Point {
  return clampToWorkArea(
    {
      x: workArea.x + workArea.width - DOT_WINDOW_SIZE.width - DEFAULT_MARGIN,
      y: workArea.y + workArea.height - DOT_WINDOW_SIZE.height - DEFAULT_MARGIN,
    },
    DOT_WINDOW_SIZE,
    workArea,
  );
}

/** After a drag the dot rests against the nearer left or right edge; its height is kept. */
export function snapToEdge(point: Point, size: Size, workArea: Rectangle): Point {
  const inside = clampToWorkArea(point, size, workArea);
  const left = workArea.x + SNAP_MARGIN;
  const right = workArea.x + workArea.width - size.width - SNAP_MARGIN;
  const center = inside.x + size.width / 2;
  const middle = workArea.x + workArea.width / 2;
  return { x: center < middle ? left : right, y: inside.y };
}

/** The compact panel, as drawn in the design. */
export const PANEL_SIZE: Size = { width: 380, height: 500 };

const PANEL_GAP = 8;
const CORNER_MARGIN = { x: 16, y: 8 };

/**
 * The panel opens on the side of the dot with more room, so it flips to the
 * dot's left near the right edge of the screen. It lines up with the dot's
 * bottom edge when the dot is in the lower half of the screen and with its
 * top edge otherwise, then is pulled back inside the work area.
 */
export function panelBesideDot(dot: Rectangle, panel: Size, workArea: Rectangle): Point {
  const opensLeft = dot.x + dot.width / 2 > workArea.x + workArea.width / 2;
  const opensUp = dot.y + dot.height / 2 > workArea.y + workArea.height / 2;
  return clampToWorkArea(
    {
      x: opensLeft ? dot.x - PANEL_GAP - panel.width : dot.x + dot.width + PANEL_GAP,
      y: opensUp ? dot.y + dot.height - panel.height : dot.y,
    },
    panel,
    workArea,
  );
}

/** With no dot to sit beside, the panel drops from the top-right, where menu bar and tray entries live. */
export function panelInCorner(panel: Size, workArea: Rectangle): Point {
  return clampToWorkArea(
    { x: workArea.x + workArea.width - panel.width - CORNER_MARGIN.x, y: workArea.y + CORNER_MARGIN.y },
    panel,
    workArea,
  );
}
