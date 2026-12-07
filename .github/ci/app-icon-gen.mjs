#!/usr/bin/env node
// Deterministic personalized app icon generator (zero external dependencies).
// Generates 1024x1024 opaque RGB PNGs (colorType=2, no alpha) for light & dark modes
// plus matching SVG favicons, ensuring every Disposabl app has a personalized icon
// on web, iOS, Android, macOS, Linux, and Windows without null-icon workarounds.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

const PNG_SIZE = 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const TAU = Math.PI * 2;

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  return c;
});

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Encode an opaque 8-bit RGB PNG (colorType=2, no alpha, Sub scanline filter). */
export function encodeRgbPng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    const rowIn = y * stride;
    raw[rowOut] = 1; // Sub filter compresses smooth gradients cleanly
    raw[rowOut + 1] = rgb[rowIn];
    raw[rowOut + 2] = rgb[rowIn + 1];
    raw[rowOut + 3] = rgb[rowIn + 2];
    for (let i = 3; i < stride; i++) {
      raw[rowOut + 1 + i] = (rgb[rowIn + i] - rgb[rowIn + i - 3]) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB (opaque)
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function hexToRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Curated studio palettes with verified WCAG contrast for light and dark launcher tiles.
export const PALETTES = [
  { name: 'terracotta', lightTop: '#E26441', lightBot: '#B63D22', lightGlow: '#FFA88A', lightFg: '#FFF8F4', darkTop: '#241410', darkBot: '#150B09', darkGlow: '#52281D', darkFg: '#FF8663' },
  { name: 'cobalt',     lightTop: '#2D60D8', lightBot: '#1B3B96', lightGlow: '#7CA5FF', lightFg: '#F5F8FF', darkTop: '#10182E', darkBot: '#090E1C', darkGlow: '#20356B', darkFg: '#7AA6FF' },
  { name: 'emerald',    lightTop: '#218B64', lightBot: '#125B41', lightGlow: '#6DE2B6', lightFg: '#F3FFF9', darkTop: '#0D211A', darkBot: '#07130F', darkGlow: '#1A4A38', darkFg: '#5BE0AE' },
  { name: 'violet',     lightTop: '#7647CC', lightBot: '#4E2899', lightGlow: '#BC9CFF', lightFg: '#FAF7FF', darkTop: '#1A112E', darkBot: '#0F0A1C', darkGlow: '#392266', darkFg: '#BA94FF' },
  { name: 'slate',      lightTop: '#2D3748', lightBot: '#141923', lightGlow: '#6B7D99', lightFg: '#F8FAFC', darkTop: '#181E29', darkBot: '#0C1017', darkGlow: '#334057', darkFg: '#E2E8F0' },
  { name: 'amber',      lightTop: '#DC8218', lightBot: '#A85808', lightGlow: '#FFC978', lightFg: '#FFFBF2', darkTop: '#261808', darkBot: '#160E04', darkGlow: '#57350E', darkFg: '#FFBA52' },
  { name: 'crimson',    lightTop: '#D43554', lightBot: '#991D37', lightGlow: '#FF8DA2', lightFg: '#FFF6F8', darkTop: '#280E14', darkBot: '#17080B', darkGlow: '#5C1C2B', darkFg: '#FF7591' },
  { name: 'teal',       lightTop: '#168596', lightBot: '#0D5868', lightGlow: '#6EE2F2', lightFg: '#F2FEFF', darkTop: '#0A2026', darkBot: '#061317', darkGlow: '#174854', darkFg: '#58D9EB' },
  { name: 'indigo',     lightTop: '#4A51C8', lightBot: '#2D328F', lightGlow: '#999EFF', lightFg: '#F6F7FF', darkTop: '#131530', darkBot: '#0B0C1F', darkGlow: '#2A2F6E', darkFg: '#8F95FF' },
  { name: 'olive',      lightTop: '#627F37', lightBot: '#415821', lightGlow: '#B2D47D', lightFg: '#F9FCF4', darkTop: '#18200E', darkBot: '#0E1308', darkGlow: '#364A1D', darkFg: '#AED474' },
  { name: 'bronze',     lightTop: '#8A563C', lightBot: '#5C3522', lightGlow: '#DEAA8E', lightFg: '#FFF9F5', darkTop: '#21150F', darkBot: '#130C08', darkGlow: '#4D2F21', darkFg: '#E2A686' },
  { name: 'cerulean',   lightTop: '#1D82CC', lightBot: '#115892', lightGlow: '#7BC9FF', lightFg: '#F4FAFF', darkTop: '#0C1D2B', darkBot: '#07111A', darkGlow: '#193E5E', darkFg: '#66BDFF' },
];

/** Extract 1–2 uppercase alphanumeric monogram characters from an app name. */
export function extractMonogram(appName) {
  const cleaned = String(appName ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  if (words.length === 1) {
    return words[0][0].toUpperCase();
  }
  return 'A';
}

// Geometric vector stroke glyphs in normalized [0..0.72] x [0..1] box.
// Primitives:
//   ['L', x1, y1, x2, y2]                  -> line segment
//   ['A', cx, cy, r, a0Deg, a1Deg]         -> circular arc sweeping clockwise from a0 to a1 (screen coords: 0=right, 90=down)
const GLYPHS = {
  A: [['L', 0.36, 0.04, 0.04, 0.96], ['L', 0.36, 0.04, 0.68, 0.96], ['L', 0.16, 0.66, 0.56, 0.66]],
  B: [['L', 0.08, 0.04, 0.08, 0.96], ['L', 0.08, 0.04, 0.40, 0.04], ['L', 0.08, 0.48, 0.42, 0.48], ['L', 0.08, 0.96, 0.42, 0.96], ['A', 0.40, 0.26, 0.22, -90, 90], ['A', 0.42, 0.72, 0.24, -90, 90]],
  C: [['A', 0.38, 0.36, 0.32, 180, 322], ['L', 0.06, 0.36, 0.06, 0.64], ['A', 0.38, 0.64, 0.32, 38, 180]],
  D: [['L', 0.08, 0.04, 0.08, 0.96], ['L', 0.08, 0.04, 0.34, 0.04], ['L', 0.08, 0.96, 0.34, 0.96], ['A', 0.34, 0.38, 0.34, -90, 0], ['L', 0.68, 0.38, 0.68, 0.62], ['A', 0.34, 0.62, 0.34, 0, 90]],
  E: [['L', 0.10, 0.04, 0.10, 0.96], ['L', 0.10, 0.04, 0.64, 0.04], ['L', 0.10, 0.49, 0.56, 0.49], ['L', 0.10, 0.96, 0.64, 0.96]],
  F: [['L', 0.12, 0.04, 0.12, 0.96], ['L', 0.12, 0.04, 0.64, 0.04], ['L', 0.12, 0.50, 0.54, 0.50]],
  G: [['A', 0.38, 0.36, 0.32, 180, 325], ['L', 0.06, 0.36, 0.06, 0.64], ['A', 0.38, 0.64, 0.32, 0, 180], ['L', 0.70, 0.64, 0.70, 0.52], ['L', 0.42, 0.52, 0.70, 0.52]],
  H: [['L', 0.08, 0.04, 0.08, 0.96], ['L', 0.64, 0.04, 0.64, 0.96], ['L', 0.08, 0.49, 0.64, 0.49]],
  I: [['L', 0.36, 0.04, 0.36, 0.96], ['L', 0.18, 0.04, 0.54, 0.04], ['L', 0.18, 0.96, 0.54, 0.96]],
  J: [['L', 0.58, 0.04, 0.58, 0.68], ['A', 0.32, 0.68, 0.26, 0, 160]],
  K: [['L', 0.10, 0.04, 0.10, 0.96], ['L', 0.64, 0.04, 0.12, 0.54], ['L', 0.28, 0.42, 0.66, 0.96]],
  L: [['L', 0.12, 0.04, 0.12, 0.96], ['L', 0.12, 0.96, 0.64, 0.96]],
  M: [['L', 0.04, 0.96, 0.04, 0.04], ['L', 0.04, 0.04, 0.36, 0.60], ['L', 0.36, 0.60, 0.68, 0.04], ['L', 0.68, 0.04, 0.68, 0.96]],
  N: [['L', 0.08, 0.96, 0.08, 0.04], ['L', 0.08, 0.04, 0.64, 0.96], ['L', 0.64, 0.96, 0.64, 0.04]],
  O: [['A', 0.36, 0.35, 0.31, 180, 360], ['L', 0.05, 0.35, 0.05, 0.65], ['L', 0.67, 0.35, 0.67, 0.65], ['A', 0.36, 0.65, 0.31, 0, 180]],
  P: [['L', 0.10, 0.04, 0.10, 0.96], ['L', 0.10, 0.04, 0.40, 0.04], ['L', 0.10, 0.54, 0.40, 0.54], ['A', 0.40, 0.29, 0.25, -90, 90]],
  Q: [['A', 0.36, 0.35, 0.31, 180, 360], ['L', 0.05, 0.35, 0.05, 0.65], ['L', 0.67, 0.35, 0.67, 0.65], ['A', 0.36, 0.65, 0.31, 0, 180], ['L', 0.46, 0.72, 0.70, 0.98]],
  R: [['L', 0.10, 0.04, 0.10, 0.96], ['L', 0.10, 0.04, 0.40, 0.04], ['L', 0.10, 0.54, 0.40, 0.54], ['A', 0.40, 0.29, 0.25, -90, 90], ['L', 0.40, 0.54, 0.66, 0.96]],
  S: [['A', 0.36, 0.28, 0.22, 90, 325], ['A', 0.36, 0.72, 0.22, -90, 145]],
  T: [['L', 0.04, 0.04, 0.68, 0.04], ['L', 0.36, 0.04, 0.36, 0.96]],
  U: [['L', 0.08, 0.04, 0.08, 0.68], ['L', 0.64, 0.04, 0.64, 0.68], ['A', 0.36, 0.68, 0.28, 0, 180]],
  V: [['L', 0.04, 0.04, 0.36, 0.96], ['L', 0.36, 0.96, 0.68, 0.04]],
  W: [['L', 0.02, 0.04, 0.18, 0.96], ['L', 0.18, 0.96, 0.36, 0.36], ['L', 0.36, 0.36, 0.54, 0.96], ['L', 0.54, 0.96, 0.70, 0.04]],
  X: [['L', 0.08, 0.04, 0.64, 0.96], ['L', 0.64, 0.04, 0.08, 0.96]],
  Y: [['L', 0.06, 0.04, 0.36, 0.52], ['L', 0.66, 0.04, 0.36, 0.52], ['L', 0.36, 0.52, 0.36, 0.96]],
  Z: [['L', 0.08, 0.04, 0.64, 0.04], ['L', 0.64, 0.04, 0.08, 0.96], ['L', 0.08, 0.96, 0.64, 0.96]],
  0: [['A', 0.36, 0.34, 0.30, 180, 360], ['L', 0.06, 0.34, 0.06, 0.66], ['L', 0.66, 0.34, 0.66, 0.66], ['A', 0.36, 0.66, 0.30, 0, 180], ['L', 0.18, 0.74, 0.54, 0.26]],
  1: [['L', 0.38, 0.04, 0.38, 0.96], ['L', 0.18, 0.20, 0.38, 0.04], ['L', 0.16, 0.96, 0.60, 0.96]],
  2: [['A', 0.36, 0.28, 0.24, 195, 395], ['L', 0.56, 0.42, 0.08, 0.96], ['L', 0.08, 0.96, 0.64, 0.96]],
  3: [['A', 0.36, 0.28, 0.22, 210, 450], ['A', 0.36, 0.72, 0.22, -90, 150]],
  4: [['L', 0.52, 0.04, 0.52, 0.96], ['L', 0.52, 0.04, 0.06, 0.68], ['L', 0.06, 0.68, 0.66, 0.68]],
  5: [['L', 0.60, 0.04, 0.14, 0.04], ['L', 0.14, 0.04, 0.12, 0.46], ['L', 0.12, 0.46, 0.38, 0.46], ['A', 0.38, 0.71, 0.25, -90, 150]],
  6: [['A', 0.38, 0.32, 0.28, 180, 325], ['L', 0.10, 0.32, 0.10, 0.70], ['A', 0.36, 0.70, 0.26, 0, 360]],
  7: [['L', 0.08, 0.04, 0.64, 0.04], ['L', 0.64, 0.04, 0.24, 0.96]],
  8: [['A', 0.36, 0.26, 0.22, 0, 360], ['A', 0.36, 0.72, 0.24, 0, 360]],
  9: [['A', 0.36, 0.30, 0.26, 0, 360], ['L', 0.62, 0.30, 0.62, 0.68], ['A', 0.34, 0.68, 0.28, 0, 145]],
};

function normAngle(rad) {
  let a = rad % TAU;
  if (a < 0) a += TAU;
  return a;
}

function compileMonogramPrimitives(monogram) {
  const chars = [...monogram].filter((c) => GLYPHS[c]);
  const letters = chars.length ? chars : ['A'];
  const isPair = letters.length >= 2;
  const glyphW = 0.72;
  const gap = 0.20;
  const scale = isPair ? 0.34 : 0.46;
  const strokeHalf = isPair ? 0.036 : 0.046;
  const totalW = (isPair ? (glyphW * 2 + gap) : glyphW) * scale;
  const startX = 0.5 - totalW / 2;
  const startY = 0.5 - scale / 2;

  const prims = [];
  for (let i = 0; i < Math.min(2, letters.length); i++) {
    const ox = startX + i * (glyphW + gap) * scale;
    const oy = startY;
    for (const p of GLYPHS[letters[i]]) {
      if (p[0] === 'L') {
        const x1 = ox + p[1] * scale;
        const y1 = oy + p[2] * scale;
        const x2 = ox + p[3] * scale;
        const y2 = oy + p[4] * scale;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len2 = dx * dx + dy * dy || 1e-9;
        prims.push({ type: 'L', x1, y1, x2, y2, dx, dy, invLen2: 1 / len2 });
      } else {
        const cx = ox + p[1] * scale;
        const cy = oy + p[2] * scale;
        const r = p[3] * scale;
        const a0 = (p[4] * Math.PI) / 180;
        const a1 = (p[5] * Math.PI) / 180;
        const sweep = a1 - a0;
        const startA = normAngle(a0);
        const sx = cx + Math.cos(a0) * r;
        const sy = cy + Math.sin(a0) * r;
        const ex = cx + Math.cos(a1) * r;
        const ey = cy + Math.sin(a1) * r;
        prims.push({ type: 'A', cx, cy, r, a0, a1, startA, sweep, full: sweep >= TAU - 1e-4, sx, sy, ex, ey });
      }
    }
  }
  return { prims, strokeHalf };
}

function monogramDistance(x, y, prims) {
  let minD = 1e9;
  for (let i = 0; i < prims.length; i++) {
    const p = prims[i];
    let d;
    if (p.type === 'L') {
      let t = ((x - p.x1) * p.dx + (y - p.y1) * p.dy) * p.invLen2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = p.x1 + t * p.dx - x;
      const py = p.y1 + t * p.dy - y;
      d = Math.hypot(px, py);
    } else {
      const dx = x - p.cx;
      const dy = y - p.cy;
      if (p.full) {
        d = Math.abs(Math.hypot(dx, dy) - p.r);
      } else {
        const rel = normAngle(Math.atan2(dy, dx) - p.startA);
        if (rel <= p.sweep) {
          d = Math.abs(Math.hypot(dx, dy) - p.r);
        } else {
          d = Math.min(Math.hypot(x - p.sx, y - p.sy), Math.hypot(x - p.ex, y - p.ey));
        }
      }
    }
    if (d < minD) minD = d;
  }
  return minD;
}

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;
}

function renderIconPng(monogram, palette, motif, dark) {
  const size = PNG_SIZE;
  const inv = 1 / size;
  const rgb = new Uint8Array(size * size * 3);

  const top = hexToRgb(dark ? palette.darkTop : palette.lightTop);
  const bot = hexToRgb(dark ? palette.darkBot : palette.lightBot);
  const glow = hexToRgb(dark ? palette.darkGlow : palette.lightGlow);
  const fg = hexToRgb(dark ? palette.darkFg : palette.lightFg);

  const { prims, strokeHalf } = compileMonogramPrimitives(monogram);
  const aa = 1.6 * inv;

  // Tight bounding box around the monogram + shadow to avoid SDF calls on background pixels.
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const p of prims) {
    if (p.type === 'L') {
      if (p.x1 < minX) minX = p.x1;
      if (p.x2 < minX) minX = p.x2;
      if (p.x1 > maxX) maxX = p.x1;
      if (p.x2 > maxX) maxX = p.x2;
      if (p.y1 < minY) minY = p.y1;
      if (p.y2 < minY) minY = p.y2;
      if (p.y1 > maxY) maxY = p.y1;
      if (p.y2 > maxY) maxY = p.y2;
    } else {
      if (p.cx - p.r < minX) minX = p.cx - p.r;
      if (p.cx + p.r > maxX) maxX = p.cx + p.r;
      if (p.cy - p.r < minY) minY = p.cy - p.r;
      if (p.cy + p.r > maxY) maxY = p.cy + p.r;
    }
  }
  const pad = strokeHalf + 0.08;
  const bx0 = minX - pad, bx1 = maxX + pad, by0 = minY - pad, by1 = maxY + pad + 0.03;

  let offset = 0;
  for (let py = 0; py < size; py++) {
    const y = (py + 0.5) * inv;
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) * inv;

      // Smooth diagonal studio gradient
      const g = Math.max(0, Math.min(1, x * 0.35 + y * 0.65));
      let r = top[0] + (bot[0] - top[0]) * g;
      let gr = top[1] + (bot[1] - top[1]) * g;
      let b = top[2] + (bot[2] - top[2]) * g;

      // Soft top-left studio glow
      const gx = x - 0.22;
      const gy = y - 0.16;
      const glowDist2 = gx * gx + gy * gy;
      if (glowDist2 < 0.72) {
        const w = (1 - glowDist2 / 0.72);
        const k = w * w * (dark ? 0.55 : 0.32);
        r += (glow[0] - r) * k;
        gr += (glow[1] - gr) * k;
        b += (glow[2] - b) * k;
      }

      // Subtle architectural motif (low-contrast, calm)
      let m = 0;
      if (motif === 0) {
        // Concentric soft corner arc in bottom-right
        const cd = Math.abs(Math.hypot(x - 0.88, y - 0.88) - 0.52);
        if (cd < 0.09) m = (1 - cd / 0.09) * (dark ? 0.10 : 0.08);
      } else if (motif === 1) {
        // Subtle center halo ring
        const cd = Math.abs(Math.hypot(x - 0.5, y - 0.5) - 0.40);
        if (cd < 0.012) m = (1 - cd / 0.012) * (dark ? 0.12 : 0.10);
      } else {
        // Quiet diagonal satin highlight plane
        const plane = x * 0.7 - y * 0.7 + 0.12;
        if (plane > 0) m = Math.min(1, plane * 1.4) * (dark ? 0.08 : 0.07);
      }
      if (m > 0) {
        r += (255 - r) * m;
        gr += (255 - gr) * m;
        b += (255 - b) * m;
      }

      // Monogram + soft drop shadow
      if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) {
        const dShadow = monogramDistance(x, y - 0.016, prims) - strokeHalf;
        if (dShadow < 0.045) {
          const st = Math.max(0, 1 - Math.max(0, dShadow) / 0.045);
          const sa = st * st * (dark ? 0.35 : 0.22);
          r *= (1 - sa);
          gr *= (1 - sa);
          b *= (1 - sa);
        }

        const d = monogramDistance(x, y, prims) - strokeHalf;
        if (d < aa) {
          const alpha = d <= -aa ? 1 : (aa - d) / (2 * aa);
          r += (fg[0] - r) * alpha;
          gr += (fg[1] - gr) * alpha;
          b += (fg[2] - b) * alpha;
        }
      }

      rgb[offset++] = clampByte(r);
      rgb[offset++] = clampByte(gr);
      rgb[offset++] = clampByte(b);
    }
  }

  return encodeRgbPng(size, size, rgb);
}

function renderIconSvg(monogram, palette, motif, dark) {
  const S = 512;
  const { prims, strokeHalf } = compileMonogramPrimitives(monogram);
  const top = dark ? palette.darkTop : palette.lightTop;
  const bot = dark ? palette.darkBot : palette.lightBot;
  const glow = dark ? palette.darkGlow : palette.lightGlow;
  const fg = dark ? palette.darkFg : palette.lightFg;
  const fmt = (n) => (n * S).toFixed(1);
  const strokeW = (strokeHalf * 2 * S).toFixed(1);

  const paths = prims.map((p) => {
    if (p.type === 'L') {
      return `M${fmt(p.x1)} ${fmt(p.y1)} L${fmt(p.x2)} ${fmt(p.y2)}`;
    }
    if (p.full) {
      const r = (p.r * S).toFixed(1);
      return `M${fmt(p.cx - p.r)} ${fmt(p.cy)} A${r} ${r} 0 1 1 ${fmt(p.cx + p.r)} ${fmt(p.cy)} A${r} ${r} 0 1 1 ${fmt(p.cx - p.r)} ${fmt(p.cy)}`;
    }
    const r = (p.r * S).toFixed(1);
    const largeArc = p.sweep > Math.PI ? 1 : 0;
    return `M${fmt(p.sx)} ${fmt(p.sy)} A${r} ${r} 0 ${largeArc} 1 ${fmt(p.ex)} ${fmt(p.ey)}`;
  }).join(' ');

  const motifEl = motif === 0
    ? `<circle cx="450" cy="450" r="266" fill="none" stroke="#ffffff" stroke-opacity="${dark ? '0.07' : '0.09'}" stroke-width="52"/>`
    : motif === 1
      ? `<circle cx="256" cy="256" r="205" fill="none" stroke="#ffffff" stroke-opacity="${dark ? '0.10' : '0.12'}" stroke-width="8"/>`
      : `<polygon points="180,0 512,0 512,332" fill="#ffffff" fill-opacity="${dark ? '0.06' : '0.08'}"/>`;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">`,
    `  <defs>`,
    `    <linearGradient id="bg" x1="15%" y1="0%" x2="85%" y2="100%">`,
    `      <stop offset="0%" stop-color="${top}"/>`,
    `      <stop offset="100%" stop-color="${bot}"/>`,
    `    </linearGradient>`,
    `    <radialGradient id="glow" cx="22%" cy="16%" r="72%">`,
    `      <stop offset="0%" stop-color="${glow}" stop-opacity="${dark ? '0.52' : '0.32'}"/>`,
    `      <stop offset="100%" stop-color="${glow}" stop-opacity="0"/>`,
    `    </radialGradient>`,
    `    <clipPath id="tile"><rect width="512" height="512" rx="112"/></clipPath>`,
    `  </defs>`,
    `  <g clip-path="url(#tile)">`,
    `    <rect width="512" height="512" fill="url(#bg)"/>`,
    `    <rect width="512" height="512" fill="url(#glow)"/>`,
    `    ${motifEl}`,
    `    <path d="${paths}" fill="none" stroke="#000000" stroke-opacity="${dark ? '0.30' : '0.18'}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round" transform="translate(0 8)"/>`,
    `    <path d="${paths}" fill="none" stroke="${fg}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round"/>`,
    `  </g>`,
    `</svg>`,
    '',
  ].join('\n');
}

/** Deterministically generate light & dark 1024x1024 opaque RGB PNGs and SVG favicons for an app. */
export function generateAppIconSet(appName, seed = appName) {
  const key = String(seed || appName || 'disposabl-app').trim().toLowerCase();
  const digest = createHash('sha256').update(`disposabl-app-icon-v1:${key}`).digest();
  const palette = PALETTES[digest[0] % PALETTES.length];
  const motif = digest[1] % 3;
  const monogram = extractMonogram(appName || seed);

  return {
    monogram,
    palette: palette.name,
    lightPng: renderIconPng(monogram, palette, motif, false),
    darkPng: renderIconPng(monogram, palette, motif, true),
    lightSvg: renderIconSvg(monogram, palette, motif, false),
    darkSvg: renderIconSvg(monogram, palette, motif, true),
  };
}

/** Write personalized icon PNGs and SVGs into `appDir/assets/` and update `manifest` icon lists if given. */
export function writePersonalizedAppIcons(appDir, appName, { manifest = null, seed = appName, removeStarterSvgs = false } = {}) {
  const assetsDir = resolve(appDir, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  const set = generateAppIconSet(appName, seed);

  writeFileSync(resolve(assetsDir, 'icon.png'), set.lightPng);
  writeFileSync(resolve(assetsDir, 'icon-dark.png'), set.darkPng);
  writeFileSync(resolve(assetsDir, 'icon-light.svg'), set.lightSvg);
  writeFileSync(resolve(assetsDir, 'icon-dark.svg'), set.darkSvg);

  if (removeStarterSvgs) {
    rmSync(resolve(assetsDir, 'disposabl-light.svg'), { force: true });
    rmSync(resolve(assetsDir, 'disposabl-dark.svg'), { force: true });
  }

  const icons = [
    { src: 'assets/icon.png', type: 'image/png', sizes: `${PNG_SIZE}x${PNG_SIZE}`, purpose: 'any' },
    { src: 'assets/icon-light.svg', type: 'image/svg+xml', sizes: 'any' },
  ];
  const darkIcons = [
    { src: 'assets/icon-dark.png', type: 'image/png', sizes: `${PNG_SIZE}x${PNG_SIZE}` },
    { src: 'assets/icon-dark.svg', type: 'image/svg+xml', sizes: 'any' },
  ];

  if (manifest) {
    manifest.icons = icons;
    manifest.color_scheme_dark = { ...(manifest.color_scheme_dark ?? {}), icons: darkIcons };
  }

  return { ...set, icons, darkIcons };
}

function isValidSquarePng(filePath, minSize = 256) {
  if (!existsSync(filePath)) return false;
  const buf = readFileSync(filePath);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE) || buf.toString('latin1', 12, 16) !== 'IHDR') {
    return false;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width === height && width >= minSize;
}

function hasUsablePngIcon(entries, appDir) {
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => {
    if (typeof entry?.src !== 'string' || !entry.src.startsWith('assets/')) return false;
    const purposes = String(entry.purpose ?? 'any').split(/\s+/).filter(Boolean);
    if (!purposes.includes('any') && !purposes.includes('maskable')) return false;
    return isValidSquarePng(resolve(appDir, entry.src), 1);
  });
}

/**
 * Ensure `appDir/app.json` declares a valid >=256px square PNG icon under `assets/`.
 * If missing (e.g., an app omitted `icons` or declared SVG-only icons), deterministically
 * generates a personalized light/dark icon set from the app's name/id and updates `app.json`.
 */
export function ensureAppIcons(appDir) {
  const manifestPath = resolve(appDir, 'app.json');
  if (!existsSync(manifestPath)) return { generated: false, manifest: null };
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (hasUsablePngIcon(manifest.icons, appDir)) {
    return { generated: false, manifest };
  }

  const appName = manifest.name || manifest.short_name || manifest.app?.name || manifest.id || 'App';
  const seed = manifest.id || appName;
  const assetsDir = resolve(appDir, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  const set = generateAppIconSet(appName, seed);

  const lightSrc = existsSync(resolve(assetsDir, 'icon.png')) ? 'assets/generated-icon.png' : 'assets/icon.png';
  writeFileSync(resolve(appDir, lightSrc), set.lightPng);
  const existingIcons = Array.isArray(manifest.icons) ? manifest.icons : [];
  manifest.icons = [
    { src: lightSrc, type: 'image/png', sizes: `${PNG_SIZE}x${PNG_SIZE}`, purpose: 'any' },
    ...existingIcons.filter((e) => e?.src !== lightSrc),
  ];

  const existingDark = Array.isArray(manifest.color_scheme_dark?.icons) ? manifest.color_scheme_dark.icons : [];
  if (!hasUsablePngIcon(existingDark, appDir)) {
    const darkSrc = existsSync(resolve(assetsDir, 'icon-dark.png')) ? 'assets/generated-icon-dark.png' : 'assets/icon-dark.png';
    writeFileSync(resolve(appDir, darkSrc), set.darkPng);
    manifest.color_scheme_dark = {
      ...(manifest.color_scheme_dark ?? {}),
      icons: [
        { src: darkSrc, type: 'image/png', sizes: `${PNG_SIZE}x${PNG_SIZE}` },
        ...existingDark.filter((e) => e?.src !== darkSrc),
      ],
    };
  }

  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.error(`Generated personalized app icon (${set.monogram}, ${set.palette}) at ${lightSrc}`);
  return { generated: true, manifest, lightSrc, monogram: set.monogram, palette: set.palette };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  if (args[0] === '--ensure') {
    const dir = args[1] ?? process.cwd();
    ensureAppIcons(resolve(dir));
  } else {
    console.error('Usage: app-icon-gen.mjs --ensure <app-dir>');
    process.exit(2);
  }
}
