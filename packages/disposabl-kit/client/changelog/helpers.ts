import type {
  ChangelogDay,
  ChangelogDocument,
  ChangelogEntry,
  ChangelogPlatform,
  FullChangelogCommit,
  FullChangelogDay,
  FullChangelogDocument,
} from "./types";

const LABELS: Record<ChangelogPlatform, string> = {
  web: "Web",
  ios: "iOS",
  android: "Android",
  macos: "Mac",
  linux: "Linux",
  windows: "Windows",
  api: "API",
  mcp: "MCP",
  cli: "CLI",
  "typescript-sdk": "SDK",
  "claude-plugin": "Claude Plugin",
  "codex-plugin": "Codex Plugin",
  general: "All platforms",
};
export const CHANGELOG_PLATFORMS: readonly ChangelogPlatform[] = Object.keys(
  LABELS,
) as ChangelogPlatform[];
export const DEVELOPER_PLATFORMS = new Set<ChangelogPlatform>([
  "api",
  "mcp",
  "cli",
  "typescript-sdk",
  "claude-plugin",
  "codex-plugin",
]);
const ALIASES: Record<string, ChangelogPlatform> = {
  website: "web",
  iphone: "ios",
  ipad: "ios",
  mac: "macos",
  osx: "macos",
  win: "windows",
  rest: "api",
  sdk: "typescript-sdk",
  "ts-sdk": "typescript-sdk",
  claude: "claude-plugin",
  codex: "codex-plugin",
  all: "general",
};

export const platformLabel = (p: ChangelogPlatform) => LABELS[p] ?? p;
export function normalizeChangelogPlatform(raw: string): ChangelogPlatform | null {
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  return key in LABELS ? (key as ChangelogPlatform) : (ALIASES[key] ?? null);
}

const hasText = (q: string, values: ReadonlyArray<string | undefined>) =>
  !q || values.some((v) => v?.toLowerCase().includes(q));
const matchesEntry = (entry: ChangelogEntry, selectedPlatform: string, query: string): boolean =>
  (!selectedPlatform ||
    entry.platforms.includes(selectedPlatform as ChangelogPlatform) ||
    entry.platforms.includes("general")) &&
  hasText(query, [
    entry.title,
    entry.summary,
    ...entry.bullets,
    ...entry.platforms.flatMap((p) => [p, platformLabel(p)]),
  ]);

export function filterChangelogDays<Body>(
  days: readonly ChangelogDay<Body>[],
  selectedPlatform: string,
  rawQuery: string,
  includeTechnical = false,
) {
  const q = rawQuery.trim().toLowerCase();
  return days.flatMap((day) => {
    const entries = day.entries.filter(
      (e) => (includeTechnical || !e.technical) && matchesEntry(e, selectedPlatform, q),
    );
    return entries.length ? [{ day, entries }] : [];
  });
}

export function filterFullChangelogDays<Body>(
  days: readonly FullChangelogDay<Body>[],
  selectedPlatform: string,
  selectedType: string,
  rawQuery: string,
) {
  const q = rawQuery.trim().toLowerCase();
  return days.flatMap((day) => {
    const commits = selectedPlatform
      ? []
      : day.commits.filter(
          (c) =>
            (!selectedType || c.type === selectedType) &&
            hasText(q, [c.hash, c.subject, c.scope, ...(c.body ?? [])]),
        );
    const entries = selectedType
      ? []
      : day.entries.filter((e) => matchesEntry(e, selectedPlatform, q));
    return commits.length || entries.length ? [{ day, commits, entries }] : [];
  });
}

export const entryBodyMarkdown = (entry: Pick<ChangelogEntry, "summary" | "bullets">): string =>
  [entry.summary, entry.bullets.length ? entry.bullets.map((b) => `- ${b}`).join("\n") : ""]
    .filter(Boolean)
    .join("\n\n");

const renderEntriesMd = (entries: readonly ChangelogEntry[], heading: string) =>
  entries.flatMap((e) => {
    const labels = e.platforms
      .filter((p) => p !== "general")
      .map(platformLabel)
      .join(", ");
    const header = e.title
        ? `${heading} ${e.title}${labels ? ` (${labels})` : ""}`
        : labels
          ? `${heading} ${labels}`
          : "",
      body = entryBodyMarkdown(e);
    return [...(header ? [header, ""] : []), ...(body ? [body, ""] : [])];
  });
const commitLines = (commits: readonly FullChangelogCommit[]) =>
  commits.length ? [...commits.map((c) => `- \`${c.hash}\` ${c.subject}`), ""] : [];
const finishMd = (lines: string[]) => lines.join("\n").trimEnd() + "\n";

export const formatChangelogDayMd = (appName: string, day: ChangelogDay) =>
  finishMd([`# ${appName} — ${day.label}`, "", ...renderEntriesMd(day.entries, "##")]);
export const formatChangelogMd = (doc: ChangelogDocument) =>
  finishMd([
    `# ${doc.appName} — What's new`,
    "",
    ...(doc.days.length
      ? doc.days.flatMap((d) => [`## ${d.label}`, "", ...renderEntriesMd(d.entries, "###")])
      : ["No updates published yet.", ""]),
  ]);
export const formatFullChangelogDayMd = (appName: string, day: FullChangelogDay) =>
  finishMd([
    `# ${appName} Full Changelog — ${day.label}`,
    "",
    ...(day.entries.length ? ["## Highlights", "", ...renderEntriesMd(day.entries, "###")] : []),
    ...(day.commits.length ? ["## Commits", "", ...commitLines(day.commits)] : []),
  ]);
export const formatFullChangelogMd = (doc: FullChangelogDocument) =>
  finishMd([
    `# ${doc.appName} Full Changelog`,
    "",
    `Deterministic log of repository changes (${doc.totalCommits} ${doc.totalCommits === 1 ? "commit" : "commits"}). Human-readable updates: \`/changelog\`.`,
    "",
    ...(doc.days.length
      ? doc.days.flatMap((d) => [
          `## ${d.label}`,
          "",
          ...renderEntriesMd(d.entries, "###"),
          ...commitLines(d.commits),
        ])
      : ["No repository changes recorded yet.", ""]),
  ]);
