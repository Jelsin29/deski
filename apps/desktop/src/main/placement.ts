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
