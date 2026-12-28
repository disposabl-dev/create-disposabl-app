import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

export interface OgBrandContext {
  appName: string;
  theme: "light" | "dark";
  accentColor: string;
  themeColor?: string;
  darkThemeColor?: string;
  iconPng?: Uint8Array;
  iconDarkPng?: Uint8Array;
}

export interface OgRow {
  title: string;
  date: string;
  meta?: string;
}

export interface OgCardSpec {
  badge: string;
  title: string;
  description?: string;
  rows?: readonly OgRow[];
  footerLeft: string;
  footerRight: string;
}

let wasmReady: Promise<void> | null = null;
let cachedFonts: Uint8Array[] | null = null;

const kitRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(import.meta.url);

async function loadFonts(): Promise<Uint8Array[]> {
  if (!wasmReady)
    wasmReady = initWasm(readFileSync(req.resolve("@resvg/resvg-wasm/index_bg.wasm")));
  await wasmReady;
  if (!cachedFonts) {
    const dir = join(kitRoot, "assets/fonts");
    cachedFonts = [
      "Inter-Regular.ttf",
      "Inter-SemiBold.ttf",
      "Inter-Bold.ttf",
      "JetBrainsMono-Regular.ttf",
    ]
      .map((f) => join(dir, f))
      .filter(existsSync)
      .map((p) => new Uint8Array(readFileSync(p)));
  }
  return cachedFonts;
}

const esc = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const clean = (s: string) =>
  s
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0E}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();

const charW = (ch: string, size: number, factor: number) =>
  size *
  factor *
  ("ilI1.,:;|!'`()[]{}tfjr ".includes(ch)
    ? 0.36
    : "mwMWGOQ@#%&".includes(ch)
      ? 0.92
      : ch >= "A" && ch <= "Z"
        ? 0.74
        : 0.59);

const textW = (s: string, size: number, factor = 1.05) =>
  [...s].reduce((n, ch) => n + charW(ch, size, factor), 0);

function truncate(raw: string, maxW: number, size: number, factor = 1.05): string {
  const s = clean(raw);
  if (!s || textW(s, size, factor) <= maxW) return s;
  let out = "";
  let w = size * 0.9;
  for (const ch of s) {
    const cw = charW(ch, size, factor);
    if (w + cw > maxW) break;
    out += ch;
    w += cw;
  }
  const t = out.trimEnd();
  const sp = t.lastIndexOf(" ");
  const cut = sp > t.length * 0.6 ? t.slice(0, sp) : t;
  return `${cut.replace(/[\s,.;:–-]+$/, "")}…`;
}

function wrap(raw: string, maxW: number, size: number, maxLines: number, factor = 1.05): string[] {
  const words = clean(raw).split(" ").filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i]!;
    if (textW(next, size, factor) <= maxW) cur = next;
    else if (!cur) lines.push(truncate(words[i]!, maxW, size, factor));
    else if (lines.length === maxLines - 1) {
      lines.push(truncate(`${cur} ${words.slice(i).join(" ")}`, maxW, size, factor));
      return lines;
    } else {
      lines.push(cur);
      cur = words[i]!;
    }
    if (lines.length >= maxLines) return lines;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

const isHex = (v?: string): v is string => Boolean(v && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v));

export function resolveOgPalette(brand: OgBrandContext) {
  const dark = brand.theme === "dark";
  const accent = isHex(brand.accentColor) ? brand.accentColor : "#FF6B57";
  return {
    bg: dark
      ? isHex(brand.darkThemeColor)
        ? brand.darkThemeColor
        : "#0B0C0E"
      : isHex(brand.themeColor)
        ? brand.themeColor
        : "#F8F5EF",
    card: dark ? "#141519" : "#FFFFFF",
    border: dark ? "rgba(248,245,239,0.12)" : "rgba(16,26,50,0.11)",
    hairline: dark ? "rgba(248,245,239,0.08)" : "rgba(16,26,50,0.08)",
    grid: dark ? "rgba(248,245,239,0.045)" : "rgba(16,26,50,0.045)",
    shadow: dark ? "rgba(0,0,0,0.45)" : "rgba(16,26,50,0.06)",
    ink: dark ? "#F8F5EF" : "#101A32",
    inkSec: dark ? "#B4BAC6" : "#3E4A5C",
    inkMuted: dark ? "#848B98" : "#606B7B",
    pillBg: dark ? "#1C1E24" : "#F3EFE7",
    accent,
  };
}

function buildCardSvg(brand: OgBrandContext, spec: OgCardSpec): string {
  const p = resolveOgPalette(brand);
  const icon = brand.theme === "dark" ? (brand.iconDarkPng ?? brand.iconPng) : brand.iconPng;
  const mark = icon
    ? `<image href="data:image/png;base64,${Buffer.from(icon).toString("base64")}" x="108" y="96" width="46" height="46" preserveAspectRatio="xMidYMid meet"/>`
    : `<rect x="108" y="96" width="46" height="46" rx="11" fill="${p.ink}"/><text x="131" y="128" text-anchor="middle" font-family="Inter" font-size="24" font-weight="700" fill="${p.card}">${esc(clean(brand.appName).slice(0, 1).toUpperCase() || "A")}</text>`;

  const badgeText = truncate(spec.badge, 360, 16, 1.1);
  const badgeW = Math.max(74, Math.ceil(textW(badgeText, 16, 1.1)) + 48);
  const badgeX = 1092 - badgeW;

  const rows = spec.rows?.slice(0, 3) ?? [];
  let body = "";
  if (rows.length > 0) {
    const startY = 176;
    const rowH = Math.floor(306 / rows.length);
    body = rows
      .map((row, idx) => {
        const y = startY + idx * rowH;
        const line =
          idx > 0
            ? `<line x1="108" y1="${y}" x2="1092" y2="${y}" stroke="${p.hairline}" stroke-width="1"/>`
            : "";
        const dateW = Math.ceil(textW(row.date, 18, 1.12));
        const maxW = 984 - 30 - dateW - 44;
        const size = rows.length === 1 ? 30 : 24;
        const ty = row.meta ? y + Math.round(rowH * 0.44) : y + Math.round(rowH * 0.56);
        const meta = row.meta
          ? `<text x="134" y="${ty + 30}" font-family="Inter" font-size="17" font-weight="400" fill="${p.inkMuted}">${esc(truncate(row.meta, maxW, 17))}</text>`
          : "";
        return `${line}<circle cx="116" cy="${ty - 8}" r="${idx === 0 ? 5 : 4}" fill="${idx === 0 ? p.accent : p.inkMuted}" opacity="${idx === 0 ? "1" : "0.55"}"/>
<text x="134" y="${ty}" font-family="Inter" font-size="${size}" font-weight="600" fill="${p.ink}">${esc(truncate(row.title, maxW, size, 1.12))}</text>${meta}
<text x="1092" y="${ty}" text-anchor="end" font-family="JetBrains Mono" font-size="18" font-weight="400" fill="${p.inkMuted}">${esc(row.date)}</text>`;
      })
      .join("\n");
  } else {
    const size = spec.title.length > 44 ? 42 : spec.title.length > 26 ? 48 : 54;
    const lineH = Math.round(size * 1.18);
    const titleLines = wrap(spec.title, 976, size, 3, 1.12);
    const descLines = spec.description
      ? wrap(spec.description, 940, 23, titleLines.length >= 3 ? 2 : 3)
      : [];
    const descY = 248 + (titleLines.length - 1) * lineH + 46;
    body = [
      ...titleLines.map(
        (l, i) =>
          `<text x="108" y="${248 + i * lineH}" font-family="Inter" font-size="${size}" font-weight="700" fill="${p.ink}">${esc(l)}</text>`,
      ),
      ...descLines.map(
        (l, i) =>
          `<text x="108" y="${descY + i * 34}" font-family="Inter" font-size="23" font-weight="400" fill="${p.inkSec}">${esc(l)}</text>`,
      ),
    ].join("\n");
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">
<defs>
  <pattern id="g" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M48 0H0V48" fill="none" stroke="${p.grid}" stroke-width="1"/></pattern>
  <radialGradient id="w" cx="90%" cy="10%" r="55%"><stop offset="0%" stop-color="${p.accent}" stop-opacity="0.09"/><stop offset="100%" stop-color="${p.accent}" stop-opacity="0"/></radialGradient>
</defs>
<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="${p.bg}"/>
<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#g)"/>
<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#w)"/>
<rect x="56" y="60" width="1088" height="518" rx="26" fill="${p.shadow}"/>
<rect x="56" y="52" width="1088" height="518" rx="26" fill="${p.card}" stroke="${p.border}" stroke-width="1.5"/>
${mark}
<text x="168" y="128" font-family="Inter" font-size="26" font-weight="600" fill="${p.ink}">${esc(truncate(brand.appName, 440, 26, 1.12))}</text>
<rect x="${badgeX}" y="101" width="${badgeW}" height="36" rx="18" fill="${p.pillBg}" stroke="${p.border}" stroke-width="1"/>
<circle cx="${badgeX + 19}" cy="119" r="4.5" fill="${p.accent}"/>
<text x="${badgeX + 33}" y="125" font-family="Inter" font-size="16" font-weight="600" fill="${p.ink}">${esc(badgeText)}</text>
${body}
<line x1="108" y1="494" x2="1092" y2="494" stroke="${p.hairline}" stroke-width="1"/>
<text x="108" y="536" font-family="Inter" font-size="18" font-weight="500" fill="${p.inkMuted}">${esc(truncate(spec.footerLeft, 480, 18))}</text>
<text x="1092" y="536" text-anchor="end" font-family="JetBrains Mono" font-size="17" font-weight="400" fill="${p.inkMuted}">${esc(truncate(spec.footerRight, 460, 17, 1.12))}</text>
</svg>`;
}

export async function renderOgCardPng(
  brand: OgBrandContext,
  spec: OgCardSpec,
): Promise<Uint8Array> {
  const fontBuffers = await loadFonts();
  const resvg = new Resvg(buildCardSvg(brand, spec), {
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
