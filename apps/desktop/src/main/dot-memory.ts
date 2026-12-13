import { defaultDotPosition, DOT_WINDOW_SIZE, snapToEdge, type Point, type Rectangle } from './placement.ts';

/** What the dot remembers between launches. Positions are kept per display. */
export interface DotMemory {
  /** The user chose to hide the dot; it stays hidden until shown again. */
  hidden: boolean;
  /** The display the dot was last on. */
  displayId: number | null;
  positions: Record<string, Point>;
}

export interface DisplayArea {
  id: number;
  workArea: Rectangle;
}

export const EMPTY_MEMORY: DotMemory = { hidden: false, displayId: null, positions: {} };

const isCoordinate = (value: unknown): value is number => Number.isFinite(value);

function isPoint(value: unknown): value is Point {
  if (typeof value !== 'object' || value === null) return false;
  const { x, y } = value as Partial<Point>;
  return isCoordinate(x) && isCoordinate(y);
}

/** Reads the stored text; anything unreadable or malformed counts as nothing remembered. */
export function parseDotMemory(text: string | undefined): DotMemory {
  if (text === undefined) return EMPTY_MEMORY;
  let stored: unknown;
  try {
    stored = JSON.parse(text);
  } catch {
    return EMPTY_MEMORY;
  }
  if (typeof stored !== 'object' || stored === null) return EMPTY_MEMORY;
  const { hidden, displayId, positions } = stored as Record<string, unknown>;
  const remembered: Record<string, Point> = {};
  if (typeof positions === 'object' && positions !== null) {
    for (const [id, point] of Object.entries(positions)) {
      if (isPoint(point)) remembered[id] = { x: point.x, y: point.y };
    }
  }
  return {
    hidden: hidden === true,
    displayId: Number.isInteger(displayId) ? (displayId as number) : null,
    positions: remembered,
  };
}

export function rememberPosition(memory: DotMemory, displayId: number, point: Point): DotMemory {
  return { ...memory, displayId, positions: { ...memory.positions, [displayId]: point } };
}

export function rememberHidden(memory: DotMemory, hidden: boolean): DotMemory {
  return { ...memory, hidden };
}

/**
 * Where the dot opens: on the display it was last on if that is still
 * connected (otherwise the primary one), at its remembered spot there snapped
 * again to the nearest edge (the display may have changed since), or at the
 * right edge, vertically centered, when it has none.
 */
export function startPlacement(
  memory: DotMemory,
  displays: readonly DisplayArea[],
  primaryId: number,
): { displayId: number; position: Point } {
  const display =
    displays.find(({ id }) => id === memory.displayId) ??
    displays.find(({ id }) => id === primaryId) ??
    displays[0]!;
  const saved = memory.positions[display.id];
  return {
    displayId: display.id,
    position: saved ? snapToEdge(saved, DOT_WINDOW_SIZE, display.workArea) : defaultDotPosition(display.workArea),
  };
}
