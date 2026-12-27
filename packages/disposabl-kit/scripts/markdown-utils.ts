import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";
export { findRepoRoot } from "./_util";

const MD_EXTENSIONS = new Set([".md", ".mdx"]);
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export const stripQuotes = (v: string): string => v.trim().replace(/^(['"])(.*)\1$/, "$2").trim();

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function formatIsoDate(value: string): string {
  if (!isValidIsoDate(value)) return value;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export const humanizeSlug = (segment: string): string =>
  segment.replace(/^\d+[-_]+/, "").split(/[-_/]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

export const slugifyHeading = (text: string): string =>
  text.toLowerCase().replace(/[`*_~[\]()]/g, "").replace(/[^a-z0-9\s-]/g, "").trim().replace(/\s+/g, "-");

export function splitFrontmatter(source: string): { meta: Record<string, unknown>; body: string } {
  const text = source.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return { meta: {}, body: text };
  const end = text.indexOf("\n---", 4);
  if (end < 0) return { meta: {}, body: text };
  const meta: Record<string, unknown> = {};
  try {
    const parsed = Bun.YAML.parse(text.slice(4, end));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        meta[k.trim().toLowerCase()] = Array.isArray(v)
          ? v.map((item) => (typeof item === "string" ? stripQuotes(item) : item))
          : v instanceof Date ? v.toISOString().slice(0, 10) : v;
      }
    }
  } catch { /* ignore malformed frontmatter */ }
  const rest = text.slice(end + 4);
  return { meta, body: rest.startsWith("\n") ? rest.slice(1) : rest };
}

export const isHiddenFrontmatter = (meta: Record<string, unknown>): boolean =>
  meta.draft === true || meta.private === true || meta.published === false;

export const extractFirstHeading = (body: string): string | undefined => /^#\s+(.+)$/m.exec(body)?.[1]!.trim();

export function stripLeadingH1(body: string, title: string): string {
  const trimmed = body.trimStart();
  const match = /^#\s+(.+)\n+/.exec(trimmed);
  return match && match[1]!.trim().toLowerCase() === title.trim().toLowerCase() ? trimmed.slice(match[0].length) : body;
}

export function extractHeadings(body: string): Array<{ depth: number; title: string; id: string }> {
  const headings: Array<{ depth: number; title: string; id: string }> = [], seen = new Map<string, number>();
  let inFence = false;
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("```") || line.startsWith("~~~")) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^(#{2,4})\s+(.+)$/.exec(line);
    if (!m) continue;
    const title = m[2]!.replace(/\s+#+\s*$/, "").trim();
    const baseId = slugifyHeading(title) || "section";
    const count = seen.get(baseId) ?? 0;
    seen.set(baseId, count + 1);
    headings.push({ depth: m[1]!.length, title, id: count === 0 ? baseId : `${baseId}-${count}` });
  }
  return headings;
}

export const buildExcerpt = (body: string, maxLen = 260): string =>
  body.replace(/```[\s\S]*?```/g, " ").replace(/<[^>]+>/g, " ").replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/^#{1,6}\s+/gm, "").replace(/[*_`~>|]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, maxLen);

export function scanMarkdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  const walk = (cur: string) => {
    for (const entry of readdirSync(cur).sort()) {
      if (entry.startsWith(".") || entry.startsWith("_")) continue;
      const full = join(cur, entry), stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile() && MD_EXTENSIONS.has(extname(entry).toLowerCase())) results.push(full);
    }
  };
  walk(dir);
  return results;
}
