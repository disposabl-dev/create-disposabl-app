# Disposabl Exact

Starter kit for building multi-platform apps and agent integrations with Exact and Convex.

## Quick start

```sh
bunx create-disposabl-app@latest my-app
cd my-app
bun run dev
```

After cloning an existing app, run `bun install` first. Use `bun run android`, `bun run linux`, or `bun run windows` to launch native builds locally (set `EXACT` to point at an existing SDK checkout).

## Platforms & features (`disposabl.json`)

- **Platforms**: `web` is always enabled. Optional: `android`, `ios`, `macos`, `linux`, `windows`, `api`, `mcp`, `cli`, `typescript-sdk`, `claude-plugin`, `codex-plugin` (`cli`/`typescript-sdk` auto-enable `api`; `claude-plugin`/`codex-plugin` auto-enable `mcp`).
- **Features**: `authentication` (Convex Auth 2.1.0; optional Google OAuth via `AUTH_GOOGLE_CLIENT_ID` + `AUTH_GOOGLE_CLIENT_SECRET` with `<site>/oauth/google/callback`) and `payments` (requires `authentication` + `AUTUMN_SECRET_KEY`).

## Deploy & CI

Merging to `main` deploys Convex, Convex Static Hosting (`web`), signed OTA updates (`android`, `ios`, `macos`, `linux`), Windows portable zips, and agent plugins (`agent-plugins` branch + `plugins-v<version>` releases) using `CONVEX_DEPLOY_KEY` and `DISPOSABL_PUBLISH_KEY`. Pull requests preview web via `CONVEX_DEPLOY_KEY_PREVIEW` (`pr-<number>`). Native signing secrets (`EXACT_UPDATE_SEED`, `ANDROID_APK_SIGNING`) are read from production Convex.

## API, MCP, CLI & plugins

- Mark Convex functions (`internalQuery`/`internalMutation`/`internalAction` from `@disposabl-kit/server`) with `platforms: true` (add `userId: v.id("users")` for account-scoped ops) and call them from Exact via `callPlatform("module:fn", args, store)`.
- Manage scoped keys at `/dashboard/api-keys`, inspect `/openapi.json`, or run `bun run disposabl login` / `bun run disposabl list` (service keys: `bun run convex run mcp:createServiceUser` & `mcp:createApiKeyForUser` from `packages/backend`).
- Generate plugin manifests locally with `bun run --cwd packages/backend generate:platforms`; submit via `.github/workflows/submit-plugins.yml`.
- Add translations in `apps/apps/strings/<locale>.json` and render with `t("key")`.

## Layout & tests

- `apps/apps` — Exact client app
- `packages/backend` — Convex backend (`bun run --cwd packages/backend lint`, `bun test packages/backend/tests/*.test.ts`)
- `packages/disposabl-kit` — shared server/client kit
- `packages/sdk` — generated TypeScript SDK ([README](packages/sdk/README.md))
