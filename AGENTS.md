<!-- BEGIN:disposabl-agent-rules -->

## New App Setup (Required Before Coding)

Scaffold with `bunx create-disposabl-app@latest <dir>` (if `bun` is not installed, use `npx create-disposabl-app@latest <dir>`, then install [Bun](https://bun.com) via `curl -fsSL https://bun.sh/install | bash`) and run `bun install` (installs `@disposabl/cli` locally). Without `bun`, substitute `npx disposabl ...` after install or `npx -y @disposabl/cli ...` anywhere:

1. Check auth with `bunx disposabl whoami` (or `bunx disposabl login status`). If signed out, run `bunx disposabl login` and share the approval link with the user so they can click **Approve** from any device (or click one-click **Sign in** for the CLI right inside Disposabl Canvas when `bun run dev` is open).
2. Read `node_modules/@disposabl/kit/docs/get-started.md` and lock `name`, `id`, `scheme`, and `platforms` in `disposabl.json` (for example, web-only games use `["web"]`).
3. Immediately provision the app before writing backend or UI code using your final `disposabl.json` values: `bunx disposabl apps create --name "<Name>" --platforms <platforms>` (skip if the app is already provisioned, or if the user explicitly asks to stay offline/local-only).
4. Run `bun run dev` to launch your app alongside **Disposabl Canvas** (one-click CLI Sign in, live all-platform preview, and visual comments) for an effortless run/test/verify loop.

## Disposabl Docs

Read `node_modules/@disposabl/kit/docs/what-to-use-when.md` first (index: `node_modules/@disposabl/kit/docs/index.md`). All Disposabl design, native/game, verification, workflow, and code review guidance lives there as the single source of truth.

- **New app checklist:** `node_modules/@disposabl/kit/docs/get-started.md`
- **Design & motion craft:** `node_modules/@disposabl/kit/docs/design-craft.md`
- **Verify, E2E & Disposabl Canvas:** `node_modules/@disposabl/kit/docs/verify-and-ship.md`
- **Workflow & PR delivery:** `node_modules/@disposabl/kit/docs/workflow.md` (isolated `disposabl/<slug>` worktrees, Disposabl Canvas subagent verification & comment-resolution loop, parallel CI + fresh-subagent PR review, auto-merge cleanup).
- **Code review:** `node_modules/@disposabl/kit/docs/code-review.md` (always use a fresh subagent; human comments take priority).
- **One framework docs:** `apps/app/.one/docs/README.md` (bootstrapped on first `one check`, plus `one mcp`).
- **Convex backend docs:** `packages/backend/node_modules/convex/docs/what-to-use-when.md` (index: `index.md`).

<!-- END:disposabl-agent-rules -->
