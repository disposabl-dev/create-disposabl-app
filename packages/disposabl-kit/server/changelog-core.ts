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

export interface ChangelogDocument {
  appName: string;
  appVersion?: string;
  origin?: string;
  environment?: "production" | "preview" | "local";
  pullRequest?: number;
  commitSha?: string;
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
    environment?: "production" | "preview" | "local";
    pullRequest?: number;
    commitSha?: string;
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
    ...(meta.environment ? { environment: meta.environment } : {}),
    ...(meta.pullRequest !== undefined ? { pullRequest: meta.pullRequest } : {}),
    ...(meta.commitSha ? { commitSha: meta.commitSha } : {}),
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
    // Inline code: `code`
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        out += `<code>${escapeHtml(text.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }
    // Bold: **text**
    if (text[i] === "*" && text[i + 1] === "*") {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        out += `<strong>${escapeHtml(text.slice(i + 2, end))}</strong>`;
        i = end + 2;
        continue;
      }
    }
    // Markdown link: [label](url)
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

export function renderChangelogMarkdown(doc: ChangelogDocument): string {
  const lines: string[] = [
    `# ${doc.appName} Changelog`,
    "",
  ];
  if (doc.environment === "preview" && doc.pullRequest !== undefined) {
    lines.push(`> Preview build · PR #${doc.pullRequest}${doc.commitSha ? ` · \`${doc.commitSha.slice(0, 7)}\`` : ""}`, "");
  }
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

  // Flatten into renderable units while keeping item titles attached
  type RenderLine = { title?: string; bullet: string; isFirstOfTitle: boolean };
  const rows: RenderLine[] = [];
  for (const item of group.items) {
    item.bullets.forEach((bullet, index) => {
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

  return [
    `<section class="cl-card" id="${escapeHtml(sectionId)}" data-platform="${escapeHtml(group.platform)}">`,
    `<div class="cl-card-head">`,
    `<div class="cl-platform-tag">`,
    `<span class="cl-dot cl-dot-${escapeHtml(group.platform)}" aria-hidden="true"></span>`,
    `<span class="cl-platform-name">${escapeHtml(group.label)}</span>`,
    `<span class="cl-platform-count">${group.changeCount}</span>`,
    `</div>`,
    `<a class="cl-anchor" href="${escapeHtml(directPath)}" data-copy-link="${escapeHtml(directPath)}" title="Direct link to ${escapeHtml(group.label)} on ${escapeHtml(day.date)}" aria-label="Direct link to ${escapeHtml(group.label)} on ${escapeHtml(day.date)}">#${escapeHtml(group.platform)}</a>`,
    `</div>`,
    `<div class="cl-card-body">${bodyHtml}</div>`,
    `</section>`,
  ].join("");
}

const CHANGELOG_CSS = `
:root {
  color-scheme: light dark;
  --bg: #fafafa;
  --bg-elev: #ffffff;
  --bg-subtle: #f4f4f5;
  --fg: #09090b;
  --fg-muted: #52525b;
  --fg-faint: #71717a;
  --border: #e4e4e7;
  --border-strong: #d4d4d8;
  --accent: #09090b;
  --accent-fg: #fafafa;
  --highlight: #2563eb;
  --highlight-bg: rgba(37, 99, 235, 0.08);
  --code-bg: #f4f4f5;
  --header-bg: rgba(250, 250, 250, 0.84);
  --radius: 12px;
  --font-sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
  --font-mono: ui-monospace, "SF Mono", "Geist Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #08080a;
    --bg-elev: #111114;
    --bg-subtle: #18181d;
    --fg: #f4f4f6;
    --fg-muted: #a1a1aa;
    --fg-faint: #71717a;
    --border: #222228;
    --border-strong: #32323b;
    --accent: #f4f4f6;
    --accent-fg: #09090b;
    --highlight: #3b82f6;
    --highlight-bg: rgba(59, 130, 246, 0.14);
    --code-bg: #1b1b21;
    --header-bg: rgba(8, 8, 10, 0.82);
  }
}
:root[data-theme="dark"] {
  --bg: #08080a;
  --bg-elev: #111114;
  --bg-subtle: #18181d;
  --fg: #f4f4f6;
  --fg-muted: #a1a1aa;
  --fg-faint: #71717a;
  --border: #222228;
  --border-strong: #32323b;
  --accent: #f4f4f6;
  --accent-fg: #09090b;
  --highlight: #3b82f6;
  --highlight-bg: rgba(59, 130, 246, 0.14);
  --code-bg: #1b1b21;
  --header-bg: rgba(8, 8, 10, 0.82);
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
a { color: inherit; }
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
  max-width: 980px;
  margin: 0 auto;
  padding: 0 20px;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.cl-crumb {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 14px;
}
.cl-brand {
  font-weight: 600;
  letter-spacing: -0.02em;
  text-decoration: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cl-brand:hover { opacity: 0.78; }
.cl-sep { color: var(--fg-faint); user-select: none; }
.cl-crumb-current { color: var(--fg-muted); text-decoration: none; white-space: nowrap; }
.cl-crumb-current:hover { color: var(--fg); }
.cl-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.cl-meta-link, .cl-theme-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  text-decoration: none;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.cl-meta-link:hover, .cl-theme-btn:hover {
  color: var(--fg);
  border-color: var(--border-strong);
  background: var(--bg-subtle);
}
.cl-theme-btn { width: 32px; padding: 0; font-family: var(--font-sans); font-size: 14px; }
.cl-main {
  max-width: 980px;
  margin: 0 auto;
  padding: 48px 20px 88px;
}
.cl-hero {
  margin-bottom: 32px;
}
.cl-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 16px;
  font-size: 13px;
  color: var(--fg-muted);
  text-decoration: none;
}
.cl-back:hover { color: var(--fg); }
.cl-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.cl-title {
  margin: 0;
  font-size: clamp(28px, 5vw, 40px);
  font-weight: 650;
  letter-spacing: -0.035em;
  line-height: 1.12;
}
.cl-preview-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--highlight);
  background: var(--highlight-bg);
  color: var(--highlight);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 500;
}
.cl-subtitle {
  margin: 10px 0 0;
  color: var(--fg-muted);
  font-size: 15px;
  max-width: 56ch;
}
.cl-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 4px 0 20px;
  margin-bottom: 24px;
  border-bottom: 1px solid var(--border);
  -webkit-overflow-scrolling: touch;
}
.cl-filters::-webkit-scrollbar { display: none; }
.cl-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  height: 32px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  color: var(--fg-muted);
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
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
.cl-timeline {
  display: flex;
  flex-direction: column;
  gap: 44px;
}
.cl-day {
  display: grid;
  grid-template-columns: 184px minmax(0, 1fr);
  gap: 28px;
  align-items: start;
}
.cl-day + .cl-day {
  padding-top: 40px;
  border-top: 1px solid var(--border);
}
.cl-day[hidden], .cl-card[hidden] { display: none !important; }
.cl-day-rail {
  position: sticky;
  top: 76px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cl-day-link {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.015em;
  text-decoration: none;
}
.cl-day-link:hover { text-decoration: underline; text-underline-offset: 3px; }
.cl-day-iso {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--fg-faint);
}
.cl-day-count {
  font-size: 12px;
  color: var(--fg-muted);
  margin-top: 2px;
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
.cl-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--fg-faint);
  flex-shrink: 0;
}
.cl-dot-web { background: #3b82f6; }
.cl-dot-ios { background: #a855f7; }
.cl-dot-android { background: #22c55e; }
.cl-dot-macos { background: #6366f1; }
.cl-dot-linux { background: #f59e0b; }
.cl-dot-windows { background: #06b6d4; }
.cl-dot-api { background: #ec4899; }
.cl-dot-mcp { background: #14b8a6; }
.cl-dot-cli { background: #eab308; }
.cl-dot-typescript-sdk { background: #0ea5e9; }
.cl-dot-claude-plugin { background: #f97316; }
.cl-dot-codex-plugin { background: #10b981; }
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
.cl-empty {
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius);
  padding: 40px 24px;
  text-align: center;
  color: var(--fg-muted);
}
.cl-empty h2 {
  margin: 0 0 6px;
  font-size: 16px;
  font-weight: 600;
  color: var(--fg);
}
.cl-empty p { margin: 0; font-size: 14px; }
.cl-pager {
  margin-top: 40px;
  padding-top: 24px;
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
  .cl-main { padding: 28px 16px 64px; }
  .cl-topbar-inner { padding: 0 16px; }
  .cl-day {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .cl-day + .cl-day { padding-top: 28px; }
  .cl-timeline { gap: 28px; }
  .cl-day-rail {
    position: static;
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  .cl-day-count { margin-top: 0; }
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

  const filterButtons = [...document.querySelectorAll("[data-filter-platform]")];
  if (filterButtons.length > 0) {
    const days = [...document.querySelectorAll(".cl-day")];
    const applyFilter = (platform, pushUrl) => {
      const active = platform && filterButtons.some(b => b.dataset.filterPlatform === platform) ? platform : "all";
      for (const btn of filterButtons) {
        const selected = btn.dataset.filterPlatform === active;
        btn.setAttribute("aria-pressed", String(selected));
      }
      for (const day of days) {
        let visibleCards = 0;
        for (const card of day.querySelectorAll(".cl-card")) {
          const match = active === "all" || card.dataset.platform === active;
          card.hidden = !match;
          if (match) visibleCards++;
        }
        day.hidden = visibleCards === 0;
      }
      if (pushUrl) {
        const url = new URL(location.href);
        if (active === "all") url.searchParams.delete("platform");
        else url.searchParams.set("platform", active);
        history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
    };
    for (const btn of filterButtons) {
      btn.addEventListener("click", () => applyFilter(btn.dataset.filterPlatform, true));
    }
    const initial = new URLSearchParams(location.search).get("platform") || "all";
    if (initial !== "all") applyFilter(initial, false);
  }
})();
`;

function renderDocumentShell(options: {
  title: string;
  description: string;
  canonical?: string;
  markdownHref: string;
  appName: string;
  bodyHtml: string;
}): string {
  const canonicalTag = options.canonical
    ? `<link rel="canonical" href="${escapeHtml(options.canonical)}">`
    : "";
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
    '<header class="cl-topbar"><div class="cl-topbar-inner">',
    '<nav class="cl-crumb" aria-label="Breadcrumb">',
    `<a class="cl-brand" href="/">${escapeHtml(options.appName)}</a>`,
    '<span class="cl-sep" aria-hidden="true">/</span>',
    '<a class="cl-crumb-current" href="/changelog">Changelog</a>',
    "</nav>",
    '<div class="cl-actions">',
    `<a class="cl-meta-link" href="${escapeHtml(options.markdownHref)}" title="Plain Markdown for agents">MD</a>`,
    '<a class="cl-meta-link" href="/changelog.json" title="Structured JSON">JSON</a>',
    '<button type="button" class="cl-theme-btn" data-theme-toggle aria-label="Toggle theme">☾</button>',
    "</div>",
    "</div></header>",
    `<main class="cl-main">${options.bodyHtml}</main>`,
    `<script>${CHANGELOG_SCRIPT}</script>`,
    "</body>",
    "</html>",
  ].join("");
}

export function renderChangelogHtml(doc: ChangelogDocument): string {
  const previewBadge = doc.environment === "preview" && doc.pullRequest !== undefined
    ? `<span class="cl-preview-badge">Preview · PR #${doc.pullRequest}</span>`
    : "";

  const filterBar = doc.platforms.length > 1
    ? [
      '<div class="cl-filters" role="toolbar" aria-label="Filter updates by platform">',
      `<button type="button" class="cl-pill" data-filter-platform="all" aria-pressed="true">All <span class="cl-pill-count">${doc.totalChanges}</span></button>`,
      ...doc.platforms.map(
        p => `<button type="button" class="cl-pill" data-filter-platform="${escapeHtml(p.platform)}" aria-pressed="false">${escapeHtml(p.label)} <span class="cl-pill-count">${p.count}</span></button>`,
      ),
      "</div>",
    ].join("")
    : "";

  const timelineHtml = doc.days.length === 0
    ? '<div class="cl-empty"><h2>No updates published yet</h2><p>Daily platform updates will appear here as new changes ship.</p></div>'
    : `<div class="cl-timeline">${doc.days
      .map(day => [
        `<article class="cl-day" data-date="${escapeHtml(day.date)}">`,
        '<div class="cl-day-rail">',
        `<a class="cl-day-link" href="/changelog/${escapeHtml(day.date)}">${escapeHtml(day.label)}</a>`,
        `<span class="cl-day-iso">${escapeHtml(day.date)}</span>`,
        `<span class="cl-day-count">${day.changeCount} update${day.changeCount === 1 ? "" : "s"}</span>`,
        "</div>",
        `<div class="cl-day-groups">${day.platforms.map(g => renderPlatformSectionHtml(day, g, "index")).join("")}</div>`,
        "</article>",
      ].join(""))
      .join("")}</div>`;

  const bodyHtml = [
    '<section class="cl-hero">',
    `<div class="cl-title-row"><h1 class="cl-title">What\u2019s new in ${escapeHtml(doc.appName)}.</h1>${previewBadge}</div>`,
    '<p class="cl-subtitle">Daily product updates grouped by platform.</p>',
    "</section>",
    filterBar,
    timelineHtml,
  ].join("");

  return renderDocumentShell({
    title: `${doc.appName} Changelog`,
    description: `Daily product updates and release notes for ${doc.appName}, grouped by platform.`,
    canonical: doc.origin ? `${doc.origin}/changelog` : undefined,
    markdownHref: "/changelog.md",
    appName: doc.appName,
    bodyHtml,
  });
}

export function renderChangelogDayHtml(
  doc: ChangelogDocument,
  day: ChangelogDay,
  neighbors?: { newer?: string; older?: string },
): string {
  const jumpBar = day.platforms.length > 1
    ? [
      '<div class="cl-filters" aria-label="Jump to platform">',
      ...day.platforms.map(
        g => `<a class="cl-pill" href="#${escapeHtml(g.platform)}">${escapeHtml(g.label)} <span class="cl-pill-count">${g.changeCount}</span></a>`,
      ),
      "</div>",
    ].join("")
    : "";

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
    `<div class="cl-title-row"><h1 class="cl-title">${escapeHtml(day.label)}</h1><span class="cl-day-iso">${escapeHtml(day.date)}</span></div>`,
    `<p class="cl-subtitle">${day.changeCount} update${day.changeCount === 1 ? "" : "s"} across ${day.platforms.map(g => g.label).join(", ")}.</p>`,
    "</section>",
    jumpBar,
    `<div class="cl-day-groups">${day.platforms.map(g => renderPlatformSectionHtml(day, g, "day")).join("")}</div>`,
    pager,
  ].join("");

  return renderDocumentShell({
    title: `${day.label} — ${doc.appName} Changelog`,
    description: `${day.changeCount} product update${day.changeCount === 1 ? "" : "s"} for ${doc.appName} on ${day.label} (${day.platforms.map(g => g.label).join(", ")}).`,
    canonical: doc.origin ? `${doc.origin}/changelog/${day.date}` : undefined,
    markdownHref: `/changelog/${day.date}.md`,
    appName: doc.appName,
    bodyHtml,
  });
}
