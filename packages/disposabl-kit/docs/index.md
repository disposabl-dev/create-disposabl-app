# Disposabl Kit Documentation

_Version-locked docs shipped inside `@disposabl/kit` (`node_modules/@disposabl/kit/docs/`). They always match the installed package version._

Start with [what-to-use-when.md](./what-to-use-when.md) to pick the right guide for your task (new apps should read [get-started.md](./get-started.md) first).

## Guides

- [Starter services](./starter-services.md) covers deployment URLs, feedback delivery, and account deletion.
- [payments.md](./payments.md) — Minimum-setup Apple IAP, Google Play Billing, Web/CLI Stripe checkout via Autumn (zero payment tables), and paywall design + store-review craft.
- [get-started.md](./get-started.md) — Prerequisite checklist: `disposabl.json` platforms, app vs. game, orientation, native `<Tabs>`, app icon, and verification.
- [what-to-use-when.md](./what-to-use-when.md) — Quick decision table for every Disposabl starter task.
- [setup-and-theme.md](./setup-and-theme.md) — `disposabl.json`, 1024×1024 opaque PNG icon (`< 1 MB`), Tailwind v4 `globals.css`, and app-owned `components/ui/*`.
- [i18n.md](./i18n.md) — Internationalization & RTL layouts: `disposabl.json` `locales`, fail-closed `one check` translation workflow, `Intl.PluralRules`, logical RTL CSS, and single-locale caching for 50+ languages.
- [design-craft.md](./design-craft.md) — Upstream theme material recipes, 15 anti-slop UI craft rules, and a 5-point pre-verify self-critique pass.
- [native-and-games.md](./native-and-games.md) — Cross-platform native navigation (`<Tabs>`, `<Stack>`), `useAppScheme()`, platform files, and `one/game` 3D/physics rules.
- [workflow.md](./workflow.md) — End-to-end delivery flow: isolated `disposabl/<branch>` worktrees, preview verification, parallel CI + review, and auto-merge cleanup.
- [code-review.md](./code-review.md) — Lightweight PR & inline code review checklist tailored to our One, Convex, Tailwind v4, and `@disposabl/kit` stack.
- [verify-and-ship.md](./verify-and-ship.md) — `disposabl.json`-driven `one check`, `one verify --json`, `disposabl-kit` scripts, `disposabl canvas`, and `CHANGELOG.md`.
- [publishing.md](./publishing.md) — npm Trusted Publishing setup for CLI & SDK packages (plus placeholders for app distribution flows).

## Paired Framework Docs

- **One** — `apps/app/.one/docs/README.md` (and `one mcp` for live search/checks).
- **Convex** — `packages/backend/node_modules/convex/docs/what-to-use-when.md` and `index.md`.
