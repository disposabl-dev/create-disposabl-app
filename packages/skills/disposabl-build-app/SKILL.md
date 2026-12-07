---
name: disposabl-build-app
description: End-to-end engineering spine for building, verifying, and shipping Disposabl apps and native GPU games on Exact and backend cloud services across web, mobile, desktop, API, CLI, SDK, MCP, and agent-plugin targets.
---

# Disposabl Build App — Engineering & Delivery Spine

Use this skill for every Disposabl project. Read the companion skills that apply before writing code:

- `disposabl-studio` — Internal Office Hours, "What 10/10 Looks Like" plan, domain depth, and Craft Elevation Pass.
- `disposabl-taste-brand` — Design Award craft, living visual instruments, Dual-Polarity Asset Law, precision spring choreography, optical alignment, and `app.forma`.
- `disposabl-product-craft` — domain topologies (including 4-instrument life/finance/journal, frame-accurate media editing, flat consoles, idea-to-preview studios), universal Profile sheet, leak ban, and native chrome.
- `disposabl-pricing-monetization` — plain product pricing, enforced plan bullets, and honest native/web purchases.
- `disposabl-gtm-growth` — unforgettable front door, one share moment, SSR metadata proof, truthful launch-kit files, and invisible discovery.
- `disposabl-game-studio` — mandatory for any game (native GPU engine, genre-matched 2.5D/3D camera, sculpted PBR + WGSL terrain, real checkpoints, full-screen split touch, 8 invariants).
- `disposabl-visual-qa` — Zero-Disturbance real-user flow gate (`≤ 5.5/10` cap on any disturbance), two-session truth & deletion tests, published-artifact verification, and fresh-context grading.
- `disposabl-cicd` — Local, Preview/PR, and Production (`main`) GitHub Actions environments, worktree-based previews, automatic Disposabl database sync, and platform matrix.
- `disposabl-feedback` — Autonomous agent bug/feedback reporting and human feedback capture across every platform (with attachments, async PII redaction, and GitHub Issue labeling).
- `disposabl-triage` — Issue clustering into live PR previews, policy-gated Tier 1 auto-publishing, and context-aware selective batch merging across multiple previews.

## 1. Platform Matrix & Delivery Targets

Enabled platforms in `disposabl.json` and `apps/apps/app.json` (`web`, `ios`, `android`, `macos`, `linux`, `windows`, `api`, `cli`, `typescript-sdk`, `mcp`, and agent-plugin targets per the platform schema) are **delivery targets**, not automatic front-door content.

- Synchronize `disposabl.json` and `apps/apps/app.json` (`name`, `short_name`, `app.name`, `platforms`).
- For non-technical consumer products, keep API, CLI, SDK, and agent-plugin docs at `/developers`, linked quietly from the footer — never on `/` or inside the primary consumer workspace.
- Native mobile and desktop apps must boot directly into the real app shell, not a web marketing landing page.
- For any game, follow `disposabl-game-studio` from minute one. Do not build games as SVG or Canvas 2D web apps.

## 2. R0 — Destroy Starter Plumbing, Ownership & Optimistic Architecture

Before writing product code:

1. **Remove starter boilerplate (preserve feedback plumbing):** Delete every counter, welcome placeholder, and starter schema or route, **but keep** `packages/backend/convex/feedback.ts`, `packages/backend/convex/feedbackNode.ts`, `apps/apps/feedback.ts`, and `FeedbackSheet` from `@disposabl-kit/client` wired into the app's calm native chrome (quiet footer/sidebar on web, `-exact-menu="help"` on macOS, Settings/`⋯` sheet on mobile/desktop) so humans and agents can report bugs or share feedback with file attachments on every enabled platform. Inventory template native modules against capabilities the app actually uses and remove unused installer sources and their build references so clean desktop builds succeed.
2. **Real brand icon & OG card:** Replace `apps/apps/assets/icon.png` with an original **1024×1024 opaque RGB PNG** (`colorType=2`, `hasAlpha: no`) and generate a `1200×630` `og-share.png`; programmatically verify non-blank pixel variance on both (never ship solid black/white images). Commit the artwork before the first push. Keep its bundled path, format, size, and purpose in the Exact manifest in sync. Use the same mark in the web and native launchers. For dark appearance, use a separate opaque 1024×1024 PNG. Use custom icon appearances only when they pass the hosted Apple asset compiler. The shared workflow validates icons before publishing and saves a thumbnail with the successful production web release for Your apps. For each launcher icon change, inspect the OS launcher resource in the published binary and open that build on its target. An OTA update cannot replace an OS launcher icon.
3. **Server-enforced workspace ownership & session transitions (P0):**
   - For signed-in work, derive the owner from authenticated identity on the server. After sign-in or sign-up, await session commit and pass the authenticated token before unlocking writes so early creates never land in a guest workspace or prompt to sign in again.
   - Give the web workspace its own persistent URL route (e.g., `/today` or `/app`) rather than gating `/` on an ephemeral non-persisted `webEntered` boolean so browser reload never kicks users back to marketing.
   - Keep `live()` backend subscriptions active across Profile, Pricing, and modal sheets — never tear down the live connection when opening Profile or Settings.
   - For anonymous work, generate a high-entropy opaque credential once per browser profile, persist it across reloads, and resolve its digest to a `workspaceId` on the server. Never dump anonymous sessions into one shared `"default"` workspace, and never treat a public workspace ID as authorization.
   - Add `workspaceId` and a `by_workspace` index to every private table (items, histories, environment settings, files, child records). Scope every list, search, count, and subscription query by workspace, and verify ownership on every read or mutation by record ID.
4. **First-class optimistic writes & zero loading wipes (P0):**
   - Every immediate, reversible user write (check-in, log, add, rename, toggle, archive, restore) must update UI on frame 0 via Exact's native `refreshes` + `overlay`:
     ```contract
     resource items = loadItems() as shape Item[]
     mutation renamed as shape Item queue refreshes items
     action rename(id: string, label: string)
       send renamed = renameItem(id, label)
     ```
     Export `export const overlay: Overlay = (source, args, answer, writes) => { ... }` in `app.ts` to fold pending writes by stable record ID (or client operation ID for creates). **Never call `Date.now()` or `Math.random()` inside Exact data sources or `overlay()`** (native iOS/Android bake rejects both — use `crypto.randomUUID()` for operation IDs and pure/argument timestamps!). **Never call `w.keep()` unconditionally on answered cumulative delta writes** (check whether the server snapshot already reflects `w.answer` / `updatedAt` so deltas never double-count!), fire success toasts only after server confirmation, and let rejected writes roll back cleanly with an inline error while preserving drafts.
   - **Zero full-screen `"Loading..."` wipes:** Never hide a loaded, interactive view behind `"Loading..."` text during refetches or saves. Preserve content, input, focus, and scroll; on a cold read, mount the real shell immediately and reserve quiet skeleton space only where data is absent. Discard overlays cleanly across account boundaries.
   - Capacity-bounded actions, purchases, and account deletion show final success only after server confirmation.
5. **Starter-Inherited Native Settings & Account Lifecycle (P0):**
   - Keep and extend the starter's native Liquid Glass `/settings` modal (`×` leading close + `ⓘ` trailing info popover with Terms of use, Privacy policy, Delete account, and App version/build; signed-in profile photo/initials with privacy-blurred email/username tap-to-reveal; Subscription + Restore purchases + cross-platform subscription alert dialog when billing is enabled; Appearance + Accent color + App language + Haptic feedback switch toggle persisted in `store`).
   - Delete Account triggers `dialog role="alertdialog"` (`commandfor="..." command="close"`) and runs an idempotent server-side purge of all user-owned records, child entries, uploaded files, owned shares, and auth sessions/username/account records, clearing client state and reporting completion only after purge succeeds.
6. **Immutable public shares (P0):**
   - Store public shares in a dedicated `shares` table with `slug`, `createdAt`, a versioned public allowlist payload, and `.index("by_slug", ["slug"])`.
   - `createShare` authorizes the source, copies public fields, freezes referenced media, assigns a random unique slug, and returns `{ slug, url }` on the configured public origin.
   - `getShareBySlug({ slug })` performs one indexed lookup and returns the public projection or literal `null` (rendering HTTP `404`). Editing the source leaves issued snapshots intact. Interactive shared actions (such as event bookings) resolve capacity against one canonical server-side event ledger.
7. **Honest seeds & real execution:** Start private workspaces clean and inviting (up to 3 tappable suggestions), never pre-filled with fabricated history. Never use `setTimeout` for fake latency, fake exit codes, or simulated results.

## 3. Native Lockfiles, Clean Builds & Verification Chain

- Run `./exact.mjs forma check .`, `./exact.mjs contract build app.contract`, `./exact.mjs test web`, and `./exact.mjs verify web` until `0` errors and `0` findings.
- Run `bun run typecheck` and backend lint (`0` errors, `0` warnings).
- **Mandatory native lockfile & clean-build gate (P0):** Whenever `app.json` adds or changes native capabilities (such as `@exact/purchases` or media modules) for an APK target, run **`./exact.mjs android --write-locks --no-install`** from `apps/apps`, review and commit both `gradle.lockfile` and `gradle-verification.xml`, and verify a clean build passes with lock-writing disabled. Similarly verify a clean desktop build (`./exact.mjs mac` / target equivalent) after pruning unused template native modules.
- If using `@exact/shader` on Linux CI, include a `before_build` preparation script when the runner lacks the wasm target or bindgen tool.

## 4. Ship Cleanly (Previews / PRs & Production Deploy Proof)

Follow `disposabl-cicd` for environment and platform rules:

### Previews / Pull Requests (Exploration & Fixes)

- **PR and preview are interchangeable.** Automatically create a git worktree and branch from `origin/main`, push, and open a same-repository pull request.
- GitHub Actions (`deploy.yml`) automatically builds and deploys enabled **Web, API, and MCP** preview targets and syncs live status and URLs (`<appSlug>-<branchSlug>-<number>`) to Disposabl's `previews` database with no manual `disposabl previews create` or cold local web build required. Read the live preview URL with `disposabl previews get --previewSlug <appSlug>-<branchSlug>-<number>` (or `previews_internal_get`).

- Exercise the deployed preview and attach evidence for the current revision with [disposabl-verify-preview](../disposabl-verify-preview/SKILL.md).

### Production (`main`) and TestFlight

- Merge or push to `main` to trigger GitHub Actions production deploys for Web, API, and MCP, native builds for enabled Android, iOS, macOS, Linux, and Windows packages, and agent-plugin publishing — all synced automatically to Disposabl's production database via `DISPOSABL_PUBLISH_KEY`.
- Internal TestFlight requires a paid Apple Developer Program team connected in Disposabl, an App Store Connect app record for the bundle ID, the app's signing capabilities, and an internal tester group. Each new production iOS IPA is built with Xcode on macOS, signed with Apple Distribution and an App Store profile, and uploaded to the internal group. Verify that Apple processed the expected bundle ID, version, and build and that the group can test it. [Exact's iOS CI recipe](https://exact.expo.dev/reference/developer/run-an-app-from-a-terminal-on-macos#build-an-ios-app-on-a-ci-machine)

After merging or pushing to `main`, verify the full 4-step deploy chain succeeded for the exact pushed revision:
1. `generate:platforms` (with `web` enabled)
2. Backend cloud deploy
3. `exact web-build` (with `CONVEX_ORIGIN` and `CONVEX_SITE_ORIGIN` in `app.json` `env`)
4. `static-hosting upload`

Then verify from outside:
- Cold-open the deployed public root, verify raw SSR HTML contains `<meta property="og:image">` resolving to HTTP `200` (`1200×630`), open a newly created share URL (`200` with sender's marker), and open a missing slug (`404`).
- For every advertised APK or IPA, download the actual published release artifact for the reviewed revision, record its URL and SHA-256 digest, inspect its package/bundle identity, install it on a clean target, cold-launch it, and complete one product-specific action (rejecting any starter fallback shell such as `TemplateBase`).
