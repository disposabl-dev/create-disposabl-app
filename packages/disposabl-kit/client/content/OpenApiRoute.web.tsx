import { OpenApiPage } from "../openapi/OpenApi.web";
import {
  buildBreadcrumbLd,
  buildTechArticleLd,
  ogPathForRoute,
  toAbsoluteUrl,
} from "../seo/schema";
import type { loadOpenApiRoute } from "./load-openapi";
import { ContentHead } from "./Topbar.web";
import type { ContentRouteProps } from "./types";

export function OpenApiRoute({
  data,
  appName,
  logo,
  seo: seoOverride,
}: ContentRouteProps<typeof loadOpenApiRoute>) {
  const { document, hasDocs } = data;
  const seo = seoOverride ?? ("seo" in data ? data.seo : undefined);
  const title = `API Reference · ${appName}`;
  const description = document.description || `OpenAPI 3.1 HTTP API reference for ${appName}.`;
  const siteUrl = seo?.siteUrl;
  const ogImage = ogPathForRoute("/openapi");

  return (
    <>
      <ContentHead
        title={title}
        description={description}
        path="/openapi"
        siteUrl={siteUrl}
        siteName={appName}
        keywords={seo?.keywords}
        twitterSite={seo?.twitterSite}
        image={ogImage}
        imageAlt={`${appName} HTTP API Reference`}
        links={[
          ["application/json", "/openapi.json"],
          ["text/markdown", "/openapi.md"],
          ["text/plain", "/llms.txt"],
        ]}
        jsonLd={[
          buildTechArticleLd({
            headline: title,
            description,
            url: toAbsoluteUrl("/openapi", siteUrl),
            image: toAbsoluteUrl(ogImage, siteUrl),
            appName,
            section: "API Reference",
          }),
          buildBreadcrumbLd(
            [
              { name: appName, path: "/" },
              { name: "API Reference", path: "/openapi" },
            ],
            siteUrl,
          ),
        ]}
      />
      <OpenApiPage document={document} logo={logo} hasDocs={hasDocs} />
    </>
  );
}
