# PostHog Analytics, Feature Flags, Session Replay & Error Tracking

`@disposabl/kit` ships a first-class, opt-in PostHog runtime across **every platform** — **Web**, **iOS**, **Android**, **macOS**, **CLI**, **API**, **SDK**, **MCP**, **Claude Plugin**, **Codex Plugin**, and **Convex** (`@posthog/convex`).

By default, `"analytics"` is **omitted** from `disposabl.json` unless requested, while the runtime stays pre-wired in no-op mode so you can enable analytics either at app creation or **after your app is already live**.

## Production-Only Enforcement

PostHog analytics is **strictly production-only** across every surface:

- **Local dev, debug & simulator builds:** Automatically disabled when `NODE_ENV=development` (`one dev`, Debug native builds), `__DEV__ === true`, `ONE_PUBLIC_DISPOSABL_CANVAS_DEV=1`, `#__canvas_live`, iOS Simulator / Android Emulator (`one build --target ios-simulator` at build time and `One.Device.getInfo().isSimulator` at runtime), or when running against loopback/local web or Convex origins (`localhost`, `127.0.0.1`, `::1`, `*.local`, `file:`).
- **PR previews, staging & non-main CI builds:** `resolveApp()` propagates non-production environments (`CONVEX_PREVIEW_NAME`, non-`production` `DISPOSABL_ENV`, `dev:`/`local:` `CONVEX_DEPLOYMENT`, `ios-simulator`, Canvas dev, and non-`main` GitHub Actions refs) into `app.meta.environment` (available on Web SSG, Web client, iOS, Android, macOS, and OTA via `One.AppInfo.meta`) and `nativeCompiler.define` — with no extra PostHog-specific disable flag to manage. `pipeline.yml` also passes `ONE_PUBLIC_POSTHOG_KEY` / `ONE_PUBLIC_POSTHOG_HOST` only on production `main` (and `macos-v*` release tags).
- **Convex backend:** Disposabl only provisions `POSTHOG_PROJECT_TOKEN` / `POSTHOG_HOST` / `POSTHOG_PERSONAL_API_KEY` and Convex Pro log/error streams on the **production** Convex deployment (never dev or preview deployments), and the backend runtime also guards against `CONVEX_PREVIEW_NAME`, non-`production` `DISPOSABL_ENV`, `NODE_ENV=development`, and loopback Convex URLs.
- **CLI:** Automatically disabled when `NODE_ENV=development`, `DISPOSABL_ENV` is non-production, `CONVEX_PREVIEW_NAME` is set, or targeting a local dev `--origin` (`localhost` / `127.0.0.1`).

## Enabling Analytics

- **At creation:** pass `--features authentication,analytics` to `create-disposabl-app` (which records `"analytics"` in `disposabl.json` and carries `--features authentication,analytics` into the printed `disposabl apps create` provisioning command so Disposabl auto-provisions PostHog during app creation).
- **After your app is live:** open **App Settings → Analytics** in Disposabl (or run `disposabl analytics enable --app <slug>`). Disposabl connects via PostHog OAuth, creates/links a PostHog project, syncs `POSTHOG_PROJECT_TOKEN` + `POSTHOG_HOST` to Convex (and `ONE_PUBLIC_POSTHOG_KEY` + `ONE_PUBLIC_POSTHOG_HOST` to GitHub), and automatically wires Convex Pro **PostHog Logs** and **PostHog Error Tracking** streams when available.
- Already-shipped clients (Web, iOS, Android, macOS, and CLI) reactively discover `api.analytics.config` — and backend API/MCP/SDK/Claude/Codex endpoints pick up `POSTHOG_PROJECT_TOKEN` immediately — with zero rebuild required.

## Privacy & Auth Route Protection

- **Sensitive auth/consent routes are excluded automatically:** `AnalyticsProvider` and the web/native adapters suppress PostHog initialization, event capture, session replay, and console log capture on `/device`, `/connect`, `/login`, `/sign-in`, `/sign-up`, `/validate-email`, `/reset-password`, `/confirm-email-change`, `/auth`, `/oauth`, `/callback`, `/sso`, and `/magic-link` (plus custom `excludePaths`), while keeping `<AnalyticsPrivacyRow />` / `<AnalyticsPrivacyCard />` functional on signed-in account pages.
- **URL query & secret redaction:** `get_current_url`, `before_send`, `mask_personal_data_properties` / `custom_personal_data_properties`, `disable_capture_url_hashes`, `maskCapturedNetworkRequestFn`, `logs.beforeSend`, breadcrumbs, and native console hooks scrub credential query parameters (`code`, `state`, `request`, `token`, `redirectTo`, etc.) and secret tokens (Bearer, JWT, `phx_`, `sk-`, `ghp_`, private keys, home paths) **before** truncation or transmission.
- **Confirmation codes blocked in replay:** device, MCP consent, and desktop sign-in confirmation codes carry `data-ph-block` and `data-ph-mask` attributes, and rrweb's unredacted replay console plugin is disabled (`enable_recording_console_log: false`) so console logs only flow through the redacted PostHog Logs pipeline.

## Platform Coverage

| Surface | Engine | Included Capabilities |
| --- | --- | --- |
| **Web** (`adapter.web.ts`) | `posthog-js` | Autocapture, Rageclicks, Pageviews/Pageleave, **Session Replay** (masked inputs + console logs), **Error Tracking** (unhandled errors, rejections, console errors, `AnalyticsErrorBoundary`), Web Vitals & Network timing, Heatmaps, Dead clicks, WebMCP, Surveys, Product Tours, Feature Flags, Beta **Logs** & **Metrics** & trace spans |
| **iOS / Android / macOS** (`adapter.ts`) | `@posthog/core` + `One.Storage` | Events, Screen tracking, App lifecycle (`One.AppState`), Feature Flags, Rich device/app metadata, **Error Tracking** (`globalThis` `error` & `unhandledrejection` + `AnalyticsErrorBoundary` + breadcrumbs + next-launch `$app_crash_recovery`), Beta OTLP **Logs**, **Metrics**, and **Traces** |
| **CLI** (`@disposabl/kit/cli`) | `@posthog/core` | Dynamic `analytics:config` discovery (live on/off without republishing), command success/failure/duration telemetry, `$exception` on `uncaughtException`/`unhandledRejection`/command errors, Beta OTLP **Logs**, **Metrics**, and **Traces**, feature flags, persistent opt-out via `<bin> telemetry off\|on\|status` + `DO_NOT_TRACK=1` / `DISPOSABL_TELEMETRY_DISABLED=1` |
| **API / SDK** (`createPlatforms`) | `@posthog/convex` | Automatic `api_request` events & `$exception` capture per `/api/*` operation with `platform` (`api` / `cli` / `sdk`), duration, status, and compliance opt-out header (`X-Disposabl-Telemetry: off`, `DNT: 1`) |
| **MCP / Claude Plugin / Codex Plugin** (`createPlatforms`) | `@posthog/convex` | Automatic `mcp_tool_called`, `mcp_app_opened`, and `$exception` capture attributed to `mcp`, `claude-plugin`, or `codex-plugin` with zero added response latency |
| **Convex Backend** (`@disposabl/kit/server/analytics`) | `@posthog/convex` | Backend events, `identify`, `groupIdentify`, `captureException`, local & remote feature flag evaluation, **LLM Analytics** (`captureAiGeneration` -> `$ai_generation`, `captureAiSpan` -> `$ai_span`), OTLP `captureOtlpLog`, plus automatic Convex Pro `postHogLogs` & `postHogErrorTracking` streams |

## Client Hooks & Components (`@disposabl/kit/client/analytics`)

```tsx
import {
  AnalyticsProvider,
  AnalyticsErrorBoundary,
  AnalyticsPrivacyRow,
  useAnalytics,
  useFeatureFlag,
  useFeatureFlagEnabled,
  useFeatureFlagPayload,
  useFeatureFlagResult,
  useAllFeatureFlags,
  useAnalyticsOptOut,
} from "@disposabl/kit/client/analytics";
```

- Mount `<AnalyticsProvider configQuery={api.analytics.config} accountQuery={api.auth.account} appName={app.name} appVersion={features.appVersion}>` inside `<WebAuthProvider>` / `<NativeAuthProvider>`.
- Feature flag hooks return `undefined` during SSR/SSG first paint and update reactively on client hydration and foreground refresh.
- **Compliance opt-out toggle:** `SettingsSheet` (mobile/native) and `AccountPanel` (web) automatically render **"Usage analytics & crash reports"** whenever analytics is enabled, persisting the user's choice in `One.Storage` / `localStorage` and immediately stopping or resuming event capture, session replay, logs, metrics, and crash reporting.

## Backend Usage (`@disposabl/kit/server/analytics`)

```ts
import { analyticsApi, createAnalytics } from "@disposabl/kit/server/analytics";
import { components } from "./_generated/api";
import { env } from "./_generated/server";
import { query } from "./functions";

export const analytics = createAnalytics(components.posthog, env);
export const { config } = analyticsApi({ builders: { query }, env });
```

### AI / LLM Usage Tracking

```ts
await analytics.captureAiGeneration(ctx, {
  distinctId: userId,
  traceId: threadId,
  spanName: "agent_turn",
  model: "anthropic/claude-sonnet-4",
  inputTokens: 1200,
  outputTokens: 350,
  totalCostUsd: 0.0089,
  latencySeconds: 1.42,
});
```

### Convex Server-Side Local Flag Evaluation

Set optional `POSTHOG_PERSONAL_API_KEY` (with `feature_flag:read` scope) in Convex env to enable zero-latency local evaluation inside Convex queries and mutations. Without it, `@posthog/convex` gracefully skips polling and still supports remote `evaluateFlag*` inside actions as well as all event, exception, and AI usage capture.
