import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  clampToWorkArea,
  defaultDotPosition,
  DOT_WINDOW_SIZE,
  EDGE_MARGIN,
  PANEL_SIZE,
  panelAlone,
  panelBesideDot,
  restoreFrame,
  snapToEdge,
} from '../src/main/placement.ts';

const workArea = { x: 0, y: 25, width: 1440, height: 875 };
const size = { width: 72, height: 72 };

test('keeps a window that is already inside the work area where it is', () => {
  assert.deepEqual(clampToWorkArea({ x: 300, y: 300 }, size, workArea), { x: 300, y: 300 });
});

test.each([
  [{ x: -50, y: 300 }, { x: 0, y: 300 }],
  [{ x: 2000, y: 300 }, { x: 1368, y: 300 }],
  [{ x: 300, y: -10 }, { x: 300, y: 25 }],
  [{ x: 300, y: 2000 }, { x: 300, y: 828 }],
])('moves %j to the nearest spot inside the work area', (point, expected) => {
  assert.deepEqual(clampToWorkArea(point, size, workArea), expected);
});

test('keeps a margin from the work area edges when asked to', () => {
  assert.deepEqual(clampToWorkArea({ x: -50, y: 2000 }, size, workArea, 12), { x: 12, y: 816 });
});

test('pins a window larger than the work area to its top-left corner', () => {
  assert.deepEqual(clampToWorkArea({ x: 40, y: 40 }, { width: 500, height: 500 }, { x: 10, y: 20, width: 100, height: 100 }), { x: 10, y: 20 });
});

test('the dot window is 72 px, around its 66 px disc, and rests 12 px from the screen edge', () => {
  assert.deepEqual(DOT_WINDOW_SIZE, { width: 72, height: 72 });
  assert.equal(EDGE_MARGIN, 12);
});

test('starts at the right edge of the work area, vertically centered', () => {
  assert.deepEqual(defaultDotPosition(workArea), { x: 1356, y: 426 });
});

test('starts at the right edge of a work area that is offset from the origin', () => {
  assert.deepEqual(defaultDotPosition({ x: -1920, y: 0, width: 1920, height: 1080 }), { x: -84, y: 504 });
});

test.each([
  ['left', { x: 100, y: 300 }, { x: 12, y: 300 }],
  ['top', { x: 800, y: 300 }, { x: 800, y: 37 }],
  ['top, past the middle', { x: 640, y: 300 }, { x: 640, y: 37 }],
  ['bottom', { x: 640, y: 500 }, { x: 640, y: 816 }],
  ['right and bottom, from far outside', { x: 5000, y: 5000 }, { x: 1356, y: 816 }],
  ['top and left, from far outside', { x: -300, y: -300 }, { x: 12, y: 37 }],
])('snaps a dot dropped nearest the %s edge to it, 12 px inside, keeping its place along it', (_name, point, expected) => {
  assert.deepEqual(snapToEdge(point, size, workArea), expected);
});

test.each([
  ['every edge is as near', { x: 0, y: 0, width: 1000, height: 1000 }, { x: 464, y: 464 }, { x: 12, y: 464 }],
  ['the right, top and bottom edges are as near', { x: 0, y: 0, width: 1000, height: 1000 }, { x: 500, y: 428 }, { x: 916, y: 428 }],
  ['the top and bottom edges are as near', { x: 0, y: 0, width: 3000, height: 1000 }, { x: 900, y: 464 }, { x: 900, y: 12 }],
])('prefers left, right, top, bottom in that order when %s', (_name, area, point, expected) => {
  assert.deepEqual(snapToEdge(point, size, area), expected);
});

// --- the panel beside the dot --------------------------------------------

const panelSize = { width: 420, height: 640 };

test('the panel is 420 by 640', () => {
  assert.deepEqual(PANEL_SIZE, panelSize);
});

test.each([
  ['a dot on the right edge opens the panel to its left, centered on the dot', { x: 1356, y: 426, width: 72, height: 72 }, { x: 928, y: 142 }],
  ['a dot on the left edge opens it to the right', { x: 12, y: 426, width: 72, height: 72 }, { x: 92, y: 142 }],
  ['a dot at the top-left is pulled down to the margin', { x: 12, y: 37, width: 72, height: 72 }, { x: 92, y: 37 }],
  ['a dot at the bottom opens it on the side with more room, pulled up to the margin', { x: 700, y: 816, width: 72, height: 72 }, { x: 272, y: 248 }],
  ['a dot with as much room on both sides opens it to the right', { x: 684, y: 426, width: 72, height: 72 }, { x: 764, y: 142 }],
])('%s', (_name, dot, expected) => {
  assert.deepEqual(panelBesideDot(dot, panelSize, workArea), expected);
});

// --- the panel without a dot ---------------------------------------------

test('without a remembered spot the panel sits at the right edge, vertically centered', () => {
  assert.deepEqual(panelAlone(null, panelSize, workArea), { x: 1008, y: 142 });
});

test('the panel returns to where it was last hidden when that is on this display, pulled inside it', () => {
  assert.deepEqual(panelAlone({ x: 300, y: 100 }, panelSize, workArea), { x: 300, y: 100 });
  assert.deepEqual(panelAlone({ x: 1100, y: 100 }, panelSize, workArea), { x: 1008, y: 100 });
});

test('a spot on another display is ignored in favor of the right edge', () => {
  assert.deepEqual(panelAlone({ x: 2000, y: 100 }, panelSize, workArea), { x: 1008, y: 142 });
  assert.deepEqual(panelAlone({ x: 300, y: -900 }, panelSize, workArea), { x: 1008, y: 142 });
});

// --- full screen ---------------------------------------------------------

test('the frame before full screen is restored on a display that exists, pulled inside it', () => {
  const before = { x: 300, y: 100, width: 420, height: 640 };

  assert.deepEqual(restoreFrame(before, workArea), before);
  assert.deepEqual(restoreFrame({ ...before, x: 1300, y: 9000 }, workArea), { x: 1008, y: 248, width: 420, height: 640 });
});
