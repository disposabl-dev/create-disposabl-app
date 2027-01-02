import { v } from "convex/values";

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

export const analyticsEnv = {
  POSTHOG_PROJECT_TOKEN: v.optional(v.string()),
  POSTHOG_HOST: v.optional(v.string()),
  POSTHOG_PERSONAL_API_KEY: v.optional(v.string()),
  POSTHOG_FLAGS_POLLING_INTERVAL_SECONDS: v.optional(v.string()),
  POSTHOG_DISABLE_LOCAL_EVALUATION: v.optional(v.string()),
};

export type AnalyticsEnvValues = {
  readonly POSTHOG_PROJECT_TOKEN?: string;
  readonly POSTHOG_HOST?: string;
  readonly POSTHOG_PERSONAL_API_KEY?: string;
  readonly POSTHOG_FLAGS_POLLING_INTERVAL_SECONDS?: string;
  readonly POSTHOG_DISABLE_LOCAL_EVALUATION?: string;
  readonly POSTHOG_DISABLED?: string;
  readonly CONVEX_PREVIEW_NAME?: string;
  readonly DISPOSABL_ENV?: string;
  readonly CONVEX_SITE_URL?: string;
  readonly CONVEX_CLOUD_URL?: string;
  readonly NODE_ENV?: string;
};

export type AnalyticsPublicConfig = {
  enabled: boolean;
  projectToken: string | null;
  host: string;
};

function isLoopbackServerUrl(raw?: string | null): boolean {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local")
    );
  } catch {
    return false;
  }
}

export function isAnalyticsServerDisabled(env?: AnalyticsEnvValues): boolean {
  const source: AnalyticsEnvValues =
    env ?? (typeof process !== "undefined" && process.env ? process.env : {});
  const disabled = (source.POSTHOG_DISABLED ?? "").trim().toLowerCase();
  if (disabled === "1" || disabled === "true" || disabled === "yes") return true;
  if ((source.CONVEX_PREVIEW_NAME ?? "").trim()) return true;
  const disposablEnv = (source.DISPOSABL_ENV ?? "").trim().toLowerCase();
  if (disposablEnv && disposablEnv !== "production") return true;
  if ((source.NODE_ENV ?? "").trim().toLowerCase() === "development") return true;
  if (isLoopbackServerUrl(source.CONVEX_SITE_URL)) return true;
  if (isLoopbackServerUrl(source.CONVEX_CLOUD_URL)) return true;
  return false;
}

export function normalizePostHogHost(raw: string | null | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  if (!trimmed) return DEFAULT_POSTHOG_HOST;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return DEFAULT_POSTHOG_HOST;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return DEFAULT_POSTHOG_HOST;
  }
}

export function resolveAnalyticsPublicConfig(env: AnalyticsEnvValues): AnalyticsPublicConfig {
  const host = normalizePostHogHost(env.POSTHOG_HOST);
  if (isAnalyticsServerDisabled(env)) {
    return {
      enabled: false,
      projectToken: null,
      host,
    };
  }
  const token = (env.POSTHOG_PROJECT_TOKEN ?? "").trim() || null;
  return {
    enabled: Boolean(token),
    projectToken: token,
    host,
  };
}
