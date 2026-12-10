#!/usr/bin/env node
// 生成扩展图标（纯 Node，无依赖）：圆角深色底 + 渐变播放三角 + 鱼钩曲线
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  crc = (crc ^ 0xffffffff) >>> 0;
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc);
  return Buffer.concat([len, body, crcBuf]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function draw(size) {
  const buf = Buffer.alloc(size * size * 4);
  const set = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  };
  const s = size / 128;

  // 圆角矩形底：深色 + 斜向渐变
  const radius = 26 * s;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.max(radius - x, 0, x - (size - radius));
      const dy = Math.max(radius - y, 0, y - (size - radius));
      const corner = Math.hypot(dx, dy);
      if (corner > radius) continue;
      const t = (x / size) * 0.5 + (y / size) * 0.5;
      set(
        x,
        y,
        Math.round(18 + 12 * t),
        Math.round(18 + 8 * t),
        Math.round(28 + 30 * t)
      );
    }
  }

  // 播放三角（青紫渐变）
  const cx = 54 * s;
  const cy = 64 * s;
  const h = 34 * s;
  for (let y = Math.round(cy - h); y < Math.round(cy + h); y++) {
    const half = h - Math.abs(y - cy);
    const startX = Math.round(cx - 4 * s);
    const endX = Math.round(cx + half * 1.15);
    for (let x = startX; x < endX; x++) {
      const t = (x - startX) / Math.max(1, endX - startX);
      set(x, y, Math.round(110 + 60 * (1 - t)), Math.round(168 + 20 * t), 255);
    }
  }

  // 鱼钩：圆点柄 + 弧线
  const hookR = 30 * s;
  const hx = 96 * s;
  const hy = 40 * s;
  for (let a = -20; a <= 200; a++) {
    const rad = (a * Math.PI) / 180;
    const x = Math.round(hx + Math.cos(rad) * hookR * 0.62);
    const y = Math.round(hy + Math.sin(rad) * hookR * 0.62 + 22 * s);
    for (let ox = -1; ox <= 1; ox++)
      for (let oy = -1; oy <= 1; oy++) set(x + ox, y + oy, 180, 130, 255);
  }
  for (let y = Math.round(16 * s); y < Math.round(46 * s); y++)
    for (let x = Math.round(92 * s); x < Math.round(100 * s); x++) set(x, y, 180, 130, 255);

  return encodePng(size, size, buf);
}

const outDir = process.argv[2] || "extension";
mkdirSync(outDir, { recursive: true });
for (const size of [16, 48, 128]) {
  const png = draw(size);
  writeFileSync(path.join(outDir, `icon${size}.png`), png);
  console.log(`icon${size}.png  ${png.length}B`);
}
