import type { HttpRouter } from "convex/server";
import { components } from "../../backend/convex/_generated/api";
import { httpAction, type ActionCtx } from "../../backend/convex/_generated/server";
import generatedChangelog from "../../backend/changelog.generated";
import { resolveChangelogRequest } from "./changelog-core";

export { resolveChangelogRequest, selectChangelogFormat } from "./changelog-core";

async function readStaticAsset(ctx: ActionCtx, assetPath: string): Promise<string | null> {
  try {
    const asset = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, {
      path: assetPath,
      spaFallback: false,
    });
    if (!asset?.storageUrl) return null;
    const response = await fetch(asset.storageUrl);
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

const changelogHandler = httpAction(async (ctx, request) => {
  const { pathname } = new URL(request.url);
  return resolveChangelogRequest(pathname, request.headers.get("Accept"), {
    readStatic: assetPath => readStaticAsset(ctx, assetPath),
    fallbackDoc: generatedChangelog,
  });
});

export function registerChangelog(http: HttpRouter) {
  http.route({ path: "/changelog", method: "GET", handler: changelogHandler });
  http.route({ path: "/changelog.md", method: "GET", handler: changelogHandler });
  http.route({ path: "/changelog.json", method: "GET", handler: changelogHandler });
  http.route({ pathPrefix: "/changelog/", method: "GET", handler: changelogHandler });
}
