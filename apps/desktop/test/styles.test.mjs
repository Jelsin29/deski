// CSS has no runtime to exercise here, so these pin the measurements and rules
// the quick-access design depends on.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';

const css = (name) => readFileSync(new URL(`../src/renderer/styles/${name}.css`, import.meta.url), 'utf8');
const rule = (source, selector) => {
  const start = source.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `${selector} is missing`);
  return source.slice(start, source.indexOf('}', start));
};

test('the dot is a 66 px disc', () => {
  const dot = rule(css('dot'), '.dot');

  assert.match(dot, /--size: 66px;/);
  assert.match(dot, /border-radius: 50%;/);
  assert.match(rule(css('dot'), '.dot .brand-mark'), /border-radius: 50%;/);
});

test('reduce motion stops every dot animation', () => {
  const dot = css('dot');
  const reduced = dot.slice(dot.indexOf('@media (prefers-reduced-motion: reduce)'));

  assert.ok(reduced.includes('@media (prefers-reduced-motion: reduce)'));
  assert.match(reduced, /\.dot--working::before,\s*\.dot--attention::after \{\s*animation: none;/);
});

test('the panel has 20 px corners, and a translucent tint over macOS vibrancy', () => {
  assert.match(css('tokens'), /--radius-panel: 20px;/);
  assert.match(rule(css('layout'), '.app--panel'), /border-radius: var\(--radius-panel\);/);
  assert.match(css('layout'), /\[data-platform="darwin"\]\[data-window="panel"\] \.app--panel \{\s*background: color-mix\(/);
});

test('full screen uses a 780 px reading column and square corners', () => {
  assert.match(css('tokens'), /--reading-width: 780px;/);
  assert.match(rule(css('layout'), ':root[data-fullscreen]'), /--content-width: var\(--reading-width\);/);
  assert.match(rule(css('layout'), ':root[data-fullscreen] .app--panel'), /border-radius: 0;/);
});

test('an opaque panel covers the macOS vibrancy with the solid background', () => {
  const layout = css('layout');
  const opaque = rule(layout, ':root[data-window="panel"][data-panel-opaque] .app--panel');

  assert.match(opaque, /background: var\(--color-bg\);/);
  // It has to come after the translucent tint to win at equal specificity.
  assert.ok(layout.indexOf(':root[data-window="panel"][data-panel-opaque]') > layout.indexOf('color-mix('));
});
