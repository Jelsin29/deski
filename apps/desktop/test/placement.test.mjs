import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  clampToWorkArea,
  defaultDotPosition,
  DOT_WINDOW_SIZE,
  PANEL_SIZE,
  panelBesideDot,
  panelInCorner,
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

test('pins a window larger than the work area to its top-left corner', () => {
  assert.deepEqual(clampToWorkArea({ x: 40, y: 40 }, { width: 500, height: 500 }, { x: 10, y: 20, width: 100, height: 100 }), { x: 10, y: 20 });
});

test('the dot window is a little larger than its 48 px mark', () => {
  assert.deepEqual(DOT_WINDOW_SIZE, { width: 72, height: 72 });
});

test('starts in the bottom-right corner of the work area', () => {
  assert.deepEqual(defaultDotPosition(workArea), { x: 1344, y: 804 });
});

test('starts inside a work area that is offset from the origin', () => {
  assert.deepEqual(defaultDotPosition({ x: -1920, y: 0, width: 1920, height: 1080 }), { x: -96, y: 984 });
});

test.each([
  [{ x: 100, y: 300 }, { x: 8, y: 300 }],
  [{ x: 800, y: 300 }, { x: 1360, y: 300 }],
  [{ x: 640, y: 300 }, { x: 8, y: 300 }],
  [{ x: 5000, y: 5000 }, { x: 1360, y: 828 }],
  [{ x: -300, y: -300 }, { x: 8, y: 25 }],
])('snaps a dot dropped at %j to the nearer side edge, keeping its height', (point, expected) => {
  assert.deepEqual(snapToEdge(point, size, workArea), expected);
});

// --- the panel beside the dot --------------------------------------------

const panelSize = { width: 380, height: 500 };

test('the panel is 380 by 500, as in the design', () => {
  assert.deepEqual(PANEL_SIZE, panelSize);
});

test.each([
  ['a dot at the bottom-right opens the panel to its left, bottom-aligned', { x: 1344, y: 804, width: 72, height: 72 }, { x: 956, y: 376 }],
  ['a dot at the top-left opens the panel to its right, top-aligned', { x: 8, y: 100, width: 72, height: 72 }, { x: 88, y: 100 }],
  ['a dot at the bottom-left opens it to the right, bottom-aligned', { x: 8, y: 804, width: 72, height: 72 }, { x: 88, y: 376 }],
  ['a dot at the top-right opens it to the left, top-aligned', { x: 1360, y: 40, width: 72, height: 72 }, { x: 972, y: 40 }],
])('%s', (_name, dot, expected) => {
  assert.deepEqual(panelBesideDot(dot, panelSize, workArea), expected);
});

test('a panel that would overflow is pulled back inside the work area', () => {
  const dot = { x: 8, y: 20, width: 72, height: 72 };

  assert.deepEqual(panelBesideDot(dot, panelSize, workArea), { x: 88, y: 25 });
});

test('without a dot the panel sits in the top-right corner of the work area', () => {
  assert.deepEqual(panelInCorner(panelSize, workArea), { x: 1044, y: 33 });
});
