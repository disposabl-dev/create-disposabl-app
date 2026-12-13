import { httpActionGeneric, type EnvFromDefinition } from "convex/server";
import { authenticationEnabled, mobileCallback } from "../../features";
import type { authEnv } from "./install";

type Environment = EnvFromDefinition<typeof authEnv> & { CONVEX_SITE_URL: string };

function origin(value: string) {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (url.protocol === "http:" && loopback))
  ) {
    throw new Error("Use an HTTPS origin or HTTP localhost for authentication.");
  }
  return url.origin;
}

export function providerSettings(env: Environment, enabled = authenticationEnabled) {
  const callbackOrigin = enabled ? origin(env.CONVEX_SITE_URL) : new URL(env.CONVEX_SITE_URL).origin;
  const site = enabled ? origin(env.SITE_URL || callbackOrigin) : callbackOrigin;
  const google = enabled && !!env.AUTH_GOOGLE_CLIENT_ID?.trim() && !!env.AUTH_GOOGLE_CLIENT_SECRET?.trim();
  // Apple Services IDs cannot register localhost or an IP as a return URL.
  const host = new URL(callbackOrigin).hostname;
  const apple =
    enabled &&
    callbackOrigin.startsWith("https:") &&
    host.includes(".") &&
    !/^[\d.]+$/.test(host) &&
    !!env.AUTH_APPLE_CLIENT_ID?.trim() &&
    !!env.AUTH_APPLE_KEY_ID?.trim() &&
    !!env.AUTH_APPLE_TEAM_ID?.trim() &&
    !!env.AUTH_APPLE_PRIVATE_KEY?.trim();
  return { enabled, google, apple, site, mobileReturn: callbackOrigin + "/auth/mobile" };
}

// Convex OAuth accepts HTTP(S) return URLs. Only relay a one-time code to the
// fixed application scheme. The matching state stays in the initiating app.
export const mobileReturn = httpActionGeneric(async (_ctx, request) => {
  if (!authenticationEnabled) return new Response(null, { status: 404 });
  const params = new URL(request.url).searchParams;
  const code = params.get("convexAuthCode");
  const target = new URL(mobileCallback);
  if (code && /^[A-Za-z0-9_-]{43}$/.test(code)) target.searchParams.set("code", code);
  else target.searchParams.set("error", "cancelled");
  return new Response(null, {
    status: 302,
    headers: { Location: target.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
});
