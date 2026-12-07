import type { HttpRouter } from "convex/server";
import { components } from "../../backend/convex/_generated/api";
import { httpAction, type ActionCtx } from "../../backend/convex/_generated/server";
import generatedChangelog from "../../backend/changelog.generated";
import { resolveChangelogResponse } from "./changelog-http";

async function readSpaHtml(ctx: ActionCtx): Promise<string | null> {
  try {
    const asset = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, { path: "/index.html", spaFallback: false });
    if (!asset?.storageUrl) return null;
    const res = await fetch(asset.storageUrl);
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

const handler = httpAction(async (ctx, request) =>
  resolveChangelogResponse(new URL(request.url).pathname, request.headers.get("Accept"), generatedChangelog, () => readSpaHtml(ctx)),
);

export function registerChangelog(http: HttpRouter) {
  http.route({ path: "/changelog", method: "GET", handler });
  http.route({ path: "/changelog.md", method: "GET", handler });
  http.route({ path: "/changelog.json", method: "GET", handler });
  http.route({ pathPrefix: "/changelog/", method: "GET", handler });
}
