// Pure screen geometry for the floating dot and the panel, in screen pixels
// of a display's work area (the menu bar and the Dock are outside it).

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rectangle extends Point, Size {}

/** The dot's window is a little larger than its 66 px disc so its ring and badge are not clipped. */
export const DOT_WINDOW_SIZE: Size = { width: 72, height: 72 };

/** How far from the screen edge the dot rests, and the panel keeps. */
export const EDGE_MARGIN = 12;

/** The compact panel. */
export const PANEL_SIZE: Size = { width: 420, height: 640 };

const PANEL_GAP = 8;

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), Math.max(min, max));

/** Moves a window of `size` the shortest way that keeps it `margin` px inside `workArea`; the start wins when it cannot fit. */
export function clampToWorkArea(point: Point, size: Size, workArea: Rectangle, margin = 0): Point {
  return {
    x: clamp(point.x, workArea.x + margin, workArea.x + workArea.width - size.width - margin),
    y: clamp(point.y, workArea.y + margin, workArea.y + workArea.height - size.height - margin),
  };
}

/** The right edge, vertically centered: where the dot starts and where a panel with no dot opens. */
function rightEdgeCentered(size: Size, workArea: Rectangle): Point {
  return {
    x: workArea.x + workArea.width - size.width - EDGE_MARGIN,
    y: workArea.y + Math.floor((workArea.height - size.height) / 2),
  };
}

/** The first position of the dot: the right edge, vertically centered. */
export const defaultDotPosition = (workArea: Rectangle): Point => rightEdgeCentered(DOT_WINDOW_SIZE, workArea);

/**
 * After a drag the dot rests against the nearest edge, on any side, 12 px
 * inside it, and keeps its place along that edge. Ties prefer left, right,
 * top, then bottom.
 */
export function snapToEdge(point: Point, size: Size, workArea: Rectangle): Point {
  const along = clampToWorkArea(point, size, workArea, EDGE_MARGIN);
  const distances = [
    point.x - workArea.x,
    workArea.x + workArea.width - (point.x + size.width),
    point.y - workArea.y,
    workArea.y + workArea.height - (point.y + size.height),
  ];
  const nearest = distances.indexOf(Math.min(...distances));
  if (nearest === 0) return { x: workArea.x + EDGE_MARGIN, y: along.y };
  if (nearest === 1) return { x: workArea.x + workArea.width - size.width - EDGE_MARGIN, y: along.y };
  if (nearest === 2) return { x: along.x, y: workArea.y + EDGE_MARGIN };
  return { x: along.x, y: workArea.y + workArea.height - size.height - EDGE_MARGIN };
}

/**
 * The panel opens on the side of the dot with more room (to the right when
 * both are equal), centered on the dot vertically, then is pulled back inside
 * the work area.
 */
export function panelBesideDot(dot: Rectangle, panel: Size, workArea: Rectangle): Point {
  const roomLeft = dot.x - workArea.x;
  const roomRight = workArea.x + workArea.width - (dot.x + dot.width);
  return clampToWorkArea(
    {
      x: roomRight >= roomLeft ? dot.x + dot.width + PANEL_GAP : dot.x - PANEL_GAP - panel.width,
      y: dot.y + dot.height / 2 - panel.height / 2,
    },
    panel,
    workArea,
    EDGE_MARGIN,
  );
}

/**
 * With the dot hidden the panel goes back where it was last hidden when that
 * spot is on this display (pulled inside it); otherwise it opens at the right
 * edge, vertically centered.
 */
export function panelAlone(remembered: Point | null, panel: Size, workArea: Rectangle): Point {
  if (remembered !== null) {
    const centerX = remembered.x + panel.width / 2;
    const centerY = remembered.y + panel.height / 2;
    const onThisDisplay =
      centerX >= workArea.x &&
      centerX < workArea.x + workArea.width &&
      centerY >= workArea.y &&
      centerY < workArea.y + workArea.height;
    if (onThisDisplay) return clampToWorkArea(remembered, panel, workArea, EDGE_MARGIN);
  }
  return rightEdgeCentered(panel, workArea);
}

/** The frame to return to after full screen: the one before, kept inside a display that still exists. */
export function restoreFrame(before: Rectangle, workArea: Rectangle): Rectangle {
  return { ...before, ...clampToWorkArea(before, before, workArea, EDGE_MARGIN) };
}
