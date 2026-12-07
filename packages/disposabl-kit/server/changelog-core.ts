export const CHANGELOG_PLATFORMS = [
  "web",
  "ios",
  "android",
  "macos",
  "linux",
  "windows",
  "api",
  "mcp",
  "cli",
  "typescript-sdk",
  "claude-plugin",
  "codex-plugin",
  "general",
] as const;

export type ChangelogPlatformId = (typeof CHANGELOG_PLATFORMS)[number];

const PLATFORM_LABELS: Record<ChangelogPlatformId, string> = {
  web: "Web",
  ios: "iOS",
  android: "Android",
  macos: "macOS",
  linux: "Linux",
  windows: "Windows",
  api: "API",
  mcp: "MCP",
  cli: "CLI",
  "typescript-sdk": "SDK",
  "claude-plugin": "Claude Plugin",
  "codex-plugin": "Codex Plugin",
  general: "General",
};

const PLATFORM_ALIASES: Record<string, ChangelogPlatformId> = {
  web: "web",
  website: "web",
  ios: "ios",
  iphone: "ios",
  ipad: "ios",
  android: "android",
  macos: "macos",
  mac: "macos",
  osx: "macos",
  linux: "linux",
  windows: "windows",
  win: "windows",
  api: "api",
  rest: "api",
  mcp: "mcp",
  cli: "cli",
  "typescript-sdk": "typescript-sdk",
  sdk: "typescript-sdk",
  "ts-sdk": "typescript-sdk",
  "claude-plugin": "claude-plugin",
  claude: "claude-plugin",
  "codex-plugin": "codex-plugin",
  codex: "codex-plugin",
  general: "general",
  all: "general",
};

const PLATFORM_ORDER = new Map<string, number>(
  CHANGELOG_PLATFORMS.map((id, index) => [id, index]),
);

const MONTH_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface ChangelogItem {
  title?: string;
  bullets: string[];
  pr?: number;
}

export interface ChangelogPlatformGroup {
  platform: ChangelogPlatformId;
  label: string;
  items: ChangelogItem[];
  changeCount: number;
}

export interface ChangelogDay {
  date: string;
  label: string;
  platforms: ChangelogPlatformGroup[];
  changeCount: number;
}

export interface ChangelogPlatformSummary {
  platform: ChangelogPlatformId;
  label: string;
  count: number;
}

export interface ChangelogHeaderMeta {
  brandIconLight?: string;
  brandIconDark?: string;
  hasDownloads?: boolean;
  hasAuthentication?: boolean;
}

export interface ChangelogDocument {
  appName: string;
  appVersion?: string;
  origin?: string;
  header?: ChangelogHeaderMeta;
  platforms: ChangelogPlatformSummary[];
  days: ChangelogDay[];
  totalChanges: number;
}

export interface RawChangelogEntry {
  date: string;
  platform: ChangelogPlatformId;
  title?: string;
  bullets: string[];
  pr?: number;
  order?: number;
}

export function normalizeChangelogPlatform(raw: string): ChangelogPlatformId | null {
  const key = raw.trim().toLowerCase().replace(/[\s_]+/g, "-");
  return PLATFORM_ALIASES[key] ?? null;
}

export function platformLabel(platform: ChangelogPlatformId): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function formatIsoDate(value: string): string {
  if (!isValidIsoDate(value)) return value;
  const [year, month, day] = value.split("-").map(Number);
  return `${MONTH_SHORT[month - 1]} ${day}, ${year}`;
}

export function buildChangelogDocument(
  rawEntries: readonly RawChangelogEntry[],
  meta: {
    appName: string;
    appVersion?: string;
    origin?: string;
    header?: ChangelogHeaderMeta;
  },
): ChangelogDocument {
  const dayMap = new Map<string, Map<ChangelogPlatformId, ChangelogItem[]>>();

  const sorted = [...rawEntries].sort((a, b) => {
    const dateDiff = b.date.localeCompare(a.date);
    if (dateDiff !== 0) return dateDiff;
    return (a.order ?? 0) - (b.order ?? 0);
  });

  for (const entry of sorted) {
    if (!isValidIsoDate(entry.date)) continue;
    const cleanedBullets = entry.bullets
      .map(bullet => bullet.trim())
      .filter(Boolean);
    if (cleanedBullets.length === 0) continue;

    let platformMap = dayMap.get(entry.date);
    if (!platformMap) {
      platformMap = new Map();
      dayMap.set(entry.date, platformMap);
    }
    let items = platformMap.get(entry.platform);
    if (!items) {
      items = [];
      platformMap.set(entry.platform, items);
    }

    const title = entry.title?.trim() || undefined;
    const existing = items.find(
      item => (item.title ?? "") === (title ?? "") && item.pr === entry.pr,
    );
    if (existing) {
      const seen = new Set(existing.bullets.map(b => b.toLowerCase()));
      for (const bullet of cleanedBullets) {
        if (!seen.has(bullet.toLowerCase())) {
          seen.add(bullet.toLowerCase());
          existing.bullets.push(bullet);
        }
      }
    } else {
      const seen = new Set<string>();
      const uniqueBullets: string[] = [];
      for (const bullet of cleanedBullets) {
        if (!seen.has(bullet.toLowerCase())) {
          seen.add(bullet.toLowerCase());
          uniqueBullets.push(bullet);
        }
      }
      items.push({
        ...(title ? { title } : {}),
        bullets: uniqueBullets,
        ...(entry.pr !== undefined ? { pr: entry.pr } : {}),
      });
    }
  }

  const platformTotals = new Map<ChangelogPlatformId, number>();
  const days: ChangelogDay[] = [];
  let totalChanges = 0;

  for (const date of [...dayMap.keys()].sort((a, b) => b.localeCompare(a))) {
    const platformMap = dayMap.get(date)!;
    const platformIds = [...platformMap.keys()].sort(
      (a, b) => (PLATFORM_ORDER.get(a) ?? 999) - (PLATFORM_ORDER.get(b) ?? 999),
    );
    const platforms: ChangelogPlatformGroup[] = [];
    let dayChanges = 0;

    for (const platform of platformIds) {
      const items = platformMap.get(platform)!;
      const changeCount = items.reduce((sum, item) => sum + item.bullets.length, 0);
      if (changeCount === 0) continue;
      platforms.push({
        platform,
        label: platformLabel(platform),
        items,
        changeCount,
      });
      dayChanges += changeCount;
      platformTotals.set(platform, (platformTotals.get(platform) ?? 0) + changeCount);
    }

    if (platforms.length > 0) {
      days.push({
        date,
        label: formatIsoDate(date),
        platforms,
        changeCount: dayChanges,
      });
      totalChanges += dayChanges;
    }
  }

  const platforms: ChangelogPlatformSummary[] = [...platformTotals.entries()]
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => (PLATFORM_ORDER.get(a) ?? 999) - (PLATFORM_ORDER.get(b) ?? 999))
    .map(([platform, count]) => ({
      platform,
      label: platformLabel(platform),
      count,
    }));

  return {
    appName: meta.appName.trim() || "App",
    ...(meta.appVersion ? { appVersion: meta.appVersion } : {}),
    ...(meta.origin ? { origin: meta.origin.replace(/\/+$/, "") } : {}),
    ...(meta.header ? { header: meta.header } : {}),
    platforms,
    days,
    totalChanges,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
  } catch {
    return null;
  }
  return null;
}

export function renderInlineMarkdown(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        out += `<code>${escapeHtml(text.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }
    if (text[i] === "*" && text[i + 1] === "*") {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        out += `<strong>${escapeHtml(text.slice(i + 2, end))}</strong>`;
        i = end + 2;
        continue;
      }
    }
    if (text[i] === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const url = safeHref(text.slice(closeBracket + 2, closeParen));
          if (url) {
            const external = url.startsWith("http");
            const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : "";
            out += `<a href="${escapeHtml(url)}"${attrs}>${escapeHtml(label)}</a>`;
          } else {
            out += escapeHtml(label);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }
    out += escapeHtml(text[i]);
    i++;
  }
  return out;
}

export function platformIconSvg(platform: ChangelogPlatformId): string {
  const open = '<svg class="cl-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  const close = "</svg>";
  switch (platform) {
    case "web":
      return `${open}<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2a9.5 9.5 0 0 1 0 12M8 2a9.5 9.5 0 0 0 0 12"/>${close}`;
    case "ios":
      return `${open}<rect x="4.25" y="1.75" width="7.5" height="12.5" rx="1.75"/><path d="M7 11.75h2"/>${close}`;
    case "android":
      return `${open}<path d="M4 9.5v3a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-3"/><path d="M3.5 9.5h9a4.5 4.5 0 0 0-9 0Z"/><path d="M5.5 3.25 4.5 2M10.5 3.25 11.5 2"/>${close}`;
    case "macos":
      return `${open}<rect x="2" y="2.75" width="12" height="8.25" rx="1.5"/><path d="M1.25 13.25h13.5"/>${close}`;
    case "linux":
      return `${open}<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="m5 6.25 2 1.75-2 1.75M8.5 9.75H11"/>${close}`;
    case "windows":
      return `${open}<rect x="2.25" y="2.25" width="4.75" height="4.75" rx=".75"/><rect x="9" y="2.25" width="4.75" height="4.75" rx=".75"/><rect x="2.25" y="9" width="4.75" height="4.75" rx=".75"/><rect x="9" y="9" width="4.75" height="4.75" rx=".75"/>${close}`;
    case "api":
      return `${open}<path d="M5.5 4.25 2 8l3.5 3.75M10.5 4.25 14 8l-3.5 3.75M9 3.25 7 12.75"/>${close}`;
    case "mcp":
      return `${open}<circle cx="4" cy="4.5" r="1.75"/><circle cx="12" cy="4.5" r="1.75"/><circle cx="8" cy="11.75" r="1.75"/><path d="M5.5 5.5 7.1 10.2M10.5 5.5 8.9 10.2M5.75 4.5h4.5"/>${close}`;
    case "cli":
      return `${open}<path d="m3 4.5 3.75 3.5L3 11.5M8 11.5h5"/>${close}`;
    case "typescript-sdk":
      return `${open}<path d="m8 1.75 5.25 3v6.5L8 14.25l-5.25-3v-6.5L8 1.75Z"/><path d="M2.75 4.75 8 7.75l5.25-3M8 7.75v6.5"/>${close}`;
    case "claude-plugin":
      return `${open}<path d="M8 2v2.25M8 11.75V14M2 8h2.25M11.75 8H14M3.75 3.75l1.6 1.6M10.65 10.65l1.6 1.6M12.25 3.75l-1.6 1.6M5.35 10.65l-1.6 1.6"/>${close}`;
    case "codex-plugin":
      return `${open}<rect x="2.25" y="3" width="11.5" height="10" rx="2"/><path d="M5.75 7.25v1.5M10.25 7.25v1.5M6.25 10.75h3.5"/>${close}`;
    default:
      return `${open}<path d="m8 2 5.5 3L8 8 2.5 5 8 2Z"/><path d="m2.5 8 5.5 3 5.5-3M2.5 11l5.5 3 5.5-3"/>${close}`;
  }
}

const COPY_ICON_SVG = '<svg class="cl-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.25" y="5.25" width="8.5" height="8.5" rx="1.75"/><path d="M3.75 10.75H3.5a1.5 1.5 0 0 1-1.5-1.5v-6a1.5 1.5 0 0 1 1.5-1.5h6a1.5 1.5 0 0 1 1.5 1.5v.25"/></svg>';
const SEARCH_ICON_SVG = '<svg class="cl-search-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.25" cy="7.25" r="4.75"/><path d="m13.5 13.5-2.75-2.75"/></svg>';

export function renderChangelogMarkdown(doc: ChangelogDocument): string {
  const lines: string[] = [
    `# ${doc.appName} Changelog`,
    "",
  ];
  if (doc.days.length === 0) {
    lines.push("No updates published yet.", "");
    return lines.join("\n");
  }
  for (const day of doc.days) {
    lines.push(`## ${day.date}`, "");
    for (const group of day.platforms) {
      lines.push(`### ${group.label} (\`/changelog/${day.date}#${group.platform}\`)`, "");
      for (const item of group.items) {
        if (item.title) {
          lines.push(`**${item.title}**`, "");
        }
        for (const bullet of item.bullets) {
          lines.push(`- ${bullet}`);
        }
        lines.push("");
      }
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}

export function renderChangelogDayMarkdown(doc: ChangelogDocument, day: ChangelogDay): string {
  const lines: string[] = [
    `# ${doc.appName} Changelog — ${day.label} (${day.date})`,
    "",
  ];
  for (const group of day.platforms) {
    lines.push(`## ${group.label} (\`/changelog/${day.date}#${group.platform}\`)`, "");
    for (const item of group.items) {
      if (item.title) {
        lines.push(`**${item.title}**`, "");
      }
      for (const bullet of item.bullets) {
        lines.push(`- ${bullet}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}

const CONDENSE_THRESHOLD = 6;

function renderPlatformSectionHtml(
  day: ChangelogDay,
  group: ChangelogPlatformGroup,
  mode: "index" | "day",
): string {
  const sectionId = mode === "day" ? group.platform : `${day.date}-${group.platform}`;
  const directPath = `/changelog/${day.date}#${group.platform}`;

  type RenderLine = { title?: string; bullet: string; isFirstOfTitle: boolean };
  const rows: RenderLine[] = [];
  const searchParts: string[] = [day.label, day.date, group.label, group.platform];
  for (const item of group.items) {
    if (item.title) searchParts.push(item.title);
    item.bullets.forEach((bullet, index) => {
      searchParts.push(bullet);
      rows.push({
        title: item.title,
        bullet,
        isFirstOfTitle: Boolean(item.title) && index === 0,
      });
    });
  }

  const renderRows = (slice: RenderLine[]): string => {
    const chunks: string[] = [];
    let openList = false;
    for (const row of slice) {
      if (row.isFirstOfTitle && row.title) {
        if (openList) {
          chunks.push("</ul>");
          openList = false;
        }
        chunks.push(`<h4 class="cl-item-title">${escapeHtml(row.title)}</h4>`);
      }
      if (!openList) {
        chunks.push('<ul class="cl-list">');
        openList = true;
      }
      chunks.push(`<li>${renderInlineMarkdown(row.bullet)}</li>`);
    }
    if (openList) chunks.push("</ul>");
    return chunks.join("");
  };

  let bodyHtml: string;
  if (mode === "index" && rows.length > CONDENSE_THRESHOLD) {
    const visible = rows.slice(0, CONDENSE_THRESHOLD);
    const overflow = rows.slice(CONDENSE_THRESHOLD);
    bodyHtml =
      renderRows(visible) +
      `<details class="cl-more"><summary>Show ${overflow.length} more update${overflow.length === 1 ? "" : "s"}</summary><div class="cl-more-body">${renderRows(overflow)}</div></details>`;
  } else {
    bodyHtml = renderRows(rows);
  }

  const searchText = searchParts.join(" ").toLowerCase();

  return [
    `<section class="cl-card" id="${escapeHtml(sectionId)}" data-platform="${escapeHtml(group.platform)}" data-search="${escapeHtml(searchText)}">`,
    '<div class="cl-card-head">',
    '<div class="cl-platform-tag">',
    `<span class="cl-platform-icon cl-platform-icon-${escapeHtml(group.platform)}">${platformIconSvg(group.platform)}</span>`,
    `<span class="cl-platform-name">${escapeHtml(group.label)}</span>`,
    `<span class="cl-platform-count">${group.changeCount}</span>`,
    "</div>",
    `<a class="cl-anchor" href="${escapeHtml(directPath)}" title="Direct link to ${escapeHtml(group.label)} on ${escapeHtml(day.label)}" aria-label="Direct link to ${escapeHtml(group.label)} on ${escapeHtml(day.label)}">#${escapeHtml(group.platform)}</a>`,
    "</div>",
    `<div class="cl-card-body">${bodyHtml}</div>`,
    "</section>",
  ].join("");
}

const CHANGELOG_CSS = `
:root {
  color-scheme: light dark;
  --paper: #f8f5ef;
  --bg: #fafafa;
  --bg-elev: #ffffff;
  --bg-subtle: #f1efe9;
  --fg: #101a32;
  --fg-muted: #565d6c;
  --fg-faint: #7b8291;
  --border: #dcd5ca;
  --border-strong: #c5bdb0;
  --accent: #101a32;
  --accent-fg: #f8f5ef;
  --highlight: #2563eb;
  --highlight-bg: rgba(37, 99, 235, 0.08);
  --code-bg: #f1efe9;
  --header-bg: rgba(248, 245, 239, 0.88);
  --radius: 14px;
  --font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
  --font-mono: ui-monospace, "SF Mono", "Geist Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --paper: #0a0c12;
    --bg: #0a0c12;
    --bg-elev: #12151f;
    --bg-subtle: #1a1f2e;
    --fg: #f8f5ef;
    --fg-muted: #b6bfd2;
    --fg-faint: #7d889e;
    --border: #252c3f;
    --border-strong: #37415c;
    --accent: #f8f5ef;
    --accent-fg: #101a32;
    --highlight: #3b82f6;
    --highlight-bg: rgba(59, 130, 246, 0.16);
    --code-bg: #1c2233;
    --header-bg: rgba(10, 12, 18, 0.84);
  }
}
:root[data-theme="dark"] {
  --paper: #0a0c12;
  --bg: #0a0c12;
  --bg-elev: #12151f;
  --bg-subtle: #1a1f2e;
  --fg: #f8f5ef;
  --fg-muted: #b6bfd2;
  --fg-faint: #7d889e;
  --border: #252c3f;
  --border-strong: #37415c;
  --accent: #f8f5ef;
  --accent-fg: #101a32;
  --highlight: #3b82f6;
  --highlight-bg: rgba(59, 130, 246, 0.16);
  --code-bg: #1c2233;
  --header-bg: rgba(10, 12, 18, 0.84);
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
  overflow-x: clip;
}
a { color: inherit; }

/* Landing-matched header */
.cl-topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--header-bg);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border);
}
.cl-topbar-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: 8px;
  min-height: 58px;
  width: min(100%, 1280px);
  padding: 12px clamp(16px, 4vw, 48px);
  margin: 0 auto;
}
.cl-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.025em;
  text-decoration: none;
  white-space: nowrap;
  flex-shrink: 0;
  color: var(--fg);
}
.cl-brand:hover { opacity: 0.8; }
.cl-brand img {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  object-fit: cover;
  flex-shrink: 0;
}
.cl-brand-dark { display: none; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .cl-brand-light.has-dark { display: none; }
  :root:not([data-theme="light"]) .cl-brand-dark { display: inline-block; }
}
:root[data-theme="dark"] .cl-brand-light.has-dark { display: none; }
:root[data-theme="dark"] .cl-brand-dark { display: inline-block; }

.cl-nav {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.cl-nav-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 10px;
  border-radius: 8px;
  color: var(--fg-muted);
  font-size: 13px;
  font-weight: 550;
  text-decoration: none;
  white-space: nowrap;
  transition: color 0.15s, background 0.15s;
}
.cl-nav-link:hover {
  color: var(--fg);
  background: var(--bg-subtle);
}
.cl-theme-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  color: var(--fg-muted);
  font-size: 14px;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.cl-theme-btn:hover {
  color: var(--fg);
  border-color: var(--border-strong);
}
.cl-nav-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 15px;
  border-radius: 999px;
  border: 1px solid var(--accent);
  background: var(--accent);
  color: var(--accent-fg);
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  transition: opacity 0.15s;
}
.cl-nav-cta:hover { opacity: 0.88; }

.cl-main {
  max-width: 980px;
  margin: 0 auto;
  padding: 44px 20px 88px;
}
.cl-hero {
  margin-bottom: 24px;
}
.cl-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 14px;
  font-size: 13px;
  color: var(--fg-muted);
  text-decoration: none;
}
.cl-back:hover { color: var(--fg); }
.cl-title {
  margin: 0;
  font-size: clamp(28px, 5vw, 40px);
  font-weight: 650;
  letter-spacing: -0.035em;
  line-height: 1.12;
}

/* Controls row: Platform pills (left) + Search & Copy Markdown (right) */
.cl-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 4px 0 20px;
  margin-bottom: 28px;
  border-bottom: 1px solid var(--border);
}
.cl-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  flex: 1 1 auto;
  min-width: 0;
  padding: 2px 0;
}
.cl-filters::-webkit-scrollbar { display: none; }
.cl-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.cl-search-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.cl-search-icon {
  position: absolute;
  left: 11px;
  color: var(--fg-faint);
  pointer-events: none;
}
.cl-search {
  appearance: none;
  -webkit-appearance: none;
  height: 34px;
  width: 210px;
  padding: 0 12px 0 32px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s, width 0.15s;
}
.cl-search::placeholder { color: var(--fg-faint); }
.cl-search:focus {
  border-color: var(--border-strong);
  box-shadow: 0 0 0 3px var(--highlight-bg);
}
.cl-copy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}
.cl-copy-btn:hover {
  border-color: var(--border-strong);
  background: var(--bg-subtle);
}
.cl-copy-btn.is-copied {
  border-color: var(--highlight);
  color: var(--highlight);
}
.cl-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  height: 34px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  color: var(--fg-muted);
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.cl-pill:hover {
  color: var(--fg);
  border-color: var(--border-strong);
}
.cl-pill[aria-pressed="true"], .cl-pill.is-active {
  background: var(--accent);
  color: var(--accent-fg);
  border-color: var(--accent);
}
.cl-pill-count {
  font-family: var(--font-mono);
  font-size: 11px;
  opacity: 0.72;
}
.cl-icon { flex-shrink: 0; display: inline-block; }

.cl-timeline {
  display: flex;
  flex-direction: column;
  gap: 40px;
}
.cl-day {
  display: grid;
  grid-template-columns: 168px minmax(0, 1fr);
  gap: 28px;
  align-items: start;
}
.cl-day + .cl-day {
  padding-top: 36px;
  border-top: 1px solid var(--border);
}
.cl-day[hidden], .cl-card[hidden], .cl-no-results[hidden] { display: none !important; }
.cl-day-rail {
  position: sticky;
  top: 78px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.cl-day-link {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.015em;
  text-decoration: none;
}
.cl-day-link:hover { text-decoration: underline; text-underline-offset: 3px; }
.cl-day-count {
  font-size: 12px;
  color: var(--fg-muted);
}
.cl-day-groups {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.cl-card {
  scroll-margin-top: 84px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-elev);
  padding: 18px 20px;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.cl-card:target {
  border-color: var(--highlight);
  box-shadow: 0 0 0 3px var(--highlight-bg);
}
.cl-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.cl-platform-tag {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.cl-platform-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: var(--bg-subtle);
  color: var(--fg);
  flex-shrink: 0;
}
.cl-platform-icon-web { color: #2563eb; }
.cl-platform-icon-ios { color: #9333ea; }
.cl-platform-icon-android { color: #16a34a; }
.cl-platform-icon-macos { color: #4f46e5; }
.cl-platform-icon-linux { color: #d97706; }
.cl-platform-icon-windows { color: #0891b2; }
.cl-platform-icon-api { color: #db2777; }
.cl-platform-icon-mcp { color: #0d9488; }
.cl-platform-icon-cli { color: #ca8a04; }
.cl-platform-icon-typescript-sdk { color: #0284c7; }
.cl-platform-icon-claude-plugin { color: #ea580c; }
.cl-platform-icon-codex-plugin { color: #059669; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .cl-platform-icon-web { color: #60a5fa; }
  :root:not([data-theme="light"]) .cl-platform-icon-ios { color: #c084fc; }
  :root:not([data-theme="light"]) .cl-platform-icon-android { color: #4ade80; }
  :root:not([data-theme="light"]) .cl-platform-icon-macos { color: #818cf8; }
  :root:not([data-theme="light"]) .cl-platform-icon-linux { color: #fbbf24; }
  :root:not([data-theme="light"]) .cl-platform-icon-windows { color: #22d3ee; }
  :root:not([data-theme="light"]) .cl-platform-icon-api { color: #f472b6; }
  :root:not([data-theme="light"]) .cl-platform-icon-mcp { color: #2dd4bf; }
  :root:not([data-theme="light"]) .cl-platform-icon-cli { color: #facc15; }
  :root:not([data-theme="light"]) .cl-platform-icon-typescript-sdk { color: #38bdf8; }
  :root:not([data-theme="light"]) .cl-platform-icon-claude-plugin { color: #fb923c; }
  :root:not([data-theme="light"]) .cl-platform-icon-codex-plugin { color: #34d399; }
}
:root[data-theme="dark"] .cl-platform-icon-web { color: #60a5fa; }
:root[data-theme="dark"] .cl-platform-icon-ios { color: #c084fc; }
:root[data-theme="dark"] .cl-platform-icon-android { color: #4ade80; }
:root[data-theme="dark"] .cl-platform-icon-macos { color: #818cf8; }
:root[data-theme="dark"] .cl-platform-icon-linux { color: #fbbf24; }
:root[data-theme="dark"] .cl-platform-icon-windows { color: #22d3ee; }
:root[data-theme="dark"] .cl-platform-icon-api { color: #f472b6; }
:root[data-theme="dark"] .cl-platform-icon-mcp { color: #2dd4bf; }
:root[data-theme="dark"] .cl-platform-icon-cli { color: #facc15; }
:root[data-theme="dark"] .cl-platform-icon-typescript-sdk { color: #38bdf8; }
:root[data-theme="dark"] .cl-platform-icon-claude-plugin { color: #fb923c; }
:root[data-theme="dark"] .cl-platform-icon-codex-plugin { color: #34d399; }

.cl-platform-name {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.cl-platform-count {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--fg-faint);
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
}
.cl-anchor {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--fg-faint);
  text-decoration: none;
  padding: 2px 6px;
  border-radius: 6px;
  transition: color 0.15s, background 0.15s;
}
.cl-anchor:hover {
  color: var(--fg);
  background: var(--bg-subtle);
}
.cl-item-title {
  margin: 12px 0 6px;
  font-size: 14px;
  font-weight: 600;
  color: var(--fg);
  letter-spacing: -0.01em;
}
.cl-card-body > .cl-item-title:first-child { margin-top: 0; }
.cl-list {
  margin: 0;
  padding: 0 0 0 18px;
  color: var(--fg-muted);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cl-list li { overflow-wrap: anywhere; }
.cl-list li::marker { color: var(--fg-faint); }
.cl-list strong { color: var(--fg); font-weight: 550; }
.cl-list code {
  font-family: var(--font-mono);
  font-size: 0.87em;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--code-bg);
  color: var(--fg);
}
.cl-list a {
  color: var(--fg);
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-color: var(--border-strong);
}
.cl-list a:hover { text-decoration-color: var(--fg); }
.cl-more {
  margin-top: 12px;
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.cl-more summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
  color: var(--fg-muted);
  list-style: none;
  user-select: none;
}
.cl-more summary::-webkit-details-marker { display: none; }
.cl-more summary:hover { color: var(--fg); }
.cl-more-body { margin-top: 10px; }
.cl-empty, .cl-no-results {
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius);
  padding: 36px 20px;
  text-align: center;
  color: var(--fg-muted);
}
.cl-empty h2, .cl-no-results h2 {
  margin: 0 0 6px;
  font-size: 16px;
  font-weight: 600;
  color: var(--fg);
}
.cl-empty p, .cl-no-results p { margin: 0; font-size: 14px; }
.cl-clear-btn {
  margin-top: 14px;
  height: 34px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
.cl-pager {
  margin-top: 36px;
  padding-top: 22px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.cl-pager a {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--fg-muted);
  text-decoration: none;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
}
.cl-pager a:hover {
  color: var(--fg);
  border-color: var(--border-strong);
  background: var(--bg-subtle);
}

@media (max-width: 760px) {
  .cl-topbar-inner { padding: 10px 16px; }
  .cl-nav-link { display: none; }
  .cl-main { padding: 24px 16px 64px; }
  .cl-hero { margin-bottom: 18px; }
  .cl-controls {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    padding-bottom: 16px;
    margin-bottom: 22px;
  }
  .cl-tools {
    order: -1;
    width: 100%;
  }
  .cl-search-wrap {
    flex: 1 1 auto;
    min-width: 0;
  }
  .cl-search {
    width: 100%;
    height: 38px;
    font-size: 16px;
  }
  .cl-copy-btn {
    height: 38px;
    padding: 0 12px;
  }
  .cl-filters {
    width: 100%;
    padding-bottom: 2px;
  }
  .cl-pill { height: 36px; }
  .cl-day {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  .cl-day + .cl-day { padding-top: 26px; }
  .cl-timeline { gap: 26px; }
  .cl-day-rail {
    position: static;
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .cl-card { padding: 15px 16px; }
}
`;

const CHANGELOG_SCRIPT = `
(() => {
  const root = document.documentElement;
  const saved = (() => { try { return localStorage.getItem("disposabl-changelog-theme"); } catch { return null; } })();
  if (saved === "light" || saved === "dark") root.dataset.theme = saved;
  const themeBtn = document.querySelector("[data-theme-toggle]");
  const updateThemeIcon = () => {
    if (!themeBtn) return;
    const isDark = root.dataset.theme === "dark" || (!root.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    themeBtn.textContent = isDark ? "☀" : "☾";
    themeBtn.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
  };
  updateThemeIcon();
  themeBtn?.addEventListener("click", () => {
    const isDark = root.dataset.theme === "dark" || (!root.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    const next = isDark ? "light" : "dark";
    root.dataset.theme = next;
    try { localStorage.setItem("disposabl-changelog-theme", next); } catch {}
    updateThemeIcon();
  });

  const copyBtn = document.querySelector("[data-copy-markdown]");
  if (copyBtn) {
    const mdEl = document.getElementById("cl-markdown-source");
    const labelEl = copyBtn.querySelector("[data-copy-label]");
    let timer;
    copyBtn.addEventListener("click", async () => {
      const text = mdEl ? mdEl.textContent || "" : "";
      if (!text) return;
      let ok = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          ok = true;
        }
      } catch {}
      if (!ok) {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { ok = document.execCommand("copy"); } catch {}
        ta.remove();
      }
      if (ok && labelEl) {
        clearTimeout(timer);
        const orig = labelEl.dataset.original || labelEl.textContent || "Copy Markdown";
        labelEl.dataset.original = orig;
        labelEl.textContent = "Copied";
        copyBtn.classList.add("is-copied");
        timer = setTimeout(() => {
          labelEl.textContent = orig;
          copyBtn.classList.remove("is-copied");
        }, 1800);
      }
    });
  }

  const filterButtons = [...document.querySelectorAll("[data-filter-platform]")];
  const searchInput = document.querySelector("[data-changelog-search]");
  const clearBtn = document.querySelector("[data-clear-search]");
  const noResults = document.querySelector("[data-no-results]");
  const days = [...document.querySelectorAll(".cl-day")];
  const standaloneCards = days.length === 0 ? [...document.querySelectorAll(".cl-card")] : [];

  let activePlatform = "all";
  let query = "";

  const applyView = (pushUrl) => {
    const q = query.trim().toLowerCase();
    const tokens = q ? q.split(/\\s+/).filter(Boolean) : [];
    let visibleTotal = 0;

    for (const btn of filterButtons) {
      btn.setAttribute("aria-pressed", String(btn.dataset.filterPlatform === activePlatform));
    }

    const matchesCard = (card) => {
      const platformOk = activePlatform === "all" || card.dataset.platform === activePlatform;
      if (!platformOk) return false;
      if (tokens.length === 0) return true;
      const hay = card.dataset.search || "";
      return tokens.every(token => hay.includes(token));
    };

    for (const day of days) {
      let visibleCards = 0;
      for (const card of day.querySelectorAll(".cl-card")) {
        const ok = matchesCard(card);
        card.hidden = !ok;
        if (ok) {
          visibleCards++;
          visibleTotal++;
          if (tokens.length > 0) {
            const more = card.querySelector("details.cl-more");
            if (more) more.open = true;
          }
        }
      }
      day.hidden = visibleCards === 0;
    }

    for (const card of standaloneCards) {
      const ok = matchesCard(card);
      card.hidden = !ok;
      if (ok) visibleTotal++;
    }

    if (noResults) noResults.hidden = visibleTotal > 0;

    if (pushUrl) {
      const url = new URL(location.href);
      if (activePlatform === "all") url.searchParams.delete("platform");
      else url.searchParams.set("platform", activePlatform);
      if (!q) url.searchParams.delete("q");
      else url.searchParams.set("q", query.trim());
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  };

  for (const btn of filterButtons) {
    btn.addEventListener("click", () => {
      activePlatform = btn.dataset.filterPlatform || "all";
      applyView(true);
    });
  }

  searchInput?.addEventListener("input", () => {
    query = searchInput.value || "";
    applyView(true);
  });

  clearBtn?.addEventListener("click", () => {
    activePlatform = "all";
    query = "";
    if (searchInput) {
      searchInput.value = "";
      searchInput.focus();
    }
    applyView(true);
  });

  document.addEventListener("keydown", (event) => {
    if (!searchInput) return;
    const target = event.target;
    const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    if ((event.key === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing)) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  });

  if (filterButtons.length > 0 || searchInput) {
    const params = new URLSearchParams(location.search);
    const initPlatform = params.get("platform");
    if (initPlatform && filterButtons.some(b => b.dataset.filterPlatform === initPlatform)) {
      activePlatform = initPlatform;
    }
    const initQuery = params.get("q");
    if (initQuery && searchInput) {
      query = initQuery;
      searchInput.value = initQuery;
    }
    if (activePlatform !== "all" || query) applyView(false);
  }
})();
`;

function renderLandingHeader(doc: ChangelogDocument): string {
  const lightIcon = doc.header?.brandIconLight;
  const darkIcon = doc.header?.brandIconDark;
  const hasDark = Boolean(darkIcon);
  const iconHtml = [
    lightIcon
      ? `<img class="cl-brand-light${hasDark ? " has-dark" : ""}" src="${escapeHtml(lightIcon)}" alt="" aria-hidden="true">`
      : "",
    darkIcon
      ? `<img class="cl-brand-dark" src="${escapeHtml(darkIcon)}" alt="" aria-hidden="true">`
      : "",
  ].join("");

  const downloadLink = doc.header?.hasDownloads
    ? '<a class="cl-nav-link" href="/downloads">Download</a>'
    : "";
  const ctaLink = doc.header?.hasAuthentication
    ? '<a class="cl-nav-cta" href="/sign-in">Sign in</a>'
    : '<a class="cl-nav-cta" href="/">Open app</a>';

  return [
    '<header class="cl-topbar"><div class="cl-topbar-inner">',
    `<a class="cl-brand" href="/">${iconHtml}<span>${escapeHtml(doc.appName)}</span></a>`,
    '<nav class="cl-nav" aria-label="Primary">',
    downloadLink,
    '<button type="button" class="cl-theme-btn" data-theme-toggle aria-label="Toggle theme">☾</button>',
    ctaLink,
    "</nav>",
    "</div></header>",
  ].join("");
}

function renderDocumentShell(options: {
  title: string;
  description: string;
  canonical?: string;
  markdownHref: string;
  markdownText: string;
  doc: ChangelogDocument;
  bodyHtml: string;
}): string {
  const canonicalTag = options.canonical
    ? `<link rel="canonical" href="${escapeHtml(options.canonical)}">`
    : "";
  const safeEmbeddedMarkdown = options.markdownText.replaceAll("</script", "<\\/script");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(options.title)}</title>`,
    `<meta name="description" content="${escapeHtml(options.description)}">`,
    `<meta property="og:title" content="${escapeHtml(options.title)}">`,
    `<meta property="og:description" content="${escapeHtml(options.description)}">`,
    '<meta property="og:type" content="website">',
    canonicalTag,
    `<link rel="alternate" type="text/markdown" href="${escapeHtml(options.markdownHref)}">`,
    '<link rel="alternate" type="application/json" href="/changelog.json">',
    `<style>${CHANGELOG_CSS}</style>`,
    "</head>",
    "<body>",
    renderLandingHeader(options.doc),
    `<main class="cl-main">${options.bodyHtml}</main>`,
    `<script type="text/plain" id="cl-markdown-source">${safeEmbeddedMarkdown}</script>`,
    `<script>${CHANGELOG_SCRIPT}</script>`,
    "</body>",
    "</html>",
  ].join("");
}

function renderToolsHtml(): string {
  return [
    '<div class="cl-tools">',
    `<div class="cl-search-wrap">${SEARCH_ICON_SVG}<input type="search" class="cl-search" data-changelog-search placeholder="Search updates…" aria-label="Search changelog" autocomplete="off" spellcheck="false"></div>`,
    `<button type="button" class="cl-copy-btn" data-copy-markdown>${COPY_ICON_SVG}<span data-copy-label>Copy Markdown</span></button>`,
    "</div>",
  ].join("");
}

export function renderChangelogHtml(doc: ChangelogDocument): string {
  const filterPills = doc.platforms.length > 0
    ? [
      '<div class="cl-filters" role="toolbar" aria-label="Filter updates by platform">',
      `<button type="button" class="cl-pill" data-filter-platform="all" aria-pressed="true">All <span class="cl-pill-count">${doc.totalChanges}</span></button>`,
      ...doc.platforms.map(
        p => `<button type="button" class="cl-pill" data-filter-platform="${escapeHtml(p.platform)}" aria-pressed="false">${platformIconSvg(p.platform)}<span>${escapeHtml(p.label)}</span> <span class="cl-pill-count">${p.count}</span></button>`,
      ),
      "</div>",
    ].join("")
    : '<div class="cl-filters"></div>';

  const controlsHtml = doc.days.length > 0
    ? `<div class="cl-controls">${filterPills}${renderToolsHtml()}</div>`
    : "";

  const timelineHtml = doc.days.length === 0
    ? '<div class="cl-empty"><h2>No updates published yet</h2><p>Updates will appear here as new changes ship.</p></div>'
    : [
      `<div class="cl-timeline">${doc.days
        .map(day => [
          `<article class="cl-day" data-date="${escapeHtml(day.date)}">`,
          '<div class="cl-day-rail">',
          `<a class="cl-day-link" href="/changelog/${escapeHtml(day.date)}">${escapeHtml(day.label)}</a>`,
          `<span class="cl-day-count">${day.changeCount} update${day.changeCount === 1 ? "" : "s"}</span>`,
          "</div>",
          `<div class="cl-day-groups">${day.platforms.map(g => renderPlatformSectionHtml(day, g, "index")).join("")}</div>`,
          "</article>",
        ].join(""))
        .join("")}</div>`,
      '<div class="cl-no-results" data-no-results hidden><h2>No matching updates</h2><p>Try a different keyword or clear the platform filter.</p><button type="button" class="cl-clear-btn" data-clear-search>Clear filters</button></div>',
    ].join("");

  const bodyHtml = [
    '<section class="cl-hero">',
    `<h1 class="cl-title">What\u2019s new in ${escapeHtml(doc.appName)}.</h1>`,
    "</section>",
    controlsHtml,
    timelineHtml,
  ].join("");

  return renderDocumentShell({
    title: `${doc.appName} Changelog`,
    description: `Product updates and release notes for ${doc.appName}.`,
    canonical: doc.origin ? `${doc.origin}/changelog` : undefined,
    markdownHref: "/changelog.md",
    markdownText: renderChangelogMarkdown(doc),
    doc,
    bodyHtml,
  });
}

export function renderChangelogDayHtml(
  doc: ChangelogDocument,
  day: ChangelogDay,
  neighbors?: { newer?: string; older?: string },
): string {
  const jumpPills = day.platforms.length > 0
    ? [
      '<div class="cl-filters" aria-label="Jump to platform">',
      ...day.platforms.map(
        g => `<a class="cl-pill" href="#${escapeHtml(g.platform)}">${platformIconSvg(g.platform)}<span>${escapeHtml(g.label)}</span> <span class="cl-pill-count">${g.changeCount}</span></a>`,
      ),
      "</div>",
    ].join("")
    : '<div class="cl-filters"></div>';

  const controlsHtml = `<div class="cl-controls">${jumpPills}${renderToolsHtml()}</div>`;

  const pager = neighbors?.newer || neighbors?.older
    ? [
      '<nav class="cl-pager" aria-label="Adjacent changelog days">',
      neighbors.newer
        ? `<a href="/changelog/${escapeHtml(neighbors.newer)}">\u2190 ${escapeHtml(formatIsoDate(neighbors.newer))}</a>`
        : "<span></span>",
      neighbors.older
        ? `<a href="/changelog/${escapeHtml(neighbors.older)}">${escapeHtml(formatIsoDate(neighbors.older))} \u2192</a>`
        : "<span></span>",
      "</nav>",
    ].join("")
    : "";

  const bodyHtml = [
    '<section class="cl-hero">',
    '<a class="cl-back" href="/changelog">\u2190 All updates</a>',
    `<h1 class="cl-title">${escapeHtml(day.label)}</h1>`,
    "</section>",
    controlsHtml,
    `<div class="cl-day-groups">${day.platforms.map(g => renderPlatformSectionHtml(day, g, "day")).join("")}</div>`,
    '<div class="cl-no-results" data-no-results hidden><h2>No matching updates</h2><p>Try a different keyword.</p><button type="button" class="cl-clear-btn" data-clear-search>Clear search</button></div>',
    pager,
  ].join("");

  return renderDocumentShell({
    title: `${day.label} — ${doc.appName} Changelog`,
    description: `${day.changeCount} product update${day.changeCount === 1 ? "" : "s"} for ${doc.appName} on ${day.label}.`,
    canonical: doc.origin ? `${doc.origin}/changelog/${day.date}` : undefined,
    markdownHref: `/changelog/${day.date}.md`,
    markdownText: renderChangelogDayMarkdown(doc, day),
    doc,
    bodyHtml,
  });
}

const STATIC_PREFIX = "/.disposabl/changelog";

const HTML_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "img-src 'self' https: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ");

export type ChangelogResponseFormat = "html" | "markdown" | "json";

function responseHeaders(format: ChangelogResponseFormat, negotiate: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
    "X-Content-Type-Options": "nosniff",
  };
  if (negotiate) headers.Vary = "Accept";
  if (format === "html") {
    headers["Content-Type"] = "text/html; charset=utf-8";
    headers["Content-Security-Policy"] = HTML_CSP;
  } else if (format === "markdown") {
    headers["Content-Type"] = "text/markdown; charset=utf-8";
  } else {
    headers["Content-Type"] = "application/json; charset=utf-8";
  }
  return headers;
}

export function selectChangelogFormat(acceptHeader: string | null): ChangelogResponseFormat {
  if (!acceptHeader) return "html";
  const lower = acceptHeader.toLowerCase();
  if (lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  if (lower.includes("application/json")) return "json";
  if (lower.includes("text/plain") && !lower.includes("*/*")) return "markdown";
  return "html";
}

export async function resolveChangelogRequest(
  pathname: string,
  acceptHeader: string | null,
  options: {
    readStatic?: (assetPath: string) => Promise<string | null>;
    fallbackDoc: ChangelogDocument;
  },
): Promise<Response> {
  const doc = options.fallbackDoc;
  const readStatic = options.readStatic;

  const serve = async (
    assetPath: string,
    format: ChangelogResponseFormat,
    negotiate: boolean,
    fallbackBody: () => string,
  ): Promise<Response> => {
    const body = (readStatic ? await readStatic(assetPath) : null) ?? fallbackBody();
    return new Response(body, {
      status: 200,
      headers: responseHeaders(format, negotiate),
    });
  };

  if (pathname === "/changelog" || pathname === "/changelog/") {
    const format = selectChangelogFormat(acceptHeader);
    if (format === "markdown") {
      return serve(`${STATIC_PREFIX}/changelog.md`, "markdown", true, () => renderChangelogMarkdown(doc));
    }
    if (format === "json") {
      return serve(`${STATIC_PREFIX}/changelog.json`, "json", true, () => JSON.stringify(doc, null, 2) + "\n");
    }
    return serve(`${STATIC_PREFIX}/index.html`, "html", true, () => renderChangelogHtml(doc));
  }

  if (pathname === "/changelog.md") {
    return serve(`${STATIC_PREFIX}/changelog.md`, "markdown", false, () => renderChangelogMarkdown(doc));
  }

  if (pathname === "/changelog.json") {
    return serve(`${STATIC_PREFIX}/changelog.json`, "json", false, () => JSON.stringify(doc, null, 2) + "\n");
  }

  if (pathname.startsWith("/changelog/")) {
    const rest = pathname.slice("/changelog/".length).replace(/\/+$/, "");
    const mdMatch = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(rest);
    if (mdMatch && isValidIsoDate(mdMatch[1])) {
      const date = mdMatch[1];
      const staticText = readStatic ? await readStatic(`${STATIC_PREFIX}/days/${date}.md`) : null;
      if (staticText !== null) {
        return new Response(staticText, { status: 200, headers: responseHeaders("markdown", false) });
      }
      const day = doc.days.find(item => item.date === date);
      if (!day) return new Response("Not Found", { status: 404 });
      return new Response(renderChangelogDayMarkdown(doc, day), {
        status: 200,
        headers: responseHeaders("markdown", false),
      });
    }

    if (isValidIsoDate(rest)) {
      const date = rest;
      const format = selectChangelogFormat(acceptHeader);
      const dayIndex = doc.days.findIndex(item => item.date === date);
      if (format === "markdown") {
        const staticText = readStatic ? await readStatic(`${STATIC_PREFIX}/days/${date}.md`) : null;
        if (staticText !== null) {
          return new Response(staticText, { status: 200, headers: responseHeaders("markdown", true) });
        }
        if (dayIndex < 0) return new Response("Not Found", { status: 404 });
        return new Response(renderChangelogDayMarkdown(doc, doc.days[dayIndex]), {
          status: 200,
          headers: responseHeaders("markdown", true),
        });
      }
      if (format === "json") {
        if (dayIndex < 0) return new Response(JSON.stringify({ error: "NOT_FOUND" }), { status: 404, headers: responseHeaders("json", true) });
        return new Response(JSON.stringify(doc.days[dayIndex], null, 2) + "\n", {
          status: 200,
          headers: responseHeaders("json", true),
        });
      }
      const staticHtml = readStatic ? await readStatic(`${STATIC_PREFIX}/days/${date}.html`) : null;
      if (staticHtml !== null) {
        return new Response(staticHtml, { status: 200, headers: responseHeaders("html", true) });
      }
      if (dayIndex < 0) return new Response("Not Found", { status: 404 });
      const newer = dayIndex > 0 ? doc.days[dayIndex - 1].date : undefined;
      const older = dayIndex + 1 < doc.days.length ? doc.days[dayIndex + 1].date : undefined;
      return new Response(renderChangelogDayHtml(doc, doc.days[dayIndex], { newer, older }), {
        status: 200,
        headers: responseHeaders("html", true),
      });
    }
  }

  return new Response("Not Found", { status: 404 });
}
