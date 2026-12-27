import { ChangelogPage } from "../changelog/Changelog.web";
import type { loadChangelogRoute } from "./load-changelog";
import { ContentHead } from "./Topbar.web";
import type { ContentRouteProps } from "./types";

export function ChangelogRoute({
  data,
  appName,
  logo,
}: ContentRouteProps<typeof loadChangelogRoute>) {
  const { isFull, document, fullDocument, hasFullCommits, fullMarkdown } = data;
  const base = isFull ? "/changelog-full" : "/changelog";
  return (
    <>
      <ContentHead
        title={`${isFull ? "Full changelog" : "What’s new"} · ${appName}`}
        description={
          isFull
            ? `Full deterministic repository changelog for ${appName}.`
            : `Latest updates and improvements to ${appName}.`
        }
        links={[
          ["text/markdown", `${base}.md`],
          ["application/json", `${base}.json`],
          ...(!isFull ? [["text/markdown", "/changelog-full.md"] as const] : []),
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
