import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

export interface OgPalette {
  bg: string;
  grid: string;
  card: string;
  cardBorder: string;
  hairline: string;
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  accent: string;
  accentSoft: string;
  accentInk: string;
  pillBg: string;
  pillBorder: string;
  shadow: string;
}

export interface OgBrandContext {
  appName: string;
  domain?: string;
  theme: "light" | "dark";
  accentColor: string;
  themeColor?: string;
  darkThemeColor?: string;
  iconPng?: Uint8Array;
  iconDarkPng?: Uint8Array;
}

export interface OgChangelogRow {
  title: string;
  dateLabel: string;
  shortDate: string;
  meta?: string;
}

export type OgCardSpec =
  | {
      kind: "home";
      title: string;
      description: string;
      platforms: readonly string[];
      pathLabel: string;
    }
  | {
      kind: "changelog";
      title: string;
      badge: string;
      latestDate?: string;
      rows: readonly OgChangelogRow[];
      footerLeft: string;
      pathLabel: string;
      fallbackSubtitle: string;
    }
  | {
      kind: "page";
      section: string;
      title: string;
      description: string;
      metaLeft?: string;
      pathLabel: string;
    };

let wasmReady: Promise<void> | null = null;
let cachedFonts: Uint8Array[] | null = null;

const kitRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(import.meta.url);

async function ensureResvg(): Promise<Uint8Array[]> {
  if (!wasmReady) {
    const wasmPath = req.resolve("@resvg/resvg-wasm/index_bg.wasm");
    wasmReady = initWasm(readFileSync(wasmPath));
  }
  await wasmReady;
  if (!cachedFonts) {
    const fontDir = join(kitRoot, "assets/fonts");
    const files = [
      "Inter-Regular.ttf",
      "Inter-SemiBold.ttf",
      "Inter-Bold.ttf",
      "JetBrainsMono-Regular.ttf",
    ];
    cachedFonts = files
      .map((f) => join(fontDir, f))
      .filter((p) => existsSync(p))
      .map((p) => new Uint8Array(readFileSync(p)));
  }
  return cachedFonts;
}

const escXml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

// Strip non-BMP symbols (emoji) that bundled Inter/JetBrains Mono do not cover to avoid tofu boxes.
const cleanText = (s: string) =>
  s
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0E}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();

const NARROW_CHARS = new Set("ilI1.,:;|!'`()[]{}tfjr ".split(""));
const WIDE_CHARS = new Set("mwMWGOQ@#%&".split(""));

function approxCharWidth(
  ch: string,
  fontSize: number,
  opts?: { mono?: boolean; bold?: boolean },
): number {
  if (opts?.mono) return fontSize * 0.64;
  const mult = opts?.bold ? 1.12 : 1.04;
  if (NARROW_CHARS.has(ch)) return fontSize * 0.34 * mult;
  if (WIDE_CHARS.has(ch)) return fontSize * 0.88 * mult;
  if (ch >= "A" && ch <= "Z") return fontSize * 0.72 * mult;
  return fontSize * 0.57 * mult;
}

function approxTextWidth(
  text: string,
  fontSize: number,
  opts?: { mono?: boolean; bold?: boolean },
): number {
  let total = 0;
  for (const ch of text) total += approxCharWidth(ch, fontSize, opts);
  return total;
}

export function truncateText(
  text: string,
  maxWidthPx: number,
  fontSize: number,
  opts?: { mono?: boolean; bold?: boolean },
): string {
  const cleaned = cleanText(text);
  if (!cleaned) return "";
  if (approxTextWidth(cleaned, fontSize, opts) <= maxWidthPx) return cleaned;
  const ellipsisW = approxTextWidth("…", fontSize, opts);
  let out = "";
  let width = 0;
  for (const ch of cleaned) {
    const cw = approxCharWidth(ch, fontSize, opts);
    if (width + cw + ellipsisW > maxWidthPx) break;
    out += ch;
    width += cw;
  }
  const trimmed = out.trimEnd();
  const lastSpace = trimmed.lastIndexOf(" ");
  const cut = lastSpace > trimmed.length * 0.65 ? trimmed.slice(0, lastSpace) : trimmed;
  return `${cut.replace(/[\s,.;:–-]+$/, "")}…`;
}

export function wrapText(
  text: string,
  maxWidthPx: number,
  fontSize: number,
  maxLines: number,
  opts?: { mono?: boolean; bold?: boolean },
): string[] {
  const cleaned = cleanText(text);
  if (!cleaned) return [];
  const words = cleaned.split(" ");
  const lines: string[] = [];
  let current = "";
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const candidate = current ? `${current} ${word}` : word;
    if (approxTextWidth(candidate, fontSize, opts) <= maxWidthPx) {
      current = candidate;
      continue;
    }
    if (!current) {
      lines.push(truncateText(word, maxWidthPx, fontSize, opts));
    } else if (lines.length === maxLines - 1) {
      lines.push(
        truncateText(`${current} ${words.slice(i).join(" ")}`, maxWidthPx, fontSize, opts),
      );
      return lines;
    } else {
      lines.push(current);
      current = word;
    }
    if (lines.length >= maxLines) return lines;
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}

function isHexColor(v: string | undefined): v is string {
  return Boolean(v && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim()));
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().slice(1);
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  const n = Number.parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

export function resolveOgPalette(brand: OgBrandContext): OgPalette {
  const accent = isHexColor(brand.accentColor) ? brand.accentColor : "#FF6B57";
  if (brand.theme === "dark") {
    const bg = isHexColor(brand.darkThemeColor) ? brand.darkThemeColor : "#0B0C0E";
    return {
      bg,
      grid: "rgba(248,245,239,0.045)",
      card: "#141519",
      cardBorder: "rgba(248,245,239,0.12)",
      hairline: "rgba(248,245,239,0.08)",
      ink: "#F8F5EF",
      inkSecondary: "#B4BAC6",
      inkMuted: "#848B98",
      accent,
      accentSoft: rgba(accent, 0.16),
      accentInk: accent,
      pillBg: "#1C1E24",
      pillBorder: "rgba(248,245,239,0.14)",
      shadow: "rgba(0,0,0,0.45)",
    };
  }
  const bg = isHexColor(brand.themeColor) ? brand.themeColor : "#F8F5EF";
  return {
    bg,
    grid: "rgba(16,26,50,0.045)",
    card: "#FFFFFF",
    cardBorder: "rgba(16,26,50,0.11)",
    hairline: "rgba(16,26,50,0.08)",
    ink: "#101A32",
    inkSecondary: "#3E4A5C",
    inkMuted: "#606B7B",
    accent,
    accentSoft: rgba(accent, 0.12),
    accentInk: "#B83022",
    pillBg: "#F3EFE7",
    pillBorder: "rgba(16,26,50,0.10)",
    shadow: "rgba(16,26,50,0.06)",
  };
}

function gridPatternSvg(palette: OgPalette): string {
  return `
  <defs>
    <pattern id="og-grid" width="48" height="48" patternUnits="userSpaceOnUse">
      <path d="M 48 0 L 0 0 0 48" fill="none" stroke="${palette.grid}" stroke-width="1"/>
    </pattern>
    <radialGradient id="og-glow" cx="88%" cy="10%" r="55%">
      <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.09"/>
      <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="${palette.bg}"/>
  <rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#og-grid)"/>
  <rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#og-glow)"/>`;
}

function pngDataUri(bytes: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

function brandMarkSvg(
  brand: OgBrandContext,
  palette: OgPalette,
  x: number,
  y: number,
  size: number,
): string {
  const iconBytes = brand.theme === "dark" ? (brand.iconDarkPng ?? brand.iconPng) : brand.iconPng;
  if (iconBytes) {
    const uri = pngDataUri(iconBytes);
    return `<image href="${uri}" x="${x}" y="${y}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid meet"/>`;
  }
  const initial = cleanText(brand.appName).slice(0, 1).toUpperCase() || "A";
  const r = Math.round(size * 0.24);
  return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}" fill="${palette.ink}"/>
  <text x="${x + size / 2}" y="${y + size * 0.68}" text-anchor="middle" font-family="Inter" font-size="${Math.round(size * 0.52)}" font-weight="700" fill="${palette.card}">${escXml(initial)}</text>`;
}

function pillSvg(opts: {
  x: number;
  y: number;
  label: string;
  bg: string;
  border: string;
  color: string;
  dotColor?: string;
  mono?: boolean;
  fontSize?: number;
  height?: number;
  alignRight?: boolean;
}): { svg: string; width: number } {
  const fontSize = opts.fontSize ?? 16;
  const height = opts.height ?? 36;
  const text = cleanText(opts.label);
  const textW = Math.ceil(approxTextWidth(text, fontSize, { mono: opts.mono, bold: !opts.mono }));
  const dotSpace = opts.dotColor ? 18 : 0;
  const padX = 16;
  const width = Math.max(66, textW + padX * 2 + dotSpace);
  const rx = Math.round(height / 2);
  const left = opts.alignRight ? opts.x - width : opts.x;
  const textY = opts.y + height / 2 + fontSize * 0.35;
  const family = opts.mono ? "JetBrains Mono" : "Inter";
  const weight = opts.mono ? 400 : 600;

  if (opts.dotColor) {
    const dotCx = left + padX + 4;
    const textX = left + padX + dotSpace;
    return {
      width,
      svg: `<rect x="${left}" y="${opts.y}" width="${width}" height="${height}" rx="${rx}" fill="${opts.bg}" stroke="${opts.border}" stroke-width="1"/>
      <circle cx="${dotCx}" cy="${opts.y + height / 2}" r="4.5" fill="${opts.dotColor}"/>
      <text x="${textX}" y="${textY}" font-family="${family}" font-size="${fontSize}" font-weight="${weight}" fill="${opts.color}">${escXml(text)}</text>`,
    };
  }
  return {
    width,
    svg: `<rect x="${left}" y="${opts.y}" width="${width}" height="${height}" rx="${rx}" fill="${opts.bg}" stroke="${opts.border}" stroke-width="1"/>
    <text x="${left + width / 2}" y="${textY}" text-anchor="middle" font-family="${family}" font-size="${fontSize}" font-weight="${weight}" fill="${opts.color}">${escXml(text)}</text>`,
  };
}

function buildChangelogCardSvg(
  brand: OgBrandContext,
  palette: OgPalette,
  spec: Extract<OgCardSpec, { kind: "changelog" }>,
): string {
  const appName = truncateText(brand.appName, 360, 26, { bold: true });
  const appNameW = Math.ceil(approxTextWidth(appName, 26, { bold: true }));
  const badge = pillSvg({
    x: 64 + 46 + 14 + appNameW + 18,
    y: 52,
    label: spec.badge,
    bg: palette.accentSoft,
    border: rgba(palette.accent, 0.25),
    color: brand.theme === "dark" ? palette.accent : palette.accentInk,
    dotColor: palette.accent,
    fontSize: 16,
    height: 36,
  });
  const datePill = spec.latestDate
    ? pillSvg({
        x: OG_WIDTH - 64,
        y: 52,
        label: spec.latestDate,
        bg: palette.card,
        border: palette.cardBorder,
        color: palette.inkSecondary,
        mono: true,
        fontSize: 16,
        height: 36,
        alignRight: true,
      }).svg
    : "";

  const cardX = 64;
  const cardY = 124;
  const cardW = OG_WIDTH - 128;
  const cardH = 414;
  const rows = spec.rows.slice(0, 3);

  let cardBody = "";
  if (rows.length > 0) {
    const rowH = Math.floor(cardH / rows.length);
    cardBody = rows
      .map((row, idx) => {
        const ry = cardY + idx * rowH;
        const divider =
          idx > 0
            ? `<line x1="${cardX + 36}" y1="${ry}" x2="${cardX + cardW - 36}" y2="${ry}" stroke="${palette.hairline}" stroke-width="1"/>`
            : "";
        const dateW = Math.ceil(approxTextWidth(row.shortDate, 19, { mono: true }));
        const titleMaxW = cardW - 64 - 36 - dateW - 56;
        const hasMeta = Boolean(row.meta);
        const titleSize = rows.length === 1 ? 32 : rows.length === 2 ? 27 : 24;
        const titleText = truncateText(row.title, titleMaxW, titleSize, { bold: true });
        const titleY = hasMeta ? ry + Math.round(rowH * 0.45) : ry + Math.round(rowH * 0.56);
        const dotY = titleY - Math.round(titleSize * 0.32);
        const dotColor = idx === 0 ? palette.accent : palette.inkMuted;
        const metaLine = hasMeta
          ? `<text x="${cardX + 64}" y="${titleY + 31}" font-family="Inter" font-size="18" font-weight="400" fill="${palette.inkMuted}">${escXml(truncateText(row.meta!, titleMaxW, 18))}</text>`
          : "";
        return `${divider}
        <circle cx="${cardX + 42}" cy="${dotY}" r="${idx === 0 ? 5.5 : 4}" fill="${dotColor}" opacity="${idx === 0 ? "1" : "0.55"}"/>
        <text x="${cardX + 64}" y="${titleY}" font-family="Inter" font-size="${titleSize}" font-weight="600" fill="${palette.ink}">${escXml(titleText)}</text>
        ${metaLine}
        <text x="${cardX + cardW - 36}" y="${titleY}" text-anchor="end" font-family="JetBrains Mono" font-size="19" font-weight="400" fill="${palette.inkMuted}">${escXml(row.shortDate)}</text>`;
      })
      .join("\n");
  } else {
    const titleLines = wrapText(spec.title, cardW - 96, 52, 2, { bold: true });
    const subLines = wrapText(spec.fallbackSubtitle, cardW - 96, 24, 2);
    cardBody = `
      ${titleLines
        .map(
          (l, i) =>
            `<text x="${cardX + 48}" y="${cardY + 150 + i * 64}" font-family="Inter" font-size="52" font-weight="700" fill="${palette.ink}">${escXml(l)}</text>`,
        )
        .join("\n")}
      ${subLines
        .map(
          (l, i) =>
            `<text x="${cardX + 48}" y="${cardY + 150 + titleLines.length * 64 + 14 + i * 34}" font-family="Inter" font-size="24" font-weight="400" fill="${palette.inkSecondary}">${escXml(l)}</text>`,
        )
        .join("\n")}`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">
  ${gridPatternSvg(palette)}
  ${brandMarkSvg(brand, palette, 64, 46, 46)}
  <text x="${64 + 46 + 14}" y="79" font-family="Inter" font-size="26" font-weight="600" fill="${palette.ink}">${escXml(appName)}</text>
  ${badge.svg}
  ${datePill}
  <rect x="${cardX}" y="${cardY + 8}" width="${cardW}" height="${cardH}" rx="24" fill="${palette.shadow}"/>
  <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="24" fill="${palette.card}" stroke="${palette.cardBorder}" stroke-width="1.5"/>
  ${cardBody}
  <text x="68" y="588" font-family="Inter" font-size="18" font-weight="500" fill="${palette.inkMuted}">${escXml(truncateText(spec.footerLeft, 520, 18))}</text>
  <text x="${OG_WIDTH - 68}" y="588" text-anchor="end" font-family="JetBrains Mono" font-size="18" font-weight="400" fill="${palette.inkMuted}">${escXml(truncateText(spec.pathLabel, 500, 18, { mono: true }))}</text>
</svg>`;
}

function buildHomeCardSvg(
  brand: OgBrandContext,
  palette: OgPalette,
  spec: Extract<OgCardSpec, { kind: "home" }>,
): string {
  const cardX = 56;
  const cardY = 52;
  const cardW = OG_WIDTH - 112;
  const cardH = OG_HEIGHT - 104;
  const innerX = cardX + 56;
  const contentW = cardW - 112;

  const titleSize = spec.title.length > 42 ? 46 : 56;
  const titleLines = wrapText(spec.title, contentW, titleSize, 2, { bold: true });
  const titleBaseY = cardY + 206;
  const titleLineH = Math.round(titleSize * 1.18);

  const descY = titleBaseY + (titleLines.length - 1) * titleLineH + 50;
  const descLines = wrapText(spec.description, contentW - 36, 24, 3);

  const footerY = cardY + cardH - 86;
  let pillX = innerX;
  const platformPills: string[] = [];
  for (const label of spec.platforms.slice(0, 5)) {
    const p = pillSvg({
      x: pillX,
      y: footerY + 22,
      label,
      bg: palette.pillBg,
      border: palette.pillBorder,
      color: palette.inkSecondary,
      fontSize: 15,
      height: 34,
    });
    if (pillX + p.width > cardX + cardW - 340) break;
    platformPills.push(p.svg);
    pillX += p.width + 10;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">
  ${gridPatternSvg(palette)}
  <rect x="${cardX}" y="${cardY + 10}" width="${cardW}" height="${cardH}" rx="28" fill="${palette.shadow}"/>
  <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="28" fill="${palette.card}" stroke="${palette.cardBorder}" stroke-width="1.5"/>
  ${brandMarkSvg(brand, palette, innerX, cardY + 44, 54)}
  <text x="${innerX + 68}" y="${cardY + 81}" font-family="Inter" font-size="28" font-weight="600" fill="${palette.ink}">${escXml(truncateText(brand.appName, 460, 28, { bold: true }))}</text>
  <circle cx="${cardX + cardW - 56}" cy="${cardY + 71}" r="6" fill="${palette.accent}"/>
  ${titleLines
    .map(
      (line, i) =>
        `<text x="${innerX}" y="${titleBaseY + i * titleLineH}" font-family="Inter" font-size="${titleSize}" font-weight="700" fill="${palette.ink}">${escXml(line)}</text>`,
    )
    .join("\n")}
  ${descLines
    .map(
      (line, i) =>
        `<text x="${innerX}" y="${descY + i * 35}" font-family="Inter" font-size="24" font-weight="400" fill="${palette.inkSecondary}">${escXml(line)}</text>`,
    )
    .join("\n")}
  <line x1="${innerX}" y1="${footerY}" x2="${cardX + cardW - 56}" y2="${footerY}" stroke="${palette.hairline}" stroke-width="1"/>
  ${platformPills.join("\n")}
  <text x="${cardX + cardW - 56}" y="${footerY + 45}" text-anchor="end" font-family="JetBrains Mono" font-size="18" font-weight="400" fill="${palette.inkMuted}">${escXml(truncateText(spec.pathLabel, 340, 18, { mono: true }))}</text>
</svg>`;
}

function buildPageCardSvg(
  brand: OgBrandContext,
  palette: OgPalette,
  spec: Extract<OgCardSpec, { kind: "page" }>,
): string {
  const cardX = 56;
  const cardY = 52;
  const cardW = OG_WIDTH - 112;
  const cardH = OG_HEIGHT - 104;
  const innerX = cardX + 56;
  const contentW = cardW - 112;

  const badge = pillSvg({
    x: cardX + cardW - 56,
    y: cardY + 50,
    label: spec.section,
    bg: palette.accentSoft,
    border: rgba(palette.accent, 0.25),
    color: brand.theme === "dark" ? palette.accent : palette.accentInk,
    dotColor: palette.accent,
    fontSize: 16,
    height: 36,
    alignRight: true,
  });

  const titleSize = spec.title.length > 48 ? 40 : spec.title.length > 28 ? 46 : 52;
  const titleLines = wrapText(spec.title, contentW, titleSize, 3, { bold: true });
  const titleBaseY = cardY + 202;
  const titleLineH = Math.round(titleSize * 1.18);

  const descY = titleBaseY + (titleLines.length - 1) * titleLineH + 46;
  const maxDescLines = titleLines.length >= 3 ? 2 : 3;
  const descLines = wrapText(spec.description, contentW - 30, 23, maxDescLines);

  const footerY = cardY + cardH - 82;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">
  ${gridPatternSvg(palette)}
  <rect x="${cardX}" y="${cardY + 10}" width="${cardW}" height="${cardH}" rx="28" fill="${palette.shadow}"/>
  <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="28" fill="${palette.card}" stroke="${palette.cardBorder}" stroke-width="1.5"/>
  ${brandMarkSvg(brand, palette, innerX, cardY + 46, 46)}
  <text x="${innerX + 60}" y="${cardY + 78}" font-family="Inter" font-size="25" font-weight="600" fill="${palette.ink}">${escXml(truncateText(brand.appName, 440, 25, { bold: true }))}</text>
  ${badge.svg}
  ${titleLines
    .map(
      (line, i) =>
        `<text x="${innerX}" y="${titleBaseY + i * titleLineH}" font-family="Inter" font-size="${titleSize}" font-weight="700" fill="${palette.ink}">${escXml(line)}</text>`,
    )
    .join("\n")}
  ${descLines
    .map(
      (line, i) =>
        `<text x="${innerX}" y="${descY + i * 34}" font-family="Inter" font-size="23" font-weight="400" fill="${palette.inkSecondary}">${escXml(line)}</text>`,
    )
    .join("\n")}
  <line x1="${innerX}" y1="${footerY}" x2="${cardX + cardW - 56}" y2="${footerY}" stroke="${palette.hairline}" stroke-width="1"/>
  <text x="${innerX}" y="${footerY + 42}" font-family="Inter" font-size="18" font-weight="500" fill="${palette.inkMuted}">${escXml(truncateText(spec.metaLeft || brand.appName, 440, 18))}</text>
  <text x="${cardX + cardW - 56}" y="${footerY + 42}" text-anchor="end" font-family="JetBrains Mono" font-size="17" font-weight="400" fill="${palette.inkMuted}">${escXml(truncateText(spec.pathLabel, 500, 17, { mono: true }))}</text>
</svg>`;
}

export async function renderOgCardPng(
  brand: OgBrandContext,
  spec: OgCardSpec,
): Promise<Uint8Array> {
  const fontBuffers = await ensureResvg();
  const palette = resolveOgPalette(brand);
  const svg =
    spec.kind === "changelog"
      ? buildChangelogCardSvg(brand, palette, spec)
      : spec.kind === "home"
        ? buildHomeCardSvg(brand, palette, spec)
        : buildPageCardSvg(brand, palette, spec);

  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: OG_WIDTH },
    font: {
      fontBuffers,
      defaultFontFamily: "Inter",
      sansSerifFamily: "Inter",
      monospaceFamily: "JetBrains Mono",
    },
  });
  const rendered = resvg.render();
  const png = new Uint8Array(rendered.asPng());
  rendered.free();
  resvg.free();
  return png;
}

export async function rasterizeSquarePng(
  iconPng: Uint8Array,
  size: number,
  background?: string,
): Promise<Uint8Array> {
  await ensureResvg();
  const pad = background ? Math.round(size * 0.08) : 0;
  const inner = size - pad * 2;
  const uri = pngDataUri(iconPng);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    ${background ? `<rect width="${size}" height="${size}" fill="${background}"/>` : ""}
    <image href="${uri}" x="${pad}" y="${pad}" width="${inner}" height="${inner}" preserveAspectRatio="xMidYMid meet"/>
  </svg>`;
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: size } });
  const rendered = resvg.render();
  const png = new Uint8Array(rendered.asPng());
  rendered.free();
  resvg.free();
  return png;
}

export async function buildIcoFromPng(iconPng: Uint8Array): Promise<Buffer> {
  const sizes = [16, 32, 48] as const;
  const frames = await Promise.all(
    sizes.map(async (size) => ({
      size,
      data: Buffer.from(await rasterizeSquarePng(iconPng, size)),
    })),
  );
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  const dir = Buffer.alloc(frames.length * 16);
  let offset = 6 + dir.length;
  frames.forEach((f, i) => {
    const o = i * 16;
    dir[o] = f.size;
    dir[o + 1] = f.size;
    dir[o + 2] = 0;
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(f.data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += f.data.length;
  });
  return Buffer.concat([header, dir, ...frames.map((f) => f.data)]);
}
