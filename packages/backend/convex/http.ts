import { mobileReturn } from "@disposabl/kit/server/auth/providers";
import { authenticationEnabled } from "@disposabl/kit/features";
import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpRouter } from "convex/server";
import { components } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { registerRoutes } from "./platformKeys";

const http = httpRouter();
if (authenticationEnabled) {
  registerRoutes(http);
  http.route({ path: "/auth/mobile", method: "GET", handler: mobileReturn });
}

// Serve One's extensionless routes and their HTML files with the same headers.
const webPage = httpAction(async (ctx, request) => {
  const path = new URL(request.url).pathname;
  const page = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, {
    path: path.endsWith(".html") ? path : `${path}.html`,
    spaFallback: false,
  });
  if (!page?.storageUrl) return new Response("Page unavailable", { status: 503 });
  const html = await fetch(page.storageUrl);
  if (!html.ok) return new Response("Page unavailable", { status: 502 });
  return new Response(html.body, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
for (const path of [
  "/connect",
  "/device",
  "/login",
  "/legal/privacy",
  "/legal/terms-of-use",
  "/get-started",
  "/sign-up",
  "/signup",
  "/sign-in",
  "/signin",
]) {
  http.route({ path: path + ".html", method: "GET", handler: webPage });
  http.route({ path, method: "GET", handler: webPage });
}
registerStaticRoutes(http, components.staticHosting, { spaFallback: false });

export default http;
