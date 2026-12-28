import { entryBodyMarkdown, formatFullChangelogMd } from "../changelog/helpers";
import type { ChangelogEntry } from "../changelog/types";
import { collectChangelogs } from "../../scripts/changelog-build";
import { renderMarkdown } from "one/markdown";
import { watchFile } from "one";
import { loadRouteSeoMeta } from "./load-seo";

const renderDays = <Day extends { entries: ChangelogEntry[] }>(days: Day[]) =>
  Promise.all(
    days.map(async ({ entries, ...day }) => ({
      ...day,
      entries: await Promise.all(
        entries.map(async ({ body: _ignored, ...entry }) => {
          const md = entryBodyMarkdown(entry);
          return { ...entry, body: md ? (await renderMarkdown(md)).content : undefined };
        }),
      ),
    })),
  );

export async function loadChangelogRoute(path: string) {
  watchFile("../../CHANGELOG.md");
  watchFile("../../.changelog");
  const isFull = path === "/changelog-full" || path.startsWith("/changelog-full/");
  const { changelog, fullChangelog } = collectChangelogs("../..");
  const [days, fullDays] = await Promise.all([
    renderDays(changelog.days),
    isFull ? renderDays(fullChangelog.days) : null,
  ]);
  return {
    isFull,
    document: { ...changelog, days },
    fullDocument: fullDays ? { ...fullChangelog, days: fullDays } : null,
    hasFullCommits: fullChangelog.totalCommits > 0,
    fullMarkdown: isFull ? formatFullChangelogMd(fullChangelog) : undefined,
    seo: loadRouteSeoMeta("../.."),
  };
}
