---
name: disposabl-build-app
description: Core engineering spine for building, verifying, and shipping Disposabl apps and native GPU games on Exact and Convex across web, mobile, desktop, API, CLI, SDK, MCP, and agent-plugin targets.
---

# Disposabl Build App — Engineering & Delivery Spine

Read only the companion skills relevant to your task:
- `disposabl-studio` — creative direction, `.exact/startup-plan.md`, and disciplined build passes.
- `disposabl-taste-brand` — visual craft, Hero H1 scale, Apple Liquid Glass vs. Android Material 3 parity, motion, and `app.forma`.
- `disposabl-product-craft` — domain topologies, mobile-safe file/media APIs, starter-inherited Settings, leak ban, and native chrome.
- `disposabl-pricing-monetization` — plain pricing, enforced plan bullets, and honest native/web purchases.
- `disposabl-gtm-growth` — front door, single share moment, SSR OG proof, and off-screen launch kit.
- `disposabl-game-studio` — mandatory for games (native GPU engine, Rapier 3D physics, PBR, split touch, 8 invariants).
- `disposabl-visual-qa` — zero-disturbance flow tests, Clarity Meter, real iOS/Android audits, and fresh-context grading.
- `disposabl-cicd` — local dev + optional cloud emulators (`disposabl devices`), first push to `main`, preview PRs, lite council review, and `app.live` gating.
- `disposabl-verify-preview` — 5–30s embedded PR verification video across every affected platform.
- `disposabl-changelog` — conflict-free `.changelog/*.md` fragments statically pre-rendered at `/changelog`.
- `disposabl-feedback` & `disposabl-triage` — autonomous/human bug reporting and issue-to-preview triage.

## 1. Platform Matrix

- Synchronize `disposabl.json` and `apps/apps/app.json` (`name`, `short_name`, `app.name`, `platforms`).
- Enabled developer targets (`api`, `cli`, `typescript-sdk`, `mcp`, plugins) belong on `/developers` (linked from footer) for consumer apps — never cluttering `/` or the primary workspace.
- Native mobile and desktop apps boot straight into the app shell, never a web marketing landing page.
- Build games with `disposabl-game-studio` from minute one — never SVG/Canvas 2D web mockups.

## 2. R0 — Clean Starter, Ownership, Zero Extra Env Vars & Optimistic Spine

1. **Remove starter boilerplate (preserve feedback & Settings):** Delete demo counters/todos, **keep** `feedback.ts`, `feedbackNode.ts`, `FeedbackSheet`, and the starter's native `/settings` modal (wired with `×` / `ⓘ` info popover, stable Account card, Account Deletion purge, Preferences, and conditional Billing guard). Prune unused template native modules so clean desktop builds pass.
2. **Zero unnecessary env vars:** Reuse already-provisioned infrastructure (GitHub App installation, Convex deployment URLs, `DISPOSABL_PUBLISH_KEY`, Convex AI Gateway, sensible defaults). Never invent manual config env vars that users have to manage.
3. **Real brand icon & OG card:** Replace `apps/apps/assets/icon.png` with an original **1024×1024 opaque RGB PNG** (`colorType=2`, no alpha; separate opaque `icon-dark.png` for dark mode) and a `1200×630` `og-share.png` with verified non-blank pixel variance. Commit before first push (OTAs cannot replace OS launcher icons).
4. **Server-enforced workspace ownership (P0):**
   - Signed-in: derive owner from server auth identity; await session commit before unlocking writes.
   - Anonymous: generate a high-entropy opaque credential per browser profile, persist across reloads, and resolve its digest to a `workspaceId` on the server — never share `"default"` or trust a public workspace ID.
   - Scope every private table with `workspaceId` + `by_workspace` index and verify ownership on every read/mutation by ID.
   - Give the web app a persistent workspace route (e.g. `/app`) so reload never bounces users back to marketing, and keep `live()` subscriptions alive while modals/Settings open.
5. **Optimistic writes & zero loading wipes (P0):**
   - Use Exact `refreshes` + `overlay` (`export const overlay: Overlay = ...` in `app.ts`) for immediate frame-0 feedback on reversible writes. **Never call `Date.now()` or `Math.random()` inside Exact data sources or `overlay()`** (native iOS/Android bake rejects both — use `crypto.randomUUID()` and pure/argument timestamps). Guard cumulative delta writes so `w.keep()` never double-counts once the server snapshot catches up.
   - Never blank loaded views to `"Loading..."` during refetches or saves; for embedded iframes/dashboards, show a calm branded loader that cross-fades only after paint/handshake settles.
   - Capacity-bounded actions, purchases, and account deletion confirm only after server confirmation.
6. **Immutable public shares (P0):** Dedicated `shares` table with `.index("by_slug", ["slug"])`, allowlisted public snapshot, frozen media, and `getShareBySlug` returning the snapshot or literal `null` (`404`). Live shared actions (e.g. bookings) resolve against one canonical server ledger.
7. **Honest seeds & real execution:** Start private workspaces clean and inviting (≤ 3 tappable suggestions), never pre-filled with fabricated history or `setTimeout` theater.

## 3. Local Verification & Native Lockfiles

- Run `./exact.mjs forma check .`, `./exact.mjs contract build app.contract`, `./exact.mjs test web`, `./exact.mjs verify web`, `bun run typecheck`, and backend lint (`0` errors, `0` warnings).
- Update affected preview E2E specs before pushing UI changes, and run one real CLI invocation when CLI/OpenAPI endpoints change.
- **Android lockfile gate:** Whenever `app.json` adds/changes native capabilities for Android, run `./exact.mjs android --write-locks --no-install` from `apps/apps`, commit `gradle.lockfile` + `gradle-verification.xml`, and verify a clean build passes with lock-writing disabled.

## 4. Ship Cleanly

Follow [disposabl-cicd](../disposabl-cicd/SKILL.md):
- **First push (no published code yet):** Push directly to `main` so production hosting, backend, OTA keys, and native bases provision immediately.
- **Every subsequent change:** Open a same-repo Preview PR from an isolated worktree, attach a 5–30s verification video ([disposabl-verify-preview](../disposabl-verify-preview/SKILL.md)), auto-publish low-impact PRs, and run a lite multi-agent council + `app.live` gate for high-impact PRs.
- **Production verification (initial publish / hosting or native changes):** Confirm `generate:platforms` → backend deploy → `exact web-build` → `static-hosting upload`, verify live SSR `<meta property="og:image">` (`200`, `1200×630`), live share (`200`), and missing slug (`404`). For advertised APK/IPA/TestFlight builds, install and smoke-test the actual published binary.
