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
};

export type AnalyticsPublicConfig = {
  enabled: boolean;
  projectToken: string | null;
  host: string;
};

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

export function resolveAnalyticsPublicConfig(
  env: Pick<AnalyticsEnvValues, "POSTHOG_PROJECT_TOKEN" | "POSTHOG_HOST">,
): AnalyticsPublicConfig {
  const token = (env.POSTHOG_PROJECT_TOKEN ?? "").trim() || null;
  return {
    enabled: Boolean(token),
    projectToken: token,
    host: normalizePostHogHost(env.POSTHOG_HOST),
  };
}
