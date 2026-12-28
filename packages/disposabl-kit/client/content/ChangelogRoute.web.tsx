import { ChangelogPage } from "../changelog/Changelog.web";
import {
  buildBreadcrumbLd,
  buildChangelogLd,
  normalizeDescription,
  ogPathForRoute,
  toAbsoluteUrl,
} from "../seo/schema";
import type { loadChangelogRoute } from "./load-changelog";
import { ContentHead } from "./Topbar.web";
import type { ContentRouteProps } from "./types";

export function ChangelogRoute({
  data,
  appName,
  logo,
  seo: seoOverride,
}: ContentRouteProps<typeof loadChangelogRoute>) {
  const { isFull, document, fullDocument, hasFullCommits, fullMarkdown } = data;
  const seo = seoOverride ?? ("seo" in data ? data.seo : undefined);
  const base = isFull ? "/changelog-full" : "/changelog";
  const latestDay = isFull ? fullDocument?.days[0] : document.days[0];
  const publicEntries = document.days.flatMap((d) =>
    d.entries
      .filter((e) => !e.technical)
      .map((e) => ({ date: d.date, title: e.title, summary: e.summary })),
  );
  const latestTitles = (latestDay?.entries ?? [])
    .filter((e) => isFull || !e.technical)
    .map((e) => e.title)
    .filter(Boolean)
    .slice(0, 2);

  const description = isFull
    ? fullDocument?.totalCommits
      ? `Full changelog for ${appName}: ${fullDocument.totalCommits} repository changes${latestDay ? ` through ${latestDay.label}` : ""}.`
      : `Full deterministic repository changelog for ${appName}.`
    : latestDay && latestTitles.length
      ? (normalizeDescription(
          `Latest updates to ${appName} (${latestDay.label}): ${latestTitles.join(", ")}.`,
          160,
        ) ?? `Latest updates and improvements to ${appName}.`)
      : `Latest updates and improvements to ${appName}.`;

  const title = `${isFull ? "Full changelog" : "What’s new"} · ${appName}`;
  const siteUrl = seo?.siteUrl;
  const ogImage = ogPathForRoute(base);
  const absUrl = toAbsoluteUrl(base, siteUrl);
  const absImage = toAbsoluteUrl(ogImage, siteUrl);

  return (
    <>
      <ContentHead
        title={title}
        description={description}
        path={base}
        siteUrl={siteUrl}
        siteName={appName}
        keywords={seo?.keywords}
        twitterSite={seo?.twitterSite}
        image={ogImage}
        imageAlt={
          latestDay
            ? `${appName} ${isFull ? "full changelog" : "changelog"} — ${latestDay.label}`
            : title
        }
        links={[
          ...(!isFull
            ? ([["application/rss+xml", "/changelog/rss.xml", `${appName} Changelog RSS`]] as const)
            : []),
          ["text/markdown", `${base}.md`],
          ["application/json", `${base}.json`],
          ...(!isFull ? ([["text/markdown", "/changelog-full.md"]] as const) : []),
        ]}
        jsonLd={[
          buildChangelogLd({
            name: title,
            description,
            url: absUrl,
            image: absImage,
            entries: publicEntries,
          }),
          buildBreadcrumbLd(
            [
              { name: appName, path: "/" },
              { name: isFull ? "Full changelog" : "Changelog", path: base },
            ],
            siteUrl,
          ),
        ]}
      />
      <ChangelogPage
        defaultTechnical={isFull}
        document={document}
        fullDocument={fullDocument}
        hasFullCommits={hasFullCommits}
        fullMarkdown={fullMarkdown}
        logo={logo}
      />
    </>
  );
}
