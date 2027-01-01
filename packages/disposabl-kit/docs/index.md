# Disposabl Kit Documentation

_Version-locked docs shipped inside `@disposabl/kit` (`node_modules/@disposabl/kit/docs/`). Single source of truth for local and hosted coding agents._

Start with [what-to-use-when.md](./what-to-use-when.md) to pick the guide for your task (new apps start with [get-started.md](./get-started.md)).

## Guides

- [what-to-use-when.md](./what-to-use-when.md) — Task router and ownership map.
- [get-started.md](./get-started.md) — New-app bootstrap, CLI provisioning, and completeness contract.
- [setup-and-theme.md](./setup-and-theme.md) — `disposabl.json`, app icon (`< 1 MB`), SEO, `globals.css` tokens, and `RootShell` / `useConvexAvailable()`.
- [design-craft.md](./design-craft.md) — Surface Modes, visual identity, accessibility/anti-slop craft, One/Tailwind portability traps, motion, and `PASS / REVISE` audit.
- [native-and-games.md](./native-and-games.md) — iOS Liquid Glass, Android M3, Foldables, macOS Desktop, and `one/game` 3D/2D games.
- [convex-and-mcp.md](./convex-and-mcp.md) — `@convex-dev/state-machines`, optimistic Convex updates, and MCP Apps.
- [notifications.md](./notifications.md) — Direct APNs, FCM, and Web Push with scheduled delivery.
- [analytics.md](./analytics.md) — PostHog analytics, feature flags, session replay, crash tracking, LLM usage, and privacy opt-out.
- [starter-services.md](./starter-services.md) — Deployment URLs, feedback relay, filing bugs/RFCs, and GDPR account deletion.
- [payments.md](./payments.md) — Zero-table Apple IAP, Google Play Billing, Autumn Stripe checkout, and paywall compliance.
- [verify-and-ship.md](./verify-and-ship.md) — Verification matrix, `one check`/`one verify`, `e2e`, Disposabl Canvas CLI & detached server rules, and `CHANGELOG.md`.
- [workflow.md](./workflow.md) — Isolated `disposabl/<slug>` worktrees, Canvas subagent loop, parallel CI + fresh-subagent PR review, and auto-merge cleanup.
- [code-review.md](./code-review.md) — Fresh-subagent code, visual, and completeness review guide.
- [publishing.md](./publishing.md) — First-time TestFlight / Google Play setup and npm Trusted Publishing (OIDC).

## Paired Framework Docs

- **One** — `apps/app/.one/docs/README.md` (bootstrapped via `one check`; or use `one mcp`).
- **Convex** — `packages/backend/node_modules/convex/docs/what-to-use-when.md` and `index.md`.
