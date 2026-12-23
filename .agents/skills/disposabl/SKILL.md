---
name: disposabl
description: Getting started guide, app identity & icon specification, single-source theming, One cross-platform conventions, local verification, and Disposabl CLI/shipping workflow. Read this first before creating, customizing, verifying, or shipping any Disposabl app.
---

# Disposabl Manual & Workflow

## 1. Step 0 — Configure App Identity, Bundle ID & App Icon First

Before writing feature code on any new app, finalize `disposabl.json` and `apps/app/public/app-icon.png`. Native iOS, macOS, and Android builds fail or ship broken branding when `name`, `id`, or `app-icon.png` are misconfigured.

### `disposabl.json` Identity Rules

```json
{
  "name": "Focus List",
  "id": "com.acme.focuslist",
  "scheme": "focuslist",
  "icon": "./public/app-icon.png",
  "iconBackgroundColor": "#FAF9F6",
  "features": ["authentication"],
  "platforms": ["web", "android", "ios", "macos"],
  "updates": { "runtimeVersion": "1.0" }
}
```

| Field | Requirement | Why it matters |
| --- | --- | --- |
| `name` | Non-empty display name **starting with an ASCII letter** (`A-Z` / `a-z`) | One derives the iOS/macOS native executable identifier from letters/digits/underscores in `name`; names starting with digits or symbols break native builds. |
| `id` | Lowercase reverse-DNS matching `^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){1,7}$` | Used as iOS `bundleId`, macOS `bundleId`, and Android `applicationId`. Never leave `dev.disposabl.starter`. |
| `scheme` | Lowercase URL scheme (`^[a-z][a-z0-9+.-]*$`) | Registered for native deep links and OAuth callbacks (`<scheme>://auth/callback`). |
| `icon` | Keep `"./public/app-icon.png"` | Used by One prebuild, web favicon/OG, `AppLogo`, and built-in Auth/Legal/Docs screens. |
| `iconBackgroundColor` | Valid hex color (e.g. `"#101A32"`) | Ground color behind Android adaptive icon & native launch screen. |

### App Icon Specification (iOS, macOS, Android, Web)

Provide **one master asset** at **`apps/app/public/app-icon.png`** — One prebuild generates every platform size automatically:

| Property | Requirement |
| --- | --- |
| **Master path** | `apps/app/public/app-icon.png` (optional editable vector source at `apps/app/public/app-icon.svg`) |
| **Dimensions** | **1024 × 1024 px** exact square (`width === height`, minimum `1024×1024`) |
| **Format & background** | Valid PNG (`89504e47`), **opaque full-bleed background** — no transparent rounded corners (Apple App Store rejects alpha in primary iOS/macOS icons; iOS, macOS, and Android apply system squircle/circle masks automatically) |
| **Safe zone** | Keep the primary mark within the center **~64%** (~18% padding on every edge, ~650×650 px inner box) so Android adaptive masks and iOS squircles never clip artwork |
| **Starter icon ban** | Must NOT match the default Disposabl starter icon SHA-256 (`8f1e324b5a1865f0d56a120696fe2d3fae62802e4f176baa3840fb9693abdbe3`) |

**Platform sizes auto-generated from that single 1024×1024 PNG:**
- **iOS (`AppIcon.appiconset`):** 20pt–1024px (`@1x`/`@2x`/`@3x`, including App Store 1024×1024; optional iOS 18 `dark` and `tinted` variants supported in `apps/app/one.config.ts` — see `apps/app/.one/docs/native/app-icon.md`).
- **macOS (`.icns`):** 16px, 32px, 64px, 128px, 256px, 512px, 1024px (`@1x`/`@2x`).
- **Android (`mipmap-*` & adaptive):** `mdpi` 48px, `hdpi` 72px, `xhdpi` 96px, `xxhdpi` 144px, `xxxhdpi` 192px, plus Google Play 512×512.
- **Web:** `<link rel="icon" href="/app-icon.png">`, Open Graph preview, `AppLogo`, and built-in account/legal/docs headers.

**Create, rasterize & verify:**
1. Author full-bleed 1024×1024 artwork (e.g. `apps/app/public/app-icon.svg` with an opaque background `<rect width="1024" height="1024" fill="..." />`) and rasterize to `apps/app/public/app-icon.png` (`rsvg-convert -w 1024 -h 1024`, `resvg`, headless Chrome `--window-size=1024,1024 --screenshot`, `magick`, or macOS `qlmanage -t -s 1024`).
2. Visually inspect `apps/app/public/app-icon.png` to confirm clean centering, contrast, and zero clipping.
3. Verify it is a valid 1024×1024 square PNG and not the default starter icon:
   ```sh
   bun -e 'const fs=require("node:fs"),c=require("node:crypto"),b=fs.readFileSync("apps/app/public/app-icon.png"),sha=c.createHash("sha256").update(b).digest("hex");if(b.subarray(0,8).toString("hex")!=="89504e470d0a1a0a")throw new Error("app-icon.png is not a valid PNG");const w=b.readUInt32BE(16),h=b.readUInt32BE(20);if(w<1024||h<1024||w!==h)throw new Error(`app-icon.png must be square >=1024x1024 (got ${w}x${h})`);if(sha==="8f1e324b5a1865f0d56a120696fe2d3fae62802e4f176baa3840fb9693abdbe3")throw new Error("app-icon.png is still the default Disposabl starter icon");console.log("app-icon OK:",w+"x"+h,sha.slice(0,12));'
   ```
4. If the app is linked to Disposabl cloud, upload the icon so the dashboard and store publishing match:
   ```sh
   disposabl apps create-icon-upload-url --no-update
   # POST apps/app/public/app-icon.png to uploadUrl, then:
   disposabl apps update-branding --no-update
   ```

---

## 2. Project Layout & Single-Source Styling

| Path | Role |
| --- | --- |
| `disposabl.json` | App identity, platforms, features, icon, OTA `runtimeVersion` |
| `apps/app/styles/globals.css` | Single-source theme tokens (`light-dark()`) and Tailwind v4 config compiled natively across Web, iOS, Android, and macOS |
| `apps/app/routes/` | File-based One routes (`_layout.tsx`, `_layout.web.tsx`, `index.tsx`, `index.web.tsx`, plus tab/stack routes) |
| `apps/app/components/` | App UI components (`Home.tsx`, feature views, shared components) |
| `apps/app/tests/` | Automated browser/app E2E tests executed by `one verify --json` (`*.one.test.ts`) |
| `packages/backend/convex/` | Convex backend schema, queries, mutations, actions, state machines, HTTP/MCP endpoints |

- **One place for styling:** Update `:root` semantic tokens (`--background`, `--foreground`, `--card`, `--primary`, `--secondary`, `--muted`, `--border`, `--radius`, fonts) in `apps/app/styles/globals.css` — changes reflect across Web, iOS, Android, macOS, and built-in `@disposabl/kit` screens (Auth, Settings, Feedback, Legal, Docs, Blog, Changelog).
- **Immediate launch experience:** Make `/` directly usable on launch without blocking behind a sign-in wall (unless the app explicitly requires auth first), while preserving `/login`, `/account`, `/legal/*`, and `/changelog`.

---

## 3. Cross-Platform One Essentials

Check `apps/app/.one/docs/` (or `one mcp`) before using any One API. Key non-obvious rules:

- **Use real native navigation:** Prefer One's `<Tabs>`, `<Stack>`, `<Stack.Header>`, and `<Stack.Toolbar>` (see `components-Tabs.md`, `components-Stack.md`) so iOS gets Liquid Glass tabs/sheets and Android gets Material 3 navigation — avoid hand-rolling fixed HTML bottom bars that overlap content or safe areas.
- **Use `one/ui` controls & safe touch ergonomics:** Use `Dialog`, `Sheet`, `Menu`, `Select`, `Switch`, `Slider`, `Scroll`, `SafeArea`, and `VirtualList` from `one/ui`. Keep mobile touch targets `>= 44×44 px` and avoid horizontal overflow on 390px viewports.
- **Portable CSS boundary:** Keep shared stylesheets within One's native CSS subset (`styling-reference.md`). Put browser-only rules (`cursor`, `:hover`, `scroll-behavior`, `appearance`, `resize`, etc.) in `*.web.css` or `*.web.tsx`.
- **Games & 3D:** Read `apps/app/.one/docs/game.md`, `game-rendering.md`, and `game-systems.md`. Configure portrait vs. landscape orientation explicitly in `apps/app/one.config.ts`, keep gameplay full-bleed with minimal HUD (`<= 15%` viewport), and adapt control hints to touch on mobile vs. keyboard on desktop.
- **Backend & MCP:** Use Convex (`packages/backend/convex/`) with `@convex-dev/state-machines` for multi-stage lifecycles, and add `ui` to MCP tool definitions when exposing interactive MCP Apps.

---

## 4. Verification, Live Devices & Shipping Workflow

### Branch & Worktree Discipline
Never edit directly on `main`. Work in an isolated git worktree or feature branch off `origin/main`:

```sh
git fetch origin main
git worktree add ../<repo>-<slug> -b feat/<slug> origin/main
cd ../<repo>-<slug> && bun install --frozen-lockfile
```

### Required Local Verification Gates

Run these checks before committing or opening a PR:

```sh
# 1. Cross-platform type & CSS portability checks across every target
cd apps/app && one check && one check --target ios && one check --target android && one check --target macos

# 2. Repo checks, lint, formatting, and production web export
cd ../.. && bun run check && bun run lint && bun run --cwd apps/app format --check && bun run build

# 3. Automated E2E + accessibility/layout audit (write real flows in apps/app/tests/*.one.test.ts)
cd apps/app && one verify --json
```

### Live Native Verification

- **iOS & Android (`disposabl devices`):** Start `one dev --port 3100` in `apps/app`, then verify on Disposabl's 10-device Peach Canvas:
  ```sh
  disposabl devices start --port 3100 --slots ios-17-pro,and-pixel-10 --no-open
  disposabl devices errors --slots ios-17-pro,and-pixel-10
  disposabl devices capture --dir /tmp/disposabl-shots --slots ios-17-pro,and-pixel-10 --fresh
  disposabl devices describe ios-17-pro
  disposabl devices stop --port 3100
  ```
- **macOS (Apple Silicon Mac):** Compile and launch the native `.app` bundle locally:
  ```sh
  cd apps/app && one build --target macos
  ```

### Changelog, Store Compliance & Publishing

- **Customer Changelog:** For user-facing changes under `apps/app/`, add a concise plain-English entry at the top of `CHANGELOG.md` (powers `/changelog`; `/changelog-full` stays synced from git commits). For internal-only PRs, prefix the PR title with `chore:`, `ci:`, `docs:`, `refactor:`, or `test:` (or apply the `skip-changelog` label).
- **Store Compliance URLs:** The starter automatically serves canonical App Store / Google Play URLs:
  - `/legal/privacy` (aliases: `/privacy`, `/privacy-policy`)
  - `/legal/terms-of-use` (aliases: `/terms`, `/terms-of-service`)
  - `/legal/delete-account` (aliases: `/delete-account`, `/account-deletion`, `/data-deletion`)
  - `/legal/support` (aliases: `/support`, `/help`, `/contact`)
  Validate live URLs before store submission with `disposabl publish check-urls`.
- **Disposabl CLI quick commands:** `disposabl apps`, `disposabl devices`, `disposabl domains`, `disposabl secrets`, `disposabl publish`.
