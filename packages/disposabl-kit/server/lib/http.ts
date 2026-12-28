import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpActionGeneric, httpRouter, type HttpRouter } from "convex/server";
import type { DisposablFeatures } from "../../features";
import type { PaymentsCatalog } from "../../payments";
import { changelogPaths, getOpenApiPaths, getWebPaths, legalPaths } from "../../routes";
import { createMobileReturn } from "../auth/providers";
import {
  feedbackRelay,
  feedbackRelayPath,
  type FeedbackEnv,
  type FeedbackRelayOptions,
} from "../feedback";
import { notificationReceipt } from "../notifications/api";
import { notificationReceiptPath } from "../notifications/schema";
import { storeWebhook } from "../payments/api";
import type { PaymentEnv } from "../payments/config";
import { createAssetLoader } from "./cache";
import { resolveChangelogStaticRoute } from "./changelog";
import { notFound, resolveSectionStaticRoute, type StaticAssetServe } from "./content";
import type { DeploymentEnv } from "./deployment";
import { createInstallHandler, type CliInstallConfig } from "./install";

export type HttpRouterOptions = {
  features: Pick<DisposablFeatures, "apiEnabled" | "authenticationEnabled" | "mobileCallback"> &
    Partial<
      Pick<
        DisposablFeatures,
        "paymentsEnabled" | "notificationsEnabled" | "iosBundleId" | "androidApplicationId"
      >
    >;
  cliConfig?: CliInstallConfig | null;
  feedback?: { env: FeedbackEnv; options?: FeedbackRelayOptions };
  payments?: { env: PaymentEnv & DeploymentEnv; catalog: PaymentsCatalog };
  notifications?: boolean | { receipt: HttpHandler };
};

type HttpCtx = { runQuery: Parameters<Parameters<typeof httpActionGeneric>[0]>[0]["runQuery"] };
type HttpHandler = ReturnType<typeof httpActionGeneric>;

const etagMatches = (ifNoneMatch: string | null, etag?: string) => {
  if (!ifNoneMatch || !etag) return false;
  const target = etag.trim().replace(/^W\//, "");
  return ifNoneMatch.split(",").some((p) => {
    const c = p.trim().replace(/^W\//, "");
    return c === "*" || c === target;
  });
};

export function createHttpRouter(
  hosting: Parameters<typeof registerStaticRoutes>[1],
  registerRoutes: (http: HttpRouter) => void,
  pages: string[] = [],
  options: HttpRouterOptions = {
    features: { apiEnabled: false, authenticationEnabled: true, mobileCallback: "" },
  },
) {
  const { features, cliConfig = null, feedback, payments, notifications } = options;
  const openApiPaths = getOpenApiPaths(features),
    publicStaticPaths = new Set<string>([...legalPaths, ...changelogPaths, ...openApiPaths]);
  const assets = createAssetLoader(hosting, { max: 32, ttlMs: 15_000 }),
    http = httpRouter();
  const routeGet = (paths: readonly string[], handler: HttpHandler, prefix?: string) => {
    for (const path of paths) http.route({ path, method: "GET", handler });
    if (prefix) http.route({ pathPrefix: prefix, method: "GET", handler });
  };

  if (features.authenticationEnabled) {
    registerRoutes(http);
    if (features.mobileCallback)
      routeGet(
        ["/auth/mobile"],
        createMobileReturn({ enabled: true, mobileCallback: features.mobileCallback }),
      );
  }
  if (cliConfig) routeGet(["/install.sh"], createInstallHandler(cliConfig));
  if (feedback)
    http.route({
      path: feedbackRelayPath,
      method: "POST",
      handler: feedbackRelay(feedback.env, feedback.options),
    });
  if (payments && features.paymentsEnabled) {
    http.route({
      path: "/payments/store",
      method: "POST",
      handler: storeWebhook({
        env: payments.env,
        catalog: payments.catalog,
        features: {
          paymentsEnabled: true,
          iosBundleId: features.iosBundleId ?? "",
          androidApplicationId: features.androidApplicationId ?? "",
        },
      }),
    });
  }
  if (notifications)
    http.route({
      path: notificationReceiptPath,
      method: "POST",
      handler: notifications === true ? notificationReceipt(features) : notifications.receipt,
    });

  const serveStaticAsset = async (
    ctx: HttpCtx,
    request: Request,
    assetPath: string,
    opts: {
      contentType?: string;
      publicCache?: boolean;
      varyAccept?: boolean;
      cors?: boolean;
    } = {},
  ): Promise<Response | null> => {
    const asset = await assets.resolve(ctx, assetPath);
    if (!asset) return null;
    const contentType = opts.contentType ?? "text/html; charset=utf-8";
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      ...(contentType.startsWith("text/html")
        ? { "Content-Security-Policy": "frame-ancestors 'none'", "Referrer-Policy": "no-referrer" }
        : {}),
      ...(opts.cors ? { "Access-Control-Allow-Origin": "*" } : {}),
      "Cache-Control": opts.publicCache
        ? "public, max-age=60, stale-while-revalidate=300"
        : "public, max-age=0, must-revalidate",
      "X-Content-Type-Options": "nosniff",
      ...(opts.varyAccept ? { Vary: "Accept" } : {}),
      ...(asset.etag ? { ETag: asset.etag } : {}),
    };
    if (etagMatches(request.headers.get("If-None-Match"), asset.etag))
      return new Response(null, { status: 304, headers });
    const body = await assets.readBody(asset);
    return body !== null ? new Response(body, { status: 200, headers }) : null;
  };
  const publicServe =
    (ctx: HttpCtx, req: Request): StaticAssetServe =>
    (p, ct, opts) =>
      serveStaticAsset(ctx, req, p, {
        contentType: ct,
        publicCache: true,
        varyAccept: opts?.varyAccept,
        cors: opts?.cors,
      });

  const webPage = httpActionGeneric(async (ctx, req) => {
    const rawPath = new URL(req.url).pathname,
      basePath = rawPath.endsWith(".html") ? rawPath.slice(0, -5) : rawPath;
    return (
      (await serveStaticAsset(ctx, req, rawPath.endsWith(".html") ? rawPath : `${rawPath}.html`, {
        publicCache: publicStaticPaths.has(basePath),
      })) ?? new Response("Page unavailable", { status: 503 })
    );
  });

  for (const base of ["/changelog", "/changelog-full"] as const) {
    routeGet(
      [base, `${base}.html`, `${base}.md`, `${base}.json`],
      httpActionGeneric((ctx, req) =>
        resolveChangelogStaticRoute(
          base,
          new URL(req.url).pathname,
          req.headers.get("Accept"),
          (p, ct, varyAccept, cors) =>
            serveStaticAsset(ctx, req, p, { contentType: ct, publicCache: true, varyAccept, cors }),
        ),
      ),
      `${base}/`,
    );
  }
  const sections: Array<
    readonly ["/openapi" | "/docs" | "/blog", readonly string[], string | undefined]
  > = [
    ...(features.apiEnabled ? ([["/openapi", ["/openapi.json"], undefined]] as const) : []),
    ["/docs", [], "/docs/"],
    ["/blog", ["/blog.json"], "/blog/"],
  ];
  for (const [base, extra, prefix] of sections) {
    routeGet(
      [base, `${base}.html`, `${base}.md`, ...extra],
      httpActionGeneric((ctx, req) =>
        resolveSectionStaticRoute(
          base,
          new URL(req.url).pathname,
          req.headers.get("Accept"),
          publicServe(ctx, req),
        ),
      ),
      prefix,
    );
  }
  const discoveryAssets: ReadonlyArray<readonly [string, string]> = [
    ["/llms.txt", "text/plain; charset=utf-8"],
    ["/llms-full.txt", "text/plain; charset=utf-8"],
    ["/robots.txt", "text/plain; charset=utf-8"],
    ["/sitemap.xml", "application/xml; charset=utf-8"],
    ["/manifest.webmanifest", "application/manifest+json; charset=utf-8"],
  ];
  for (const [assetPath, contentType] of discoveryAssets) {
    routeGet(
      [assetPath],
      httpActionGeneric(
        async (ctx, req) =>
          (await publicServe(ctx, req)(assetPath, contentType, { cors: true })) ?? notFound(),
      ),
    );
  }
  const customPathSet = new Set([...changelogPaths, ...openApiPaths]);
  for (const path of [...getWebPaths(features), ...pages])
    if (!customPathSet.has(path)) routeGet([path, `${path}.html`], webPage);
  registerStaticRoutes(http, hosting, { spaFallback: false });
  return http;
}
