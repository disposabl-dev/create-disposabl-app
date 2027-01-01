import { PostHog } from "@posthog/convex";
import type { GenericQueryCtx, QueryBuilder } from "convex/server";
import { v } from "convex/values";
import {
  analyticsEnv,
  DEFAULT_POSTHOG_HOST,
  normalizePostHogHost,
  resolveAnalyticsPublicConfig,
  type AnalyticsEnvValues,
  type AnalyticsPublicConfig,
} from "./config";

export {
  analyticsEnv,
  DEFAULT_POSTHOG_HOST,
  normalizePostHogHost,
  resolveAnalyticsPublicConfig,
  type AnalyticsEnvValues,
  type AnalyticsPublicConfig,
};

type PostHogComponent = ConstructorParameters<typeof PostHog>[0];
type PostHogOptions = NonNullable<ConstructorParameters<typeof PostHog>[1]>;
type SchedulerCtx = Parameters<PostHog["capture"]>[0];

export type AiGenerationEvent = {
  distinctId?: string;
  traceId: string;
  spanId?: string;
  parentId?: string;
  spanName?: string;
  model: string;
  provider?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  latencySeconds?: number;
  inputCostUsd?: number;
  outputCostUsd?: number;
  totalCostUsd?: number;
  httpStatus?: number;
  isError?: boolean;
  error?: string;
  baseUrl?: string;
  /** Optional raw prompt/completion payloads — omit by default unless intentionally logging content. */
  input?: unknown;
  outputChoices?: unknown;
  properties?: Record<string, unknown>;
  groups?: Record<string, string | number>;
};

export type AiSpanEvent = {
  distinctId?: string;
  traceId: string;
  spanId: string;
  parentId?: string;
  spanName: string;
  latencySeconds?: number;
  isError?: boolean;
  error?: string;
  properties?: Record<string, unknown>;
  groups?: Record<string, string | number>;
};

export function inferAiProvider(model: string, explicitProvider?: string): string {
  const clean = explicitProvider?.trim();
  if (clean) return clean;
  const trimmed = model.trim();
  const slash = trimmed.indexOf("/");
  if (slash > 0) return trimmed.slice(0, slash);
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("claude")) return "anthropic";
  if (lower.startsWith("gpt-") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4")) {
    return "openai";
  }
  if (lower.startsWith("gemini")) return "google";
  return "unknown";
}

export function buildAiGenerationProperties(event: AiGenerationEvent): Record<string, unknown> {
  const provider = inferAiProvider(event.model, event.provider);
  const props: Record<string, unknown> = {
    $ai_trace_id: event.traceId,
    $ai_model: event.model,
    $ai_provider: provider,
    ...(event.spanId ? { $ai_span_id: event.spanId } : {}),
    ...(event.parentId ? { $ai_parent_id: event.parentId } : {}),
    ...(event.spanName ? { $ai_span_name: event.spanName } : {}),
    ...(event.baseUrl ? { $ai_base_url: event.baseUrl } : {}),
    ...(typeof event.inputTokens === "number" && Number.isFinite(event.inputTokens)
      ? { $ai_input_tokens: event.inputTokens }
      : {}),
    ...(typeof event.outputTokens === "number" && Number.isFinite(event.outputTokens)
      ? { $ai_output_tokens: event.outputTokens }
      : {}),
    ...(typeof event.cachedInputTokens === "number" && Number.isFinite(event.cachedInputTokens)
      ? { $ai_cache_read_input_tokens: event.cachedInputTokens }
      : {}),
    ...(typeof event.cacheCreationInputTokens === "number" &&
    Number.isFinite(event.cacheCreationInputTokens)
      ? { $ai_cache_creation_input_tokens: event.cacheCreationInputTokens }
      : {}),
    ...(typeof event.latencySeconds === "number" && Number.isFinite(event.latencySeconds)
      ? { $ai_latency: event.latencySeconds }
      : {}),
    ...(typeof event.inputCostUsd === "number" && Number.isFinite(event.inputCostUsd)
      ? { $ai_input_cost_usd: event.inputCostUsd }
      : {}),
    ...(typeof event.outputCostUsd === "number" && Number.isFinite(event.outputCostUsd)
      ? { $ai_output_cost_usd: event.outputCostUsd }
      : {}),
    ...(typeof event.totalCostUsd === "number" && Number.isFinite(event.totalCostUsd)
      ? { $ai_total_cost_usd: event.totalCostUsd }
      : {}),
    ...(typeof event.httpStatus === "number" && Number.isFinite(event.httpStatus)
      ? { $ai_http_status: event.httpStatus }
      : {}),
    ...(event.isError !== undefined ? { $ai_is_error: event.isError } : {}),
    ...(event.error ? { $ai_error: event.error } : {}),
    ...(event.input !== undefined ? { $ai_input: event.input } : {}),
    ...(event.outputChoices !== undefined ? { $ai_output_choices: event.outputChoices } : {}),
    ...(event.properties ?? {}),
  };
  return props;
}

export class DisposablAnalytics extends PostHog {
  private readonly _env: Pick<AnalyticsEnvValues, "POSTHOG_PROJECT_TOKEN">;
  private readonly _explicitDisabled: boolean;

  constructor(
    component: PostHogComponent,
    env: Pick<AnalyticsEnvValues, "POSTHOG_PROJECT_TOKEN">,
    options?: Omit<PostHogOptions, "disabled"> & { disabled?: boolean },
  ) {
    super(component, {
      ...options,
      disabled: false,
    });
    this._env = env;
    this._explicitDisabled = options?.disabled === true;
  }

  get enabled(): boolean {
    return !this._explicitDisabled && Boolean((this._env.POSTHOG_PROJECT_TOKEN ?? "").trim());
  }

  override async capture(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["capture"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.capture(ctx, args);
  }

  override async identify(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["identify"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.identify(ctx, args);
  }

  override async groupIdentify(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["groupIdentify"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.groupIdentify(ctx, args);
  }

  override async alias(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["alias"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.alias(ctx, args);
  }

  override async captureException(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["captureException"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.captureException(ctx, args);
  }

  override async reloadFeatureFlags(
    ctx: Parameters<PostHog["reloadFeatureFlags"]>[0],
  ): ReturnType<PostHog["reloadFeatureFlags"]> {
    if (!this.enabled) return { status: "skipped", reason: "disabled" };
    return super.reloadFeatureFlags(ctx);
  }

  override async getFeatureFlag(
    ctx: Parameters<PostHog["getFeatureFlag"]>[0],
    args: Parameters<PostHog["getFeatureFlag"]>[1],
  ): ReturnType<PostHog["getFeatureFlag"]> {
    if (!this.enabled) return undefined;
    return super.getFeatureFlag(ctx, args);
  }

  override async isFeatureEnabled(
    ctx: Parameters<PostHog["isFeatureEnabled"]>[0],
    args: Parameters<PostHog["isFeatureEnabled"]>[1],
  ): ReturnType<PostHog["isFeatureEnabled"]> {
    if (!this.enabled) return undefined;
    return super.isFeatureEnabled(ctx, args);
  }

  override async getFeatureFlagPayload(
    ctx: Parameters<PostHog["getFeatureFlagPayload"]>[0],
    args: Parameters<PostHog["getFeatureFlagPayload"]>[1],
  ): ReturnType<PostHog["getFeatureFlagPayload"]> {
    if (!this.enabled) return undefined;
    return super.getFeatureFlagPayload(ctx, args);
  }

  override async getFeatureFlagResult(
    ctx: Parameters<PostHog["getFeatureFlagResult"]>[0],
    args: Parameters<PostHog["getFeatureFlagResult"]>[1],
  ): ReturnType<PostHog["getFeatureFlagResult"]> {
    if (!this.enabled) return undefined;
    return super.getFeatureFlagResult(ctx, args);
  }

  override async getAllFlags(
    ctx: Parameters<PostHog["getAllFlags"]>[0],
    args: Parameters<PostHog["getAllFlags"]>[1],
  ): ReturnType<PostHog["getAllFlags"]> {
    if (!this.enabled) return {};
    return super.getAllFlags(ctx, args);
  }

  override async getAllFlagsAndPayloads(
    ctx: Parameters<PostHog["getAllFlagsAndPayloads"]>[0],
    args: Parameters<PostHog["getAllFlagsAndPayloads"]>[1],
  ): ReturnType<PostHog["getAllFlagsAndPayloads"]> {
    if (!this.enabled) return { featureFlags: {}, featureFlagPayloads: {} };
    return super.getAllFlagsAndPayloads(ctx, args);
  }

  override async evaluateFlag(
    ctx: Parameters<PostHog["evaluateFlag"]>[0],
    args: Parameters<PostHog["evaluateFlag"]>[1],
  ): ReturnType<PostHog["evaluateFlag"]> {
    if (!this.enabled) return null;
    return super.evaluateFlag(ctx, args);
  }

  override async evaluateFlagPayload(
    ctx: Parameters<PostHog["evaluateFlagPayload"]>[0],
    args: Parameters<PostHog["evaluateFlagPayload"]>[1],
  ): ReturnType<PostHog["evaluateFlagPayload"]> {
    if (!this.enabled) return null;
    return super.evaluateFlagPayload(ctx, args);
  }

  override async evaluateAllFlags(
    ctx: Parameters<PostHog["evaluateAllFlags"]>[0],
    args: Parameters<PostHog["evaluateAllFlags"]>[1],
  ): ReturnType<PostHog["evaluateAllFlags"]> {
    if (!this.enabled) return { featureFlags: {}, featureFlagPayloads: {} };
    return super.evaluateAllFlags(ctx, args);
  }

  /**
   * Capture an official PostHog LLM Analytics `$ai_generation` event from any Convex mutation or action.
   * No-ops cleanly when `POSTHOG_PROJECT_TOKEN` is unset.
   */
  async captureAiGeneration(ctx: SchedulerCtx, event: AiGenerationEvent): Promise<void> {
    if (!this.enabled) return;
    await this.capture(ctx, {
      ...(event.distinctId ? { distinctId: event.distinctId } : {}),
      event: "$ai_generation",
      properties: buildAiGenerationProperties(event),
      ...(event.groups ? { groups: event.groups } : {}),
    });
  }

  /**
   * Capture an official PostHog LLM Analytics `$ai_span` event (e.g. tool call or agent step).
   */
  async captureAiSpan(ctx: SchedulerCtx, event: AiSpanEvent): Promise<void> {
    if (!this.enabled) return;
    await this.capture(ctx, {
      ...(event.distinctId ? { distinctId: event.distinctId } : {}),
      event: "$ai_span",
      properties: {
        $ai_trace_id: event.traceId,
        $ai_span_id: event.spanId,
        ...(event.parentId ? { $ai_parent_id: event.parentId } : {}),
        $ai_span_name: event.spanName,
        ...(typeof event.latencySeconds === "number" && Number.isFinite(event.latencySeconds)
          ? { $ai_latency: event.latencySeconds }
          : {}),
        ...(event.isError !== undefined ? { $ai_is_error: event.isError } : {}),
        ...(event.error ? { $ai_error: event.error } : {}),
        ...(event.properties ?? {}),
      },
      ...(event.groups ? { groups: event.groups } : {}),
    });
  }
}

export function createAnalytics(
  component: PostHogComponent,
  env: Pick<AnalyticsEnvValues, "POSTHOG_PROJECT_TOKEN">,
  options?: Omit<PostHogOptions, "disabled"> & { disabled?: boolean },
): DisposablAnalytics {
  return new DisposablAnalytics(component, env, options);
}

export const analyticsPublicConfigValidator = v.object({
  enabled: v.boolean(),
  projectToken: v.union(v.string(), v.null()),
  host: v.string(),
});

export function analyticsApi<DataModel extends Record<string, any>>({
  builders,
  env,
}: {
  builders: {
    query: QueryBuilder<DataModel, "public">;
  };
  env: Pick<AnalyticsEnvValues, "POSTHOG_PROJECT_TOKEN" | "POSTHOG_HOST">;
}) {
  const config = builders.query({
    args: {},
    returns: analyticsPublicConfigValidator,
    handler: async (_ctx: GenericQueryCtx<DataModel>): Promise<AnalyticsPublicConfig> =>
      resolveAnalyticsPublicConfig(env),
  });

  return { config };
}

export type ServerOtlpLogSeverity = "trace" | "debug" | "info" | "warn" | "error" | "fatal";

const OTLP_SEVERITY: Record<ServerOtlpLogSeverity, { number: number; text: string }> = {
  trace: { number: 1, text: "TRACE" },
  debug: { number: 5, text: "DEBUG" },
  info: { number: 9, text: "INFO" },
  warn: { number: 13, text: "WARN" },
  error: { number: 17, text: "ERROR" },
  fatal: { number: 21, text: "FATAL" },
};

/**
 * Send a structured OTLP log entry directly to PostHog Logs (`/i/v1/logs`) from a Convex action.
 * No-ops cleanly when `POSTHOG_PROJECT_TOKEN` is unset.
 */
export async function captureOtlpLog(
  env: Pick<AnalyticsEnvValues, "POSTHOG_PROJECT_TOKEN" | "POSTHOG_HOST">,
  options: {
    body: string;
    level?: ServerOtlpLogSeverity;
    serviceName?: string;
    attributes?: Record<string, string | number | boolean>;
  },
): Promise<boolean> {
  const token = (env.POSTHOG_PROJECT_TOKEN ?? "").trim();
  if (!token) return false;
  const host = normalizePostHogHost(env.POSTHOG_HOST);
  const sev = OTLP_SEVERITY[options.level ?? "info"];
  const timeUnixNano = `${BigInt(Date.now()) * 1_000_000n}`;
  const attrs = Object.entries(options.attributes ?? {}).map(([key, val]) => ({
    key,
    value:
      typeof val === "boolean"
        ? { boolValue: val }
        : typeof val === "number"
          ? Number.isInteger(val)
            ? { intValue: String(val) }
            : { doubleValue: val }
          : { stringValue: String(val) },
  }));
  try {
    const res = await fetch(`${host}/i/v1/logs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: options.serviceName ?? "convex-backend" } },
              ],
            },
            scopeLogs: [
              {
                scope: { name: "disposabl-convex", version: "1.0.0" },
                logRecords: [
                  {
                    timeUnixNano,
                    observedTimeUnixNano: timeUnixNano,
                    severityNumber: sev.number,
                    severityText: sev.text,
                    body: { stringValue: options.body },
                    attributes: attrs,
                  },
                ],
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
