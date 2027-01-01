# What to use when, on Disposabl

_Start here (full index: [index.md](./index.md)). Read only the 1–2 guides matching your task._

All kit code and docs ship in `@disposabl/kit` (`node_modules/@disposabl/kit/`). Never edit `node_modules/` directly — use `bun patch @disposabl/kit` only when testing a patch before upstreaming to `create-disposabl-app`.

## First stop for every task

| Doing this | Read first |
| --- | --- |
| **Starting a new app, website, desktop app, or game** | [get-started.md](./get-started.md) → [design-craft.md](./design-craft.md) |
| **Designing or editing any UI, layout, landing page, or motion** | [design-craft.md](./design-craft.md) + [setup-and-theme.md](./setup-and-theme.md) |
| **Building iOS, Android, Foldable, macOS desktop, or 3D/2D games** | [native-and-games.md](./native-and-games.md) + `apps/app/.one/docs/README.md` |
| **Adding Convex state machines or `ui:` MCP Apps** | [convex-and-mcp.md](./convex-and-mcp.md) + `packages/backend/node_modules/convex/docs/what-to-use-when.md` |
| **Sending push notifications or scheduled reminders** | [notifications.md](./notifications.md) |
| **Adding PostHog analytics, feature flags, session replay, crash or AI tracking** | [analytics.md](./analytics.md) |
| **Setting up payments, IAP, Stripe checkout, or paywalls** | [payments.md](./payments.md) |
| **Deployment URLs, feedback relay, filing bugs/RFCs, or GDPR deletion** | [starter-services.md](./starter-services.md) |
| **Verifying changes, Disposabl Canvas, comments, E2E, or changelog** | [verify-and-ship.md](./verify-and-ship.md) |
| **Worktrees, Canvas subagent loop, CI, or auto-merging** | [workflow.md](./workflow.md) |
| **Running a fresh-subagent PR review** | [code-review.md](./code-review.md) |
| **TestFlight / Google Play setup or npm OIDC publishing** | [publishing.md](./publishing.md) |

## Quick ownership rules

- **Identity, platforms, orientation, features** → root `disposabl.json` (`apps/app/lib/features.ts` / `packages/backend/convex/features.ts`).
- **Icon, favicon, SEO/AEO & theme tokens** → `apps/app/public/app-icon.png`, `<SeoHead>`, and `:root` `light-dark()` tokens in `apps/app/styles/globals.css` ([setup-and-theme.md](./setup-and-theme.md)).
- **UI controls & headless plumbing** → 19 `@disposabl/kit/client/ui` primitives + custom `apps/app/components/`; headless hooks in `@disposabl/kit/client/{auth,payments,feedback,notifications,analytics,mcp-consent,mcp}`.
- **Content & legal URLs** → Markdown in `docs/`, `blog/`, `CHANGELOG.md`; canonical legal paths in `@disposabl/kit/routes`.
- **Long-lived servers (Canvas, `dev`, `one dev`, `convex dev`)** → never block; see [verify-and-ship.md](./verify-and-ship.md#never-block-on-long-lived-servers).
- **Disposabl CLI** → `bunx disposabl <cmd>` (without `bun`, use `npx disposabl ...` after install or `npx -y @disposabl/cli ...` anywhere). Always authenticate + `apps create` on new apps unless already provisioned or explicitly local-only.
- **Kit CLI** → `bunx disposabl-kit --help` (or `npx disposabl-kit --help`).
