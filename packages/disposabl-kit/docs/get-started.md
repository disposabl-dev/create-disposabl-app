# Get Started (Prerequisite & Completeness Checklist)

Complete this checklist **before writing UI** so every app ships functional end-to-end, visually distinct, and native across enabled targets.

## 1. Bootstrap, Identity & Provisioning (Run First)

1. **Bootstrap `.one/docs/`:** Right after `bun install`, run `cd apps/app && one check` once so `apps/app/.one/docs/` exists before designing or coding. Never guess One APIs from React Native or Next.js.
2. **Lock platforms & identity in `disposabl.json` (before provisioning):**
   - **Apps:** Keep default platforms (`web`, `android`, `ios`, `macos`) unless told otherwise, and support the full app on every enabled target.
   - **Games:** Follow [native-and-games.md](./native-and-games.md#platform-split-default-heuristic-single-source-of-truth).
   - Set a real product `name` (ASCII letter start; never `"Disposabl"`), unique lowercase reverse-DNS `id` (never `dev.disposabl.starter`), `scheme`, `iconBackgroundColor`, and `orientation` (`"default"` unless fixed orientation is needed).
3. **Authenticate & provision immediately before coding:** `bun install` installs `@disposabl/cli` locally (`bunx disposabl`; without `bun`, use `npx disposabl ...` after install or `npx -y @disposabl/cli ...` anywhere). Skip only if already provisioned or if the user explicitly asks to stay offline/local-only — never skip just because the shell starts signed out:
   - Check auth: `bunx disposabl whoami` (or `bunx disposabl login status`).
   - If signed out, run `bunx disposabl login`, share the approval link so the user can approve from any device, and wait for login to complete (users can also click one-click **Sign in** for the CLI right inside Disposabl Canvas when running `bun run dev`).
   - Run `bunx disposabl apps create --name "<Name>" --platforms <platforms>` using final `disposabl.json` values before writing backend or UI code (then upload your custom icon via `bunx disposabl apps update --app-id <id> --icon-data-url ...`).
4. **Replace the starter app icon:** Replace `apps/app/public/app-icon.png` per [setup-and-theme.md](./setup-and-theme.md#icon--logos) and visually inspect it.
5. **Run & iterate with Disposabl Canvas:** `bun run dev` launches your app together with **Disposabl Canvas** (one-click CLI Sign in, live all-platform preview across Web, iOS, Android, and macOS, plus pinned visual comments) for an effortless run/test/verify loop.

## 2. End-to-End Product Completeness Contract

1. **Replace starter layouts — keep headless plumbing:** Starter `routes/index*.tsx`, `components/Home.tsx`, and default `@disposabl/kit/client/{auth/ui,settings,feedback/ui}` shells only demonstrate wiring — design your shell, home/landing, sign-in, and account/settings views from scratch (redirecting signed-in users off `/sign-in` into the workspace). For payments, customize `apps/app/components/PaymentsPanel.tsx` or replace it directly on `PaymentsProvider` + `usePayments` ([payments.md](./payments.md)).
2. **Real route architecture:**
   - **Mobile & cross-platform apps (`ios`/`android`):** Use route-level `<Tabs>` (`apps/app/routes/(tabs)/_layout.tsx`, removing root `routes/index*.tsx`) for multi-section apps and `<Stack>` for detail/create/edit screens — or a `<Stack>` root for single-focus utilities ([native-and-games.md](./native-and-games.md)). Never cram a multi-job app into one `Home.tsx`.
   - **SSG default & dynamic routes:** `@disposabl/kit/one.ts` sets `web.defaultRenderMode: "ssg"`. Name dynamic routes with `+spa` (e.g. `routes/items/[id]/index+spa.tsx`) or export `generateStaticParams` so `one export` succeeds.
   - **Websites, macOS & games:** Use semantic web routes with URL-reflected filter/tab state, `routes/_desktop.ts` + `routes/_commands.ts` when macOS benefits, and a complete game loop ([native-and-games.md](./native-and-games.md)).
3. **Real persistence:** Define Convex tables, queries, mutations, `withOptimisticUpdate`, and `@convex-dev/state-machines` for lifecycles ([convex-and-mcp.md](./convex-and-mcp.md)) instead of `localStorage` mocks. *(Offline repos without `CONVEX_DEPLOYMENT` cannot run `convex codegen`; register modules in `packages/backend/convex/_generated/api.d.ts` until provisioned.)*
4. **All 6 UI states:** Wire `loading` (shape-matched skeleton), actionable `empty`, recoverable inline `error`, `success`, `disabled`, and `permission` states per primary screen.
5. **Visual identity & payments:** Lock Surface Mode, palette, typography, and motion in [design-craft.md](./design-craft.md); wire `payments.ts` and your paywall per [payments.md](./payments.md) when enabled.

## 3. Verify & Ship

Run matching rows in [verify-and-ship.md](./verify-and-ship.md), then deliver via [workflow.md](./workflow.md). File kit/platform bugs or RFCs per [starter-services.md](./starter-services.md#reporting-bugs-improvements-feature-requests--rfcs).
