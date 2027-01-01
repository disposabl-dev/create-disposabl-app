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

mock.module("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
  useQuery: () => undefined,
  useAction: () => async () => ({}),
  useMutation: () => async () => ({}),
}));
mock.module("one", () => ({
  ...oneShim,
  usePathname: () => "/",
  One: {
    ...oneShim.One,
    platform: "web",
    AppInfo: { version: "1.2.3", build: "42", name: "Starter" },
    AppState: { subscribe: () => () => {} },
    Haptics: { selection: () => {} },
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
});
