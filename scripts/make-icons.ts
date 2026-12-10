// Generates the PWA icons (PNG) without any image library.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT = path.resolve(import.meta.dirname, '../web/public/icons');
const BG: [number, number, number] = [0x2f, 0x6f, 0x5e];
const PAPER: [number, number, number] = [0xfb, 0xf8, 0xf1];
const INK: [number, number, number] = [0x2f, 0x6f, 0x5e];
const ACCENT: [number, number, number] = [0xe0, 0x9f, 0x3e];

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
  const inset = maskable ? 0.2 : 0.14;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      let c: [number, number, number] | null = null;
      if (maskable || roundRect(u, v, 0, 0, 1, 1, 0.22)) c = BG;
      const p0 = inset, p1 = 1 - inset;
      if (roundRect(u, v, p0, p0, p1, p1, 0.06)) {
        c = PAPER;
        const w = p1 - p0;
        const lines = [0.3, 0.45, 0.6, 0.75];
        lines.forEach((ly, i) => {
          const yy = p0 + w * ly;
          const xEnd = p0 + w * (i === 3 ? 0.55 : 0.82);
          if (Math.abs(v - yy) < w * 0.035 && u > p0 + w * 0.3 && u < xEnd) c = INK;
          const bx = p0 + w * 0.18;
          if ((u - bx) ** 2 + (v - yy) ** 2 < (w * 0.055) ** 2) c = i === 0 ? ACCENT : INK;
        });
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      if (c) {
        raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = 255;
      }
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
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#2f6f5e"/><rect x="14" y="14" width="72" height="72" rx="6" fill="#fbf8f1"/>` +
    [30, 45, 60, 75].map((p, i) => {
      const y = 14 + 72 * p / 100;
      return `<circle cx="${14 + 72 * 0.18}" cy="${y}" r="4" fill="${i === 0 ? '#e09f3e' : '#2f6f5e'}"/><rect x="${14 + 72 * 0.3}" y="${y - 2.5}" width="${72 * (i === 3 ? 0.25 : 0.52)}" height="5" rx="2.5" fill="#2f6f5e"/>`;
    }).join('') + '</svg>\n',
);
console.log('icons written to', OUT);
