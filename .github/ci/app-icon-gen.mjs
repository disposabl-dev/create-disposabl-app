#!/usr/bin/env node
// Deterministic personalized app icon generator: 1024x1024 opaque RGB PNGs (colorType=2) + SVG favicons.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

const PNG_SIZE = 1024, PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), TAU = Math.PI * 2;
const CRC = new Int32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = (n & 1) ? (0xedb88320 ^ (n >>> 1)) : (n >>> 1); return n; });
const crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const hexRgb = (h) => { const n = Number.parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const normA = (a) => ((a % TAU) + TAU) % TAU;
const clamp = (v) => v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;

function pngChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodeRgbPng(width, height, rgb) {
  const stride = width * 3, raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1), r = y * stride;
    raw[o] = 1; raw[o + 1] = rgb[r]; raw[o + 2] = rgb[r + 1]; raw[o + 3] = rgb[r + 2];
    for (let i = 3; i < stride; i++) raw[o + 1 + i] = (rgb[r + i] - rgb[r + i - 3]) & 255;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 6 })), pngChunk('IEND', Buffer.alloc(0))]);
}

export const PALETTES = [
  ['terracotta', '#E26441', '#B63D22', '#FFA88A', '#FFF8F4', '#241410', '#150B09', '#52281D', '#FF8663'],
  ['cobalt',     '#2D60D8', '#1B3B96', '#7CA5FF', '#F5F8FF', '#10182E', '#090E1C', '#20356B', '#7AA6FF'],
  ['emerald',    '#218B64', '#125B41', '#6DE2B6', '#F3FFF9', '#0D211A', '#07130F', '#1A4A38', '#5BE0AE'],
  ['violet',     '#7647CC', '#4E2899', '#BC9CFF', '#FAF7FF', '#1A112E', '#0F0A1C', '#392266', '#BA94FF'],
  ['slate',      '#2D3748', '#141923', '#6B7D99', '#F8FAFC', '#181E29', '#0C1017', '#334057', '#E2E8F0'],
  ['amber',      '#DC8218', '#A85808', '#FFC978', '#FFFBF2', '#261808', '#160E04', '#57350E', '#FFBA52'],
  ['crimson',    '#D43554', '#991D37', '#FF8DA2', '#FFF6F8', '#280E14', '#17080B', '#5C1C2B', '#FF7591'],
  ['teal',       '#168596', '#0D5868', '#6EE2F2', '#F2FEFF', '#0A2026', '#061317', '#174854', '#58D9EB'],
  ['indigo',     '#4A51C8', '#2D328F', '#999EFF', '#F6F7FF', '#131530', '#0B0C1F', '#2A2F6E', '#8F95FF'],
  ['olive',      '#627F37', '#415821', '#B2D47D', '#F9FCF4', '#18200E', '#0E1308', '#364A1D', '#AED474'],
  ['bronze',     '#8A563C', '#5C3522', '#DEAA8E', '#FFF9F5', '#21150F', '#130C08', '#4D2F21', '#E2A686'],
  ['cerulean',   '#1D82CC', '#115892', '#7BC9FF', '#F4FAFF', '#0C1D2B', '#07111A', '#193E5E', '#66BDFF'],
].map(([name, lightTop, lightBot, lightGlow, lightFg, darkTop, darkBot, darkGlow, darkFg]) =>
  ({ name, lightTop, lightBot, lightGlow, lightFg, darkTop, darkBot, darkGlow, darkFg }));

export function extractMonogram(appName) {
  const w = String(appName ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  return (w.length >= 2 ? w[0][0] + w[1][0] : w[0]?.[0] || 'A').toUpperCase();
}

// Compact vector glyphs in [0..72]x[0..100] hundredths: Lx1,y1,x2,y2 | Acx,cy,r,a0Deg,a1Deg.
const GLYPHS = {
  A: 'L36,4,4,96;L36,4,68,96;L16,66,56,66', B: 'L8,4,8,96;L8,4,40,4;L8,48,42,48;L8,96,42,96;A40,26,22,-90,90;A42,72,24,-90,90',
  C: 'A38,36,32,180,322;L6,36,6,64;A38,64,32,38,180', D: 'L8,4,8,96;L8,4,34,4;L8,96,34,96;A34,38,34,-90,0;L68,38,68,62;A34,62,34,0,90',
  E: 'L10,4,10,96;L10,4,64,4;L10,49,56,49;L10,96,64,96', F: 'L12,4,12,96;L12,4,64,4;L12,50,54,50',
  G: 'A38,36,32,180,325;L6,36,6,64;A38,64,32,0,180;L70,64,70,52;L42,52,70,52', H: 'L8,4,8,96;L64,4,64,96;L8,49,64,49',
  I: 'L36,4,36,96;L18,4,54,4;L18,96,54,96', J: 'L58,4,58,68;A32,68,26,0,160', K: 'L10,4,10,96;L64,4,12,54;L28,42,66,96',
  L: 'L12,4,12,96;L12,96,64,96', M: 'L4,96,4,4;L4,4,36,60;L36,60,68,4;L68,4,68,96', N: 'L8,96,8,4;L8,4,64,96;L64,96,64,4',
  O: 'A36,35,31,180,360;L5,35,5,65;L67,35,67,65;A36,65,31,0,180', P: 'L10,4,10,96;L10,4,40,4;L10,54,40,54;A40,29,25,-90,90',
  Q: 'A36,35,31,180,360;L5,35,5,65;L67,35,67,65;A36,65,31,0,180;L46,72,70,98', R: 'L10,4,10,96;L10,4,40,4;L10,54,40,54;A40,29,25,-90,90;L40,54,66,96',
  S: 'A36,28,22,90,325;A36,72,22,-90,145', T: 'L4,4,68,4;L36,4,36,96', U: 'L8,4,8,68;L64,4,64,68;A36,68,28,0,180',
  V: 'L4,4,36,96;L36,96,68,4', W: 'L2,4,18,96;L18,96,36,36;L36,36,54,96;L54,96,70,4', X: 'L8,4,64,96;L64,4,8,96',
  Y: 'L6,4,36,52;L66,4,36,52;L36,52,36,96', Z: 'L8,4,64,4;L64,4,8,96;L8,96,64,96',
  0: 'A36,34,30,180,360;L6,34,6,66;L66,34,66,66;A36,66,30,0,180;L18,74,54,26', 1: 'L38,4,38,96;L18,20,38,4;L16,96,60,96',
  2: 'A36,28,24,195,395;L56,42,8,96;L8,96,64,96', 3: 'A36,28,22,210,450;A36,72,22,-90,150', 4: 'L52,4,52,96;L52,4,6,68;L6,68,66,68',
  5: 'L60,4,14,4;L14,4,12,46;L12,46,38,46;A38,71,25,-90,150', 6: 'A38,32,28,180,325;L10,32,10,70;A36,70,26,0,360',
  7: 'L8,4,64,4;L64,4,24,96', 8: 'A36,26,22,0,360;A36,72,24,0,360', 9: 'A36,30,26,0,360;L62,30,62,68;A34,68,28,0,145',
};

function compileMonogram(monogram) {
  const found = [...monogram].filter((c) => GLYPHS[c]), chars = found.length ? found.slice(0, 2) : ['A'];
  const pair = chars.length >= 2, scale = pair ? 0.34 : 0.46, strokeHalf = pair ? 0.036 : 0.046;
  const startX = 0.5 - ((pair ? 1.64 : 0.72) * scale) / 2, oy = 0.5 - scale / 2, prims = [];
  chars.forEach((ch, i) => {
    const ox = startX + i * 0.92 * scale;
    for (const seg of GLYPHS[ch].split(';')) {
      const t = seg[0], v = seg.slice(1).split(',').map(Number);
      if (t === 'L') {
        const [x1, y1, x2, y2] = [ox + v[0] * 0.01 * scale, oy + v[1] * 0.01 * scale, ox + v[2] * 0.01 * scale, oy + v[3] * 0.01 * scale];
        const dx = x2 - x1, dy = y2 - y1;
        prims.push({ t, x1, y1, x2, y2, dx, dy, inv: 1 / (dx * dx + dy * dy || 1e-9) });
      } else {
        const cx = ox + v[0] * 0.01 * scale, cy = oy + v[1] * 0.01 * scale, r = v[2] * 0.01 * scale, a0 = v[3] * Math.PI / 180, a1 = v[4] * Math.PI / 180, sweep = a1 - a0;
        prims.push({ t, cx, cy, r, startA: normA(a0), sweep, full: sweep >= TAU - 1e-4, sx: cx + Math.cos(a0) * r, sy: cy + Math.sin(a0) * r, ex: cx + Math.cos(a1) * r, ey: cy + Math.sin(a1) * r });
      }
    }
  });
  return { prims, strokeHalf };
}

function monogramDist(x, y, prims) {
  let minD = 1e9;
  for (const p of prims) {
    let d;
    if (p.t === 'L') {
      const t = Math.max(0, Math.min(1, ((x - p.x1) * p.dx + (y - p.y1) * p.dy) * p.inv));
      d = Math.hypot(p.x1 + t * p.dx - x, p.y1 + t * p.dy - y);
    } else {
      const dx = x - p.cx, dy = y - p.cy;
      d = (p.full || normA(Math.atan2(dy, dx) - p.startA) <= p.sweep) ? Math.abs(Math.hypot(dx, dy) - p.r) : Math.min(Math.hypot(x - p.sx, y - p.sy), Math.hypot(x - p.ex, y - p.ey));
    }
    if (d < minD) minD = d;
  }
  return minD;
}

function renderIconPng(monogram, pal, motif, dark) {
  const size = PNG_SIZE, inv = 1 / size, rgb = new Uint8Array(size * size * 3), aa = 1.6 * inv;
  const [top, bot, glow, fg] = (dark ? [pal.darkTop, pal.darkBot, pal.darkGlow, pal.darkFg] : [pal.lightTop, pal.lightBot, pal.lightGlow, pal.lightFg]).map(hexRgb);
  const { prims, strokeHalf } = compileMonogram(monogram);
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const p of prims) {
    const [x0, x1, y0, y1] = p.t === 'L' ? [Math.min(p.x1, p.x2), Math.max(p.x1, p.x2), Math.min(p.y1, p.y2), Math.max(p.y1, p.y2)] : [p.cx - p.r, p.cx + p.r, p.cy - p.r, p.cy + p.r];
    minX = Math.min(minX, x0); maxX = Math.max(maxX, x1); minY = Math.min(minY, y0); maxY = Math.max(maxY, y1);
  }
  const pad = strokeHalf + 0.08, bx0 = minX - pad, bx1 = maxX + pad, by0 = minY - pad, by1 = maxY + pad + 0.03;
  for (let py = 0, o = 0; py < size; py++) {
    const y = (py + 0.5) * inv;
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) * inv, g = Math.max(0, Math.min(1, x * 0.35 + y * 0.65));
      let r = top[0] + (bot[0] - top[0]) * g, gr = top[1] + (bot[1] - top[1]) * g, b = top[2] + (bot[2] - top[2]) * g;
      const gd2 = (x - 0.22) ** 2 + (y - 0.16) ** 2;
      if (gd2 < 0.72) { const k = (1 - gd2 / 0.72) ** 2 * (dark ? 0.55 : 0.32); r += (glow[0] - r) * k; gr += (glow[1] - gr) * k; b += (glow[2] - b) * k; }
      let m = 0;
      if (motif === 0) { const cd = Math.abs(Math.hypot(x - 0.88, y - 0.88) - 0.52); if (cd < 0.09) m = (1 - cd / 0.09) * (dark ? 0.10 : 0.08); }
      else if (motif === 1) { const cd = Math.abs(Math.hypot(x - 0.5, y - 0.5) - 0.40); if (cd < 0.012) m = (1 - cd / 0.012) * (dark ? 0.12 : 0.10); }
      else { const pl = x * 0.7 - y * 0.7 + 0.12; if (pl > 0) m = Math.min(1, pl * 1.4) * (dark ? 0.08 : 0.07); }
      if (m > 0) { r += (255 - r) * m; gr += (255 - gr) * m; b += (255 - b) * m; }
      if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) {
        const ds = monogramDist(x, y - 0.016, prims) - strokeHalf;
        if (ds < 0.045) { const s = 1 - Math.max(0, 1 - Math.max(0, ds) / 0.045) ** 2 * (dark ? 0.35 : 0.22); r *= s; gr *= s; b *= s; }
        const d = monogramDist(x, y, prims) - strokeHalf;
        if (d < aa) { const a = d <= -aa ? 1 : (aa - d) / (2 * aa); r += (fg[0] - r) * a; gr += (fg[1] - gr) * a; b += (fg[2] - b) * a; }
      }
      rgb[o++] = clamp(r); rgb[o++] = clamp(gr); rgb[o++] = clamp(b);
    }
  }
  return encodeRgbPng(size, size, rgb);
}

function renderIconSvg(monogram, pal, motif, dark) {
  const S = 512, { prims, strokeHalf } = compileMonogram(monogram), fmt = (n) => (n * S).toFixed(1), sw = (strokeHalf * 2 * S).toFixed(1);
  const [top, bot, glow, fg] = dark ? [pal.darkTop, pal.darkBot, pal.darkGlow, pal.darkFg] : [pal.lightTop, pal.lightBot, pal.lightGlow, pal.lightFg];
  const paths = prims.map((p) => p.t === 'L' ? `M${fmt(p.x1)} ${fmt(p.y1)} L${fmt(p.x2)} ${fmt(p.y2)}`
    : p.full ? `M${fmt(p.cx - p.r)} ${fmt(p.cy)} A${fmt(p.r)} ${fmt(p.r)} 0 1 1 ${fmt(p.cx + p.r)} ${fmt(p.cy)} A${fmt(p.r)} ${fmt(p.r)} 0 1 1 ${fmt(p.cx - p.r)} ${fmt(p.cy)}`
    : `M${fmt(p.sx)} ${fmt(p.sy)} A${fmt(p.r)} ${fmt(p.r)} 0 ${p.sweep > Math.PI ? 1 : 0} 1 ${fmt(p.ex)} ${fmt(p.ey)}`).join(' ');
  const motifEl = motif === 0 ? `<circle cx="450" cy="450" r="266" fill="none" stroke="#ffffff" stroke-opacity="${dark ? '0.07' : '0.09'}" stroke-width="52"/>`
    : motif === 1 ? `<circle cx="256" cy="256" r="205" fill="none" stroke="#ffffff" stroke-opacity="${dark ? '0.10' : '0.12'}" stroke-width="8"/>`
    : `<polygon points="180,0 512,0 512,332" fill="#ffffff" fill-opacity="${dark ? '0.06' : '0.08'}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs><linearGradient id="bg" x1="15%" y1="0%" x2="85%" y2="100%"><stop offset="0%" stop-color="${top}"/><stop offset="100%" stop-color="${bot}"/></linearGradient><radialGradient id="glow" cx="22%" cy="16%" r="72%"><stop offset="0%" stop-color="${glow}" stop-opacity="${dark ? '0.52' : '0.32'}"/><stop offset="100%" stop-color="${glow}" stop-opacity="0"/></radialGradient><clipPath id="tile"><rect width="512" height="512" rx="112"/></clipPath></defs>
  <g clip-path="url(#tile)"><rect width="512" height="512" fill="url(#bg)"/><rect width="512" height="512" fill="url(#glow)"/>${motifEl}<path d="${paths}" fill="none" stroke="#000000" stroke-opacity="${dark ? '0.30' : '0.18'}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" transform="translate(0 8)"/><path d="${paths}" fill="none" stroke="${fg}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/></g>
</svg>\n`;
}

export function generateAppIconSet(appName, seed = appName) {
  const digest = createHash('sha256').update(`disposabl-app-icon-v1:${String(seed || appName || 'disposabl-app').trim().toLowerCase()}`).digest();
  const palette = PALETTES[digest[0] % PALETTES.length], motif = digest[1] % 3, monogram = extractMonogram(appName || seed);
  return { monogram, palette: palette.name, lightPng: renderIconPng(monogram, palette, motif, false), darkPng: renderIconPng(monogram, palette, motif, true), lightSvg: renderIconSvg(monogram, palette, motif, false), darkSvg: renderIconSvg(monogram, palette, motif, true) };
}

export function writePersonalizedAppIcons(appDir, appName, { manifest = null, seed = appName, removeStarterSvgs = false } = {}) {
  const assetsDir = resolve(appDir, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  const set = generateAppIconSet(appName, seed);
  for (const [f, d] of [['icon.png', set.lightPng], ['icon-dark.png', set.darkPng], ['icon-light.svg', set.lightSvg], ['icon-dark.svg', set.darkSvg]]) writeFileSync(resolve(assetsDir, f), d);
  if (removeStarterSvgs) for (const f of ['disposabl-light.svg', 'disposabl-dark.svg']) rmSync(resolve(assetsDir, f), { force: true });
  const icons = [{ src: 'assets/icon.png', type: 'image/png', sizes: `${PNG_SIZE}x${PNG_SIZE}`, purpose: 'any' }, { src: 'assets/icon-light.svg', type: 'image/svg+xml', sizes: 'any' }];
  const darkIcons = [{ src: 'assets/icon-dark.png', type: 'image/png', sizes: `${PNG_SIZE}x${PNG_SIZE}` }, { src: 'assets/icon-dark.svg', type: 'image/svg+xml', sizes: 'any' }];
  if (manifest) { manifest.icons = icons; manifest.color_scheme_dark = { ...(manifest.color_scheme_dark ?? {}), icons: darkIcons }; }
  return { ...set, icons, darkIcons };
}

function hasUsablePngIcon(entries, appDir) {
  return Array.isArray(entries) && entries.some((e) => {
    if (typeof e?.src !== 'string' || !e.src.startsWith('assets/')) return false;
    const p = String(e.purpose ?? 'any').split(/\s+/).filter(Boolean);
    if (!p.includes('any') && !p.includes('maskable')) return false;
    const f = resolve(appDir, e.src);
    if (!existsSync(f)) return false;
    const b = readFileSync(f);
    return b.length >= 24 && b.subarray(0, 8).equals(PNG_SIG) && b.toString('latin1', 12, 16) === 'IHDR' && b.readUInt32BE(16) === b.readUInt32BE(20) && b.readUInt32BE(16) >= 1;
  });
}

export function ensureAppIcons(appDir) {
  const manifestPath = resolve(appDir, 'app.json');
  if (!existsSync(manifestPath)) return { generated: false, manifest: null };
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (hasUsablePngIcon(manifest.icons, appDir)) return { generated: false, manifest };
  const appName = manifest.name || manifest.short_name || manifest.app?.name || manifest.id || 'App', assetsDir = resolve(appDir, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  const set = generateAppIconSet(appName, manifest.id || appName);
  const lightSrc = existsSync(resolve(assetsDir, 'icon.png')) ? 'assets/generated-icon.png' : 'assets/icon.png';
  writeFileSync(resolve(appDir, lightSrc), set.lightPng);
  manifest.icons = [{ src: lightSrc, type: 'image/png', sizes: `${PNG_SIZE}x${PNG_SIZE}`, purpose: 'any' }, ...(Array.isArray(manifest.icons) ? manifest.icons : []).filter((e) => e?.src !== lightSrc)];
  const existingDark = Array.isArray(manifest.color_scheme_dark?.icons) ? manifest.color_scheme_dark.icons : [];
  if (!hasUsablePngIcon(existingDark, appDir)) {
    const darkSrc = existsSync(resolve(assetsDir, 'icon-dark.png')) ? 'assets/generated-icon-dark.png' : 'assets/icon-dark.png';
    writeFileSync(resolve(appDir, darkSrc), set.darkPng);
    manifest.color_scheme_dark = { ...(manifest.color_scheme_dark ?? {}), icons: [{ src: darkSrc, type: 'image/png', sizes: `${PNG_SIZE}x${PNG_SIZE}` }, ...existingDark.filter((e) => e?.src !== darkSrc)] };
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.error(`Generated personalized app icon (${set.monogram}, ${set.palette}) at ${lightSrc}`);
  return { generated: true, manifest, lightSrc, monogram: set.monogram, palette: set.palette };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [flag, dir] = process.argv.slice(2);
  if (flag === '--ensure') ensureAppIcons(resolve(dir ?? process.cwd()));
  else { console.error('Usage: app-icon-gen.mjs --ensure <app-dir>'); process.exit(2); }
}
