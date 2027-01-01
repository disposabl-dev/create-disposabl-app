# Get Started (Prerequisite & Completeness Checklist)

Complete this checklist **before writing UI** so every generated app ships end-to-end functional, visually distinct, and native across every target.

## 1. Bootstrap & Identity (Run First)

1. **Bootstrap `.one/docs/` immediately:** On a freshly scaffolded repo, run `cd apps/app && one check` once right after `bun install` so `apps/app/.one/docs/` is generated before you design or code. Never guess One APIs from React Native or Next.js.
2. **Lock platforms & identity in `disposabl.json` first (before provisioning):**
   - **Apps:** Keep all default platforms (`web`, `android`, `ios`, `macos`) unless explicitly told otherwise, and replicate the full interactive app across every enabled platform.
   - **Games — no platform specified:** For a **new** game with no platform specified, override starter `disposabl.json` defaults to `"platforms": ["web"]` and build the full playable game directly on Web.
   - **Games — mobile platforms (`ios` and/or `android`) specified or already enabled:** For a **new** mobile game, set `disposabl.json` `"platforms"` to `"web"` plus the requested mobile targets (e.g. `["web", "ios", "android"]`, omitting `macos` unless requested); for an **existing** game, preserve its configured `platforms` unless the user asks to change them. Whenever `ios` or `android` is enabled, build the playable game on native targets (`routes/index.tsx` / `routes/index.native.tsx`) and make Web (`routes/index.web.tsx`) a beautiful marketing & download **landing page** for the mobile game — do **not** build a playable web version of the game by default (unless the user explicitly asks for one).
   - Set a real `name` (starts with a letter), unique lowercase reverse-DNS `id` (never `dev.disposabl.starter`), `scheme`, `iconBackgroundColor`, and `orientation` (`"default"` unless gameplay genuinely requires `"landscape"` or `"portrait"`).
3. **Authenticate & provision immediately after scaffolding (before writing code):** `bun install` installs `@disposabl/cli` locally (`bunx disposabl`). Do **not** skip provisioning just because the shell starts signed out:
   - Check auth with `bunx disposabl login status` (or `bunx disposabl whoami --no-update` on older CLI builds).
   - If signed out, run `bunx disposabl login` and share the printed approval link with the user so they can click **Approve** from any device, then wait for login to complete.
   - Immediately after Step 2 (unless already provisioned by a hosted `create_app` tool), run `bunx disposabl apps create --name "<Name>" --platforms <platforms> --no-update` matching `disposabl.json` before writing backend or UI code so the hosted app, GitHub remote, and Convex deployment are provisioned and visible right away (then upload bespoke `apps/app/public/app-icon.png` via `bunx disposabl apps update --app-id <id> --icon-data-url ... --no-update`).
   - Stay local-only **only** if the user explicitly asks to stay offline/local-only.
4. **Replace the starter app icon:** Always replace `apps/app/public/app-icon.png` with a bespoke **1024×1024 px square PNG** (**hard cap: 1 MB**, ~18% centered padding, full-bleed opaque ground or clean transparent mark composited over `iconBackgroundColor` — never pre-rounded transparent corners) plus optional `app-icon-dark.png` for iOS dark/tinted icons. Use an image-generation tool (`generate_image`) if available or rasterize a bespoke SVG; visually inspect it before shipping.

## 2. End-to-End Product Completeness Contract (Replace Starter Screens — Never Extend Them)

Before writing your first screen, lock these five decisions — do not stop at a single-screen demo, hardcoded array, or lightly reskinned starter template:

1. **Tear out starter layouts — keep only the headless plumbing:** Starter `apps/app/routes/index*.tsx`, `components/Home.tsx`, `components/PaymentsPanel.tsx`, and the default `@disposabl/kit/client/{auth/ui,settings,payments/ui,feedback/ui}` shells exist only to demonstrate how headless `@disposabl/kit/client/*` hooks wire up — **never ship or extend their starter layouts**. Redesign your app's own shell, landing/home, sign-in page, and embedded account/settings views from scratch to match your chosen `globals.css` palette and visual system (and redirect signed-in users from `/sign-in` into your app's workspace/account view instead of leaving the starter `/sign-in` Account box behind).
2. **Multi-screen route architecture:** Map every core user job to real routes.
   - **Mobile & cross-platform apps (`ios`/`android` in `disposabl.json`):** Organize top-level sections with route-level `<Tabs>` from `'one'` (`apps/app/routes/(tabs)/_layout.tsx`, removing root `routes/index.tsx` / `routes/index.web.tsx`) and push detail/create/edit screens onto `<Stack>` (see [native-and-games.md](./native-and-games.md) and `apps/app/.one/docs/components-Tabs.md`). Never cram an entire app into one `Home.tsx` + bottom sheets.
   - **SSG default & dynamic routes:** `@disposabl/kit/one.ts` sets `web.defaultRenderMode: "ssg"`. Name dynamic routes with the `+spa` suffix (e.g., `routes/items/[id]/index+spa.tsx`) or export `generateStaticParams` so `one export` succeeds.
   - **Websites (`Persuade`/`Read`):** Real semantic routes (`/`, detail/pricing/docs/legal) with consistent layout shell and URL-reflected filter/tab state.
   - **macOS Desktop:** Multi-window/menu bar declarations in `routes/_desktop.ts` + `routes/_commands.ts` when desktop workflows benefit.
   - **3D / 2D Games (`Experience`):**
     - **Mobile-targeted games (`ios` and/or `android` in `disposabl.json`):** Build the full-screen playable `one/game` (`Scene.View` + `World` ECS + `typegpu`) for native targets (`routes/index.tsx` or `routes/index.native.tsx` + native game modules) with a complete loop (Title → Play → Pause → Game Over / Restart → Progression/Score), and make `routes/index.web.tsx` (`Persuade` mode) a high-craft **landing page** for the mobile game (cinematic hero, artwork/gameplay highlights, iOS App Store & Android Play download CTAs) — never a playable web game by default.
     - **Web-only games (no mobile platforms specified):** Build the full playable `one/game` experience directly on Web (`routes/index.web.tsx`, or `routes/index.tsx` after removing starter `routes/index.web.tsx`) with the same complete loop, never a bare unplayable tech demo.
3. **Real backend & persistence:** Whenever the app stores user data, define real Convex tables, queries, mutations, and `withOptimisticUpdate` (plus `@convex-dev/state-machines` for multi-stage lifecycles — see [convex-and-mcp.md](./convex-and-mcp.md)). Do not ship `localStorage`-only mock arrays when Convex is configured. *(In strictly offline repos without `CONVEX_DEPLOYMENT`, `bunx convex codegen` cannot run; register new backend modules in `packages/backend/convex/_generated/api.d.ts` until provisioned.)*
4. **All 6 UI states per primary screen:** Design and wire `loading` (one shape-matched skeleton), actionable `empty` (1-tap starter action or helpful initial seed so first launch is immediately usable), recoverable inline `error`, `success`, `disabled`, and `permission` states.
5. **Unique visual world + payments (if enabled):** Lock your Surface Mode, visual system, `globals.css` color palette, typography pairing, and 1 signature motion/visual detail in [design-craft.md](./design-craft.md). If `"payments"` is enabled, wire `payments.ts` and redesign `apps/app/components/PaymentsPanel.tsx` per [payments.md](./payments.md).

## 3. Verify & Ship

Run the affected-surface checks in [verify-and-ship.md](./verify-and-ship.md) (`one check` for every platform in `disposabl.json`, `bun run check && bun run lint && bun run build`, `one verify --fps --json`, local `e2e` where configured, and the worktree **Disposabl Canvas** screen-control, subagent verification/commenting, and comment-resolution pass across affected Web and Mobile targets), then deliver via [workflow.md](./workflow.md).

- **Found a Disposabl / `@disposabl/kit` bug or RFC?** File it via `disposabl feedback report` — see [starter-services.md](./starter-services.md#reporting-bugs-improvements-feature-requests--rfcs).
