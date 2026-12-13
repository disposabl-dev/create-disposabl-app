import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpRouter } from "convex/server";
import { components } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { registerRoutes } from "./platformKeys";

const http = httpRouter();
registerRoutes(http);

// One exports /connect as connect.html. Serve both URLs with the consent
// page's headers, keeping the root OAuth discovery paths on this router.
const consent = httpAction(async (ctx) => {
  const page = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, {
    path: "/connect.html",
    spaFallback: false,
  });
  if (!page?.storageUrl) return new Response("Consent page unavailable", { status: 503 });
  const html = await fetch(page.storageUrl);
  if (!html.ok) return new Response("Consent page unavailable", { status: 502 });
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
http.route({ path: "/connect", method: "GET", handler: consent });
http.route({ path: "/connect.html", method: "GET", handler: consent });
registerStaticRoutes(http, components.staticHosting, { spaFallback: false });

export default http;
