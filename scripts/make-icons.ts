// Generates the PWA icons (PNG) without any image library.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT = path.resolve(import.meta.dirname, '../web/public/icons');
// The sakura blossom of beginning_me with the colours turned round (rose petals on
// blush), so the two apps look related but are easy to tell apart on a home screen.
type RGB = [number, number, number];
const BG: [RGB, RGB] = [[0xff, 0xf4, 0xf8], [0xfb, 0xc9, 0xdc]]; // top-left, bottom-right
const PETAL: [RGB, RGB] = [[0xf0, 0x5f, 0x9c], [0xa3, 0x12, 0x4f]]; // tip, base
const HEART: RGB = [0xff, 0xd1, 0x66];
const PETAL_ANGLES = [0, 72, 144, 216, 288].map((d) => (d * Math.PI) / 180);
const PETAL_PATH = 'M0 -2C-6 -6 -10.5 -13 -8 -20C-7 -23 -5 -25 -3.4 -25.5L0 -20.5L3.4 -25.5C5 -25 7 -23 8 -20C10.5 -13 6 -6 0 -2Z';

const hex = (c: RGB) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * Math.min(1, Math.max(0, t))) as RGB;

/** The petal outline as points, for the PNG renderer. */
const OUTLINE: [number, number][] = (() => {
  const pts: [number, number][] = [];
  let x = 0, y = 0;
  for (const [, cmd, args] of PETAL_PATH.matchAll(/([MCLZ])([^MCLZ]*)/g)) {
    const n = args!.trim().split(/\s+/).map(Number);
    if (cmd === 'C') {
      for (let i = 1; i <= 16; i++) {
        const t = i / 16, u = 1 - t;
        const at = (p: number, k: number) => u ** 3 * p + 3 * u * u * t * n[k]! + 3 * u * t * t * n[k + 2]! + t ** 3 * n[k + 4]!;
        pts.push([at(x, 0), at(y, 1)]);
      }
      x = n[4]!; y = n[5]!;
    } else if (cmd !== 'Z') {
      x = n[0]!; y = n[1]!;
      pts.push([x, y]);
    }
  }
  return pts;
})();

function inPetal(x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = OUTLINE.length - 1; i < OUTLINE.length; j = i++) {
    const [xi, yi] = OUTLINE[i]!, [xj, yj] = OUTLINE[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Colour of the flower at a point in icon.svg's 64-unit box, measured from the flower's centre. */
function flowerAt(dx: number, dy: number): RGB | null {
  const r2 = dx * dx + dy * dy;
  if (r2 <= 4.2 * 4.2) return HEART;
  if (r2 > 26 * 26) return null;
  for (const a of PETAL_ANGLES) {
    const x = dx * Math.cos(a) + dy * Math.sin(a);
    const y = -dx * Math.sin(a) + dy * Math.cos(a);
    if (y < -2 && Math.abs(x) < 10 && inPetal(x, y)) return mix(PETAL[0], PETAL[1], (y + 25) / 25);
  }
  return null;
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function roundRect(x: number, y: number, x0: number, y0: number, x1: number, y1: number, r: number): boolean {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function render(size: number, maskable: boolean): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const s = (v: number) => v * size;
  // Maskable icons keep the flower inside the safe circle.
  const zoom = maskable ? 0.8 : 1;
  const N = 4; // 4x4 samples per pixel for smooth edges
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let total = 0;
      const sum = [0, 0, 0];
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const u = (x + (sx + 0.5) / N) / size;
          const v = (y + (sy + 0.5) / N) / size;
          if (!maskable && !roundRect(u, v, 0, 0, 1, 1, 0.25)) continue;
          const c = flowerAt(((u - 0.5) * 64) / zoom, ((v - 0.53) * 64) / zoom) ?? mix(BG[0], BG[1], (u + v) / 2);
          total++;
          for (let k = 0; k < 3; k++) sum[k]! += c[k]!;
        }
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      if (!total) continue;
      for (let k = 0; k < 3; k++) raw[o + k] = Math.round(sum[k]! / total);
      raw[o + 3] = Math.round((255 * total) / (N * N));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'icon-192.png'), render(192, false));
fs.writeFileSync(path.join(OUT, 'icon-512.png'), render(512, false));
fs.writeFileSync(path.join(OUT, 'icon-maskable-512.png'), render(512, true));
fs.writeFileSync(
  path.join(OUT, 'icon.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs>` +
    `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${hex(BG[0])}"/><stop offset="1" stop-color="${hex(BG[1])}"/></linearGradient>` +
    `<linearGradient id="petal" gradientUnits="userSpaceOnUse" x1="0" y1="-25" x2="0" y2="0"><stop offset="0" stop-color="${hex(PETAL[0])}"/><stop offset="1" stop-color="${hex(PETAL[1])}"/></linearGradient>` +
    `</defs><rect width="64" height="64" rx="16" fill="url(#bg)"/><g transform="translate(32 34)"><g fill="url(#petal)">` +
    [0, 72, 144, 216, 288].map((a) => `<path d="${PETAL_PATH}" transform="rotate(${a})"/>`).join('') +
    `</g><circle r="4.2" fill="${hex(HEART)}"/></g></svg>\n`,
);
console.log('icons written to', OUT);
