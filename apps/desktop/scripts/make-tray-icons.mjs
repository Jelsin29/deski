// Generates the macOS menu bar template images from the glyph of assets/logo.svg.
//
//   node apps/desktop/scripts/make-tray-icons.mjs
//
// A template image is black with an alpha channel only; macOS tints it for
// light, dark and highlighted menu bars. The glyph is read from the brand mark
// (ring, stem and dot) and rasterized with a small signed-distance renderer, so
// the output is deterministic and needs no image dependency or display.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

/** The files macOS looks for: `*Template.png`, and the `@2x` pair for Retina. */
export const TRAY_ICONS = [
  { file: 'trayTemplate.png', size: 16 },
  { file: 'trayTemplate@2x.png', size: 32 },
];

const SUPERSAMPLING = 4;
// Space around the glyph, in logo units, so the ink does not touch the edge.
const PADDING = 1.5;

function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
}

/** Reads the ring, stem and dot out of the brand mark. */
export function glyphFromSvg(svg) {
  const circles = [...svg.matchAll(/<circle\b[^>]*>/g)].map(([tag]) => attributes(tag));
  const ring = circles.find((circle) => circle.fill === 'none');
  const dot = circles.find((circle) => circle.fill !== 'none');
  const stemTag = svg.match(/<path\b[^>]*d="M(\d+(?:\.\d+)?) (\d+(?:\.\d+)?)v(\d+(?:\.\d+)?)"[^>]*>/);
  if (!ring || !dot || !stemTag) throw new Error('assets/logo.svg no longer has the ring, stem and dot this script draws.');
  const stem = attributes(stemTag[0]);
  const top = Number(stemTag[2]);
  return {
    ring: { cx: Number(ring.cx), cy: Number(ring.cy), r: Number(ring.r), width: Number(ring['stroke-width']) },
    stem: { x: Number(stemTag[1]), top, bottom: top + Number(stemTag[3]), width: Number(stem['stroke-width']) },
    dot: { cx: Number(dot.cx), cy: Number(dot.cy), r: Number(dot.r), opacity: Number(dot['fill-opacity']) },
  };
}

function distanceToSegment(px, py, x, top, bottom) {
  const y = Math.min(Math.max(py, top), bottom);
  return Math.hypot(px - x, py - y);
}

/** Ink (0..1) of the glyph at one point, in logo units. */
function inkAt({ ring, stem, dot }, x, y) {
  const inRing = Math.abs(Math.hypot(x - ring.cx, y - ring.cy) - ring.r) <= ring.width / 2;
  const inStem = distanceToSegment(x, y, stem.x, stem.top, stem.bottom) <= stem.width / 2;
  if (inRing || inStem) return 1;
  return Math.hypot(x - dot.cx, y - dot.cy) <= dot.r ? dot.opacity : 0;
}

/** RGBA pixels (black, alpha only) of the glyph scaled to a square of `size` px. */
export function renderGlyph(glyph, size) {
  const { ring, stem, dot } = glyph;
  const left = Math.min(ring.cx - ring.r - ring.width / 2, stem.x - stem.width / 2);
  const right = Math.max(dot.cx + dot.r, stem.x + stem.width / 2);
  const top = Math.min(dot.cy - dot.r, stem.top - stem.width / 2);
  const bottom = Math.max(ring.cy + ring.r + ring.width / 2, stem.bottom + stem.width / 2);
  const side = Math.max(right - left, bottom - top) + PADDING * 2;
  const originX = (left + right) / 2 - side / 2;
  const originY = (top + bottom) / 2 - side / 2;
  const pixels = Buffer.alloc(size * size * 4);
  const samples = SUPERSAMPLING * SUPERSAMPLING;
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      let ink = 0;
      for (let sy = 0; sy < SUPERSAMPLING; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLING; sx += 1) {
          const x = originX + ((column + (sx + 0.5) / SUPERSAMPLING) / size) * side;
          const y = originY + ((row + (sy + 0.5) / SUPERSAMPLING) / size) * side;
          ink += inkAt(glyph, x, y);
        }
      }
      pixels[(row * size + column) * 4 + 3] = Math.round((ink / samples) * 255);
    }
  }
  return pixels;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const frame = Buffer.alloc(8 + data.length + 4);
  frame.writeUInt32BE(data.length, 0);
  body.copy(frame, 4);
  frame.writeUInt32BE(crc32(body), 8 + data.length);
  return frame;
}

/** Encodes 8-bit RGBA pixels as a PNG. */
export function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const stride = width * 4;
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row += 1) {
    rgba.copy(scanlines, row * (stride + 1) + 1, row * stride, (row + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const glyph = glyphFromSvg(await readFile(new URL('../assets/logo.svg', import.meta.url), 'utf8'));
  for (const { file, size } of TRAY_ICONS) {
    await writeFile(new URL(`../assets/tray/${file}`, import.meta.url), encodePng(size, size, renderGlyph(glyph, size)));
  }
}
