import { httpCookies, isTokenExpiring, type TokenBundle } from "@convex-dev/auth/ssr";
import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpRouter } from "convex/server";
import { api, components, internal } from "../../backend/convex/_generated/api";
import { env, httpAction } from "../../backend/convex/_generated/server";
import { GOOGLE_NATIVE_CALLBACK, GOOGLE_NATIVE_RETURN, GOOGLE_WEB_RETURN, googleAvailable, googleEnabled } from "./authSettings";
import { registerBilling } from "./billing/http";
import { registerChangelog } from "./changelog";
import { registerCliConsent } from "./cliConsent";
import { registerConnections } from "./connections";
import { registerFeedback } from "./feedback";
import { mcp } from "./mcp";
import { platform, type PlatformSelection } from "./platform";
import { authClient, cookieName, isAppRequest, privateHeaders, readBody, readSession, reply, sessionHeader, statePattern, tokenPattern } from "./requests";
import { registerAppOperations, registerRest, type SandboxAuthorization } from "./rest";

const cookieOptions = { path: "/", secure: true, httpOnly: true, sameSite: "strict" } as const;
const ERROR_STATUS: Record<string, number> = { RATE_LIMITED: 429, GOOGLE_DISABLED: 404, INVALID_CREDENTIALS: 401 };
const authError = (error: string) => reply({ error }, ERROR_STATUS[error] ?? 400);
const viewer = (token: string) => authClient(token).query(api.auth.viewer, {});
const notFound = httpAction(async () => reply({ error: "NOT_FOUND" }, 404));

const session = httpAction(async (ctx, req) => {
  const web = new URL(req.url).pathname.endsWith("/web");
  if (!isAppRequest(req, web)) return reply({ error: "FORBIDDEN" }, 403);
  if (req.headers.get("Content-Type")?.split(";")[0] !== "application/json") return reply({ error: "INVALID_REQUEST" }, 415);
  const body = await readBody(req);
  if (body === null) return authError("INVALID_REQUEST");

  const cookies = web ? httpCookies(req) : undefined;
  const active = readSession(cookies ? await cookies.get(cookieName) : req.headers.get(sessionHeader));
  const google = await googleAvailable();
  const signedOut = async () => {
    await cookies?.set(cookieName, "", { ...cookieOptions, maxAge: 0 });
    return reply({ viewer: null, google }, 200, cookies);
  };
  const signedIn = async (tokens: TokenBundle) => {
    const account = await viewer(tokens.accessToken);
    if (account === null) return signedOut();
    const value = `${tokens.accessToken}~${tokens.refreshToken}`;
    if (!cookies) return reply({ viewer: account, google, session: value });
    await cookies.set(cookieName, value, { ...cookieOptions, expires: new Date(tokens.refreshTokenExpiresAt) });
    return reply({ viewer: account, google }, 200, cookies);
  };

  switch (body.operation) {
    case "status": {
      if (!active) return reply({ viewer: null, google });
      if (!isTokenExpiring(active.accessToken)) {
        const account = await viewer(active.accessToken);
        return account ? reply({ viewer: account, google }) : signedOut();
      }
      const res = await ctx.runMutation(api.auth.refreshSession, { refreshToken: active.refreshToken });
      return res.kind === "rotated" ? signedIn(res.tokens) : signedOut();
    }
    case "signOut":
      if (active) await ctx.runMutation(api.auth.signOut, { refreshToken: active.refreshToken });
      return signedOut();
    case "deleteAccount": {
      if (!active) return authError("UNAUTHORIZED");
      const userId = await authClient(active.accessToken).query(api.auth.viewerId, {}).catch(() => null);
      if (!userId) return authError("UNAUTHORIZED");
      await ctx.runMutation(api.auth.signOut, { refreshToken: active.refreshToken });
      await ctx.runMutation(internal.auth.deleteAccount, { userId });
      return signedOut();
    }
    case "password": {
      if (typeof body.create !== "boolean" || typeof body.username !== "string" || typeof body.password !== "string" ||
          body.username.length > 256 || [...body.password].length > 100) return authError("INVALID_REQUEST");
      const res = await ctx.runMutation(internal.auth.passwordSession, { create: body.create, username: body.username, password: body.password });
      return res.tokens ? signedIn(res.tokens) : authError(res.error);
    }
    case "googleStart": {
      if (!google) return authError("GOOGLE_DISABLED");
      if (typeof body.callbackState !== "string" || !statePattern.test(body.callbackState)) return authError("INVALID_REQUEST");
      const res = await ctx.runMutation(internal.auth.beginGoogle, { web, callbackState: body.callbackState });
      return "error" in res ? authError(res.error) : reply(res);
    }
    case "googleComplete": {
      if (!google) return authError("GOOGLE_DISABLED");
      if (typeof body.code !== "string" || typeof body.state !== "string" || !tokenPattern.test(body.code) || !tokenPattern.test(body.state)) {
        return authError("INVALID_REQUEST");
      }
      const res = await ctx.runMutation(internal.auth.finishGoogle, { code: body.code, state: body.state });
      return res.tokens ? signedIn(res.tokens) : authError(res.error);
    }
    default: return authError("INVALID_REQUEST");
  }
});

const nativeReturn = httpAction(async (_ctx, req) => {
  if (!googleEnabled()) return authError("GOOGLE_DISABLED");
  const p = new URL(req.url).searchParams;
  const states = p.getAll("state"), codes = p.getAll("convexAuthCode"), errors = p.getAll("convexAuthError");
  const [state] = states, [code] = codes;
  if (states.length !== 1 || !statePattern.test(state) || codes.length + errors.length !== 1 || (code ? !tokenPattern.test(code) : !errors[0])) {
    return authError("INVALID_REQUEST");
  }
  const cb = new URL(GOOGLE_NATIVE_CALLBACK);
  cb.searchParams.set("state", state);
  cb.searchParams.set(code ? "convexAuthCode" : "convexAuthError", code || "GOOGLE_FAILED");
  return new Response(null, { status: 302, headers: { ...privateHeaders, Location: cb.href } });
});

const webReturn = httpAction(async ctx => {
  if (!googleEnabled()) return authError("GOOGLE_DISABLED");
  const asset = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, { path: GOOGLE_WEB_RETURN, spaFallback: false });
  const file = asset?.storageUrl ? await fetch(asset.storageUrl) : null;
  if (!file?.ok || !file.body) return reply({ error: "UNAVAILABLE" }, 503);
  return new Response(file.body, {
    headers: {
      ...privateHeaders, "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

const appcastDownloadRe = /^https:\/\/(?:www\.)?appdrop\.app\/api\/drops\/[a-zA-Z0-9]+\/file\?revision=[1-9][0-9]*$/;
const appcastSigRe = /^[A-Za-z0-9+/=]{64,128}$/;
const appcastVerRe = /^\d+(?:\.\d+){0,2}$/;
const escapeXml = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

const macAppcast = httpAction(async () => {
  let item = "";
  const raw = env.EXACT_INSTALL_MACOS?.trim();
  if (raw) {
    try {
      const p = JSON.parse(raw) as Record<string, unknown>;
      if (typeof p.downloadUrl === "string" && appcastDownloadRe.test(p.downloadUrl) &&
          typeof p.edSignature === "string" && appcastSigRe.test(p.edSignature) &&
          typeof p.buildNumber === "number" && Number.isSafeInteger(p.buildNumber) && p.buildNumber > 0 &&
          typeof p.length === "number" && Number.isSafeInteger(p.length) && p.length > 0) {
        const ver = typeof p.version === "string" && appcastVerRe.test(p.version) ? p.version : String(p.buildNumber);
        const pub = typeof p.pubDate === "string" && p.pubDate.trim() ? p.pubDate.trim() : new Date(0).toUTCString();
        item = `    <item>\n      <title>Version ${escapeXml(ver)}</title>\n      <pubDate>${escapeXml(pub)}</pubDate>\n      <sparkle:version>${p.buildNumber}</sparkle:version>\n      <sparkle:shortVersionString>${escapeXml(ver)}</sparkle:shortVersionString>\n      <enclosure url="${escapeXml(p.downloadUrl)}" sparkle:edSignature="${escapeXml(p.edSignature)}" length="${p.length}" type="application/octet-stream" />\n    </item>`;
      }
    } catch { /* serve empty appcast */ }
  }
  const xml = ['<?xml version="1.0" encoding="utf-8"?>', '<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/">', "  <channel>", "    <title>Software Updates</title>", item, "  </channel>", "</rss>", ""].filter(Boolean).join("\n");
  return new Response(xml, { status: 200, headers: { ...privateHeaders, "Content-Type": "application/xml; charset=utf-8" } });
});

export function createHttp(config: PlatformSelection = platform, authorizeSandbox?: SandboxAuthorization) {
  const http = httpRouter();
  if (config.authentication && config.web) {
    http.route({ path: "/api/auth/web", method: "POST", handler: session });
    http.route({ path: GOOGLE_WEB_RETURN, method: "GET", handler: webReturn });
  }
  if (config.authentication && config.native) {
    http.route({ path: "/api/auth/native", method: "POST", handler: session });
    http.route({ path: GOOGLE_NATIVE_RETURN, method: "GET", handler: nativeReturn });
  }
  if (config.payments) registerBilling(http, config.web, config.native);
  registerFeedback(http, config.web, config.native);
  if (config.authentication) registerAppOperations(http, config.web, config.native);
  if (config.api) registerRest(http, config, authorizeSandbox);
  else http.route({ path: "/openapi.json", method: "GET", handler: notFound });
  if (config.oauth) mcp.registerRoutes(http);
  else {
    if (config.mcp) {
      http.route({ path: "/mcp", method: "POST", handler: httpAction(async (ctx, req) => {
        const res = await mcp.handleMcp(ctx, req);
        if (res.status === 401) res.headers.set("WWW-Authenticate", "Bearer");
        return res;
      }) });
    }
    for (const path of ["/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server"]) {
      http.route({ path, method: "GET", handler: notFound });
    }
  }
  registerConnections(http, config);
  if (config.oauth && !config.web) registerCliConsent(http);
  else if (!config.consent) http.route({ path: "/consent", method: "GET", handler: notFound });
  http.route({ path: "/api/updates/appcast.xml", method: "GET", handler: macAppcast });
  http.route({ pathPrefix: "/api/", method: "GET", handler: notFound });
  http.route({ pathPrefix: "/mcp/", method: "GET", handler: notFound });
  if (!config.credentials) http.route({ path: "/dashboard/api-keys", method: "GET", handler: notFound });
  const billingEnabled = config.web && config.payments;
  http.route({
    path: "/pricing", method: "GET",
    handler: billingEnabled
      ? httpAction(async (_ctx, req) => new Response(null, { status: 302, headers: { ...privateHeaders, Location: "/dashboard/billing" + new URL(req.url).search } }))
      : notFound,
  });
  if (!billingEnabled) http.route({ path: "/dashboard/billing", method: "GET", handler: notFound });
  if (!config.authentication || !config.frontend) http.route({ pathPrefix: "/oauth/google/", method: "GET", handler: notFound });
  if (!config.authentication || !config.web) http.route({ path: "/.exact/auth/callback", method: "GET", handler: notFound });
  if (config.web) {
    registerChangelog(http);
    registerStaticRoutes(http, components.staticHosting);
  }
  return http;
}

export default createHttp();
