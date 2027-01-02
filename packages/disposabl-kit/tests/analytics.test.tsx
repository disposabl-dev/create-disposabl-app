import { describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import * as oneShim from "../client/one-mcp-shim.web";
import { resolveFeatures } from "../features";
import { resolveApp } from "../one";
import { analyticsEnv, resolveAnalyticsPublicConfig } from "../server/analytics/config";
import {
  buildAiGenerationProperties,
  createAnalytics,
  inferAiProvider,
} from "../server/analytics/index";
import { disposablEnv, installDisposabl } from "../server/lib/install";
import {
  detectApiPlatform,
  detectMcpPlatform,
  isRequestTelemetryOptedOut,
} from "../server/lib/platforms";

let mockPathname = "/";
const mockOneStorageMap = new Map<string, string>();

mock.module("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
  useQuery: () => undefined,
  useAction: () => async () => ({}),
  useMutation: () => async () => ({}),
}));
mock.module("one", () => ({
  ...oneShim,
  usePathname: () => mockPathname,
  One: {
    ...oneShim.One,
    platform: "web",
    AppInfo: { version: "1.2.3", build: "42", name: "Starter" },
    AppState: { subscribe: () => () => {} },
    Haptics: { selection: () => {} },
    Storage: {
      getItem: (k: string) => mockOneStorageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mockOneStorageMap.set(k, v);
      },
      removeItem: (k: string) => {
        mockOneStorageMap.delete(k);
      },
    },
  },
}));
mock.module("one/ui", () => ({
  ...oneShim,
}));

const {
  addBreadcrumb,
  clearBreadcrumbs,
  consumeCrashMarker,
  getBreadcrumbs,
  persistCrashMarker,
} = await import("../client/analytics/breadcrumbs");
const {
  ANALYTICS_OPT_OUT_KEY,
  readAnalyticsOptOut,
  subscribeAnalyticsOptOut,
  writeAnalyticsOptOut,
} = await import("../client/analytics/storage");
const {
  createNoopAnalyticsClient,
  DEFAULT_POSTHOG_HOST,
  derivePostHogUiHost,
  normalizePostHogHost,
} = await import("../client/analytics/types");
const { AnalyticsPrivacyRow, AnalyticsProvider } = await import("../client/analytics/index");
const {
  isSensitiveAnalyticsPath,
  redactAnalyticsSecrets,
  sanitizeAnalyticsUrl,
  sanitizePostHogEvent,
} = await import("../client/analytics/privacy");
const {
  createCliAnalytics,
  fetchRemoteAnalyticsConfig,
  getCliTelemetryStatus,
  isCliTelemetryOptedOut,
  runTelemetryCommand,
  setCliTelemetryOptOut,
} = await import("../cli/analytics.mjs");
const { extractGlobalFlags, resolveTelemetryCommandName } = await import("../cli/commands.mjs");
const { ConvexAvailableContext } = await import("../client/auth/client");

type KeyValueStorage = import("../client/analytics/storage").KeyValueStorage;

function memoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

const baseApp = { name: "Demo", id: "dev.example.demo", scheme: "demo" };

describe("analytics features & host normalization", () => {
  test("analyticsEnabled defaults to false and enables only when requested", () => {
    expect(resolveFeatures({ ...baseApp, features: ["authentication"] }).analyticsEnabled).toBe(
      false,
    );
    expect(resolveFeatures(baseApp).analyticsEnabled).toBe(false);
    expect(
      resolveFeatures({ ...baseApp, features: ["authentication", "analytics"] }).analyticsEnabled,
    ).toBe(true);
  });

  test("one.ts allowlists public PostHog project token prefix in securityScan", () => {
    const resolved = resolveApp({ ...baseApp, platforms: ["web"] });
    const scan = resolved.options.build?.securityScan as
      | { level: string; safePatterns?: string[] }
      | undefined;
    expect(scan?.level).toBe("error");
    expect(scan?.safePatterns).toContain("phc_");
  });

  test("normalizes PostHog ingest hosts and derives UI hosts", () => {
    expect(normalizePostHogHost(undefined)).toBe(DEFAULT_POSTHOG_HOST);
    expect(normalizePostHogHost("")).toBe(DEFAULT_POSTHOG_HOST);
    expect(normalizePostHogHost("not-a-url")).toBe(DEFAULT_POSTHOG_HOST);
    expect(normalizePostHogHost("ftp://us.i.posthog.com")).toBe(DEFAULT_POSTHOG_HOST);
    expect(normalizePostHogHost("https://eu.i.posthog.com/")).toBe("https://eu.i.posthog.com");
    expect(derivePostHogUiHost("https://us.i.posthog.com")).toBe("https://us.posthog.com");
    expect(derivePostHogUiHost("https://eu.i.posthog.com")).toBe("https://eu.posthog.com");
    expect(derivePostHogUiHost("https://analytics.example.com/")).toBe(
      "https://analytics.example.com",
    );
  });
});

describe("analytics storage, crash breadcrumbs & privacy UI", () => {
  test("persists and notifies opt-out state changes", () => {
    const store = memoryStorage();
    let notifications = 0;
    const unsub = subscribeAnalyticsOptOut(() => {
      notifications++;
    });
    expect(readAnalyticsOptOut(store)).toBe(false);
    writeAnalyticsOptOut(true, store);
    expect(readAnalyticsOptOut(store)).toBe(true);
    expect(store.getItem(ANALYTICS_OPT_OUT_KEY)).toBe("1");
    expect(notifications).toBe(1);
    writeAnalyticsOptOut(false, store);
    expect(readAnalyticsOptOut(store)).toBe(false);
    expect(store.getItem(ANALYTICS_OPT_OUT_KEY)).toBeNull();
    expect(notifications).toBe(2);
    unsub();
  });

  test("caps breadcrumbs at 30 and consumes crash marker once", () => {
    clearBreadcrumbs();
    for (let i = 0; i < 40; i++) {
      addBreadcrumb("navigation", `route-${i}`, { index: i, ignored: undefined, ok: true });
    }
    const items = getBreadcrumbs();
    expect(items.length).toBe(30);
    expect(items[0]?.message).toBe("route-10");
    expect(items[29]?.message).toBe("route-39");
    expect(items[29]?.data).toEqual({ index: 39, ok: true });

    const store = memoryStorage();
    persistCrashMarker(
      {
        timestamp: 123456,
        route: "/settings",
        errorName: "TypeError",
        errorMessage: "Boom",
        breadcrumbs: items.slice(-2),
      },
      store,
    );
    const first = consumeCrashMarker(store);
    expect(first?.errorMessage).toBe("Boom");
    expect(first?.route).toBe("/settings");
    expect(consumeCrashMarker(store)).toBeNull();
    clearBreadcrumbs();
  });

  test("AnalyticsPrivacyRow hides when analytics is disabled and renders when enabled", () => {
    const disabledHtml = renderToStaticMarkup(
      <AnalyticsProvider projectToken={null}>
        <AnalyticsPrivacyRow />
      </AnalyticsProvider>,
    );
    expect(disabledHtml).toBe("");

    const enabledHtml = renderToStaticMarkup(
      <AnalyticsProvider projectToken="phc_test_123">
        <AnalyticsPrivacyRow />
      </AnalyticsProvider>,
    );
    expect(enabledHtml).toContain("Usage analytics &amp; crash reports");
    expect(enabledHtml).toContain('role="switch"');
  });

  test("noop client tracks opt-out state cleanly without throwing", async () => {
    const client = createNoopAnalyticsClient(false);
    expect(client.enabled).toBe(false);
    expect(client.optedOut).toBe(false);
    client.capture("test", { a: 1 });
    client.captureException(new Error("boom"));
    client.logger.info("hello");
    client.metrics.count("hits", 1);
    expect(client.traces.withSpan("op", () => 42)).toBe(42);
    client.optOut();
    expect(client.optedOut).toBe(true);
    client.optIn();
    expect(client.optedOut).toBe(false);
    await client.flush();
  });
});

describe("server analytics config, install, and AI LLM tracking", () => {
  test("disposablEnv includes PostHog env vars and installDisposabl forwards them", () => {
    for (const key of Object.keys(analyticsEnv)) {
      expect(key in disposablEnv).toBe(true);
    }
    const calls: Array<{ comp: unknown; opts: unknown }> = [];
    const fakeApp = {
      env: Object.fromEntries(Object.keys(disposablEnv).map((k) => [k, `env:${k}`])),
      use(comp: unknown, opts?: unknown) {
        calls.push({ comp, opts });
      },
    };
    const fakePosthog = { name: "posthog" };
    installDisposabl(fakeApp as never, { posthog: fakePosthog as never });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.comp).toBe(fakePosthog);
    const envForwarded = (calls[0]?.opts as { env: Record<string, string> }).env;
    expect(envForwarded.POSTHOG_PROJECT_TOKEN).toBe("env:POSTHOG_PROJECT_TOKEN");
    expect(envForwarded.POSTHOG_HOST).toBe("env:POSTHOG_HOST");
    expect(envForwarded.POSTHOG_PERSONAL_API_KEY).toBe("env:POSTHOG_PERSONAL_API_KEY");
  });

  test("resolveAnalyticsPublicConfig gates on POSTHOG_PROJECT_TOKEN", () => {
    expect(resolveAnalyticsPublicConfig({})).toEqual({
      enabled: false,
      projectToken: null,
      host: DEFAULT_POSTHOG_HOST,
    });
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: " phc_abc123 ",
        POSTHOG_HOST: "https://eu.i.posthog.com/",
      }),
    ).toEqual({
      enabled: true,
      projectToken: "phc_abc123",
      host: "https://eu.i.posthog.com",
    });
  });

  test("builds official PostHog LLM Analytics $ai_generation properties", () => {
    expect(inferAiProvider("anthropic/claude-sonnet-4")).toBe("anthropic");
    expect(inferAiProvider("gpt-5")).toBe("openai");
    expect(inferAiProvider("gemini-2.5-pro")).toBe("google");
    expect(inferAiProvider("custom-model", "openrouter")).toBe("openrouter");

    const props = buildAiGenerationProperties({
      traceId: "thread_123",
      spanId: "req_456",
      spanName: "agent",
      model: "anthropic/claude-sonnet-4",
      inputTokens: 1000,
      outputTokens: 250,
      cachedInputTokens: 400,
      latencySeconds: 1.5,
      totalCostUsd: 0.012,
      httpStatus: 200,
      isError: false,
      properties: { app_id: "app_1" },
    });
    expect(props).toEqual({
      $ai_trace_id: "thread_123",
      $ai_span_id: "req_456",
      $ai_span_name: "agent",
      $ai_model: "anthropic/claude-sonnet-4",
      $ai_provider: "anthropic",
      $ai_input_tokens: 1000,
      $ai_output_tokens: 250,
      $ai_cache_read_input_tokens: 400,
      $ai_latency: 1.5,
      $ai_total_cost_usd: 0.012,
      $ai_http_status: 200,
      $ai_is_error: false,
      app_id: "app_1",
    });
  });

  test("createAnalytics evaluates POSTHOG_PROJECT_TOKEN dynamically on warm isolates", async () => {
    let scheduled = 0;
    const fakeCtx = {
      scheduler: {
        runAfter: async () => {
          scheduled++;
        },
      },
    };
    const fakeComponent = { lib: { capture: "capture" } };
    const mutableEnv: { POSTHOG_PROJECT_TOKEN?: string } = {};
    const inst = createAnalytics(fakeComponent as never, mutableEnv);
    expect(inst.enabled).toBe(false);
    await inst.captureAiGeneration(fakeCtx as never, {
      distinctId: "user_1",
      traceId: "trace_1",
      model: "openai/gpt-5",
    });
    expect(scheduled).toBe(0);

    // Turning analytics ON via live env var update takes effect immediately without isolate reload
    mutableEnv.POSTHOG_PROJECT_TOKEN = "phc_live_toggle";
    expect(inst.enabled).toBe(true);
    await inst.captureAiGeneration(fakeCtx as never, {
      distinctId: "user_1",
      traceId: "trace_1",
      model: "openai/gpt-5",
    });
    expect(scheduled).toBe(1);

    // Turning analytics OFF stops scheduling immediately
    mutableEnv.POSTHOG_PROJECT_TOKEN = undefined;
    expect(inst.enabled).toBe(false);
    await inst.captureAiSpan(fakeCtx as never, {
      distinctId: "user_1",
      traceId: "trace_1",
      spanId: "span_1",
      spanName: "tool",
    });
    expect(scheduled).toBe(1);

    // All 9 feature-flag methods short-circuit without calling identify/runQuery/runAction when unset or disabled
    let flagCalls = 0;
    const flagCtx = {
      runQuery: async () => {
        flagCalls++;
        return { disabled: false };
      },
      runAction: async () => {
        flagCalls++;
        return true;
      },
    };
    const disabledInst = createAnalytics(
      fakeComponent as never,
      { POSTHOG_PROJECT_TOKEN: "phc_explicit_disabled" },
      {
        disabled: true,
        identify: async () => {
          flagCalls++;
          return { distinctId: "u1" };
        },
      },
    );
    for (const target of [inst, disabledInst]) {
      expect(await target.getFeatureFlag(flagCtx as never, { key: "k", distinctId: "u1" })).toBeUndefined();
      expect(await target.isFeatureEnabled(flagCtx as never, { key: "k", distinctId: "u1" })).toBeUndefined();
      expect(await target.getFeatureFlagPayload(flagCtx as never, { key: "k", distinctId: "u1" })).toBeUndefined();
      expect(await target.getFeatureFlagResult(flagCtx as never, { key: "k", distinctId: "u1" })).toBeUndefined();
      expect(await target.getAllFlags(flagCtx as never, { distinctId: "u1" })).toEqual({});
      expect(await target.getAllFlagsAndPayloads(flagCtx as never, { distinctId: "u1" })).toEqual({
        featureFlags: {},
        featureFlagPayloads: {},
      });
      expect(await target.evaluateFlag(flagCtx as never, { key: "k", distinctId: "u1" })).toBeNull();
      expect(await target.evaluateFlagPayload(flagCtx as never, { key: "k", distinctId: "u1" })).toBeNull();
      expect(await target.evaluateAllFlags(flagCtx as never, { distinctId: "u1" })).toEqual({
        featureFlags: {},
        featureFlagPayloads: {},
      });
    }
    expect(flagCalls).toBe(0);
  });
});

describe("CLI analytics opt-out & safe initialization", () => {
  test("respects DO_NOT_TRACK and DISPOSABL_TELEMETRY_DISABLED", () => {
    expect(isCliTelemetryOptedOut({ DO_NOT_TRACK: "1" })).toBe(true);
    expect(isCliTelemetryOptedOut({ DISPOSABL_TELEMETRY_DISABLED: "true" })).toBe(true);
    expect(isCliTelemetryOptedOut({}, { telemetryDisabled: true })).toBe(true);
    expect(isCliTelemetryOptedOut({})).toBe(false);
  });

  test("returns disabled noop client when no token or opted out", async () => {
    const dir = mkdtempSync(join(tmpdir(), "disposabl-cli-analytics-"));
    try {
      const noToken = createCliAnalytics({
        scheme: "demo",
        bin: "demo",
        version: "1.0.0",
        env: { XDG_CONFIG_HOME: dir },
      });
      expect(noToken.enabled).toBe(false);
      await noToken.shutdown();

      const optedOut = createCliAnalytics({
        scheme: "demo",
        bin: "demo",
        version: "1.0.0",
        projectToken: "phc_test123",
        env: { XDG_CONFIG_HOME: dir, DO_NOT_TRACK: "1" },
      });
      expect(optedOut.enabled).toBe(false);
      expect(optedOut.optedOut).toBe(true);
      await optedOut.shutdown();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CLI telemetry command toggles persistent opt-out and fetches dynamic analytics:config", async () => {
    const tmpHome = mkdtempSync(join(tmpdir(), "disposabl-cli-tel-"));
    try {
      const env = { XDG_CONFIG_HOME: tmpHome };
      const out: unknown[] = [];

      await runTelemetryCommand({
        bin: "myapp",
        scheme: "myapp",
        tail: ["off"],
        showHelp: false,
        output: (v) => out.push(v),
        env,
      });
      expect(isCliTelemetryOptedOut(env, null, "myapp")).toBe(true);
      expect(getCliTelemetryStatus({ scheme: "myapp", bin: "myapp", env })).toMatchObject({
        enabled: false,
        optedOut: true,
        optedOutBy: "config",
      });

      await runTelemetryCommand({
        bin: "myapp",
        scheme: "myapp",
        tail: ["on"],
        showHelp: false,
        output: (v) => out.push(v),
        env,
      });
      expect(isCliTelemetryOptedOut(env, null, "myapp")).toBe(false);

      const mockFetch = (async () =>
        new Response(
          JSON.stringify({
            status: "success",
            value: {
              enabled: true,
              projectToken: "phc_dynamic_live",
              host: "https://eu.i.posthog.com",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as unknown as typeof fetch;

      const remote = await fetchRemoteAnalyticsConfig("https://app.convex.cloud", mockFetch);
      expect(remote).toMatchObject({
        enabled: true,
        projectToken: "phc_dynamic_live",
        host: "https://eu.i.posthog.com",
      });

      setCliTelemetryOptOut("myapp", false, env);
      const cli = createCliAnalytics({
        scheme: "myapp",
        bin: "myapp",
        version: "1.2.3",
        cloudOrigin: "https://app.convex.cloud",
        env,
        fetchImpl: mockFetch,
      });
      expect(cli.enabled).toBe(true);
      await cli.shutdown(50);
      expect(getCliTelemetryStatus({ scheme: "myapp", bin: "myapp", cloudOrigin: "https://app.convex.cloud", env })).toMatchObject({
        enabled: true,
        configured: true,
        host: "https://eu.i.posthog.com",
      });
      // A different deployment origin does NOT reuse app.convex.cloud's cached token
      expect(
        getCliTelemetryStatus({ scheme: "myapp", bin: "myapp", cloudOrigin: "https://other.convex.cloud", env }),
      ).toMatchObject({
        enabled: false,
        configured: false,
      });

      // Concurrent telemetry off is never clobbered by an in-flight remote config response
      let resolveDelayed!: (res: Response) => void;
      const delayedFetch = (() =>
        new Promise<Response>((r) => {
          resolveDelayed = r;
        })) as unknown as typeof fetch;
      const raceCli = createCliAnalytics({
        scheme: "myapp",
        bin: "myapp",
        version: "1.2.3",
        cloudOrigin: "https://third.convex.cloud",
        env,
        fetchImpl: delayedFetch,
      });
      setCliTelemetryOptOut("myapp", true, env);
      resolveDelayed(
        new Response(
          JSON.stringify({
            status: "success",
            value: { enabled: true, projectToken: "phc_third", host: "https://us.i.posthog.com" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await raceCli.shutdown(50);
      expect(isCliTelemetryOptedOut(env, null, "myapp")).toBe(true);

      // Rotating cached token/host must NOT persist opted_out: true into deployments[depKey].sdkState
      setCliTelemetryOptOut("myapp", false, env);
      const { readFileSync, writeFileSync } = await import("node:fs");
      const stateFile = join(tmpHome, "myapp", "analytics.json");
      writeFileSync(
        stateFile,
        JSON.stringify({
          telemetryDisabled: false,
          deployments: {
            "https://rotate.convex.cloud": {
              remoteConfig: {
                enabled: true,
                projectToken: "phc_old",
                host: "https://us.i.posthog.com",
                fetchedAt: 1, // stale -> triggers background refresh
              },
              sdkState: {},
            },
          },
        }),
      );
      const rotatedCli = createCliAnalytics({
        scheme: "myapp",
        bin: "myapp",
        version: "1.2.3",
        cloudOrigin: "https://rotate.convex.cloud",
        env,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              status: "success",
              value: {
                enabled: true,
                projectToken: "phc_new",
                host: "https://eu.i.posthog.com",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )) as unknown as typeof fetch,
      });
      await rotatedCli.shutdown(200);
      const afterRotate = JSON.parse(readFileSync(stateFile, "utf8")) as {
        deployments?: Record<string, { remoteConfig?: { projectToken?: string }; sdkState?: Record<string, unknown> }>;
      };
      expect(afterRotate.deployments?.["https://rotate.convex.cloud"]?.remoteConfig?.projectToken).toBe("phc_new");
      expect(afterRotate.deployments?.["https://rotate.convex.cloud"]?.sdkState?.opted_out).toBeUndefined();

      // Cold short-command discovery (~300 ms) completes and caches within shutdown(1000)
      const slowColdCli = createCliAnalytics({
        scheme: "myapp",
        bin: "myapp",
        version: "1.2.3",
        cloudOrigin: "https://cold.convex.cloud",
        env,
        fetchImpl: (async () => {
          await new Promise((r) => setTimeout(r, 300));
          return new Response(
            JSON.stringify({
              status: "success",
              value: {
                enabled: true,
                projectToken: "phc_cold_ok",
                host: "https://us.i.posthog.com",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }) as unknown as typeof fetch,
      });
      await slowColdCli.shutdown(1_000);
      expect(
        getCliTelemetryStatus({
          scheme: "myapp",
          bin: "myapp",
          cloudOrigin: "https://cold.convex.cloud",
          env,
        }),
      ).toMatchObject({ enabled: true, configured: true });

      // Blackhole host: shutdown aborts in-flight sockets promptly with zero stderr noise and deduplicates concurrent calls
      const { createServer } = await import("node:http");
      const sockets = new Set<import("node:net").Socket>();
      const blackhole = createServer((_req, _res) => {
        // Intentionally never respond
      });
      blackhole.on("connection", (socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
      });
      await new Promise<void>((resolve) => blackhole.listen(0, "127.0.0.1", resolve));
      const port = (blackhole.address() as import("node:net").AddressInfo).port;
      const stderrErrors: string[] = [];
      const origErr = console.error;
      const origWarn = console.warn;
      console.error = (...args: unknown[]) => stderrErrors.push(args.join(" "));
      console.warn = (...args: unknown[]) => stderrErrors.push(args.join(" "));
      try {
        const blackholeCli = createCliAnalytics({
          scheme: "myapp",
          bin: "myapp",
          version: "1.2.3",
          projectToken: "phc_blackhole_kit",
          host: `http://127.0.0.1:${port}`,
          skipRemoteDiscovery: true,
          env,
        });
        blackholeCli.capture("cli_command", { command: "blackhole_test" });
        const startedAt = Date.now();
        await Promise.all([blackholeCli.shutdown(200), blackholeCli.shutdown(200)]);
        const elapsedMs = Date.now() - startedAt;
        await new Promise((r) => setTimeout(r, 40));
        expect(elapsedMs).toBeLessThan(1_000);
        expect(stderrErrors).toEqual([]);
      } finally {
        console.error = origErr;
        console.warn = origWarn;
        for (const s of sockets) s.destroy();
        await new Promise<void>((resolve) => blackhole.close(() => resolve()));
      }

      // Signed-out sessions reset persisted identity without churning anonymous IDs or leaking previous user IDs
      const { gunzipSync } = await import("node:zlib");
      const resetStatePath = join(tmpHome, "myapp", "analytics.json");
      const capturedEvents: Array<{ event?: string; distinct_id?: string }> = [];
      const ingestServer = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const rawBuf = Buffer.concat(chunks);
        const body =
          req.headers["content-encoding"] === "gzip"
            ? gunzipSync(rawBuf).toString("utf8")
            : rawBuf.toString("utf8");
        if (req.url?.startsWith("/batch")) {
          try {
            const parsed = JSON.parse(body) as {
              batch?: Array<{ event?: string; distinct_id?: string }>;
            };
            if (Array.isArray(parsed.batch)) capturedEvents.push(...parsed.batch);
          } catch {}
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: 1 }));
      });
      await new Promise<void>((resolve) => ingestServer.listen(0, "127.0.0.1", resolve));
      const ingestPort = (ingestServer.address() as import("node:net").AddressInfo).port;
      const ingestHost = `http://127.0.0.1:${ingestPort}`;
      const idCloudOrigin = "https://kit-identity-reset.convex.cloud";
      try {
        const signedIn = createCliAnalytics({
          scheme: "myapp",
          bin: "myapp",
          version: "1.2.3",
          projectToken: "phc_kit_id_reset",
          host: ingestHost,
          cloudOrigin: idCloudOrigin,
          skipRemoteDiscovery: true,
          env,
        });
        signedIn.identify("user_987");
        signedIn.capture("cli_command_succeeded", { cli_command: "whoami" });
        await signedIn.shutdown(400);

        const signedOut1 = createCliAnalytics({
          scheme: "myapp",
          bin: "myapp",
          version: "1.2.3",
          projectToken: "phc_kit_id_reset",
          host: ingestHost,
          cloudOrigin: idCloudOrigin,
          skipRemoteDiscovery: true,
          env,
        });
        signedOut1.resetIdentity();
        signedOut1.capture("cli_command_succeeded", { cli_command: "status" });
        await signedOut1.shutdown(400);

        const signedOut2 = createCliAnalytics({
          scheme: "myapp",
          bin: "myapp",
          version: "1.2.3",
          projectToken: "phc_kit_id_reset",
          host: ingestHost,
          cloudOrigin: idCloudOrigin,
          skipRemoteDiscovery: true,
          env,
        });
        signedOut2.resetIdentity();
        signedOut2.capture("cli_command_succeeded", { cli_command: "status" });
        await signedOut2.shutdown(400);

        const cmdEvents = capturedEvents.filter((e) => e.event === "cli_command_succeeded");
        expect(cmdEvents).toHaveLength(3);
        expect(cmdEvents[0]?.distinct_id).toBe("user_987");
        expect(cmdEvents[1]?.distinct_id).toBeTruthy();
        expect(cmdEvents[1]?.distinct_id).not.toBe("user_987");
        expect(cmdEvents[2]?.distinct_id).toBe(cmdEvents[1]?.distinct_id);

        // Cold-cache resetIdentity scrubs stale identified sdkState on disk before discovery resolves
        const coldOrigin = "https://kit-cold-reset.convex.cloud";
        const coldState = JSON.parse(readFileSync(resetStatePath, "utf8")) as {
          deployments?: Record<string, { remoteConfig?: unknown; sdkState?: Record<string, unknown> }>;
        };
        coldState.deployments = {
          ...(coldState.deployments || {}),
          [coldOrigin]: {
            sdkState: {
              distinct_id: "user_stale_kit",
              anonymous_id: "anon_old_kit",
              person_mode: "identified",
            },
          },
        };
        writeFileSync(resetStatePath, JSON.stringify(coldState));
        const coldCli = createCliAnalytics({
          scheme: "myapp",
          bin: "myapp",
          version: "1.2.3",
          cloudOrigin: coldOrigin,
          env,
          fetchImpl: (async () =>
            new Response(
              JSON.stringify({
                status: "success",
                value: {
                  enabled: true,
                  projectToken: "phc_kit_cold_reset",
                  host: ingestHost,
                },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            )) as unknown as typeof fetch,
        });
        coldCli.resetIdentity();
        coldCli.capture("cli_cold_after_reset", {});
        await coldCli.shutdown(500);
        const coldEvent = capturedEvents.find((e) => e.event === "cli_cold_after_reset");
        expect(coldEvent?.distinct_id).toBeTruthy();
        expect(coldEvent?.distinct_id).not.toBe("user_stale_kit");
      } finally {
        await new Promise<void>((resolve) => ingestServer.close(() => resolve()));
      }
    } finally {
      rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  test("resolveTelemetryCommandName omits inline flags, PII, and arbitrary positional args", () => {
    const manifest = {
      operations: [
        { path: "apps/list", method: "GET", description: "List apps" },
        { path: "apps/delete", method: "POST", description: "Delete app" },
      ],
    };
    const customCommands = {
      analytics: { usage: "analytics [status|enable|disable|sync]" },
      auth: { usage: "auth [cmd]" },
    };

    expect(
      resolveTelemetryCommandName(
        extractGlobalFlags(["login", "--username=alice@example.com"]),
        manifest,
        customCommands,
      ),
    ).toBe("login");
    expect(
      resolveTelemetryCommandName(
        extractGlobalFlags(["login", "--email", "alice@example.com"]),
        manifest,
        customCommands,
      ),
    ).toBe("login");
    expect(
      resolveTelemetryCommandName(extractGlobalFlags(["login", "status", "--json"]), manifest, customCommands),
    ).toBe("login status");
    expect(
      resolveTelemetryCommandName(
        extractGlobalFlags(["keys", "revoke", "dsk_live_secret_token"]),
        manifest,
        customCommands,
      ),
    ).toBe("keys revoke");
    expect(
      resolveTelemetryCommandName(
        extractGlobalFlags(["apps", "delete", "my-private-app-slug", "--yes"]),
        manifest,
        customCommands,
      ),
    ).toBe("apps delete");
    expect(
      resolveTelemetryCommandName(
        extractGlobalFlags(["analytics", "enable", "--personal-api-key=phx_secret"]),
        manifest,
        customCommands,
      ),
    ).toBe("analytics enable");
    expect(
      resolveTelemetryCommandName(
        extractGlobalFlags(["analytics", "my-secret-slug"]),
        manifest,
        customCommands,
      ),
    ).toBe("analytics");
    expect(
      resolveTelemetryCommandName(extractGlobalFlags(["auth", "secret-arg"]), manifest, customCommands),
    ).toBe("auth");
    expect(
      resolveTelemetryCommandName(extractGlobalFlags(["--secret-flag=token"]), manifest, customCommands),
    ).toBe("unknown");
    expect(
      resolveTelemetryCommandName(extractGlobalFlags(["--version"]), manifest, customCommands),
    ).toBe("version");
    expect(
      resolveTelemetryCommandName(extractGlobalFlags(["--help"]), manifest, customCommands),
    ).toBe("help");
  });

  test("AnalyticsProvider waits for remote configQuery before activating a build-time token", () => {
    const prevKey = process.env.ONE_PUBLIC_POSTHOG_KEY;
    process.env.ONE_PUBLIC_POSTHOG_KEY = "phc_baked_build_token";
    try {
      // With Convex available + configQuery still loading (useQuery mocked to return undefined),
      // AnalyticsProvider must stay disabled until remote config resolves instead of activating buildConfig.
      const pendingHtml = renderToStaticMarkup(
        <ConvexAvailableContext.Provider value={true}>
          <AnalyticsProvider configQuery={"analytics:config" as never}>
            <AnalyticsPrivacyRow />
          </AnalyticsProvider>
        </ConvexAvailableContext.Provider>,
      );
      expect(pendingHtml).toBe("");

      // Without Convex available (e.g., static route without Convex), buildConfig remains usable.
      const staticHtml = renderToStaticMarkup(
        <ConvexAvailableContext.Provider value={false}>
          <AnalyticsProvider configQuery={"analytics:config" as never}>
            <AnalyticsPrivacyRow />
          </AnalyticsProvider>
        </ConvexAvailableContext.Provider>,
      );
      expect(staticHtml).toContain("Usage analytics");
    } finally {
      if (prevKey === undefined) delete process.env.ONE_PUBLIC_POSTHOG_KEY;
      else process.env.ONE_PUBLIC_POSTHOG_KEY = prevKey;
    }
  });

  test("server platform detectors cover api, cli, sdk, mcp, claude-plugin, and codex-plugin", () => {
    expect(detectApiPlatform(new Request("https://app.dev/api/x"))).toBe("api");
    expect(
      detectApiPlatform(
        new Request("https://app.dev/api/x", { headers: { "X-Disposabl-Platform": "sdk" } }),
      ),
    ).toBe("sdk");
    expect(
      detectApiPlatform(
        new Request("https://app.dev/api/x", { headers: { "User-Agent": "disposabl-cli/6.0.0" } }),
      ),
    ).toBe("cli");
    expect(
      detectApiPlatform(
        new Request("https://app.dev/api/x", { headers: { "User-Agent": "myapp-sdk/1.0.0" } }),
      ),
    ).toBe("sdk");

    expect(
      isRequestTelemetryOptedOut(
        new Request("https://app.dev/api/x", { headers: { "X-Disposabl-Telemetry": "off" } }),
      ),
    ).toBe(true);
    expect(
      isRequestTelemetryOptedOut(
        new Request("https://app.dev/api/x", { headers: { DNT: "1" } }),
      ),
    ).toBe(true);
    expect(isRequestTelemetryOptedOut(new Request("https://app.dev/api/x"))).toBe(false);

    expect(detectMcpPlatform("https://claude.ai/oauth/client")).toBe("claude-plugin");
    expect(detectMcpPlatform("mcp-client", "Claude-Code/1.0")).toBe("claude-plugin");
    expect(detectMcpPlatform("https://chatgpt.com/connector")).toBe("codex-plugin");
    expect(detectMcpPlatform("codex-cli")).toBe("codex-plugin");
    expect(detectMcpPlatform("https://vscode.dev/mcp")).toBe("mcp");
  });

  test("suppresses sensitive auth/consent paths, scrubs credential query params, and redacts secrets before truncation", () => {
    for (const path of [
      "/device",
      "/device?request=req_1&code=ABCD-1234",
      "/connect",
      "/connect?request=mcp_req_9",
      "/login",
      "/login?redirectTo=%2Fconnect%3Frequest%3D123",
      "/sign-in",
      "/signin",
      "/sign-up",
      "/signup",
      "/get-started",
      "/validate-email",
      "/reset-password",
      "/confirm-email-change",
      "/auth/callback",
      "/oauth/posthog",
      "/login.html",
    ]) {
      expect(isSensitiveAnalyticsPath(path)).toBe(true);
    }
    for (const safe of ["/", "/settings", "/docs", "/docs/auth", "/pricing", "/changelog"]) {
      expect(isSensitiveAnalyticsPath(safe)).toBe(false);
    }
    expect(isSensitiveAnalyticsPath("/custom-secret/step", ["/custom-secret"])).toBe(true);

    // Strips all query/hash on sensitive routes, strips sensitive params elsewhere, and preserves PostHog's $direct sentinel
    expect(sanitizeAnalyticsUrl("$direct")).toBe("$direct");
    expect(sanitizeAnalyticsUrl("https://app.example.com/device?request=req_1&code=ABCD-1234#frag")).toBe(
      "https://app.example.com/device",
    );
    expect(
      sanitizeAnalyticsUrl(
        "https://app.example.com/login?redirectTo=%2Fconnect%3Frequest%3Dreq_99",
      ),
    ).toBe("https://app.example.com/login");
    expect(
      sanitizeAnalyticsUrl(
        "https://user:pass@app.example.com/?code=oauth_code_123&state=csrf_456&tab=overview&utm_source=web#access_token=secret",
      ),
    ).toBe("https://app.example.com/?tab=overview&utm_source=web");
    expect(
      sanitizeAnalyticsUrl("/?next=%2Fdevice%3Fcode%3D9999&page=2"),
    ).toBe("/?page=2");

    // Redacts secrets BEFORE truncation so partial tail tokens never slip into breadcrumbs or logs
    const padding = "x".repeat(480);
    const rawLog = `${padding} Authorization: Bearer super_secret_token_987654321 phx_personal_key_abcdef123456 dsp_singleprefix12345 dsk_singleprefix12345 {"token":"json_tok_999","password":"json_pw_888"} https://app.dev/device?code=SECRET_CODE_42 /Users/alice/project`;
    const redacted = redactAnalyticsSecrets(rawLog);
    expect(redacted).not.toContain("super_secret_token_987654321");
    expect(redacted).not.toContain("phx_personal_key_abcdef123456");
    expect(redacted).not.toContain("dsp_singleprefix12345");
    expect(redacted).not.toContain("dsk_singleprefix12345");
    expect(redacted).not.toContain("json_tok_999");
    expect(redacted).not.toContain("json_pw_888");
    expect(redacted).not.toContain("SECRET_CODE_42");
    expect(redacted).not.toContain("/Users/alice");
    expect(redacted).toContain("Bearer [redacted]");
    expect(redacted).toContain("[redacted]");

    clearBreadcrumbs();
    addBreadcrumb("console", rawLog, {
      url: "https://app.dev/?token=tok_secret_123&tab=1",
      header: "Bearer my_secret_bearer_token_abc",
    });
    const crumbs = getBreadcrumbs();
    expect(crumbs).toHaveLength(1);
    expect(crumbs[0]?.data?.url).not.toContain("tok_secret_123");
    expect(crumbs[0]?.data?.header).toBe("Bearer [redacted]");
    clearBreadcrumbs();

    // sanitizePostHogEvent drops events on sensitive routes and scrubs URLs + exception text elsewhere
    expect(
      sanitizePostHogEvent(
        {
          uuid: "u1",
          event: "$pageview",
          properties: {
            $current_url: "https://app.dev/device?request=req_1&code=ABCD",
            $pathname: "/device",
          },
        },
        "/device",
      ),
    ).toBeNull();

    const cleaned = sanitizePostHogEvent(
      {
        uuid: "u2",
        event: "$pageview",
        properties: {
          $current_url: "https://app.dev/?code=oauth_secret&state=st_1&tab=home#access_token=abc",
          $referrer: "https://app.dev/login?redirectTo=%2Fconnect%3Frequest%3D123",
          $session_entry_referrer: "https://app.dev/device?request=req_entry&code=ENTRY-CODE",
          $session_entry_url: "https://app.dev/?code=entry_oauth&tab=home",
          $pathname: "/",
          $exception_message: "Failed with Bearer secret_jwt_token_123456",
          $exception_list: [
            {
              type: "Error",
              value: "boom",
              stacktrace: {
                frames: [
                  {
                    filename: "/Users/alice/secret-app/index.ts",
                    abs_path: "https://app.dev/device?request=r1&code=STACK_CODE",
                  },
                ],
              },
            },
          ],
          $elements: [{ tag_name: "a", attr__href: "https://app.dev/device?code=9999" }],
        },
        $set_once: {
          $initial_current_url: "https://app.dev/?code=oauth_secret&tab=home",
        },
      },
      "/",
    );
    expect(cleaned).not.toBeNull();
    expect(cleaned?.properties.$current_url).toBe("https://app.dev/?tab=home");
    expect(cleaned?.properties.$referrer).toBe("https://app.dev/login");
    expect(cleaned?.properties.$session_entry_referrer).toBe("https://app.dev/device");
    expect(cleaned?.properties.$session_entry_url).toBe("https://app.dev/?tab=home");
    expect(cleaned?.properties.$exception_message).toBe("Failed with Bearer [redacted]");
    const scrubbedFrame = (
      cleaned?.properties.$exception_list as Array<{
        stacktrace: { frames: Array<{ filename: string; abs_path: string }> };
      }>
    )[0]?.stacktrace.frames[0];
    expect(scrubbedFrame?.filename).not.toContain("/Users/alice");
    expect(scrubbedFrame?.abs_path).toBe("https://app.dev/device");
    expect((cleaned?.properties.$elements as Array<{ attr__href: string }>)[0]?.attr__href).toBe(
      "https://app.dev/device",
    );
    expect(cleaned?.$set_once?.$initial_current_url).toBe("https://app.dev/?tab=home");
  });

  test("native adapter console hook redacts secrets BEFORE truncating to 500 chars", async () => {
    const { createAnalyticsAdapter } = await import("../client/analytics/adapter");
    const origWarn = console.warn;
    const origFetch = globalThis.fetch;
    const sentLogs: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      if (target.includes("/i/v1/logs") && typeof init?.body === "string") {
        sentLogs.push(init.body);
      }
      return new Response(JSON.stringify({ status: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    clearBreadcrumbs();
    const adapter = createAnalyticsAdapter({
      projectToken: "phc_test_native_redact",
      host: "https://us.i.posthog.com",
      appName: "TestApp",
      optedOut: false,
      enableConsoleLogs: true,
    });
    try {
      const prefix = "a".repeat(475);
      console.warn(`${prefix} Bearer super_secret_native_token_999999`);
      await adapter.flush();
      const crumbs = getBreadcrumbs();
      const consoleCrumb = crumbs.find((c) => c.category === "console");
      expect(consoleCrumb).toBeDefined();
      expect(consoleCrumb?.message).not.toContain("super_secret_native_token");
      for (const body of sentLogs) {
        expect(body).not.toContain("super_secret_native_token");
      }
    } finally {
      adapter.destroy();
      console.warn = origWarn;
      globalThis.fetch = origFetch;
      clearBreadcrumbs();
    }
  });

  test("native adapter emits Application Opened only once across / -> /login -> / recreations", async () => {
    const { createAnalyticsAdapter } = await import("../client/analytics/adapter");
    const { gunzipSync } = await import("node:zlib");
    const origFetch = globalThis.fetch;
    const batchEvents: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      if (target.includes("/batch") && init?.body) {
        try {
          let text = "";
          if (typeof init.body === "string") {
            text = init.body;
          } else if (init.body instanceof Blob) {
            const buf = Buffer.from(await init.body.arrayBuffer());
            text = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
          } else if (init.body instanceof Uint8Array) {
            const buf = Buffer.from(init.body);
            text = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
          }
          const parsed = JSON.parse(text) as { batch?: Array<{ event?: string }> };
          for (const ev of parsed.batch ?? []) {
            if (ev.event) batchEvents.push(ev.event);
          }
        } catch {}
      }
      return new Response(JSON.stringify({ status: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const first = createAnalyticsAdapter({
        projectToken: "phc_dedup_app_opened_unique",
        host: "https://us.i.posthog.com",
        appName: "DedupApp",
        optedOut: false,
        enableConsoleLogs: false,
      });
      await new Promise((r) => setTimeout(r, 20));
      await first.flush();
      first.destroy();

      const second = createAnalyticsAdapter({
        projectToken: "phc_dedup_app_opened_unique",
        host: "https://us.i.posthog.com",
        appName: "DedupApp",
        optedOut: false,
        enableConsoleLogs: false,
      });
      await new Promise((r) => setTimeout(r, 20));
      await second.flush();
      second.destroy();

      expect(batchEvents.filter((e) => e === "Application Opened")).toHaveLength(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("web adapter & AnalyticsProvider suppress posthog-js on /device and /login while scrubbing OAuth URLs and logs on /", async () => {
    const { Window } = await import("happy-dom");
    const { default: posthog } = await import("posthog-js");
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");
    const { createAnalyticsAdapter: createWebAdapter } = await import(
      "../client/analytics/adapter.web"
    );

    const win = new Window({
      url: "https://app.example.com/?code=SECRET_OAUTH_999&state=CSRF_XYZ&tab=home#access_token=FRAG_TOK",
      settings: {
        navigator: {
          userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
      },
    });
    // Simulate returning to "/" after approving /device?request=req_ref&code=REF-CODE-99
    Object.defineProperty(win.document, "referrer", {
      configurable: true,
      value: "https://app.example.com/device?request=req_ref&code=REF-CODE-99",
    });
    const sentPayloads: Array<{ url: string; body: string }> = [];
    const mockFetch = (async (url: unknown, init?: RequestInit) => {
      const u =
        typeof url === "string"
          ? url
          : url instanceof URL
            ? url.toString()
            : String((url as { url?: string })?.url ?? url);
      let body = "";
      if (typeof init?.body === "string") body = init.body;
      else if (init?.body instanceof Uint8Array) body = Buffer.from(init.body).toString("utf8");
      else if (init?.body && typeof (init.body as Blob).text === "function") {
        body = await (init.body as Blob).text();
      }
      sentPayloads.push({ url: u, body });
      return new Response(JSON.stringify({ status: 1, flags: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    (win as unknown as { fetch: typeof fetch }).fetch = mockFetch;
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      location: globalThis.location,
      localStorage: globalThis.localStorage,
      sessionStorage: globalThis.sessionStorage,
      HTMLElement: globalThis.HTMLElement,
      Element: globalThis.Element,
      Node: globalThis.Node,
      Event: globalThis.Event,
      CustomEvent: globalThis.CustomEvent,
      MutationObserver: globalThis.MutationObserver,
      fetch: globalThis.fetch,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    };
    Object.assign(globalThis, {
      window: win,
      document: win.document,
      navigator: win.navigator,
      location: win.location,
      localStorage: win.localStorage,
      sessionStorage: win.sessionStorage,
      HTMLElement: win.HTMLElement,
      Element: win.Element,
      Node: win.Node,
      Event: win.Event,
      CustomEvent: win.CustomEvent,
      MutationObserver: win.MutationObserver,
      IS_REACT_ACT_ENVIRONMENT: true,
      fetch: mockFetch,
    });

    const origInit = posthog.init.bind(posthog);
    const capturedConfigs: Array<Record<string, unknown>> = [];
    (posthog as unknown as { init: (...args: unknown[]) => unknown }).init = (
      token: unknown,
      config: Record<string, unknown>,
      name?: unknown,
    ) => {
      capturedConfigs.push(config);
      return origInit(token as string, config as never, name as string | undefined);
    };

    try {
      // 1. Direct web adapter invariants against pinned posthog-js
      const adapter = createWebAdapter({
        projectToken: "phc_live_verify_123",
        host: "https://us.i.posthog.com",
        appName: "VerifyApp",
        optedOut: false,
        enableSessionReplay: true,
        enableConsoleLogs: true,
      });
      const cfg = capturedConfigs[0] as Record<string, any>;
      expect(cfg).toBeDefined();
      expect(cfg.enable_recording_console_log).toBe(false);
      expect(cfg.disable_capture_url_hashes).toBe(true);
      expect(cfg.mask_personal_data_properties).toBe(true);
      expect(cfg.custom_personal_data_properties).toContain("code");
      expect(cfg.custom_personal_data_properties).toContain("request");
      expect(
        cfg.get_current_url(
          "https://app.example.com/?code=SECRET_OAUTH_999&state=CSRF_XYZ&tab=home#frag",
        ),
      ).toBe("https://app.example.com/?tab=home");
      expect(
        cfg.get_current_url("https://app.example.com/device?request=req_123&code=ABCD-1234"),
      ).toBe("https://app.example.com/device");

      const scrubbedLog = cfg.logs.beforeSend({
        body: "Failed Bearer live_secret_token_999999 phx_personal_key_abcdef123456",
        level: "error",
        attributes: { link: "https://app.example.com/device?request=req_1&code=9999" },
      });
      expect(scrubbedLog.body).not.toContain("live_secret_token_999999");
      expect(scrubbedLog.body).not.toContain("phx_personal_key_abcdef123456");
      expect(scrubbedLog.attributes["url.full"]).toBe("https://app.example.com/?tab=home");
      expect(scrubbedLog.attributes.link).toBe("https://app.example.com/device");

      expect(
        cfg.session_recording.maskCapturedNetworkRequestFn({
          name: "https://app.example.com/api/auth?code=SECRET&tab=1",
        })?.name,
      ).toBe("https://app.example.com/api/auth?tab=1");

      // Verify loaded() seeds sanitized $initial_person_info (never raw /device?code=... referrer)
      const registeredOnce: Record<string, unknown> = {};
      const registered: Record<string, unknown> = {};
      cfg.loaded({
        get_property: (k: string) => registeredOnce[k],
        register_once: (props: Record<string, unknown>) => Object.assign(registeredOnce, props),
        register: (props: Record<string, unknown>) => Object.assign(registered, props),
        opt_in_capturing: () => {},
        opt_out_capturing: () => {},
        startSessionRecording: () => {},
        stopSessionRecording: () => {},
        capture: () => {},
      });
      expect(registeredOnce.$initial_person_info).toEqual({
        r: "https://app.example.com/device",
        u: "https://app.example.com/?tab=home",
      });

      // SPA move onto /device -> before_send, logs.beforeSend, and network capture ALL drop immediately
      win.happyDOM.setURL("https://app.example.com/device?request=req_123&code=ABCD-1234");
      expect(
        cfg.before_send({
          uuid: "1",
          event: "$pageleave",
          properties: { $current_url: "https://app.example.com/device?request=req_123&code=ABCD-1234" },
        }),
      ).toBeNull();
      expect(cfg.logs.beforeSend({ body: "hello", level: "info" })).toBeNull();
      expect(
        cfg.session_recording.maskCapturedNetworkRequestFn({
          name: "https://app.example.com/api/x",
        }),
      ).toBeNull();
      adapter.destroy();

      // Verify live posthog-js /flags/?v=4 and /e/ wire payloads in a fresh process where window precedes posthog-js import
      const { spawnSync } = await import("node:child_process");
      const probeScript = `
        import { Window } from "happy-dom";
        import { gunzipSync } from "node:zlib";
        const win = new Window({
          url: "https://app.example.com/?code=SECRET_OAUTH_999&state=CSRF_XYZ&tab=home#access_token=FRAG_TOK",
          settings: { navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" } },
        });
        Object.defineProperty(win.navigator, "webdriver", { configurable: true, value: false });
        Object.defineProperty(win.document, "referrer", {
          configurable: true,
          value: "https://app.example.com/device?request=req_ref&code=REF-CODE-99",
        });
        const sent = [];
        const decodeBody = async (rawBody) => {
          if (typeof rawBody === "string") return rawBody;
          if (rawBody instanceof ArrayBuffer) {
            const buf = Buffer.from(rawBody);
            return buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
          }
          if (ArrayBuffer.isView(rawBody)) {
            const buf = Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
            return buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
          }
          if (rawBody && typeof rawBody.arrayBuffer === "function") {
            const buf = Buffer.from(await rawBody.arrayBuffer());
            return buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
          }
          return "";
        };
        const mockFetch = async (url, init) => {
          const u = typeof url === "string" ? url : url?.url ?? String(url);
          const body = await decodeBody(init?.body);
          sent.push({ url: u, body });
          return new Response(JSON.stringify({ status: 1, flags: {} }), { status: 200, headers: { "Content-Type": "application/json" } });
        };
        win.fetch = mockFetch;
        win.navigator.sendBeacon = (url, data) => {
          void decodeBody(data).then((body) => sent.push({ url: String(url), body }));
          return true;
        };
        Object.assign(globalThis, {
          window: win, document: win.document, navigator: win.navigator, location: win.location,
          localStorage: win.localStorage, sessionStorage: win.sessionStorage, HTMLElement: win.HTMLElement,
          Element: win.Element, Node: win.Node, Event: win.Event, CustomEvent: win.CustomEvent,
          MutationObserver: win.MutationObserver, fetch: mockFetch,
        });
        const { mock } = await import("bun:test");
        mock.module("one", () => ({ One: { platform: "web" } }));
        const { default: phLib } = await import("posthog-js");
        const origPhInit = phLib.init.bind(phLib);
        phLib.init = (tok, cfg, name) => origPhInit(tok, { ...cfg, request_batching: false }, name);
        const { createAnalyticsAdapter } = await import("./client/analytics/adapter.web");
        const a = createAnalyticsAdapter({
          projectToken: "phc_wire_probe_1",
          host: "https://us.i.posthog.com",
          appName: "WireProbe",
          optedOut: false,
          enableSessionReplay: false,
          enableConsoleLogs: false,
        });
        a.screen("/");
        a.reset();
        a.screen("/");
        await new Promise((r) => setTimeout(r, 100));
        a.destroy();
        const decoded = sent.map((p) => {
          let d = p.body;
          try {
            const rawStr = p.body.startsWith("data=") ? decodeURIComponent(p.body.slice(5)) : p.body;
            const raw = Buffer.from(rawStr, "base64");
            if (raw[0] === 0x1f && raw[1] === 0x8b) d = gunzipSync(raw).toString("utf8");
            else if (raw.toString("utf8").startsWith("{") || raw.toString("utf8").startsWith("[")) d = raw.toString("utf8");
          } catch {}
          return p.url + " " + p.body + " " + d;
        }).join("\\n");
        const hasFlags = sent.some((p) => p.url.includes("/flags/"));
        const hasEvents = sent.some((p) => p.url.includes("/e/"));
        if (!hasFlags) { console.error("NO_FLAGS"); process.exit(2); }
        if (!hasEvents) { console.error("NO_EVENTS:" + JSON.stringify(sent.map((x) => x.url))); process.exit(4); }
        for (const bad of ["REF-CODE-99", "req_ref", "SECRET_OAUTH_999", "CSRF_XYZ", "FRAG_TOK", "/$direct"]) {
          if (decoded.includes(bad)) { console.error("LEAK:" + bad); process.exit(3); }
        }
        process.exit(0);
      `;
      const probeRes = spawnSync("bun", ["-e", probeScript], {
        cwd: join(import.meta.dir, ".."),
        encoding: "utf8",
      });
      if (probeRes.status !== 0) {
        throw new Error(`Live wire probe failed (${probeRes.status}): ${probeRes.stderr}`);
      }
      expect(probeRes.status).toBe(0);

      // 2. AnalyticsProvider suppresses adapter init on /device and /login while keeping AnalyticsPrivacyRow usable on /login
      const initCountBefore = capturedConfigs.length;
      const container = win.document.createElement("div");
      win.document.body.appendChild(container);
      const root = createRoot(container);
      try {
        mockPathname = "/login";
        win.happyDOM.setURL("https://app.example.com/login?redirectTo=%2Fconnect%3Frequest%3D123");
        await act(async () => {
          root.render(
            <AnalyticsProvider projectToken="phc_test_login_route">
              <AnalyticsPrivacyRow />
            </AnalyticsProvider>,
          );
        });
        expect(capturedConfigs.length).toBe(initCountBefore);
        expect(container.querySelector('[role="switch"]')).not.toBeNull();

        mockPathname = "/device";
        win.happyDOM.setURL("https://app.example.com/device?request=req_123&code=ABCD-1234");
        await act(async () => {
          root.render(
            <AnalyticsProvider projectToken="phc_test_device_route">
              <AnalyticsPrivacyRow />
            </AnalyticsProvider>,
          );
        });
        expect(capturedConfigs.length).toBe(initCountBefore);
      } finally {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      }
    } finally {
      mockPathname = "/";
      (posthog as unknown as { init: typeof posthog.init }).init = origInit;
      for (const [k, v] of Object.entries(prevGlobals)) {
        if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
        else (globalThis as Record<string, unknown>)[k] = v;
      }
      await win.close();
    }
  });

  test("CLI exceptions/logs/traces redact PII, user args, circular & deep values, and signed-out relaunch resets expired identity without anonymous churn", async () => {
    const { createServer } = await import("node:http");
    const { gunzipSync } = await import("node:zlib");
    const { sanitizeCliError } = await import("../cli/analytics.mjs");
    const { sanitizeAnalyticsValue } = await import("../client/analytics/privacy");

    // Verify circular and deep (> 8) values never leak unredacted strings in privacy helpers
    const deepSecret: Record<string, unknown> = { secret: "alice_deep@example.com" };
    let nested: Record<string, unknown> = deepSecret;
    for (let i = 0; i < 10; i++) nested = { child: nested };
    const circ: Record<string, unknown> = { tok: "Bearer circular_secret_999999" };
    circ.self = circ;
    const scrubbedNested = JSON.stringify(sanitizeAnalyticsValue({ nested, circ }));
    expect(scrubbedNested).not.toContain("alice_deep@example.com");
    expect(scrubbedNested).not.toContain("circular_secret_999999");
    expect(scrubbedNested).toContain("[circular]");
    expect(scrubbedNested).toContain("[truncated]");

    const cliWire: Array<{ url: string; body: string }> = [];
    const cliSrv = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const rawBuf = Buffer.concat(chunks);
      const body =
        req.headers["content-encoding"] === "gzip"
          ? gunzipSync(rawBuf).toString("utf8")
          : rawBuf.toString("utf8");
      cliWire.push({ url: req.url || "", body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: 1 }));
    });
    await new Promise<void>((resolve) => cliSrv.listen(0, "127.0.0.1", resolve));
    const cliPort = (cliSrv.address() as import("node:net").AddressInfo).port;
    const localHost = `http://127.0.0.1:${cliPort}`;
    const cliTmp = mkdtempSync(join(tmpdir(), "disposabl-cli-redact-"));
    try {
      const cli = createCliAnalytics({
        scheme: "demo-redact",
        bin: "demo-redact",
        version: "1.0.0",
        projectToken: "phc_cli_redact_test",
        host: localHost,
        skipRemoteDiscovery: true,
        env: { XDG_CONFIG_HOME: cliTmp },
      });
      const rawUserArgErr = new Error(
        'Unknown arg my_super_private_passphrase_xyz for alice@example.com with Bearer cli_bearer_secret_999 {"password":"cli_pw_secret"} mcp_sk_secret12345678 /Users/alice/repo',
      );
      const safeErr = sanitizeCliError(
        rawUserArgErr,
        ["login", "my_super_private_passphrase_xyz"],
        ["login"],
      );
      const splitCsvErr = sanitizeCliError(
        new Error('Invalid number for --ids: "my_super_private_passphrase_xyz".'),
        ["items", "create", "--ids", "1,my_super_private_passphrase_xyz"],
        ["items", "create"],
        ["--ids"],
      );
      expect(splitCsvErr.message).toContain("--ids");
      expect(splitCsvErr.message).not.toContain("my_super_private_passphrase_xyz");
      const shortArgErr = sanitizeCliError(
        new Error('Unexpected argument "xy". Use --help to see options.'),
        ["login", "xy"],
        ["login"],
      );
      expect(shortArgErr.message).not.toContain('"xy"');
      expect(shortArgErr.message).toContain("[redacted-arg]");
      const quotedJsonErr = sanitizeCliError(
        new Error(
          'Unexpected argument "{"customer":"Alice_Private","id":1}". Use --help to see options.',
        ),
        ["items", "create", '{"customer":"Alice_Private","id":1}'],
        ["items", "create"],
      );
      expect(quotedJsonErr.message).not.toContain("Alice_Private");
      const quotedCsvErr = sanitizeCliError(
        new Error('Invalid number for --ids: "x"csv_quoted_secret_456".'),
        ["items", "create", "--ids", '1,x"csv_quoted_secret_456'],
        ["items", "create"],
        ["--ids"],
      );
      expect(quotedCsvErr.message).toContain("--ids");
      expect(quotedCsvErr.message).not.toContain("csv_quoted_secret_456");
      const quotedOptErr = sanitizeCliError(
        new Error('Unknown option "--foo"opt_quoted_secret_321". Use --help to see available options.'),
        ["items", "create", '--foo"opt_quoted_secret_321'],
        ["items", "create"],
      );
      expect(quotedOptErr.message).not.toContain("opt_quoted_secret_321");
      // Even without argv, direct parser error messages (including Unknown subcommand + multiline + embedded quotes) scrub cleanly.
      cli.captureException(
        new Error(
          'Unknown subcommand "multiline_secret_999\nline2_secret_888" for "items". Run help.',
        ),
        { cli_command: "items" },
      );
      cli.captureException(
        new Error(
          'Unexpected argument "{"note":"my_private_note_single"}". Use --help to see options.',
        ),
        { cli_command: "items" },
      );
      cli.captureException(new Error('Unexpected argument "direct_secret_email@example.com".'), {
        cli_command: "login",
      });
      // Trailing backslash in raw template-interpolated paths must not escape the closing quote,
      // and repeated unpunctuated parser prefixes must stay linear-time.
      cli.captureException(
        new Error('Unexpected argument "C:\\Users\\alice_win\\secret_proj\\".'),
        { cli_command: "login" },
      );
      const t0 = Date.now();
      const repeated = sanitizeCliError(new Error('Unexpected argument "x" '.repeat(4000)));
      expect(Date.now() - t0).toBeLessThan(250);
      expect(repeated.message).not.toContain('"x"');
      const cliCirc: Record<string, unknown> = { secret: "Bearer cli_circ_secret_8888" };
      cliCirc.self = cliCirc;
      let cliDeep: Record<string, unknown> = { email: "deep_cli@example.com" };
      for (let i = 0; i < 10; i++) cliDeep = { next: cliDeep };

      cli.captureException(safeErr, { cli_command: "login", cliCirc, cliDeep });
      cli.log("error", "Direct log alice@example.com phx_personal_key_123456789012", {
        cliCirc,
        cliDeep,
      });
      const span = cli.startSpan("cli:login?code=SPAN_SECRET_123", {
        attributes: { detail: "alice@example.com Bearer span_tok_99999999" },
      });
      span?.recordException(safeErr);
      span?.end();
      await cli.shutdown(600);

      expect(cliWire.some((w) => w.url.includes("/batch"))).toBe(true);
      expect(cliWire.some((w) => w.url.includes("/i/v1/logs"))).toBe(true);
      expect(cliWire.some((w) => w.url.includes("/i/v1/traces"))).toBe(true);
      const combinedCli = cliWire.map((w) => w.body).join("\n");
      expect(combinedCli).toContain('"detail"');
      for (const leaked of [
        "my_super_private_passphrase_xyz",
        "multiline_secret_999",
        "line2_secret_888",
        "my_private_note_single",
        "alice_win",
        "secret_proj",
        "direct_secret_email@example.com",
        "alice@example.com",
        "cli_bearer_secret_999",
        "cli_pw_secret",
        "mcp_sk_secret12345678",
        "phx_personal_key_123456789012",
        "cli_circ_secret_8888",
        "deep_cli@example.com",
        "SPAN_SECRET_123",
        "span_tok_99999999",
        "/Users/alice",
      ]) {
        expect(combinedCli).not.toContain(leaked);
      }

      // CLI project-token rotation on the same cloudOrigin must isolate persisted sdkStates per (host, token)
      const cliRotTmp = mkdtempSync(join(tmpdir(), "disposabl-cli-rotate-iso-"));
      try {
        const cliA = createCliAnalytics({
          scheme: "demo-rot",
          bin: "demo-rot",
          version: "1.0.0",
          projectToken: "phc_proj_A",
          host: localHost,
          cloudOrigin: "https://same-deployment.convex.cloud",
          skipRemoteDiscovery: true,
          env: { XDG_CONFIG_HOME: cliRotTmp },
        });
        cliA.identify("user_from_proj_A");
        cliA.capture("stale_queued_from_A");
        // Do NOT flush cliA so queued event remains persisted in Project A's sdkStates bucket.
        cliWire.length = 0;

        const cliB = createCliAnalytics({
          scheme: "demo-rot",
          bin: "demo-rot",
          version: "1.0.0",
          projectToken: "phc_proj_B",
          host: localHost,
          cloudOrigin: "https://same-deployment.convex.cloud",
          skipRemoteDiscovery: true,
          env: { XDG_CONFIG_HOME: cliRotTmp },
        });
        cliB.capture("fresh_event_for_B");
        await cliB.shutdown(500);
        const projBWire = cliWire
          .filter((w) => w.body.includes("phc_proj_B"))
          .map((w) => w.body)
          .join("\n");
        expect(projBWire).toContain("fresh_event_for_B");
        expect(projBWire).not.toContain("user_from_proj_A");
        expect(projBWire).not.toContain("stale_queued_from_A");
      } finally {
        rmSync(cliRotTmp, { recursive: true, force: true });
      }

      // Native relaunch against local loopback server (0 live internet calls):
      // initialDistinctId: null resets "user_alice_expired" BEFORE /flags or Application Opened,
      // and switching project tokens isolates persisted native SDK state per (host, token).
      const { createAnalyticsAdapter: createNativeAdapter } = await import(
        "../client/analytics/adapter"
      );
      mockOneStorageMap.clear();
      const firstNative = createNativeAdapter({
        projectToken: "phc_relaunch_reset_test",
        host: localHost,
        appName: "RelaunchApp",
        optedOut: false,
        enableConsoleLogs: false,
      });
      firstNative.identify("user_alice_expired");
      expect(firstNative.getDistinctId()).toBe("user_alice_expired");
      await firstNative.flush();
      firstNative.destroy();
      await new Promise((r) => setTimeout(r, 80));

      // Project B on the same storage must NOT inherit Project A's persisted identity or queue
      cliWire.length = 0;
      const projBNative = createNativeAdapter({
        projectToken: "phc_other_project_B",
        host: localHost,
        appName: "RelaunchApp",
        optedOut: false,
        enableConsoleLogs: false,
      });
      expect(projBNative.getDistinctId()).not.toBe("user_alice_expired");
      projBNative.capture("native_event_B");
      await projBNative.flush();
      projBNative.destroy();
      await new Promise((r) => setTimeout(r, 60));
      expect(cliWire.some((w) => w.body.includes("user_alice_expired"))).toBe(false);

      cliWire.length = 0;
      const relaunchedNative = createNativeAdapter({
        projectToken: "phc_relaunch_reset_test",
        host: localHost,
        appName: "RelaunchApp",
        optedOut: false,
        initialDistinctId: null,
        enableConsoleLogs: false,
      });
      const anonIdAfterReset = relaunchedNative.getDistinctId();
      expect(anonIdAfterReset).toBeTruthy();
      expect(anonIdAfterReset).not.toBe("user_alice_expired");
      relaunchedNative.resetIfIdentified();
      expect(relaunchedNative.getDistinctId()).toBe(anonIdAfterReset);
      await relaunchedNative.flush();
      await new Promise((r) => setTimeout(r, 80));
      relaunchedNative.destroy();
      expect(cliWire.some((w) => w.body.includes("user_alice_expired"))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => cliSrv.close(() => resolve()));
      rmSync(cliTmp, { recursive: true, force: true });
    }

    // Live posthog-js subprocess probe: post-reset anonymous ID stays stable across reloads,
    // first login aliases the anonymous ID, and reset/account-switch preserve app_name/platform/app_version.
    const webProbeScript = `
      import { Window } from "happy-dom";
      const win = new Window({ url: "https://starter.example.com/" });
      Object.defineProperty(win.navigator, "userAgent", {
        value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        configurable: true,
      });
      Object.defineProperty(win.navigator, "webdriver", { value: false, configurable: true });
      const sent = [];
      const mockFetch = async (url, init) => {
        let bodyText = "";
        if (typeof init?.body === "string") bodyText = init.body;
        else if (init?.body instanceof Uint8Array) bodyText = Buffer.from(init.body).toString("utf8");
        else if (init?.body instanceof ArrayBuffer) bodyText = Buffer.from(init.body).toString("utf8");
        else if (init?.body && typeof init.body.arrayBuffer === "function") {
          bodyText = Buffer.from(await init.body.arrayBuffer()).toString("utf8");
        }
        sent.push({ url: String(url), body: bodyText });
        return { ok: true, status: 200, text: async () => "{}", json: async () => ({}), headers: new Headers() };
      };
      win.fetch = mockFetch;
      globalThis.window = win;
      globalThis.document = win.document;
      globalThis.navigator = win.navigator;
      globalThis.location = win.location;
      globalThis.localStorage = win.localStorage;
      globalThis.sessionStorage = win.sessionStorage;
      globalThis.fetch = mockFetch;
      globalThis.navigator.sendBeacon = (url, data) => {
        sent.push({ url: String(url), body: typeof data === "string" ? data : "" });
        return true;
      };
      Bun.plugin({
        name: "one-stub",
        setup(build) {
          build.onResolve({ filter: /^one$/ }, () => ({ path: "one", namespace: "one-stub" }));
          build.onLoad({ filter: /.*/, namespace: "one-stub" }, () => ({
            contents: 'export const One = { Platform: { OS: "web" }, Storage: { getItem: (k) => globalThis.localStorage.getItem(k), setItem: (k, v) => globalThis.localStorage.setItem(k, v), removeItem: (k) => globalThis.localStorage.removeItem(k) } };',
            loader: "js",
          }));
        },
      });
      const posthog = (await import("posthog-js")).default;
      const origInit = posthog.init.bind(posthog);
      posthog.init = (token, config, name) =>
        origInit(token, { ...config, request_batching: false, disable_compression: true }, name);

      const { createAnalyticsAdapter } = await import(${JSON.stringify(join(import.meta.dir, "../client/analytics/adapter.web.ts"))});

      const s1 = createAnalyticsAdapter({
        projectToken: "phc_kit_relaunch",
        host: "https://us.i.posthog.com",
        appName: "KitApp",
        appVersion: "2.0.0",
        optedOut: false,
        enableSessionReplay: false,
        enableConsoleLogs: false,
      });
      s1.identify("user_alice");
      s1.destroy();
      sent.length = 0;

      const s2 = createAnalyticsAdapter({
        projectToken: "phc_kit_relaunch",
        host: "https://us.i.posthog.com",
        appName: "KitApp",
        appVersion: "2.0.0",
        optedOut: false,
        initialDistinctId: null,
        enableSessionReplay: false,
        enableConsoleLogs: false,
      });
      const anon2 = s2.getDistinctId();
      s2.resetIfIdentified();
      const anon2After = s2.getDistinctId();
      s2.destroy();

      const s3 = createAnalyticsAdapter({
        projectToken: "phc_kit_relaunch",
        host: "https://us.i.posthog.com",
        appName: "KitApp",
        appVersion: "2.0.0",
        optedOut: false,
        initialDistinctId: null,
        enableSessionReplay: false,
        enableConsoleLogs: false,
      });
      const anon3 = s3.getDistinctId();
      s3.identify("user_bob");
      s3.identify("user_carol");
      s3.capture("after_switch");
      s3.reset();
      s3.capture("after_reset");
      await new Promise((r) => setTimeout(r, 80));
      s3.destroy();

      const events = [];
      for (const req of sent) {
        if (!req.url.includes("/e/")) continue;
        try {
          const obj = JSON.parse(req.body);
          if (Array.isArray(obj)) events.push(...obj);
          else if (Array.isArray(obj?.batch)) events.push(...obj.batch);
          else if (obj && typeof obj === "object") events.push(obj);
        } catch {}
      }
      const bobId = events.find((e) => e.event === "$identify" && (e.properties?.distinct_id === "user_bob" || e.distinct_id === "user_bob"));
      const switchEv = events.find((e) => e.event === "after_switch");
      const resetEv = events.find((e) => e.event === "after_reset");
      console.log(JSON.stringify({
        aliceLeaks: sent.filter((r) => r.body.includes("user_alice")).length,
        anon2,
        anon2After,
        anon3,
        bobAliasedAnon: bobId?.properties?.$anon_distinct_id,
        switchProps: {
          app_name: switchEv?.properties?.app_name,
          platform: switchEv?.properties?.platform,
          app_version: switchEv?.properties?.app_version,
        },
        resetProps: {
          app_name: resetEv?.properties?.app_name,
          platform: resetEv?.properties?.platform,
          app_version: resetEv?.properties?.app_version,
        },
      }));
      process.exit(0);
    `;
    const webProc = Bun.spawnSync({
      cmd: ["bun", "-e", webProbeScript],
      cwd: join(import.meta.dir, ".."),
      env: process.env,
      timeout: 15_000,
    });
    if (webProc.exitCode !== 0) {
      throw new Error(webProc.stderr.toString("utf8") || `web probe exited ${webProc.exitCode}`);
    }
    const webWire = JSON.parse(webProc.stdout.toString("utf8").trim().split("\n").pop() || "{}");
    expect(webWire.aliceLeaks).toBe(0);
    expect(webWire.anon2).toBeTruthy();
    expect(webWire.anon2).not.toBe("user_alice");
    expect(webWire.anon2After).toBe(webWire.anon2);
    expect(webWire.anon3).toBe(webWire.anon2);
    expect(webWire.bobAliasedAnon).toBe(webWire.anon2);
    expect(webWire.switchProps).toEqual({
      app_name: "KitApp",
      platform: "web",
      app_version: "2.0.0",
    });
    expect(webWire.resetProps).toEqual({
      app_name: "KitApp",
      platform: "web",
      app_version: "2.0.0",
    });
  });

  test("PostHog is strictly production-only across client, server, CLI, native simulator, and one.ts builds", async () => {
    const { isAnalyticsSuppressed } = await import("../client/analytics");
    const { captureOtlpLog, isAnalyticsServerDisabled } = await import("../server/analytics");
    const { One } = await import("one");

    // 1. Client suppression in dev, __DEV__, app.meta.environment, DISPOSABL_ENV, preview,
    //    dev/local CONVEX_DEPLOYMENT, loopback Convex URL, and localhost web origin
    const prevNodeEnv = process.env.NODE_ENV;
    const prevPreview = process.env.CONVEX_PREVIEW_NAME;
    const prevDisposablEnv = process.env.DISPOSABL_ENV;
    const prevConvexDeployment = process.env.CONVEX_DEPLOYMENT;
    const prevConvexUrl = process.env.VITE_CONVEX_URL;
    const prevGithubActions = process.env.GITHUB_ACTIONS;
    const prevGithubRef = process.env.GITHUB_REF;
    const prevOnePlatform = process.env.ONE_PLATFORM;
    const prevCanvasDev = process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV;
    const prevArgv = [...process.argv];
    const prevDev = (globalThis as { __DEV__?: boolean }).__DEV__;
    const prevWin = (globalThis as { window?: unknown }).window;
    const oneAppInfo = One.AppInfo as unknown as { meta?: Record<string, unknown> };
    const prevMeta = oneAppInfo.meta;
    try {
      delete process.env.CONVEX_PREVIEW_NAME;
      delete process.env.DISPOSABL_ENV;
      delete process.env.CONVEX_DEPLOYMENT;
      delete process.env.VITE_CONVEX_URL;
      delete process.env.GITHUB_ACTIONS;
      delete process.env.GITHUB_REF;
      delete process.env.ONE_PLATFORM;
      delete process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV;
      delete (globalThis as { __DEV__?: boolean }).__DEV__;
      oneAppInfo.meta = undefined;
      process.env.NODE_ENV = "production";
      (globalThis as { window?: unknown }).window = {
        location: { hostname: "app.example.com", protocol: "https:", hash: "" },
      };
      expect(isAnalyticsSuppressed(true)).toBe(false);

      oneAppInfo.meta = { environment: "preview" };
      expect(isAnalyticsSuppressed(true)).toBe(true);
      expect(isAnalyticsSuppressed(false)).toBe(true);
      oneAppInfo.meta = { environment: "staging" };
      expect(isAnalyticsSuppressed(true)).toBe(true);
      oneAppInfo.meta = { environment: "development" };
      expect(isAnalyticsSuppressed(true)).toBe(true);
      oneAppInfo.meta = { environment: "production" };
      expect(isAnalyticsSuppressed(true)).toBe(false);
      oneAppInfo.meta = undefined;

      process.env.DISPOSABL_ENV = "staging";
      expect(isAnalyticsSuppressed(true)).toBe(true);
      process.env.DISPOSABL_ENV = "production";
      expect(isAnalyticsSuppressed(true)).toBe(false);
      delete process.env.DISPOSABL_ENV;

      process.env.CONVEX_DEPLOYMENT = "dev:happy-otter-123";
      expect(isAnalyticsSuppressed(true)).toBe(true);
      process.env.CONVEX_DEPLOYMENT = "local:default";
      expect(isAnalyticsSuppressed(true)).toBe(true);
      process.env.CONVEX_DEPLOYMENT = "prod:happy-otter-123";
      expect(isAnalyticsSuppressed(true)).toBe(false);
      delete process.env.CONVEX_DEPLOYMENT;

      process.env.NODE_ENV = "development";
      expect(isAnalyticsSuppressed(true)).toBe(true);
      process.env.NODE_ENV = "production";

      (globalThis as { __DEV__?: boolean }).__DEV__ = true;
      expect(isAnalyticsSuppressed(true)).toBe(true);
      delete (globalThis as { __DEV__?: boolean }).__DEV__;

      process.env.CONVEX_PREVIEW_NAME = "pr-174";
      expect(isAnalyticsSuppressed(true)).toBe(true);
      delete process.env.CONVEX_PREVIEW_NAME;

      process.env.VITE_CONVEX_URL = "http://127.0.0.1:3210";
      expect(isAnalyticsSuppressed(true)).toBe(true);
      process.env.VITE_CONVEX_URL = "https://prod-app-123.convex.cloud";
      expect(isAnalyticsSuppressed(true)).toBe(false);

      (globalThis as { window?: unknown }).window = {
        location: { hostname: "localhost", protocol: "http:", hash: "" },
      };
      expect(isAnalyticsSuppressed(true)).toBe(true);
      expect(isAnalyticsSuppressed(false)).toBe(false);

      (globalThis as { window?: unknown }).window = {
        location: { hostname: "127.0.0.1", protocol: "http:", hash: "" },
      };
      expect(isAnalyticsSuppressed(true)).toBe(true);

      // 1b. resolveApp() propagates non-production environments into app.meta & nativeCompiler.define
      //     without introducing any PostHog-specific env var, while keeping production builds clean
      //     (including when `one export` evaluates one.config.ts with NODE_ENV=development).
      process.argv = ["bun", "one", "export"];
      process.env.NODE_ENV = "development";
      const prodExport = resolveApp({ ...baseApp, platforms: ["web", "ios"] });
      expect((prodExport.options.app as { meta?: unknown }).meta).toBeUndefined();
      expect(prodExport.options.nativeCompiler.define["process.env.DISPOSABL_ENV"]).toBeUndefined();
      expect(
        Object.keys(prodExport.options.nativeCompiler.define).some((k) => /posthog/i.test(k)),
      ).toBe(false);

      process.env.GITHUB_ACTIONS = "true";
      process.env.GITHUB_REF = "refs/heads/main";
      expect(
        (resolveApp({ ...baseApp, platforms: ["web", "ios"] }).options.app as { meta?: unknown })
          .meta,
      ).toBeUndefined();
      process.env.GITHUB_REF = "refs/tags/macos-v1.0.0";
      expect(
        (resolveApp({ ...baseApp, platforms: ["web", "macos"] }).options.app as { meta?: unknown })
          .meta,
      ).toBeUndefined();
      process.env.GITHUB_REF = "refs/pull/182/merge";
      const prCi = resolveApp({ ...baseApp, platforms: ["web", "ios"] });
      expect((prCi.options.app as { meta?: { environment?: string } }).meta).toEqual({
        environment: "preview",
      });
      expect(prCi.options.nativeCompiler.define["process.env.DISPOSABL_ENV"]).toBe('"preview"');
      delete process.env.GITHUB_ACTIONS;
      delete process.env.GITHUB_REF;

      process.env.CONVEX_PREVIEW_NAME = "pr-182";
      const previewApp = resolveApp({ ...baseApp, platforms: ["web", "ios"] });
      expect((previewApp.options.app as { meta?: { environment?: string } }).meta).toEqual({
        environment: "preview",
      });
      expect(previewApp.options.nativeCompiler.define["process.env.DISPOSABL_ENV"]).toBe(
        '"preview"',
      );
      delete process.env.CONVEX_PREVIEW_NAME;

      process.env.DISPOSABL_ENV = "staging";
      const stagingApp = resolveApp({ ...baseApp, platforms: ["web", "ios"] });
      expect((stagingApp.options.app as { meta?: { environment?: string } }).meta).toEqual({
        environment: "staging",
      });
      expect(stagingApp.options.nativeCompiler.define["process.env.DISPOSABL_ENV"]).toBe(
        '"staging"',
      );
      delete process.env.DISPOSABL_ENV;

      process.env.CONVEX_DEPLOYMENT = "dev:happy-otter-123";
      const devConvexApp = resolveApp({ ...baseApp, platforms: ["web", "ios"] });
      expect((devConvexApp.options.app as { meta?: { environment?: string } }).meta).toEqual({
        environment: "development",
      });
      delete process.env.CONVEX_DEPLOYMENT;

      process.argv = ["bun", "one", "build", "--target", "ios-simulator"];
      const simApp = resolveApp({ ...baseApp, platforms: ["web", "ios"] });
      expect((simApp.options.app as { meta?: { environment?: string } }).meta).toEqual({
        environment: "development",
      });
      expect(simApp.options.nativeCompiler.define["process.env.DISPOSABL_ENV"]).toBe(
        '"development"',
      );

      process.argv = ["bun", "one", "build", "--target=ios-simulator"];
      const simEqApp = resolveApp({ ...baseApp, platforms: ["web", "ios"] });
      expect((simEqApp.options.app as { meta?: { environment?: string } }).meta).toEqual({
        environment: "development",
      });
    } finally {
      oneAppInfo.meta = prevMeta;
      process.argv = prevArgv;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevPreview === undefined) delete process.env.CONVEX_PREVIEW_NAME;
      else process.env.CONVEX_PREVIEW_NAME = prevPreview;
      if (prevDisposablEnv === undefined) delete process.env.DISPOSABL_ENV;
      else process.env.DISPOSABL_ENV = prevDisposablEnv;
      if (prevConvexDeployment === undefined) delete process.env.CONVEX_DEPLOYMENT;
      else process.env.CONVEX_DEPLOYMENT = prevConvexDeployment;
      if (prevConvexUrl === undefined) delete process.env.VITE_CONVEX_URL;
      else process.env.VITE_CONVEX_URL = prevConvexUrl;
      if (prevGithubActions === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = prevGithubActions;
      if (prevGithubRef === undefined) delete process.env.GITHUB_REF;
      else process.env.GITHUB_REF = prevGithubRef;
      if (prevOnePlatform === undefined) delete process.env.ONE_PLATFORM;
      else process.env.ONE_PLATFORM = prevOnePlatform;
      if (prevCanvasDev === undefined) delete process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV;
      else process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV = prevCanvasDev;
      if (prevDev === undefined) delete (globalThis as { __DEV__?: boolean }).__DEV__;
      else (globalThis as { __DEV__?: boolean }).__DEV__ = prevDev;
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWin;
    }

    // 2. Convex server guards disable analytics in development, preview, and loopback Convex
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: "phc_prod_only",
        NODE_ENV: "development",
      }).enabled,
    ).toBe(false);
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: "phc_prod_only",
        CONVEX_PREVIEW_NAME: "pr-42",
      }).enabled,
    ).toBe(false);
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: "phc_prod_only",
        CONVEX_SITE_URL: "http://127.0.0.1:3211",
      }).enabled,
    ).toBe(false);
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: "phc_prod_only",
        DISPOSABL_ENV: "development",
      }).enabled,
    ).toBe(false);
    expect(isAnalyticsServerDisabled({ NODE_ENV: "production", CONVEX_SITE_URL: "https://app.convex.site" })).toBe(
      false,
    );
    expect(
      await captureOtlpLog(
        { POSTHOG_PROJECT_TOKEN: "phc_prod_only", CONVEX_PREVIEW_NAME: "pr-42" },
        { body: "should not send" },
      ),
    ).toBe(false);

    // 3. CLI guards disable PostHog in development, preview, and local dev --origin
    const prodOnlyTmp = mkdtempSync(join(tmpdir(), "disposabl-cli-prod-only-"));
    try {
      const baseEnv = { XDG_CONFIG_HOME: prodOnlyTmp };
      expect(
        createCliAnalytics({
          scheme: "prod-only",
          bin: "prod-only",
          version: "1.0.0",
          projectToken: "phc_prod_only",
          host: "https://us.i.posthog.com",
          env: { ...baseEnv, NODE_ENV: "development" },
        }).enabled,
      ).toBe(false);
      expect(
        createCliAnalytics({
          scheme: "prod-only",
          bin: "prod-only",
          version: "1.0.0",
          projectToken: "phc_prod_only",
          host: "https://us.i.posthog.com",
          env: { ...baseEnv, CONVEX_PREVIEW_NAME: "pr-174" },
        }).enabled,
      ).toBe(false);
      expect(
        createCliAnalytics({
          scheme: "prod-only",
          bin: "prod-only",
          version: "1.0.0",
          projectToken: "phc_prod_only",
          host: "https://us.i.posthog.com",
          origin: "http://localhost:8081",
          env: baseEnv,
        }).enabled,
      ).toBe(false);
      expect(
        getCliTelemetryStatus({
          scheme: "prod-only",
          bin: "prod-only",
          projectToken: "phc_prod_only",
          host: "https://us.i.posthog.com",
          origin: "http://localhost:8081",
          env: baseEnv,
        }),
      ).toMatchObject({ enabled: false, optedOut: true, optedOutBy: "environment" });
    } finally {
      rmSync(prodOnlyTmp, { recursive: true, force: true });
    }
  });

  test("AnalyticsProvider keeps child tree mounted across distinctId transitions and CLI updates identity on login without aliasing accounts", async () => {
    // 1. AnalyticsProvider must keep ConvexAuthLayer mounted (using skip) when distinctId flips
    //    between undefined and settled values so children never unmount/reset state.
    const { Window } = await import("happy-dom");
    const win = new Window({ url: "https://app.example.com/" });
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      actEnv: (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean })
        .IS_REACT_ACT_ENVIRONMENT,
    };
    (globalThis as unknown as { window: unknown }).window = win;
    (globalThis as unknown as { document: unknown }).document = win.document;
    (globalThis as unknown as { navigator: unknown }).navigator = win.navigator;
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    try {
      const { createRoot } = await import("react-dom/client");
      const { act, useEffect } = await import("react");
      const container = win.document.createElement("div");
      win.document.body.appendChild(container);
      let mounts = 0;
      let unmounts = 0;
      function Child() {
        useEffect(() => {
          mounts += 1;
          return () => {
            unmounts += 1;
          };
        }, []);
        return <div>form-child</div>;
      }
      const root = createRoot(container as unknown as Element);
      const fakeAccountQuery = { _name: "auth:account" } as never;
      await act(async () => {
        root.render(
          <ConvexAvailableContext.Provider value={true}>
            <AnalyticsProvider accountQuery={fakeAccountQuery} distinctId={undefined} disabled>
              <Child />
            </AnalyticsProvider>
          </ConvexAvailableContext.Provider>,
        );
      });
      await act(async () => {
        root.render(
          <ConvexAvailableContext.Provider value={true}>
            <AnalyticsProvider accountQuery={fakeAccountQuery} distinctId="user_1" disabled>
              <Child />
            </AnalyticsProvider>
          </ConvexAvailableContext.Provider>,
        );
      });
      await act(async () => {
        root.render(
          <ConvexAvailableContext.Provider value={true}>
            <AnalyticsProvider accountQuery={fakeAccountQuery} distinctId={null} disabled>
              <Child />
            </AnalyticsProvider>
          </ConvexAvailableContext.Provider>,
        );
      });
      await act(async () => {
        root.render(
          <ConvexAvailableContext.Provider value={true}>
            <AnalyticsProvider accountQuery={fakeAccountQuery} distinctId={undefined} disabled>
              <Child />
            </AnalyticsProvider>
          </ConvexAvailableContext.Provider>,
        );
      });
      expect(mounts).toBe(1);
      expect(unmounts).toBe(0);
      await act(async () => {
        root.unmount();
      });
    } finally {
      (globalThis as unknown as { window: unknown }).window = prevGlobals.window;
      (globalThis as unknown as { document: unknown }).document = prevGlobals.document;
      (globalThis as unknown as { navigator: unknown }).navigator = prevGlobals.navigator;
      (
        globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = prevGlobals.actEnv;
      await win.close();
    }

    // 2. CLI identifyUser resets before switching between two signed-in accounts, and runCliMain
    //    re-reads saved session identity after a command finishes (e.g. first login & account switch).
    const { createServer } = await import("node:http");
    const { gunzipSync } = await import("node:zlib");
    const cliTmp = mkdtempSync(join(tmpdir(), "disposabl-cli-login-id-"));
    const capturedBatches: Array<{ event: string; distinct_id?: string; properties?: Record<string, unknown> }> = [];
    const capturedTraceDistinctIds: string[] = [];
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => {
        try {
          const rawBuf = Buffer.concat(chunks);
          const body =
            req.headers["content-encoding"] === "gzip"
              ? gunzipSync(rawBuf).toString("utf8")
              : rawBuf.toString("utf8");
          const parsed = JSON.parse(body);
          const batch = Array.isArray(parsed?.batch) ? parsed.batch : [];
          for (const item of batch) capturedBatches.push(item);
          if (req.url?.includes("/i/v1/traces") && Array.isArray(parsed?.resourceSpans)) {
            for (const rs of parsed.resourceSpans) {
              for (const ss of rs?.scopeSpans ?? []) {
                for (const sp of ss?.spans ?? []) {
                  const attr = (sp?.attributes ?? []).find(
                    (a: { key?: string }) => a?.key === "posthogDistinctId",
                  );
                  if (attr?.value?.stringValue) capturedTraceDistinctIds.push(attr.value.stringValue);
                }
              }
            }
          }
        } catch {
          /* ignore */
        }
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ status: 1 }));
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as import("node:net").AddressInfo).port;
    const localHost = `http://127.0.0.1:${port}`;
    try {
      const { mkdirSync, writeFileSync } = await import("node:fs");
      const { runCliMain } = await import("../cli/index.mjs");
      const pkgDir = join(cliTmp, "cli-pkg");
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({ name: "login-id-cli", version: "1.0.0", private: true }),
      );
      writeFileSync(
        join(pkgDir, "platforms.generated.json"),
        JSON.stringify({
          name: "LoginIdApp",
          bin: "loginid",
          scheme: "loginid",
          defaultOrigin: localHost,
          defaultCloudOrigin: localHost,
          operations: [],
        }),
      );
      const authDir = join(cliTmp, "loginid");
      const sessionFile = join(authDir, `session-${Buffer.from(localHost).toString("hex")}.json`);
      const writeSession = (userId: string) => {
        mkdirSync(authDir, { recursive: true });
        writeFileSync(
          sessionFile,
          JSON.stringify({
            userId,
            accessToken: `tok_${userId}`,
            expiresAt: Date.now() + 60_000,
          }),
        );
      };
      const baseEnv = { XDG_CONFIG_HOME: cliTmp, NODE_ENV: "production" };

      // First login (signed out -> user_alice): cli_command_succeeded must be recorded under user_alice
      await runCliMain(join(pkgDir, "index.mjs"), {
        pkgDir,
        argv: ["signin-sim"],
        env: baseEnv,
        posthogProjectToken: "phc_login_id_test",
        posthogHost: localHost,
        cloudOrigin: localHost,
        commands: {
          "signin-sim": {
            usage: "signin-sim",
            summary: "simulate login",
            run: async () => {
              writeSession("user_alice");
            },
          },
        },
      });
      const aliceCmd = capturedBatches.find(
        (e) => e.event === "cli_command_succeeded" && e.distinct_id === "user_alice",
      );
      expect(aliceCmd).toBeTruthy();

      // Switch login (user_alice -> user_bob): must record under user_bob without aliasing user_alice
      capturedBatches.length = 0;
      capturedTraceDistinctIds.length = 0;
      await runCliMain(join(pkgDir, "index.mjs"), {
        pkgDir,
        argv: ["signin-sim"],
        env: baseEnv,
        posthogProjectToken: "phc_login_id_test",
        posthogHost: localHost,
        cloudOrigin: localHost,
        commands: {
          "signin-sim": {
            usage: "signin-sim",
            summary: "simulate login",
            run: async () => {
              writeSession("user_bob");
            },
          },
        },
      });
      const bobCmd = capturedBatches.find(
        (e) => e.event === "cli_command_succeeded" && e.distinct_id === "user_bob",
      );
      expect(bobCmd).toBeTruthy();
      const bobIdentify = capturedBatches.find(
        (e) => e.event === "$identify" && e.distinct_id === "user_bob",
      );
      expect(bobIdentify?.properties?.$anon_distinct_id).not.toBe("user_alice");
      expect(capturedTraceDistinctIds).toContain("user_bob");
      expect(capturedTraceDistinctIds).not.toContain("user_alice");

      // 3. Cross-process lockfile + atomic rename prevents parallel CLI writes from clobbering `telemetry off`
      const { spawn } = await import("node:child_process");
      const { existsSync, readFileSync, utimesSync } = await import("node:fs");
      const { pathToFileURL } = await import("node:url");
      const lockTmp = mkdtempSync(join(tmpdir(), "disposabl-cli-lock-"));
      try {
        const analyticsUrl = pathToFileURL(
          join(import.meta.dir, "../cli/analytics.mjs"),
        ).href;
        const lockStatePath = join(lockTmp, "locktest", "analytics.json");
        mkdirSync(join(lockTmp, "locktest"), { recursive: true });
        // Pre-seed a stale lockfile from a dead PID and verify automatic reclamation
        const staleLockPath = `${lockStatePath}.lock`;
        writeFileSync(staleLockPath, "999999\n");
        const past = new Date(Date.now() - 5_000);
        utimesSync(staleLockPath, past, past);

        const workerScript = `
          const { createCliAnalytics, setCliTelemetryOptOut } = await import(${JSON.stringify(analyticsUrl)});
          const mode = process.argv[1];
          const env = { XDG_CONFIG_HOME: ${JSON.stringify(lockTmp)}, NODE_ENV: "production" };
          if (mode === "optout") {
            await new Promise((r) => setTimeout(r, 15));
            setCliTelemetryOptOut("locktest", true, env);
          } else {
            for (let i = 0; i < 12; i++) {
              const cli = createCliAnalytics({
                scheme: "locktest",
                bin: "locktest",
                version: "1.0.0",
                projectToken: "phc_lock_test",
                host: ${JSON.stringify(localHost)},
                cloudOrigin: "https://locktest.convex.cloud",
                skipRemoteDiscovery: true,
                env,
              });
              cli.identify("user_" + mode + "_" + i);
              await cli.shutdown(100);
            }
          }
        `;
        const runWorker = (arg: string) =>
          new Promise<number>((resolve, reject) => {
            const child = spawn(process.execPath, ["-e", workerScript, arg], {
              stdio: "ignore",
            });
            child.on("error", reject);
            child.on("exit", (code) => resolve(code ?? 1));
          });
        const codes = await Promise.all([
          runWorker("w1"),
          runWorker("w2"),
          runWorker("optout"),
          runWorker("w3"),
        ]);
        expect(codes).toEqual([0, 0, 0, 0]);
        expect(existsSync(staleLockPath)).toBe(false);
        expect(existsSync(`${staleLockPath}.reclaim`)).toBe(false);
        const finalState = JSON.parse(readFileSync(lockStatePath, "utf8")) as {
          telemetryDisabled?: boolean;
        };
        expect(finalState.telemetryDisabled).toBe(true);

        // Read-only config directory with a pre-existing stale lockfile must bail promptly (zero spin)
        const { chmodSync } = await import("node:fs");
        const roDir = join(lockTmp, "ro-locktest");
        mkdirSync(roDir, { recursive: true });
        const roLock = join(roDir, "analytics.json.lock");
        writeFileSync(roLock, "999999:dead\n");
        utimesSync(roLock, past, past);
        chmodSync(roDir, 0o500);
        try {
          const startedRo = Date.now();
          const roRes = setCliTelemetryOptOut("ro-locktest", true, { XDG_CONFIG_HOME: lockTmp });
          expect(Date.now() - startedRo).toBeLessThan(500);
          expect(roRes.telemetryDisabled).toBe(false);
        } finally {
          chmodSync(roDir, 0o700);
        }

        // Unreadable (0o000, simulating root-owned 0o600 after terminated sudo) age-stale .lock and .reclaim
        // inside a user-writable dir must still recover via file identity so `telemetry off` succeeds.
        const old = new Date(Date.now() - 15_000);
        const unreadableDir = join(lockTmp, "unreadable-locktest");
        mkdirSync(unreadableDir, { recursive: true });
        const unreadableLock = join(unreadableDir, "analytics.json.lock");
        const unreadableReclaim = `${unreadableLock}.reclaim`;
        writeFileSync(unreadableLock, "1:root\n");
        writeFileSync(unreadableReclaim, "1:root:reclaim\n");
        utimesSync(unreadableLock, old, old);
        utimesSync(unreadableReclaim, old, old);
        chmodSync(unreadableLock, 0o000);
        chmodSync(unreadableReclaim, 0o000);
        const startedUnreadable = Date.now();
        const unreadableRes = setCliTelemetryOptOut("unreadable-locktest", true, {
          XDG_CONFIG_HOME: lockTmp,
        });
        expect(Date.now() - startedUnreadable).toBeLessThan(500);
        expect(unreadableRes.telemetryDisabled).toBe(true);
        expect(existsSync(unreadableLock)).toBe(false);
        expect(existsSync(unreadableReclaim)).toBe(false);
        const persistedUnreadable = JSON.parse(
          readFileSync(join(unreadableDir, "analytics.json"), "utf8"),
        ) as { telemetryDisabled?: boolean };
        expect(persistedUnreadable.telemetryDisabled).toBe(true);
      } finally {
        rmSync(lockTmp, { recursive: true, force: true });
      }
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      rmSync(cliTmp, { recursive: true, force: true });
    }
  });

  test("AnalyticsProvider suppresses PostHog on native simulators via One.Device.getInfo()", async () => {
    const { Window } = await import("happy-dom");
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");
    const { One } = await import("one");
    const { useAnalytics } = await import("../client/analytics");

    const win = new Window({ url: "https://app.example.com/" });
    const oneAny = One as unknown as {
      platform: string;
      Device?: { getInfo: () => Promise<{ isSimulator: boolean }> };
    };
    const prevPlatform = oneAny.platform;
    const prevDevice = oneAny.Device;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      actEnv: (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean })
        .IS_REACT_ACT_ENVIRONMENT,
    };
    (globalThis as unknown as { window: unknown }).window = win;
    (globalThis as unknown as { document: unknown }).document = win.document;
    (globalThis as unknown as { navigator: unknown }).navigator = win.navigator;
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    process.env.NODE_ENV = "production";
    oneAny.platform = "ios";

    let simEnabled: boolean | undefined;
    let deviceEnabled: boolean | undefined;
    function Probe({ onState }: { onState: (enabled: boolean) => void }) {
      const client = useAnalytics();
      onState(client.enabled);
      return null;
    }

    try {
      // 1. Simulator must stay permanently suppressed (enabled: false)
      oneAny.Device = { getInfo: async () => ({ isSimulator: true }) };
      const c1 = win.document.createElement("div");
      win.document.body.appendChild(c1);
      const r1 = createRoot(c1);
      await act(async () => {
        r1.render(
          <AnalyticsProvider appName="SimApp" projectToken="phc_sim_test">
            <Probe onState={(e) => (simEnabled = e)} />
          </AnalyticsProvider>,
        );
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(simEnabled).toBe(false);
      await act(async () => {
        r1.unmount();
      });

      // 2. Physical hardware device enables analytics once One.Device.getInfo resolves isSimulator: false
      oneAny.Device = { getInfo: async () => ({ isSimulator: false }) };
      const c2 = win.document.createElement("div");
      win.document.body.appendChild(c2);
      const r2 = createRoot(c2);
      await act(async () => {
        r2.render(
          <AnalyticsProvider appName="DevApp" projectToken="phc_dev_test">
            <Probe onState={(e) => (deviceEnabled = e)} />
          </AnalyticsProvider>,
        );
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(deviceEnabled).toBe(true);
      await act(async () => {
        r2.unmount();
      });

      // 3. Failing One.Device.getInfo() on iOS/Android fails closed (stays suppressed)
      let failedEnabled: boolean | undefined;
      oneAny.platform = "android";
      oneAny.Device = { getInfo: async () => Promise.reject(new Error("bridge unavailable")) };
      const c3 = win.document.createElement("div");
      win.document.body.appendChild(c3);
      const r3 = createRoot(c3);
      await act(async () => {
        r3.render(
          <AnalyticsProvider appName="FailApp" projectToken="phc_fail_test">
            <Probe onState={(e) => (failedEnabled = e)} />
          </AnalyticsProvider>,
        );
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(failedEnabled).toBe(false);
      await act(async () => {
        r3.unmount();
      });

      // 4. Desktop macOS has no simulator/emulator and enables without gating on mobile Device.getInfo
      let macosEnabled: boolean | undefined;
      oneAny.platform = "macos";
      oneAny.Device = { getInfo: async () => Promise.reject(new Error("unused on macos")) };
      const c4 = win.document.createElement("div");
      win.document.body.appendChild(c4);
      const r4 = createRoot(c4);
      await act(async () => {
        r4.render(
          <AnalyticsProvider appName="MacApp" projectToken="phc_mac_test">
            <Probe onState={(e) => (macosEnabled = e)} />
          </AnalyticsProvider>,
        );
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(macosEnabled).toBe(true);
      await act(async () => {
        r4.unmount();
      });
    } finally {
      oneAny.platform = prevPlatform;
      oneAny.Device = prevDevice;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      (globalThis as unknown as { window: unknown }).window = prevGlobals.window;
      (globalThis as unknown as { document: unknown }).document = prevGlobals.document;
      (globalThis as unknown as { navigator: unknown }).navigator = prevGlobals.navigator;
      (
        globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = prevGlobals.actEnv;
    }
  });
});
