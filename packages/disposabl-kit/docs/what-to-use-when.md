# What to use when, on Disposabl

_This page is written for AI coding agents and developers._

Starting a new app or building major features? Read [get-started.md](./get-started.md) first (prerequisite checklist: `disposabl.json` platforms, app vs. game, orientation, native `<Tabs>`, app icon, verification). For targeted edits later, jump straight to the matching guide below or see [index.md](./index.md).

All kit code comes from `@disposabl/kit` (installed in `node_modules/@disposabl/kit/` — never edit `node_modules/` directly; use `bun patch @disposabl/kit` only if an internal override is truly required).

## Identity, icons, and theming

- **App name, bundle ID, scheme, locales, platforms, orientation, features** → edit root `disposabl.json` (source of truth for platforms, locales, and orientation) and read via `apps/app/lib/features.ts` / `packages/backend/convex/features.ts` (`resolveFeatures` from `@disposabl/kit/features`). See [setup-and-theme.md](./setup-and-theme.md).
- **Localization, translations & RTL layouts** → edit `locales` in root `disposabl.json` (default `["en"]`), run `one check` / `disposabl-kit i18n check --json`, translate `apps/app/locales/<locale>.json`, and use `useT()` / `useI18n()` from `apps/app/lib/i18n.ts` with logical RTL Tailwind utilities (`ps-`, `pe-`, `ms-`, `me-`, `start-`, `end-`, `text-start`). See [i18n.md](./i18n.md).
- **App icon & favicon** → replace `apps/app/public/app-icon.png` with a **1024×1024 px opaque square PNG** (**hard cap: 1 MB**, ~18% padding, no transparent corners). `apps/app/components/AppLogo.tsx` renders it directly.
- **Colors, radii, typography** → edit `:root` `light-dark()` tokens in `apps/app/styles/globals.css` (single stylesheet imported once in `apps/app/layout.tsx`). Pick a distinct theme material and follow the anti-slop rules in [design-craft.md](./design-craft.md).
- **In-page controls (buttons, cards, dialogs, sheets, inputs, segmented tabs, menus, `CopyButton`, `HoldButton`)** → use app-owned `apps/app/components/ui/*` (built on `one/ui` + Tailwind v4). Restyle them freely inside `apps/app/`.

## Auth, payments, settings, feedback, and MCP consent

- [Starter services](./starter-services.md) covers deployment URLs, feedback delivery, and account deletion.
- **Payments, native IAP, Stripe web/CLI checkout & paywall design** → read [payments.md](./payments.md) (env-var-only setup, zero payment tables via `users.storeToken`, Apple StoreKit 2 + Google Play Billing + Autumn Stripe links, and customizable paywall craft + store-review checklist).
- **Headless logic** → `@disposabl/kit/client/auth`, `@disposabl/kit/client/auth/hooks`, `@disposabl/kit/client/auth/web`, `@disposabl/kit/client/auth/native`, `@disposabl/kit/client/payments`, `@disposabl/kit/client/feedback`, `@disposabl/kit/client/mcp-consent`.
- **Editable UI** → `apps/app/components/auth/*`, `apps/app/components/PaymentsPanel.tsx`, `apps/app/components/SettingsSheet.tsx`, `apps/app/components/FeedbackDialog.tsx`.

## Native UI and games

- **Native bottom tabs & multi-screen navigation** → use route-level `<Tabs>` / `<Stack>` from `'one'` (`apps/app/routes/(tabs)/_layout.tsx`) by default whenever `disposabl.json` includes `ios` or `android`. Read [native-and-games.md](./native-and-games.md) and `apps/app/.one/docs/components-Tabs.md`.
- **2D/3D games, shaders, physics** → use `one/game` + Jolt `Physics` + `typegpu` (not flat 2D fallbacks). See [native-and-games.md](./native-and-games.md) and `apps/app/.one/docs/game.md`.

## Content routes, legal compliance, and scripts

- **Docs / Blog / Changelog / OpenAPI** → add Markdown to root `docs/`, `blog/`, or `CHANGELOG.md`; `@disposabl/kit/scripts/*` builds static pages, `.md`, `.json`, and `llms.txt`.
- **Legal URLs** → `@disposabl/kit/routes` exports canonical paths (`/legal/privacy`, `/legal/terms-of-use`, `/legal/delete-account`, `/legal/support` and aliases).
- **Build & verification scripts** → invoke via `disposabl-kit <command>` (`changelog`, `static-docs`, `build-mcp-apps`, `platforms`, `diagrams`, `plan-release`, `check-changelog`, `publish-ota`, `store-version`, `macos-build`, `eslint-config`). See [verify-and-ship.md](./verify-and-ship.md).
- **Working in worktrees, previews, PRs & auto-merge** → follow [workflow.md](./workflow.md) (always pull `main`, branch into a `disposabl/<branch>` worktree, verify preview + CI in parallel with code review, auto-merge when approved/low-risk, delete worktree).
- **Code review (alongside bots & humans)** → follow [code-review.md](./code-review.md) for lightweight PR summaries and inline `P0`/`P1`/`P2` comments (human comments always take priority).
- **Publishing CLI & SDK packages (npm Trusted Publishing)** → read [publishing.md](./publishing.md) for the one-time local `npm login` + `npm trust github` setup before GitHub Actions publishes.
- **Backend patterns & state machines** → read `packages/backend/node_modules/convex/docs/what-to-use-when.md`.
