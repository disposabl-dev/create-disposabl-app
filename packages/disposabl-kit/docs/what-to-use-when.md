# What to use when, on Disposabl

_Start here before making any change (full index: [index.md](./index.md)). Read only the 1–2 guides below that match your task._

All kit code and docs come from `@disposabl/kit` (`node_modules/@disposabl/kit/`). Never edit `node_modules/` directly — use `bun patch @disposabl/kit` only when intentionally testing a local patch before upstreaming to `create-disposabl-app`.

## First stop for every task

| Doing this | Read first |
| --- | --- |
| **Starting a new app, website, desktop app, or game** | [get-started.md](./get-started.md) → [design-craft.md](./design-craft.md) |
| **Designing or editing any UI, layout, landing page, or motion** | [design-craft.md](./design-craft.md) + [setup-and-theme.md](./setup-and-theme.md) |
| **Building iOS, Android, Foldable, macOS desktop, or 3D/2D games** | [native-and-games.md](./native-and-games.md) + `apps/app/.one/docs/README.md` |
| **Adding Convex state machines or single-line `ui:` MCP Apps** | [convex-and-mcp.md](./convex-and-mcp.md) + `packages/backend/node_modules/convex/docs/what-to-use-when.md` |
| **Sending push notifications or scheduling reminders** | [notifications.md](./notifications.md) |
| **Setting up payments, IAP, Stripe checkout, or paywalls** | [payments.md](./payments.md) |
| **Configuring deployment URLs, feedback relay, filing bugs/RFCs, or GDPR deletion** | [starter-services.md](./starter-services.md) |
| **Verifying changes, controlling Disposabl Canvas, commenting, E2E, or changelog** | [verify-and-ship.md](./verify-and-ship.md) |
| **Working in a worktree, Canvas subagent comment/fix loop, CI, or auto-merging** | [workflow.md](./workflow.md) |
| **Running an independent fresh-subagent PR review** | [code-review.md](./code-review.md) |
| **Setting up TestFlight / Google Play or publishing CLI / SDK packages to npm** | [publishing.md](./publishing.md) |

## Quick ownership rules

- **App identity, platforms, orientation, features** → edit root `disposabl.json` (source of truth; read via `apps/app/lib/features.ts` / `packages/backend/convex/features.ts`).
- **App icon, favicon & SEO/AEO** → replace `apps/app/public/app-icon.png` (and optional `app-icon-dark.png` / `favicon*.svg`), set `url`/`description`/`keywords`/`seo` in `disposabl.json`, and use `<SeoHead>` (`@disposabl/kit/client/seo`) per web route so `robots.txt`, `sitemap.xml`, `llms.txt`, RSS, and 1200×630 `/og/*.png` previews build automatically.
- **Theme tokens & typography** → edit `:root` `light-dark()` tokens in `apps/app/styles/globals.css` (single stylesheet imported once in `apps/app/layout.tsx`).
- **UI controls** → compose from `@disposabl/kit/client/ui` (19 core `one/ui` + Tailwind v4 primitives + `cn`) and author bespoke widgets directly with `one/ui` + Tailwind v4 inside `apps/app/components/`.
- **Headless kit plumbing** → `@disposabl/kit/client/auth`, `@disposabl/kit/client/payments`, `@disposabl/kit/client/feedback`, `@disposabl/kit/client/notifications`, `@disposabl/kit/client/mcp-consent`, `@disposabl/kit/client/mcp`.
- **Content routes & legal URLs** → Markdown in `docs/`, `blog/`, `CHANGELOG.md`; canonical legal paths from `@disposabl/kit/routes`.
- **Long-lived servers (Canvas, `bun run dev`, `one dev`, `convex dev`, `disposabl-canvas serve`)** → never run in a blocking shell call; start Canvas with `--no-open --detach` and dev/simulator servers asynchronously via `nohup <cmd> </dev/null >/tmp/<name>.log 2>&1 &` followed by a bounded readiness probe.
- **Disposabl CLI (pre-installed after `bun install`)** → `bunx disposabl <command>` (`whoami --no-update`, `login`, `login status` on supporting CLI builds, `apps create --name "<Name>" --platforms <platforms> --no-update`, `apps update`, `canvas`, `publish`, `feedback report`). Never skip `login` / `apps create` on a new app unless it is already provisioned or the user explicitly asks to stay offline/local-only.
- **Kit CLI** → `disposabl-kit <command>` (`canvas`, `changelog`, `static-docs`, `seo`, `build-mcp-apps`, `platforms`, `diagrams`, `plan-release`, `check-changelog`, `publish-ota`, `store-version`, `macos-build`, `proof-contract`, `eslint-config`).
