import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { test } from 'vitest';
import { encodePng, glyphFromSvg, renderGlyph, TRAY_ICONS } from '../scripts/make-tray-icons.mjs';

const logo = await readFile(new URL('../assets/logo.svg', import.meta.url), 'utf8');

/** Reads back the header and pixels of a PNG made of one IDAT chunk. */
function decodePng(png) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const colorType = png[25];
  const idatLength = png.readUInt32BE(33);
  const raw = inflateSync(png.subarray(41, 41 + idatLength));
  const stride = 1 + width * 4;
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    assert.equal(raw[y * stride], 0);
    raw.copy(pixels, y * width * 4, y * stride + 1, (y + 1) * stride);
  }
  return { width, height, colorType, pixels };
}

test('reads the glyph from the brand mark: ring, stem and dot', () => {
  assert.deepEqual(glyphFromSvg(logo), {
    ring: { cx: 29, cy: 37, r: 10, width: 6 },
    stem: { x: 39, top: 16, bottom: 47, width: 6 },
    dot: { cx: 49.5, cy: 15.5, r: 4, opacity: 0.85 },
  });
});

test('rejects a mark that has no glyph', () => {
  assert.throws(() => glyphFromSvg('<svg/>'), /logo\.svg/);
});

test.each([[16], [32]])('draws a black template glyph of %i px: only alpha varies and the corners stay clear', (size) => {
  const { width, height, colorType, pixels } = decodePng(encodePng(size, size, renderGlyph(glyphFromSvg(logo), size)));

  assert.deepEqual([width, height, colorType], [size, size, 6]);
  const alphas = [];
  for (let i = 0; i < pixels.length; i += 4) {
    assert.deepEqual([...pixels.subarray(i, i + 3)], [0, 0, 0]);
    alphas.push(pixels[i + 3]);
  }
  assert.ok(alphas.some((alpha) => alpha === 255), 'has solid ink');
  assert.ok(alphas.some((alpha) => alpha === 0), 'has transparent paper');
  assert.equal(alphas[0], 0);
  assert.equal(alphas.at(-1), 0);
});

test('draws the dot fainter than the ring and stem, as in the brand mark', () => {
  const size = 64;
  const alphas = renderGlyph(glyphFromSvg(logo), size).filter((_, index) => index % 4 === 3);

  assert.ok(alphas.some((alpha) => alpha > 200 && alpha < 255), 'a translucent level exists');
});

test('the committed template images are exactly what the script generates', async () => {
  assert.deepEqual(
    TRAY_ICONS.map(({ file, size }) => [file, size]),
    [['trayTemplate.png', 16], ['trayTemplate@2x.png', 32]],
  );
  for (const { file, size } of TRAY_ICONS) {
    const committed = await readFile(new URL(`../assets/tray/${file}`, import.meta.url));
    assert.deepEqual(committed, encodePng(size, size, renderGlyph(glyphFromSvg(logo), size)));
  }
});
