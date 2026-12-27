import { httpActionGeneric, type EnvFromDefinition } from "convex/server";
import { requireRootOrigin } from "../lib/deployment";
import type { authEnv } from "./install";

type Environment = EnvFromDefinition<typeof authEnv> & { CONVEX_SITE_URL: string };
const isDomainHost = (host: string) => host.includes(".") && !/^[\d.]+$/.test(host);

export const providerLabel = (provider?: string) =>
  provider === "apple" ? "Apple account" : provider === "google" ? "Google account" : "Account";

export function defaultAuthEmailFrom(
  siteUrl: string,
  appName = "App",
  fallbackDomain?: string,
): string {
  const host = new URL(siteUrl).hostname.replace(/^www\./i, "").toLowerCase();
  const custom =
    isDomainHost(host) && !host.endsWith(".convex.site") && !host.endsWith(".convex.cloud");
  const domain = custom ? host : fallbackDomain?.trim();
  return domain ? `${appName} <auth@${domain}>` : "";
}

export function emailSenderSettings(
  env: Environment,
  site: string,
  options: { appName?: string; fallbackDomain?: string } = {},
) {
  const apiKey = env.RESEND_API_KEY?.trim() ?? "";
  const from =
    env.AUTH_EMAIL_FROM?.trim() ||
    defaultAuthEmailFrom(site, options.appName, options.fallbackDomain);
  return { apiKey, from, configured: !!apiKey && !!from };
}

export function providerSettings(
  env: Environment,
  enabled = true,
  emailOptions?: { appName?: string; fallbackDomain?: string },
) {
  const url = enabled
    ? requireRootOrigin(
        env.CONVEX_SITE_URL,
        "Use an HTTPS origin or HTTP localhost for authentication.",
      )
    : new URL(env.CONVEX_SITE_URL);
  const { origin: site, hostname: host } = url;
  const google =
    enabled && !!env.AUTH_GOOGLE_CLIENT_ID?.trim() && !!env.AUTH_GOOGLE_CLIENT_SECRET?.trim();
  // Apple Services IDs cannot register localhost or an IP as a return URL.
  const apple =
    enabled &&
    url.protocol === "https:" &&
    isDomainHost(host) &&
    !!env.AUTH_APPLE_CLIENT_ID?.trim() &&
    !!env.AUTH_APPLE_KEY_ID?.trim() &&
    !!env.AUTH_APPLE_TEAM_ID?.trim() &&
    !!env.AUTH_APPLE_PRIVATE_KEY?.trim();
  const email = enabled && emailSenderSettings(env, site, emailOptions).configured;
  return { enabled, google, apple, email, site, mobileReturn: site + "/auth/mobile" };
}

export function createMobileReturn({
  enabled,
  mobileCallback,
}: {
  enabled: boolean;
  mobileCallback: string;
}) {
  return httpActionGeneric(async (_ctx, request) => {
    if (!enabled) return new Response(null, { status: 404 });
    const params = new URL(request.url).searchParams;
    const code = params.get("convexAuthCode");
    const target = new URL(mobileCallback);
    if (code && /^[A-Za-z0-9_-]{43}$/.test(code)) target.searchParams.set("code", code);
    else
      target.searchParams.set(
        "error",
        params.get("convexAuthError") === "access_denied" ? "cancelled" : "failed",
      );
    return new Response(null, {
      status: 302,
      headers: {
        Location: target.href,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  });
}
