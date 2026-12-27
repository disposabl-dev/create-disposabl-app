import { OpenApiPage } from "../openapi/OpenApi.web";
import type { loadOpenApiRoute } from "./load-openapi";
import { ContentHead } from "./Topbar.web";
import type { ContentRouteProps } from "./types";

export function OpenApiRoute({ data, appName, logo }: ContentRouteProps<typeof loadOpenApiRoute>) {
  const { document, hasDocs } = data;
  return (
    <>
      <ContentHead
        title={`API Reference · ${appName}`}
        description={document.description || `OpenAPI 3.1 HTTP API reference for ${appName}.`}
        links={[
          ["application/json", "/openapi.json"],
          ["text/markdown", "/openapi.md"],
          ["text/plain", "/llms.txt"],
        ]}
      />
      <OpenApiPage document={document} logo={logo} hasDocs={hasDocs} />
    </>
  );
}
