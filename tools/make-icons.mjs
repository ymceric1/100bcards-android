/**
 * make-icons.mjs — 零依赖 PNG 生成器 (手写 CRC32 + PNG chunk + zlib deflate)
 *
 * 设计：先在 512x512 逻辑坐标系内绘制「卡片 + 像素人形」图标，
 * 再用最近邻(nearest-neighbor)重采样到各个 mipmap 尺寸，
 * 圆形版在目标尺寸上做解析圆形 alpha 蒙版（4x4 超采样抗锯齿）。
 *
 * 用法: node tools/make-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const RES = resolve(ROOT, 'android/app/src/main/res');
const DIST = resolve(ROOT, 'dist');

/* ───────────────────────── PNG 编码 ───────────────────────── */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

/** RGBA8 -> PNG (color type 6, 无滤波) */
function encodePNG(w, h, rgba) {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1);
    raw[o] = 0; // filter: None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, o + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type: truecolor + alpha
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ───────────────────────── 画布 ───────────────────────── */

class Canvas {
  constructor(w, h, fill = [0, 0, 0, 255]) {
    this.w = w;
    this.h = h;
    this.data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      this.data[i * 4] = fill[0];
      this.data[i * 4 + 1] = fill[1];
      this.data[i * 4 + 2] = fill[2];
      this.data[i * 4 + 3] = fill[3];
    }
  }
  px(x, y, [r, g, b, a]) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
    const i = (y * this.w + x) * 4;
    if (a >= 255) {
      this.data[i] = r; this.data[i + 1] = g; this.data[i + 2] = b; this.data[i + 3] = 255;
      return;
    }
    const sa = a / 255, da = this.data[i + 3] / 255;
    const oa = sa + da * (1 - sa);
    if (oa <= 0) return;
    const src = [r, g, b];
    for (let k = 0; k < 3; k++) {
      this.data[i + k] = Math.round((src[k] * sa + this.data[i + k] * da * (1 - sa)) / oa);
    }
    this.data[i + 3] = Math.round(oa * 255);
  }
  rect(x0, y0, x1, y1, color) {
    for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
      for (let x = Math.floor(x0); x < Math.ceil(x1); x++) this.px(x, y, color);
    }
  }
}

/* ───────────────────────── 几何工具 ───────────────────────── */

/** 圆角矩形内部判定 */
function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

const mix = (a, b, t) => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
];

/* ───────────────────────── 调色板 / 布局 ───────────────────────── */

const BG = [0x07, 0x07, 0x0d, 255];
const GOLD = [0xe8, 0xc7, 0x76, 255];
const FACE_TOP = [0x14, 0x14, 0x20];
const FACE_BOT = [0x1d, 0x1d, 0x2e];
const FIGURE = [0xf5, 0xef, 0xe2, 255];

const S = 512;                                        // 逻辑画布边长
const CARD_W = 200, CARD_H = 400;                     // 1:2 竖直卡片
const CX = S / 2, CY = S / 2;
const X0 = CX - CARD_W / 2, Y0 = CY - CARD_H / 2;      // 156, 56
const X1 = CX + CARD_W / 2, Y1 = CY + CARD_H / 2;      // 356, 456
const RADIUS = 22;
const STROKE = 9;

const CELL = 16;                                      // 像素风方格边长
const HEAD_ROWS = 3;
const BODY_WIDTHS = [7, 7, 5, 5];                     // 肩宽向下收窄的梯形躯干
const HEAD_TOP = 184;
const BODY_TOP = HEAD_TOP + HEAD_ROWS * CELL + 6;     // 184+48+6 = 238

/** 绘制 512x512 底层内容（不含圆形蒙版） */
function drawBase() {
  const c = new Canvas(S, S, BG);

  // 卡片：金色描边 + 纵向渐变卡面
  for (let y = Math.floor(Y0); y <= Math.ceil(Y1); y++) {
    for (let x = Math.floor(X0); x <= Math.ceil(X1); x++) {
      if (!inRoundRect(x, y, X0, Y0, X1, Y1, RADIUS)) continue;
      const inner = inRoundRect(
        x, y, X0 + STROKE, Y0 + STROKE, X1 - STROKE, Y1 - STROKE,
        Math.max(2, RADIUS - STROKE)
      );
      if (!inner) {
        c.px(x, y, GOLD);
      } else {
        const t = (y - (Y0 + STROKE)) / (Y1 - Y0 - STROKE * 2);
        c.px(x, y, [...mix(FACE_TOP, FACE_BOT, Math.min(1, Math.max(0, t))), 255]);
      }
    }
  }

  // 中央像素风人形剪影：头部 3x3 格
  const headX = Math.round(CX - (3 * CELL) / 2);
  for (let r = 0; r < HEAD_ROWS; r++) {
    for (let col = 0; col < 3; col++) {
      c.rect(headX + col * CELL, HEAD_TOP + r * CELL,
        headX + col * CELL + CELL, HEAD_TOP + r * CELL + CELL, FIGURE);
    }
  }
  // 梯形身体（每行整数格，宽度递减）
  BODY_WIDTHS.forEach((cells, r) => {
    const bx = Math.round(CX - (cells * CELL) / 2);
    const by = BODY_TOP + r * CELL;
    c.rect(bx, by, bx + cells * CELL, by + CELL, FIGURE);
  });

  // 卡片下部两道金色细横线
  const lineW = 112;
  for (const ly of [352, 378]) {
    c.rect(CX - lineW / 2, ly, CX + lineW / 2, ly + 10, GOLD);
  }

  // 四角像素金点
  const dot = 14, inset = 16;
  for (const [px, py] of [
    [X0 + inset, Y0 + inset],
    [X1 - inset - dot, Y0 + inset],
    [X0 + inset, Y1 - inset - dot],
    [X1 - inset - dot, Y1 - inset - dot],
  ]) {
    c.rect(px, py, px + dot, py + dot, GOLD);
  }

  return c;
}

/** 最近邻重采样到 N x N */
function resizeNearest(src, N) {
  const out = new Canvas(N, N, [0, 0, 0, 0]);
  for (let y = 0; y < N; y++) {
    const sy = Math.min(src.h - 1, Math.floor(((y + 0.5) * src.h) / N));
    for (let x = 0; x < N; x++) {
      const sx = Math.min(src.w - 1, Math.floor(((x + 0.5) * src.w) / N));
      const si = (sy * src.w + sx) * 4;
      const di = (y * N + x) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}

/** 圆形 alpha 蒙版（4x4 超采样），蒙版外像素完全透明 */
function applyCircleMask(canvas) {
  const N = canvas.w;
  const r = N / 2;
  const sub = 4;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let hits = 0;
      for (let j = 0; j < sub; j++) {
        for (let i = 0; i < sub; i++) {
          const dx = x + (i + 0.5) / sub - r;
          const dy = y + (j + 0.5) / sub - r;
          if (dx * dx + dy * dy <= r * r) hits++;
        }
      }
      const cov = hits / (sub * sub);
      const di = (y * N + x) * 4;
      canvas.data[di + 3] = Math.round(canvas.data[di + 3] * cov);
      if (cov === 0) {
        canvas.data[di] = 0; canvas.data[di + 1] = 0; canvas.data[di + 2] = 0;
      }
    }
  }
  return canvas;
}

/* ───────────────────────── 输出 ───────────────────────── */

function save(path, canvas) {
  mkdirSync(dirname(path), { recursive: true });
  const buf = encodePNG(canvas.w, canvas.h, canvas.data);
  writeFileSync(path, buf);
  console.log(`${String(canvas.w).padStart(4)}x${String(canvas.h).padEnd(4)}  ${String(buf.length).padStart(7)} B  ${path}`);
  return { path, bytes: buf.length, w: canvas.w, h: canvas.h };
}

const base = drawBase();
const targets = [
  ['mipmap-mdpi', 48, false],
  ['mipmap-hdpi', 72, false],
  ['mipmap-xhdpi', 96, false],
  ['mipmap-xxhdpi', 144, false],
  ['mipmap-xxxhdpi', 192, false],
  ['mipmap-xxxhdpi', 192, true],
];

const results = [];
for (const [dir, size, round] of targets) {
  const name = round ? 'ic_launcher_round.png' : 'ic_launcher.png';
  let img = resizeNearest(base, size);
  if (round) img = applyCircleMask(img);
  results.push(save(resolve(RES, dir, name), img));
}

// 512x512 预览
results.push(save(resolve(DIST, 'icon-preview.png'), resizeNearest(base, 512)));

console.log(`\n共生成 ${results.length} 个 PNG。`);
