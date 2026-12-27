import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CHANGELOG_PLATFORMS, DEVELOPER_PLATFORMS, formatChangelogDayMd, formatChangelogMd,
  formatFullChangelogDayMd, formatFullChangelogMd, normalizeChangelogPlatform, platformLabel,
} from "../client/changelog/helpers";
import type { ChangelogDay, ChangelogDocument, ChangelogEntry, ChangelogPlatform, FullChangelogCommit, FullChangelogDay, FullChangelogDocument } from "../client/changelog/types";
import { readProjectManifest, runGit, writeStaticFile } from "./_util";
import { formatIsoDate, isValidIsoDate, MONTHS, splitFrontmatter, stripQuotes } from "./markdown-utils";

export { CHANGELOG_PLATFORMS, formatIsoDate, isValidIsoDate, normalizeChangelogPlatform, platformLabel };

const IGNORED = new Set(["readme.md", "template.md"]);
const ORDER = new Map<ChangelogPlatform, number>(CHANGELOG_PLATFORMS.map((id, i) => [id, i]));
const LONG_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_INDEX = new Map<string, number>(MONTHS.flatMap((m, i) => [[m.toLowerCase(), i + 1], [LONG_MONTHS[i]!, i + 1]]));
const COMMIT_TYPES = ["feat", "fix", "perf", "refactor", "docs", "build", "ci", "test", "chore", "other"];

export interface RawChangelogEntry {
  date: string; title: string; summary?: string; bullets: string[]; platforms: ChangelogPlatform[]; order?: number;
}
export const isDeveloperPlatform = (p: ChangelogPlatform) => DEVELOPER_PLATFORMS.has(p);

const sortPlatforms = (list: readonly ChangelogPlatform[]) =>
  [...new Set(list)].sort((a, b) => (ORDER.get(a) ?? 999) - (ORDER.get(b) ?? 999));

const parsePlatformList = (raw: string): ChangelogPlatform[] =>
  sortPlatforms(raw.replace(/^\[|\]$/g, "").split(/[,·|/]+/).map((s) => normalizeChangelogPlatform(stripQuotes(s))).filter((p): p is ChangelogPlatform => p !== null));

function parseDateHeading(raw: string): string | null {
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(raw)?.[1];
  if (iso && isValidIsoDate(iso)) return iso;
  const m = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\b/.exec(raw.trim());
  const month = m ? MONTH_INDEX.get(m[1]!.toLowerCase()) : undefined;
  if (!m || !month) return null;
  const candidate = `${m[3]}-${String(month).padStart(2, "0")}-${String(Number(m[2])).padStart(2, "0")}`;
  return isValidIsoDate(candidate) ? candidate : null;
}

type Draft = { date: string; title: string; platforms: ChangelogPlatform[]; paragraphs: string[]; bullets: string[] };

const finalizeDrafts = (drafts: Draft[], fallback: ChangelogPlatform[], startOrder: number): RawChangelogEntry[] => {
  let order = startOrder;
  return drafts.flatMap((d) => {
    const summary = d.paragraphs.join(" ").trim() || undefined;
    return !summary && !d.bullets.length ? [] : [{ date: d.date, title: d.title, summary, bullets: d.bullets, platforms: sortPlatforms(d.platforms.length ? d.platforms : fallback), order: order++ }];
  });
};

function pushLine(cur: Draft, line: string) {
  const bullet = /^[-*+]\s+(.+)$/.exec(line)?.[1]!.trim();
  if (bullet) cur.bullets.push(bullet);
  else (cur.bullets.length === 0 ? cur.paragraphs : cur.bullets).push(line);
}

export function parseRootChangelog(source: string, options: { defaultPlatforms?: readonly ChangelogPlatform[]; startOrder?: number } = {}): RawChangelogEntry[] {
  const text = source.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
  const fallback: ChangelogPlatform[] = options.defaultPlatforms?.length === 1 ? [...options.defaultPlatforms] : ["general"];
  const drafts: Draft[] = [];
  let date: string | null = null, cur: Draft | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || /^#\s+/.test(line)) continue;
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) { const parsed = parseDateHeading(h2[1]!); if (parsed) { date = parsed; cur = null; } continue; }
    if (!date) continue;
    const h3 = /^#{3,4}\s+(.+)$/.exec(line);
    if (h3) {
      const clean = h3[1]!.trim().replace(/\s*\([^)]*\)\s*$/, "").trim(), plat = normalizeChangelogPlatform(clean);
      cur = { date, title: plat ? "" : clean, platforms: plat ? [plat] : [], paragraphs: [], bullets: [] };
      drafts.push(cur);
      continue;
    }
    const platLine = /^platforms?\s*:\s*(.+)$/i.exec(line.replace(/^[_*]+|[_*]+$/g, "").trim());
    if (platLine && cur && !cur.paragraphs.length && !cur.bullets.length) {
      const parsed = parsePlatformList(platLine[1]!.replace(/^[_*]+|[_*]+$/g, ""));
      if (parsed.length) { cur.platforms = parsed; continue; }
    }
    if (!cur) { cur = { date, title: "", platforms: [], paragraphs: [], bullets: [] }; drafts.push(cur); }
    pushLine(cur, line);
  }
  return finalizeDrafts(drafts, fallback, options.startOrder ?? 0);
}

export function parseChangelogFragment(
  source: string,
  ctx: { filename: string; fallbackDate: string; defaultPlatforms?: readonly ChangelogPlatform[]; order?: number },
): RawChangelogEntry[] {
  const { meta, body } = splitFrontmatter(source);
  const dMeta = typeof meta.date === "string" ? stripQuotes(meta.date) : "";
  const dFile = /^(\d{4}-\d{2}-\d{2})/.exec(ctx.filename)?.[1] ?? "";
  const date = isValidIsoDate(dMeta) ? dMeta : isValidIsoDate(dFile) ? dFile : ctx.fallbackDate;
  const fmTitle = typeof meta.title === "string" ? stripQuotes(meta.title) : "";
  const rawP = meta.platforms ?? meta.platform;
  const fmPlatforms = parsePlatformList(Array.isArray(rawP) ? rawP.map(String).join(",") : typeof rawP === "string" ? rawP : "");
  const fallback: ChangelogPlatform[] = fmPlatforms.length ? fmPlatforms : ctx.defaultPlatforms?.length === 1 ? [...ctx.defaultPlatforms] : ["general"];

  const drafts: Draft[] = [];
  let cur: Draft | null = null;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("<!--")) continue;
    const h = /^#{1,4}\s+(.+)$/.exec(line);
    if (h) {
      const clean = h[1]!.trim().replace(/\s*\([^)]*\)\s*$/, "").trim(), plat = normalizeChangelogPlatform(clean);
      const prev: ChangelogPlatform[] = cur ? cur.platforms : [];
      cur = { date, title: plat ? fmTitle : clean, platforms: plat ? [plat] : prev, paragraphs: [], bullets: [] };
      drafts.push(cur);
      continue;
    }
    if (!cur) { cur = { date, title: fmTitle, platforms: [], paragraphs: [], bullets: [] }; drafts.push(cur); }
    pushLine(cur, line);
  }
  return finalizeDrafts(drafts, fallback, ctx.order ?? 0);
}

const isTechnical = (platforms: readonly ChangelogPlatform[]) => platforms.length > 0 && platforms.every((p) => DEVELOPER_PLATFORMS.has(p));

function mergeEntries(entries: readonly RawChangelogEntry[]): ChangelogEntry[] {
  const merged: ChangelogEntry[] = [];
  for (const raw of entries) {
    const title = raw.title.trim(), summary = raw.summary?.trim() || undefined;
    const bullets = raw.bullets.map((b) => b.trim()).filter(Boolean);
    const platforms = sortPlatforms(raw.platforms.length ? raw.platforms : ["general"]);
    if (!summary && !bullets.length) continue;
    const sameContent = merged.find((e) => e.title === title && (e.summary ?? "") === (summary ?? "") && e.bullets.length === bullets.length && e.bullets.every((b, i) => b.toLowerCase() === bullets[i]?.toLowerCase()));
    if (sameContent) { sameContent.platforms = sortPlatforms([...sameContent.platforms, ...platforms]); sameContent.technical = isTechnical(sameContent.platforms); continue; }
    const sameBucket = title ? merged.find((e) => e.title === title && e.platforms.length === platforms.length && e.platforms.every((p, i) => p === platforms[i])) : undefined;
    if (sameBucket) {
      if (!sameBucket.summary && summary) sameBucket.summary = summary;
      const seen = new Set(sameBucket.bullets.map((b) => b.toLowerCase()));
      for (const b of bullets) if (!seen.has(b.toLowerCase())) { seen.add(b.toLowerCase()); sameBucket.bullets.push(b); }
      continue;
    }
    merged.push({ title, ...(summary ? { summary } : {}), bullets, platforms, technical: isTechnical(platforms) });
  }
  return merged;
}

function groupByDate(rawEntries: readonly RawChangelogEntry[]): Map<string, RawChangelogEntry[]> {
  const map = new Map<string, RawChangelogEntry[]>();
  for (const e of [...rawEntries].sort((a, b) => b.date.localeCompare(a.date) || (a.order ?? 0) - (b.order ?? 0))) {
    if (!isValidIsoDate(e.date)) continue;
    const list = map.get(e.date) ?? []; list.push(e); map.set(e.date, list);
  }
  return map;
}

export function buildChangelogDocument(rawEntries: readonly RawChangelogEntry[], options: { appName?: string } = {}): ChangelogDocument {
  const appName = options.appName?.trim() || "App", byDate = groupByDate(rawEntries), allPlatforms = new Set<ChangelogPlatform>(), days: ChangelogDay[] = [];
  let totalEntries = 0;
  for (const date of [...byDate.keys()].sort((a, b) => b.localeCompare(a))) {
    const entries = mergeEntries(byDate.get(date)!);
    if (!entries.length) continue;
    const dayPlatforms = sortPlatforms(entries.flatMap((e) => e.platforms).filter((p) => p !== "general"));
    for (const p of dayPlatforms) allPlatforms.add(p);
    days.push({ date, label: formatIsoDate(date), entries, platforms: dayPlatforms });
    totalEntries += entries.length;
  }
  return {
    appName,
    platforms: sortPlatforms([...allPlatforms]).map((platform) => ({ platform, label: platformLabel(platform), technical: isDeveloperPlatform(platform) })),
    days, totalEntries,
  };
}

export function collectGitCommits(rootDir: string, maxCommits = 300): FullChangelogCommit[] {
  if (!existsSync(join(rootDir, ".git"))) return [];
  const res = runGit(rootDir, ["log", "--no-merges", `--max-count=${maxCommits}`, "--format=%h%x1f%cI%x1f%s%x1f%b%x1e"]);
  if (!res.ok) return [];
  const commits: FullChangelogCommit[] = [];
  for (const rec of res.stdout.split("\x1e")) {
    const trimmed = rec.trim();
    if (!trimmed) continue;
    const [hashRaw, isoRaw, subjectRaw, bodyRaw = ""] = trimmed.split("\x1f");
    const hash = hashRaw?.trim(), subject = subjectRaw?.trim(), dt = isoRaw ? new Date(isoRaw.trim()) : null;
    if (!hash || !subject || !dt || Number.isNaN(dt.getTime())) continue;
    const pr = /\(#(\d+)\)\s*$/.exec(subject)?.[1], conv = /^([a-z]+)(?:\(([^)]+)\))?!?:\s+/.exec(subject);
    const rawType = conv?.[1]!.toLowerCase() ?? "other", scope = conv?.[2]?.trim() || undefined;
    const body = bodyRaw.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter((l) => l && !/^(co-authored-by|signed-off-by|reviewed-by|change-id|cherry picked from):/i.test(l)).slice(0, 6);
    commits.push({
      hash, date: dt.toISOString().slice(0, 10), subject, type: COMMIT_TYPES.includes(rawType) ? rawType : "other",
      ...(scope ? { scope } : {}), ...(pr ? { pr: Number(pr) } : {}), ...(body.length ? { body } : {}),
    });
  }
  return commits;
}

export function buildFullChangelogDocument(commits: readonly FullChangelogCommit[], rawEntries: readonly RawChangelogEntry[], options: { appName?: string } = {}): FullChangelogDocument {
  const appName = options.appName?.trim() || "App", commitsByDate = new Map<string, FullChangelogCommit[]>(), entriesByDate = groupByDate(rawEntries), typeSet = new Set<string>();
  for (const c of commits) {
    if (!isValidIsoDate(c.date)) continue;
    typeSet.add(c.type);
    const list = commitsByDate.get(c.date) ?? []; list.push(c); commitsByDate.set(c.date, list);
  }
  const days: FullChangelogDay[] = [];
  for (const date of [...new Set([...commitsByDate.keys(), ...entriesByDate.keys()])].sort((a, b) => b.localeCompare(a))) {
    const dayCommits = commitsByDate.get(date) ?? [], dayEntries = mergeEntries(entriesByDate.get(date) ?? []);
    if (dayCommits.length || dayEntries.length) days.push({ date, label: formatIsoDate(date), commits: dayCommits, entries: dayEntries });
  }
  const latest = commits[0];
  return {
    appName, ...(latest ? { latestHash: latest.hash, latestDate: latest.date } : {}), totalCommits: commits.length,
    types: [...typeSet].sort((a, b) => (COMMIT_TYPES.indexOf(a) + 1 || 999) - (COMMIT_TYPES.indexOf(b) + 1 || 999)), days,
  };
}

export function collectChangelogs(rootDir: string): { changelog: ChangelogDocument; fullChangelog: FullChangelogDocument } {
  const m = readProjectManifest(rootDir);
  const appName = m.name?.trim() || "App";
  const defaultPlatforms = Array.isArray(m.platforms) ? m.platforms.map((p) => normalizeChangelogPlatform(String(p))).filter((p): p is ChangelogPlatform => p !== null) : [];
  const rawEntries: RawChangelogEntry[] = [];
  let order = 0;
  const rootPath = join(rootDir, "CHANGELOG.md");
  if (existsSync(rootPath) && statSync(rootPath).isFile()) {
    const parsed = parseRootChangelog(readFileSync(rootPath, "utf8"), { defaultPlatforms, startOrder: order });
    rawEntries.push(...parsed); order += parsed.length;
  }
  const fragDir = join(rootDir, ".changelog");
  if (existsSync(fragDir)) {
    for (const name of readdirSync(fragDir).filter((n) => n.endsWith(".md") && !n.startsWith(".") && !IGNORED.has(n.toLowerCase())).sort().reverse()) {
      const file = join(fragDir, name), stat = statSync(file);
      if (stat.isFile()) rawEntries.push(...parseChangelogFragment(readFileSync(file, "utf8"), { filename: name, fallbackDate: stat.mtime.toISOString().slice(0, 10), defaultPlatforms, order: order++ }));
    }
  }
  const commits = collectGitCommits(rootDir);
  return { changelog: buildChangelogDocument(rawEntries, { appName }), fullChangelog: buildFullChangelogDocument(commits, rawEntries, { appName }) };
}

export function writeStaticChangelogs(rootDir: string, distDir = resolve(rootDir, "apps/app/dist/static")) {
  if (!existsSync(distDir)) return null;
  const { changelog, fullChangelog } = collectChangelogs(rootDir);
  writeStaticFile(distDir, "changelog.md", formatChangelogMd(changelog));
  writeStaticFile(distDir, "changelog.json", JSON.stringify(changelog, null, 2) + "\n");
  writeStaticFile(distDir, "changelog-full.md", formatFullChangelogMd(fullChangelog));
  writeStaticFile(distDir, "changelog-full.json", JSON.stringify(fullChangelog, null, 2) + "\n");
  for (const day of changelog.days) {
    writeStaticFile(distDir, `changelog/${day.date}.md`, formatChangelogDayMd(changelog.appName, day));
    writeStaticFile(distDir, `changelog/${day.date}.json`, JSON.stringify(day, null, 2) + "\n");
  }
  for (const day of fullChangelog.days) {
    writeStaticFile(distDir, `changelog-full/${day.date}.md`, formatFullChangelogDayMd(fullChangelog.appName, day));
    writeStaticFile(distDir, `changelog-full/${day.date}.json`, JSON.stringify(day, null, 2) + "\n");
  }
  return { changelog, fullChangelog };
}
