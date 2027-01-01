# Disposabl Kit Documentation

_Version-locked docs shipped inside `@disposabl/kit` (`node_modules/@disposabl/kit/docs/`). Single source of truth for all local and hosted coding agents._

Start with [what-to-use-when.md](./what-to-use-when.md) to pick the exact guide for your task (new apps should read [get-started.md](./get-started.md) first).

## Guides

- [what-to-use-when.md](./what-to-use-when.md) — Turn-1 task router and ownership map.
- [get-started.md](./get-started.md) — Prerequisite checklist and End-to-End Product Completeness Contract.
- [setup-and-theme.md](./setup-and-theme.md) — `disposabl.json`, 1024×1024 PNG icon (`< 1 MB`), Tailwind v4 `globals.css`, and `@disposabl/kit/client/ui` primitives.
- [design-craft.md](./design-craft.md) — Surface Modes, creative visual worlds, unified HIG/M3/Fluent/Atlassian/Carbon floor, anti-slop rules, native motion/shaders, and `PASS / REVISE` review.
- [native-and-games.md](./native-and-games.md) — Native iOS Liquid Glass, Android Material 3, Foldables, macOS Desktop (`_desktop.ts`, `_commands.ts`), and `one/game` 3D/2D game craft.
- [convex-and-mcp.md](./convex-and-mcp.md) — `@convex-dev/state-machines` lifecycles, optimistic Convex updates, and single-line `ui:` MCP Apps.
- [notifications.md](./notifications.md) — Direct APNs, FCM, and Web Push notifications with scheduled delivery.
- [starter-services.md](./starter-services.md) — Deployment URLs, DB-first feedback relay, filing bugs/RFCs, and GDPR account deletion.
- [payments.md](./payments.md) — Zero-table Apple IAP, Google Play Billing, Autumn Stripe Web/CLI checkout, and paywall craft.
- [verify-and-ship.md](./verify-and-ship.md) — Affected-surface verification matrix, `one check`/`one verify --fps`, local `e2e`, worktree Disposabl Canvas (screen control, `interact`, comments & mobile simulators), Proof v2, and clean `CHANGELOG.md`.
- [workflow.md](./workflow.md) — Isolated `disposabl/<slug>` worktrees, Disposabl Canvas subagent verification & comment-resolution loop, parallel CI + fresh-subagent PR review, and auto-merge cleanup.
- [code-review.md](./code-review.md) — Fresh-subagent code, visual proof, and completeness review guide.
- [publishing.md](./publishing.md) — First-time TestFlight / Google Play setup (non-blocking CI preflight, `disposabl publish setup`) and npm Trusted Publishing (OIDC) for CLI & SDK packages.

## Paired Framework Docs

- **One** — `apps/app/.one/docs/README.md` (bootstrap via `one check` if missing; or use `one mcp`).
- **Convex** — `packages/backend/node_modules/convex/docs/what-to-use-when.md` and `index.md`.
