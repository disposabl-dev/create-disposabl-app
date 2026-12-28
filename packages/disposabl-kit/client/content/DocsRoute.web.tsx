import { DocsPage } from "../docs/Docs.web";
import {
  buildBreadcrumbLd,
  buildTechArticleLd,
  normalizeDescription,
  ogPathForRoute,
  toAbsoluteUrl,
} from "../seo/schema";
import type { loadDocsRoute } from "./load-docs";
import { ContentHead } from "./Topbar.web";
import type { ContentRouteProps } from "./types";

export function DocsRoute({
  data,
  appName,
  logo,
  seo: seoOverride,
}: ContentRouteProps<typeof loadDocsRoute>) {
  const { site, page, searchIndex } = data;
  const seo = seoOverride ?? ("seo" in data ? data.seo : undefined);
  const title = page.slug ? `${page.title} · Docs · ${appName}` : `Docs · ${appName}`;
  const description =
    normalizeDescription(page.description || page.excerpt, 160) ||
    `${page.title} documentation for ${appName}.`;
  const siteUrl = seo?.siteUrl;
  const ogImage = ogPathForRoute(page.href);
  const absUrl = toAbsoluteUrl(page.href, siteUrl);
  const absImage = toAbsoluteUrl(ogImage, siteUrl);
  const crumbs = page.slug
    ? [
        { name: appName, path: "/" },
        { name: "Docs", path: "/docs" },
        { name: page.title, path: page.href },
      ]
    : [
        { name: appName, path: "/" },
        { name: "Docs", path: "/docs" },
      ];

  return (
    <>
      <ContentHead
        title={title}
        description={description}
        path={page.href}
        siteUrl={siteUrl}
        siteName={appName}
        keywords={seo?.keywords}
        twitterSite={seo?.twitterSite}
        type="article"
        image={ogImage}
        imageAlt={`${page.title} — ${appName} Documentation`}
        links={[
          ["text/markdown", page.mdHref],
          ["text/plain", "/llms.txt"],
        ]}
        jsonLd={[
          buildTechArticleLd({
            headline: page.title,
            description,
            url: absUrl,
            image: absImage,
            appName,
            section: page.section,
          }),
          buildBreadcrumbLd(crumbs, siteUrl),
        ]}
      />
      <DocsPage site={site} page={page} logo={logo} initialSearchIndex={searchIndex} />
    </>
  );
}
