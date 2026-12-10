// Generates the PWA icons (PNG) without any image library.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT = path.resolve(import.meta.dirname, '../web/public/icons');
// Sakura theme: a white five-petal blossom on deep rose.
const BG: [number, number, number] = [0xc2, 0x45, 0x6a];
const PETAL: [number, number, number] = [0xff, 0xff, 0xff];
const HEART: [number, number, number] = [0xf7, 0xc3, 0xd2];
const PETAL_ANGLES = [0, 72, 144, 216, 288].map((d) => (d * Math.PI) / 180);

/** Flower in a 32-unit box centred on 16,16 (same shape as icon.svg). */
function flowerAt(X: number, Y: number): 'petal' | 'heart' | null {
  const dx = X - 16, dy = Y - 16;
  if (dx * dx + dy * dy <= 3.5 * 3.5) return 'heart';
  for (const a of PETAL_ANGLES) {
    const x = dx * Math.cos(a) + dy * Math.sin(a);
    const y = -dx * Math.sin(a) + dy * Math.cos(a);
    if ((x / 5) ** 2 + ((y + 8) / 7) ** 2 <= 1) return 'petal';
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
  // The flower spans this share of the icon; maskable icons keep it inside the safe circle.
  const span = maskable ? 0.58 : 0.72;
  const N = 4; // 4x4 samples per pixel for smooth edges
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let bg = 0, petal = 0, heart = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const u = (x + (sx + 0.5) / N) / size;
          const v = (y + (sy + 0.5) / N) / size;
          if (!maskable && !roundRect(u, v, 0, 0, 1, 1, 0.22)) continue;
          const f = flowerAt(16 + ((u - 0.5) / span) * 32, 16 + ((v - 0.5) / span) * 32);
          if (f === 'petal') petal++;
          else if (f === 'heart') heart++;
          else bg++;
        }
      }
      const total = bg + petal + heart;
      const o = y * (size * 4 + 1) + 1 + x * 4;
      if (!total) continue;
      for (let k = 0; k < 3; k++) raw[o + k] = Math.round((BG[k]! * bg + PETAL[k]! * petal + HEART[k]! * heart) / total);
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
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#c2456a"/>` +
    `<g transform="translate(50 50) scale(${72 / 32}) translate(-16 -16)"><g fill="#ffffff">` +
    [0, 72, 144, 216, 288].map((a) => `<ellipse cx="16" cy="8" rx="5" ry="7" transform="rotate(${a} 16 16)"/>`).join('') +
    `</g><circle cx="16" cy="16" r="3.5" fill="#f7c3d2"/></g></svg>\n`,
);
console.log('icons written to', OUT);
