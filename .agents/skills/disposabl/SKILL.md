---
name: disposabl
description: Quick-start manual for configuring, styling, building, and verifying a Disposabl app across Web, iOS, Android, and macOS.
---

# Disposabl Quick-Start Manual

## 1. Configure Identity & App Icon First

Do this before writing app code — native iOS, macOS, and Android builds depend on valid identifiers and icon dimensions.

- **`disposabl.json`**
  - `name` — Display name starting with a letter (used for native executable names).
  - `id` — Unique lowercase reverse-DNS bundle ID (e.g. `com.acme.focuslist`), never `dev.disposabl.starter`.
  - `scheme` — Lowercase deep-link scheme (e.g. `focuslist`).
  - `iconBackgroundColor` — Hex color matching your icon background.
- **`apps/app/public/app-icon.png`**
  - Replace the starter icon with your own **1024×1024 px square PNG** on an **opaque full-bleed background** (no transparent rounded corners — iOS, macOS, and Android apply system masks automatically).
  - Keep the main mark centered with ~18% padding on all sides so circular and squircle masks never clip it.
  - One generates every platform icon size automatically from this single file (iOS `AppIcon.appiconset`, macOS `.icns`, Android `mipmap-*` & adaptive icons, and web favicon).

## 2. Styling & Layout

- **One stylesheet:** Edit `:root` `light-dark()` tokens and fonts in `apps/app/styles/globals.css`. It is imported once in `apps/app/layout.tsx` and compiled natively across Web, iOS, Android, and macOS via Tailwind v4.
- **Owned UI primitives & app screens:** Editable shadcn-style components wrapping `one/ui` live in `apps/app/components/ui/` (with `cn` in `apps/app/lib/utils.ts`). Sign-in, Settings, Feedback, and MCP Consent screens also live in `apps/app/components/` (backed by headless `@disposabl/kit` hooks) so every app can restyle them freely.
- **Native-first UI:** Check `apps/app/.one/docs/` (or `one mcp`) for One APIs. Prefer One's `<Tabs>`, `<Stack>`, `<Stack.Header>`, and `apps/app/components/ui/*` (`one/ui`) controls over hand-rolled web chrome.
- **Open directly into the app:** Make `/` usable immediately on launch while keeping `/login`, `/legal/*`, and `/changelog` working.

## 3. Verify Before Shipping

Run checks from a feature branch (never directly on `main`):

```sh
# Type & CSS portability checks on every platform
cd apps/app && one check && one check --target ios && one check --target android && one check --target macos

# Repo checks, build, and automated web audit
cd ../.. && bun run check && bun run lint && bun run build
cd apps/app && one verify --json
```

For native runtime checks, use `disposabl devices` (iOS & Android) and `one build --target macos` (Apple Silicon Mac). Add a short user-facing note to `CHANGELOG.md` whenever you ship visible changes.
