import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  EMPTY_MEMORY,
  parseDotMemory,
  rememberHidden,
  rememberPosition,
  startPlacement,
} from '../src/main/dot-memory.ts';

const left = { id: 1, workArea: { x: 0, y: 25, width: 1440, height: 875 } };
const right = { id: 2, workArea: { x: 1440, y: 0, width: 1920, height: 1080 } };

test.each([
  ['nothing stored', undefined],
  ['text that is not JSON', 'not json'],
  ['JSON that is not an object', '42'],
  ['JSON null', 'null'],
])('remembers nothing for %s', (_name, text) => {
  assert.deepEqual(parseDotMemory(text), EMPTY_MEMORY);
});

test('reads the hidden choice, the last display and the per-display positions', () => {
  const text = JSON.stringify({ hidden: true, displayId: 2, positions: { 1: { x: 10, y: 20 }, 2: { x: 1500, y: 40 } } });

  assert.deepEqual(parseDotMemory(text), {
    hidden: true,
    displayId: 2,
    positions: { 1: { x: 10, y: 20 }, 2: { x: 1500, y: 40 } },
  });
});

test('drops entries that are not valid instead of trusting the file', () => {
  const text = JSON.stringify({
    hidden: 'yes',
    displayId: 1.5,
    positions: { 1: { x: 'a', y: 2 }, 2: null, 3: 'x', 4: { x: 5, y: 6, extra: true } },
  });

  assert.deepEqual(parseDotMemory(text), { hidden: false, displayId: null, positions: { 4: { x: 5, y: 6 } } });
});

test('ignores positions that are not a record', () => {
  assert.deepEqual(parseDotMemory(JSON.stringify({ positions: 'x' })), EMPTY_MEMORY);
  assert.deepEqual(parseDotMemory(JSON.stringify({ positions: null })), EMPTY_MEMORY);
});

test('remembers a position per display and makes that display the last one, without mutating', () => {
  const first = rememberPosition(EMPTY_MEMORY, 1, { x: 1, y: 2 });
  const second = rememberPosition(first, 2, { x: 3, y: 4 });

  assert.deepEqual(second, { hidden: false, displayId: 2, positions: { 1: { x: 1, y: 2 }, 2: { x: 3, y: 4 } } });
  assert.deepEqual(first.positions, { 1: { x: 1, y: 2 } });
  assert.deepEqual(EMPTY_MEMORY.positions, {});
});

test('remembers whether the dot is hidden', () => {
  assert.equal(rememberHidden(EMPTY_MEMORY, true).hidden, true);
  assert.equal(EMPTY_MEMORY.hidden, false);
});

test('opens at the right edge of the primary display, vertically centered, when nothing is remembered', () => {
  assert.deepEqual(startPlacement(EMPTY_MEMORY, [left, right], 1), { displayId: 1, position: { x: 1356, y: 426 } });
});

test('opens at the remembered spot on the display it was last on, snapped to its nearest edge', () => {
  const memory = rememberPosition(rememberPosition(EMPTY_MEMORY, 1, { x: 8, y: 100 }), 2, { x: 3200, y: 500 });

  assert.deepEqual(startPlacement(memory, [left, right], 1), { displayId: 2, position: { x: 3276, y: 500 } });
});

test('falls back to the primary display when the last one is gone, and snaps a stale spot back onto it', () => {
  const gone = rememberPosition(EMPTY_MEMORY, 9, { x: 50, y: 50 });
  assert.deepEqual(startPlacement(gone, [left, right], 2).displayId, 2);

  const stale = rememberPosition(EMPTY_MEMORY, 1, { x: 5000, y: 5000 });
  assert.deepEqual(startPlacement(stale, [left, right], 1).position, { x: 1356, y: 816 });
});

test('uses the first display when the primary one is not listed', () => {
  assert.equal(startPlacement(EMPTY_MEMORY, [right], 1).displayId, 2);
});
