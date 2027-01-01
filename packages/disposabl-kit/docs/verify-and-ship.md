# Verify, Test & Ship

_Run only the verification that matches the surfaces you actually changed — use Disposabl Canvas in your worktree to control, test, verify, comment, and polish UI changes across Web and Mobile, and never waste time capturing UI screenshots/videos for docs or backend-only PRs._

## 1. Affected-Surface Verification Matrix (Pick Your Row First)

| What changed | Proof mode | What to run (and what to skip) |
| --- | --- | --- |
| **Docs, copy, comments, internal chores** | `checks_only` | `bun run check`, `bun run lint`, `bun run build` (validates docs/links). **Skip browsers, Disposabl Canvas, E2E, and video.** |
| **Backend, Convex, state machines, CLI, MCP, webhooks** | `behavioral` | `bun run check`, `bun run lint`, backend/unit tests (`convex-test`, CLI/HTTP round-trip). For `fix:` PRs, verify new regression test fails on base and passes on head. **Skip UI Before/After video.** |
| **Brand-new app or brand-new route/feature** | `after_only` | Run checks + **After-only** Disposabl Canvas verification/comment loop across enabled targets in `disposabl.json` (`web-desktop`, `web-mobile`, plus `ios`, `ios-duo`, `android` when enabled) + local `e2e` where configured. **No Before capture** (nothing existed before). |
| **Web-only UI (`*.web.tsx`, `*.web.css`, `/docs`, `/pricing`)** | `before_after` | `one check` (web), `one verify --fps --json`, **Disposabl Canvas** (`web-desktop` + `web-mobile`, `light` + `dark`, scoped to changed `--route`s with `interact` + subagent comment/fix loop), and Web `e2e` where configured. **Skip mobile simulators & macOS.** |
| **Single-OS native UI (`*.ios.tsx`, `*.android.tsx`, `*.macos.tsx`)** | `before_after` | `one check --target <os>` + verify on **that OS only** (Disposabl Canvas `ios`/`ios-duo` + `ios-ipad-11` for iOS, `android` for Android, Disposabl Canvas `macos` on Apple Silicon macOS — skipped automatically on Linux/Ubuntu — for macOS) with subagent comment/fix loop. |
| **Shared UI (`apps/app/components/*`, `globals.css`, `(tabs)`)** | `before_after` | `one check` (all `disposabl.json` targets), `one verify --fps --json`, **Disposabl Canvas** (`web-desktop`, `web-mobile`, `macos` on Apple Silicon macOS when enabled, `ios`, `ios-duo`, `android` — plus `ios-ipad-11` when tablet/tab layout changes — in `light` + `dark` with `interact` + subagent comment/fix loop), and `e2e` where configured. |
| **3D / Game (`one/game`, shaders)** | `after_only` or `before_after` | `one check` (all targets), deterministic simulation tests (`bun test ./tests/`), `one verify --fps --json`. **Web check:** verify WebGPU Chromium visuals & FPS whenever Web ships playable gameplay (web-only games or explicitly requested web builds), or verify the Web **landing page** on Disposabl Canvas (`web-desktop` + `web-mobile`, `light` + `dark`) when Web is a marketing page for a mobile game. **Mobile check (`ios`/`android`):** test mobile UI/HUD and live 3D gameplay on **Disposabl Canvas** (`ios`/`android` slots — macOS Disposabl Canvas renders live WebGPU `one/game` 3D worlds directly), and run a built `.app`/`.apk` gameplay pass on the affected target when running on headless Linux/cloud Canvas without GPU so the 3D engine is actually exercised. |

## 2. Core Static, Build & Web Audit Commands

Treat `disposabl.json`'s `platforms` array as the source of truth:

```sh
(cd apps/app && one check && one check --target ios && one check --target android && one check --target macos)
bun run check && bun run lint && bun run build
(cd apps/app && one verify --fps --json)
```

- Run explicit test paths with Bun (`bun test ./tests/` — bare `tests` is a substring filter). Keep `bun:test` unit/simulation files in root `tests/` (not `apps/app/`, where `apps/app/tsconfig.json` sets `"types": []`).
- In `apps/app/tests/*.one.test.ts`, `one/test` locators (`getByRole`, `getByText`) accept `string` only (not `RegExp`). Always inspect `one verify --fps --json` for zero overflows, zero 200%-text clipping (avoid `leading-none` + `truncate` and allow compact button rows to `flex-wrap`), zero unnamed controls, and `<= 10%` slow frames.

## 3. Local Zero-Key E2E Testing (`e2e-inc/e2e`, When Configured)

When a repository includes `e2e` (`e2e.config.ts`), use it for real end-to-end user-journey assertions, visual screenshot diffs, and step-linked HTML/video reports — with **zero paid cloud accounts or extra API keys**:

- **Deterministic CLI / bash runs (local & hosted cloud agents):** Write concise critical `*.e2e.ts` tests with exact locators (`screen.getByRole`, `expect(...)`, `expect(screen).toHaveScreenshot(...)`) and run `E2E_TELEMETRY_DISABLED=1 bun run test:e2e` (or `E2E_TELEMETRY_DISABLED=1 bunx e2e run`; `bunx e2e guide` prints full locator/config reference). Use `defineService` (and local API emulators such as `emulate` for GitHub, Stripe, or Resend) when testing external-API flows without live keys. Inspect `.e2e/results/<test>/trace.md` on failure and `.e2e/report.html` + `video.webm` for step-linked screenshots and video.
- **Live interactive sessions (local MCP clients):** Register `e2e mcp` (with `E2E_TELEMETRY_DISABLED=1`) in `.mcp.json` to drive live `open_session`, `call`, and `close_session` browser workflows.

## 4. Disposabl Canvas (Worktree Studio, Screen Control, Comments & Mobile Simulators) & macOS

**Disposabl Canvas** is the primary multi-platform studio built into `@disposabl/kit` (`disposabl canvas` or `bunx disposabl-kit canvas`, also launched automatically alongside the web app by `bun run dev`). It scopes automatically to your active git worktree — each worktree gets a deterministic board port (`8300–9199`), per-worktree state in `.disposabl/canvas/<appId>/{comments.json, session.json, instance.json}`, and a shared content-addressed frame/node cache across worktrees in `<git-common-dir>/disposabl-canvas/objects`.

### Targets & Screen Discovery

- **Built-in Canvas Studio targets** (auto-selected from `disposabl.json` `platforms`):
  - **Local Web (always free, zero setup):** `web-desktop` (`1440×900`, `landscape`) and `web-mobile` (`390×844` `portrait`, `844×390` `landscape`), captured with DOM bounding boxes and One's `data-one-source` (`file:line`) metadata, supporting both `signed-out` and automatic dev `signed-in` sessions (automatically creates/reuses a synthetic dev Canvas user via `internal.auth.mintCanvasSession` on `dev:`/`local:` Convex deployments with zero manual sign-in popups).
  - **Native macOS Desktop (Apple Silicon macOS hosts only, skipped automatically on Linux/Ubuntu/Windows):** `macos` (`landscape`, window size from `routes/_desktop.ts` when configured). Enabled automatically when `disposabl.json` includes `"macos"` and Canvas runs on an Apple Silicon Mac; builds the native `.app` bundle once per fingerprint via `one build --target macos` and captures light/dark native AppKit screenshots across routes via `one test --target macos` (supports Canvas comment pinning and fix loops; static screenshots only without live simulation).
  - **Native Mobile Simulators (zero Xcode / Android KVM):** `ios` (`iphone-17-pro`), `ios-duo` (`iphone-duo` `closed`/`open`/`laptop`), and `android` (`pixel-10`). Automatically unlocked inside cloud sandboxes, and from laptops automatically attaches for free when a cloud sandbox is already running (never boots or bills on passive status probes; pass `--connect` or run `disposabl canvas start` to boot one).
- **Never block on long-lived servers (always detach / run asynchronously):** Never launch foreground servers (`canvas open`, `bun run dev`, `one dev`, `convex dev`, `disposabl-canvas serve`) as blocking shell commands. Start Canvas with `--no-open --detach` (returns immediately once `/api/health` is ready; fall back to `nohup` on older `@disposabl/kit <= 1.29.1` lacking `--detach`), and start dev or simulator servers asynchronously with `nohup <cmd> </dev/null >/tmp/<name>.log 2>&1 &`, then discover the actual bound URL/port from `/tmp/<name>.log` (since dev servers pick a free port if `:3000` is occupied) and poll that URL in a bounded loop until ready (inspecting `/tmp/<name>.log` if the deadline expires).
- **Zero custom env vars & loopback token security:** Canvas reads zero custom environment variables — use CLI flags (`bun run dev --no-canvas` / `--no-open`, `disposabl canvas open --no-open --detach`, `--dev-port <p>`, `--port <p>`). The local board binds `127.0.0.1` by default and enforces a per-instance `X-Canvas-Token` (stored `0o600` in `.disposabl/canvas/<appId>/instance.json`) plus Host/Origin checks to block cross-port CSRF; prefer the `disposabl canvas` CLI commands which handle the token automatically.
- **Dynamic `[id]` routes:** Static routes are discovered automatically from `routes/` and `routes.d.ts`. Add concrete sample URLs under `"canvas": { "routes": ["/items/demo-1"] }` in `disposabl.json` or pass `--route /items/demo-1` directly to `sync` / `view` / `interact` (native mobile targets navigate via `--steps` actions such as `tap-text` rather than web URL routes).

### Controlling Screens, Testing & Subagent Comment Loop

```sh
# 1. Start (or reuse) the worktree Canvas board asynchronously without blocking or opening a tab
bunx disposabl-kit canvas open --no-open --detach   # or `disposabl canvas open --no-open --detach`
# If starting the app dev server manually from a non-interactive shell, run it detached too:
# nohup bun run dev:web </dev/null >/tmp/app-dev.log 2>&1 &

# 2. Sync ONLY the screens where changes took place (returns `objectsDir`, `framePath`, `nodesPath`)
bunx disposabl-kit canvas sync --route /,/pricing --target web-desktop,web-mobile --theme light,dark --fresh --json
# Include `--connect` to boot/attach cloud mobile simulators if `ios`/`android` changed:
bunx disposabl-kit canvas sync --route / --target ios,ios-duo,android --theme light,dark --fresh --connect --json

# 3. Inspect board state, active view, frame paths, and open comments
bunx disposabl-kit canvas status --json   # (`disposabl canvas status --local --json` once CLI forwards it)

# 4. Control the live Canvas board view (switches target/theme/route/live iframe in real time)
bunx disposabl-kit canvas view --route /pricing --target web-mobile --theme dark --live

# 5. Drive & test interactions on a changed screen (clicks, fills, assertions, overflowX, console/page errors, fresh screenshot)
bunx disposabl-kit canvas interact --route /pricing --target web-mobile --theme dark \
  --steps '[{"action":"click","role":"tab","name":"Annual"},{"action":"assert","text":"Save 20%"}]' --json
# Mobile simulator actions (tap-text, tap, swipe, type, key, posture, theme, errors, describe, wait):
bunx disposabl-kit canvas interact --target ios --theme dark \
  --steps '[{"action":"tap-text","text":"Settings"},{"action":"errors"}]' --json

# 6. Pin defects directly onto Canvas (file-locked so parallel verification subagents & humans write safely)
bunx disposabl-kit canvas comments add --route /pricing --target web-mobile --theme dark \
  --selector "button.upgrade" --label "Upgrade" --source "apps/app/components/PaymentsPanel.tsx:84" \
  --state "Billing dropdown open" --x 0.5 --y 0.78 --author agent \
  --body "CTA clips at 390px dark mode; switch to min-h-11 and remove truncate."

# 7. Export all open comments as a prioritized fix prompt for a dedicated fixer subagent
bunx disposabl-kit canvas comments --open --prompt
bunx disposabl-kit canvas comments --open --json

# 8. After fixing code, re-sync, visually verify the fresh `framePath`, and resolve each comment
bunx disposabl-kit canvas comments resolve <id> --note "Removed truncate and verified fresh 390x844 dark frame."

# 9. Stop the local Canvas board before cleaning up the worktree
bunx disposabl-kit canvas stop   # or `disposabl canvas stop --local`
```

- **Interactive open/closed state QA (never static resting screenshots alone):** On both Web and Disposabl Canvas live interactive mode, actively exercise every affected stateful control — open and close dropdowns, menus, popovers, selects, dialogs, sheets, drawers, collapsibles, tabs, and forms — inspecting **open**, **transitioning**, and **closed** states (checking clipping, overflow, z-index/backdrop collisions, alignment, focus return, and Escape/outside-click dismissal). In Disposabl Canvas, double-click a screen to enter live mode, interact to reproduce the state, switch to **Comment** (keeps the live frame mounted without dismissing open dropdowns/modals) to pin defects with their `interactionState` (`--state`), fix them, and re-verify both open and closed states before resolving the comment.
- **Browser control bridge (`window.__disposablCanvas`):** When driving the Canvas UI directly in a browser, use `setView({ target, theme, orientation, sessionId, tool, route, live })`, `focusScreen(route)`, `openLive(route)`, `exitLive()`, `getNodes(route)` (returns `selector`, `label`, `source`, and `xPct`/`yPct`), `interact(opts)`, `refresh(fresh)`, and full comment CRUD (`getComments`, `getPrompt`, `addComment`, `editComment`, `resolveComment`, `reopenComment`, `deleteComment`).
- **Cloud mobile sandbox & 10-device native runtime (`ios-ipad-11`, full slot sweeps & MP4 recording):**
  - Headless Web Chromium does **not** catch native iOS/Android layout overlaps, iPadOS floating top-tab collisions, missing native `<Stack.Header>`/`<Stack.Toolbar>` actions, or native input/select clipping — always verify native targets on Disposabl Canvas whenever `ios` or `android` is affected.
  - Manage the cloud mobile sandbox lifecycle directly with `disposabl canvas start|status|heartbeat|stop|url`.
  - Inside a cloud sandbox (`disposabl-canvas ...`) or on local macOS with the 10-device Canvas runtime installed (`nohup bun scripts/disposabl-canvas.ts serve --no-open </dev/null >/tmp/disposabl-canvas.log 2>&1 &`), you can also drive all 10 slots (`ios-17-pro`, `ios-16`, `ios-se`, `ios-ipad-11`, `and-pixel-10`, `and-pixel-8-3btn`, `and-s24`, `and-s24-ultra`, `ios-duo-closed`, `ios-duo-book`) directly — including `ios-ipad-11` iPad checks, `do tap-text "<Tab>" --first` (`--first` avoids duplicate matches on iOS Liquid Glass floating tab lenses), `ios-duo-book device posture open`, `--slots all get errors 5`, `capture --dir /tmp/qa --fresh`, and `record ios-17-pro --output /tmp/demo.mp4`. On macOS, Disposabl Canvas launches Metal WebGPU Chromium so `one/game` 3D scenes render live inside mobile slots.
- **macOS Desktop:** `one check --target macos` runs on Linux and macOS. On an Apple Silicon Mac with Xcode, Disposabl Canvas automatically includes `macos` when `disposabl.json` lists `"macos"` (capture directly with `bunx disposabl-kit canvas sync --target macos --theme light,dark --fresh --json` and pin comments with `--target macos`), while Linux/Ubuntu hosts skip `macos` automatically. You can also run `one build --target macos --outdir ./build-macos` and `one test --target macos --app ./build-macos/macos/*.app` directly.

## 5. Visual Hill-Climb, Before/After Proof v2 & Customer `CHANGELOG.md`

- **Never ship UI blind — Multi-device 9-point audit + Canvas comment/re-capture loop:** Before delivery on any UI change, have fresh verification subagents capture and visually inspect actual rendered **Disposabl Canvas** screenshots (`framePath` via `view_image`/`read_file`) in **light + dark** (and `signed-in` where auth-gated) for each affected surface in §1 — **`web-desktop` (`1440×900`) and `web-mobile` (`390×844`)** (plus tablet `~768×1024` / `ios-ipad-11` when responsive/iPad layout changes) whenever Web UI changed, and applicable **native mobile targets** (`ios`, `ios-duo`, `android`) whenever mobile UI changed — against both the `Floor → Reflex → Finish` gate in [design-craft.md](./design-craft.md) and these **9 visual checks**:
  1. **Corner radius:** scaled by component size, consistent per type, concentric when nested, not lazily uniform `rounded-full` everywhere (respecting native OS chrome such as iOS Liquid Glass and intentional brand shape systems).
  2. **Spacing & whitespace:** 4px rhythm, tighter inside groups than between, text comfortably inset from card edges, no large dead whitespace voids.
  3. **Alignment & icons:** strict axis/baseline alignment of headings, copy, icons, and buttons; consistent icon size, stroke weight, and text gap; indented nested menus.
  4. **Visual focal points:** one unmistakable focal point per section; weights restrained (not everything bold).
  5. **Decoration & depth:** no unearned AI-slop blue-purple glow gradients, no colored box behind every icon, no nested bordered cards, and clean, intentional depth/elevation free of muddy or heavy shadows.
  6. **Information density:** balanced density with varied proportions by importance (not uniform equal-sized card grids).
  7. **Color & states:** readable secondary text (`>= 4.5:1`), purposeful palette & accent usage, and non-color cues (icon/label/shape) for every state.
  8. **Multi-screen adaptation:** clean transitions across phone, tablet/iPad, foldable, and desktop with zero overflow (`overflowX: false`), clipping, or awkward empty gutters.
  9. **Product identity & zero boilerplate:** designed from the ground up for this domain (never inheriting starter `globals.css` palette/button or layout defaults out of inertia), consistent brand/typography/interaction voice, and real grounded content (no fabricated stats/features).
  - **Comment → Fix → Re-shoot → Resolve (never assume a code edit fixed the pixels):** Pin every visual or functional finding as a Disposabl Canvas comment (including interactive open/closed state defects with `--state` / `interactionState`, alongside what looks fake, generic, or misaligned in the fresh-subagent audit), run the dedicated comment-fixer subagent to address all open comments (human comments first), re-sync/re-interact to capture **fresh screenshots** (covering both open and closed states), inspect the updated `framePath` visually, and resolve every comment only once verified.
- **Proof v2 (`scripts/verify-proof.ts`, when present):**
  - Fast contact sheet: `bun scripts/verify-proof.ts --sheet --routes "/,<changed>" --viewports mobile,desktop` (add `--base origin/main` for side-by-side Before/After).
  - PR video & SHA-bound manifest: `bun scripts/verify-proof.ts --base origin/main --routes "/<changed>" --steps steps.json --preview-url "<url>" --pr <n> --summary "..." --post-pr`.
- **Customer `CHANGELOG.md` rules (user-facing changes only):**
  - Add a short plain-English entry under today's `## YYYY-MM-DD` heading at the top of `CHANGELOG.md` (optional single `Platforms: iOS, Android, Mac, Web` line; developer-only tags `API, MCP, CLI, SDK` stay hidden behind the Developer switch / `/changelog-full`).
  - Lead with user benefit; **zero** code identifiers, backticks, file paths, or internal package versions.
  - **Skip `CHANGELOG.md`** on internal PRs (`chore:`, `ci:`, `refactor:`, `docs:`, `test:` or `skip-changelog` label) — those already appear automatically on `/changelog-full`.
- **Kit CLI (`disposabl-kit`):** Run `disposabl-kit --help` for `canvas`, `changelog`, `static-docs`, `seo`, `build-mcp-apps`, `platforms`, `diagrams`, `plan-release`, `check-changelog`, `publish-ota`, `store-version`, `macos-build`, `proof-contract`, and `eslint-config`.
- **Kit or platform bug / RFC?** File it with `disposabl feedback report` — see [starter-services.md](./starter-services.md#reporting-bugs-improvements-feature-requests--rfcs).
