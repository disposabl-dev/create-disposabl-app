import { DocsPage } from "../docs/Docs.web";
import type { loadDocsRoute } from "./load-docs";
import { ContentHead } from "./Topbar.web";
import type { ContentRouteProps } from "./types";

export function DocsRoute({ data, appName, logo }: ContentRouteProps<typeof loadDocsRoute>) {
  const { site, page, searchIndex } = data;
  return (
    <>
      <ContentHead
        title={`${page.title} · Docs · ${appName}`}
        description={page.description || `${page.title} documentation for ${appName}.`}
        links={[
          ["text/markdown", page.mdHref],
          ["text/plain", "/llms.txt"],
        ]}
      />
      <DocsPage site={site} page={page} logo={logo} initialSearchIndex={searchIndex} />
    </>
  );
}
