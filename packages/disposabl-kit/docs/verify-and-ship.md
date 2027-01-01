# Verify, Test & Ship

_Run only verification matching the surfaces you changed — use Disposabl Canvas in your worktree for UI changes, and skip browsers/screenshots for docs or backend-only PRs._

## 1. Affected-Surface Verification Matrix

| What changed | Proof mode | What to run (and skip) |
| --- | --- | --- |
| **Docs, copy, comments, chores** | `checks_only` | `bun run check`, `bun run lint`, `bun run build`. **Skip browsers, Canvas, E2E, and video.** |
| **Backend, Convex, state machines, CLI, MCP, webhooks** | `behavioral` | `bun run check`, `bun run lint`, unit/integration tests (`convex-test`, CLI/HTTP round-trip). For `fix:` PRs, confirm regression test fails on base and passes on head. **Skip UI capture.** |
| **Brand-new app or route/feature** | `after_only` | Checks + **After-only** Canvas verification/comment loop across enabled `disposabl.json` targets (`web-desktop`, `web-mobile`, plus `ios`, `ios-duo`, `android`, `macos` when enabled) + `e2e` where configured. |
| **Web-only UI (`*.web.tsx`, `*.web.css`, `/docs`, `/pricing`)** | `before_after` | `one check` (web), `one verify --fps --json`, Canvas (`web-desktop`, `web-mobile`, `light` + `dark`, changed `--route`s with `interact` + subagent comment/fix loop), and Web `e2e`. **Skip native simulators & macOS.** |
| **Single-OS native UI (`*.ios.tsx`, `*.android.tsx`, `*.macos.tsx`)** | `before_after` | `one check --target <os>` + Canvas on **that OS only** (`ios`/`ios-duo`, `android`, or `macos` on Apple Silicon Macs — auto-skipped on Linux) with subagent comment/fix loop. |
| **Shared UI (`apps/app/components/*`, `globals.css`, `(tabs)`)** | `before_after` | `one check` (all `disposabl.json` targets), `one verify --fps --json`, Canvas (all enabled targets in `light` + `dark` with `interact` + subagent comment/fix loop), and `e2e`. |
| **3D / Game (`one/game`, shaders)** | `after_only` or `before_after` | `one check` (all targets), simulation tests (`bun test ./tests/`), `one verify --fps --json`. Verify playable WebGPU visuals & FPS when Web is playable, or Web landing page on Canvas when mobile-targeted. On `ios`/`android`, test live gameplay on Canvas (macOS renders live WebGPU 3D; on headless Linux/cloud Canvas without GPU, also test a built `.app`/`.apk`). |

## 2. Static, Build & Web Audit Commands

Treat `disposabl.json`'s `platforms` array as source of truth:

```sh
(cd apps/app && one check && one check --target ios && one check --target android && one check --target macos)
bun run check && bun run lint && bun run build
(cd apps/app && one verify --fps --json)
```

- Pass explicit paths to Bun (`bun test ./tests/` — bare `tests` is a substring filter). Keep `bun:test` unit/simulation files in root `tests/` (not `apps/app/`, where `tsconfig.json` sets `"types": []`).
- In `apps/app/tests/*.one.test.ts`, `one/test` locators (`getByRole`, `getByText`) accept `string` only (not `RegExp`). Check `one verify --fps --json` for zero overflows, zero 200%-text clipping, zero unnamed controls, and `<= 10%` slow frames.

## 3. Local Zero-Key E2E (`e2e-inc/e2e`, When Configured)

When a repo has `e2e.config.ts`, write `*.e2e.ts` journeys (`screen.getByRole`, `expect(...)`, `expect(screen).toHaveScreenshot(...)`) and run:

```sh
E2E_TELEMETRY_DISABLED=1 bun run test:e2e   # or E2E_TELEMETRY_DISABLED=1 bunx e2e run
```

Run `bunx e2e guide` for locator/config docs; use `defineService` for external APIs without live keys; inspect `.e2e/results/<test>/trace.md` and `.e2e/report.html` + `video.webm` on failures. For live MCP sessions, register `e2e mcp` (`E2E_TELEMETRY_DISABLED=1`) in `.mcp.json`.

## 4. Disposabl Canvas (Worktree Studio, Screen Control & Comments)

**Disposabl Canvas** (`bunx disposabl-kit canvas` or `disposabl canvas`, also launched alongside web dev by `bun run dev`) scopes to your active git worktree — deterministic port (`8300–9199`), per-worktree state in `.disposabl/canvas/<appId>/{comments.json, session.json, instance.json}`, and shared content-addressed frame cache in `<git-common-dir>/disposabl-canvas/objects`.

### Targets & Discovery
- **Local Web (free):** `web-desktop` (`1440×900` landscape) and `web-mobile` (`390×844` portrait, `844×390` landscape) with DOM bounding boxes, `data-one-source` (`file:line`), and automatic `signed-out` / dev `signed-in` sessions (`internal.auth.mintCanvasSession` on `dev:`/`local:` Convex deployments).
- **Native macOS Desktop (Apple Silicon Macs only; auto-skipped on Linux/Windows):** `macos` (window size from `routes/_desktop.ts`), building once per fingerprint via `one build --target macos` and capturing light/dark AppKit frames via `one test --target macos` (supports comment pinning; static screenshots). Direct build/test: `one build --target macos --outdir ./build-macos` and `one test --target macos --app ./build-macos/macos/*.app`.
- **Native Mobile Simulators (zero local Xcode/KVM):** `ios`, `ios-duo` (`closed`/`open`/`laptop`), and `android`. Auto-unlocked in cloud sandboxes; from laptops auto-attaches for free when a sandbox is running (pass `--connect` or `disposabl canvas start` to boot; manage with `disposabl canvas start|status|heartbeat|stop|url`). Headless Web Chromium misses native overlaps, iPadOS floating top-tab collisions, and native control clipping — always verify native targets on Canvas when `ios` or `android` changes.
- **Dynamic `[id]` routes:** Static routes come from `routes/` and `routes.d.ts`. Add concrete URLs under `"canvas": { "routes": ["/items/demo-1"] }` in `disposabl.json` or pass `--route` to `sync`/`view`/`interact` (native targets navigate via `--steps` actions like `tap-text`).

### Never Block on Long-Lived Servers
- **Canvas:** Always start detached with `--no-open --detach` (exits once `/api/health` is ready).
- **Dev servers (`bun run dev`, `one dev`, `convex dev`):** Never run in a blocking shell call. Launch asynchronously via `nohup <cmd> </dev/null >/tmp/<name>.log 2>&1 &`, read the bound URL/port from `/tmp/<name>.log`, and poll in a bounded loop until ready.
- **Flags & loopback security:** Configure Canvas via CLI flags (`--no-canvas`, `--no-open`, `--detach`, `--dev-port <p>`, `--port <p>`), not custom env vars. The board binds `127.0.0.1` with a per-instance `X-Canvas-Token` (`0o600` in `.disposabl/canvas/<appId>/instance.json`); use the CLI commands which handle auth automatically.

### Canvas CLI Commands (Single Source of Truth)

```sh
# 1. Start or reuse the worktree Canvas board asynchronously
bunx disposabl-kit canvas open --no-open --detach   # or `disposabl canvas open --no-open --detach`

# 2. Sync only changed screens (returns `objectsDir`, `framePath`, `nodesPath`)
bunx disposabl-kit canvas sync --route /,/pricing --target web-desktop,web-mobile --theme light,dark --fresh --json
# Add `--connect` to boot/attach cloud mobile simulators when `ios`/`android` changed:
bunx disposabl-kit canvas sync --route / --target ios,ios-duo,android --theme light,dark --fresh --connect --json

# 3. Inspect board state, active view, frame paths, and open comments
bunx disposabl-kit canvas status --json

# 4. Control the live board view (switches target/theme/route/live iframe)
bunx disposabl-kit canvas view --route /pricing --target web-mobile --theme dark --live

# 5. Drive interactions & assert open/closed states (add `--session signed-in` for auth-gated routes)
bunx disposabl-kit canvas interact --route /pricing --target web-mobile --theme dark \
  --steps '[{"action":"click","role":"tab","name":"Annual"},{"action":"assert","text":"Save 20%"}]' --json
# Mobile actions (tap-text, tap, swipe, type, key, posture, theme, errors, describe, wait):
bunx disposabl-kit canvas interact --target ios --theme dark \
  --steps '[{"action":"tap-text","text":"Settings"},{"action":"errors"}]' --json

# 6. Pin defects onto Canvas (file-locked for parallel subagents & humans)
bunx disposabl-kit canvas comments add --route /pricing --target web-mobile --theme dark \
  --selector "button.upgrade" --label "Upgrade" --source "apps/app/components/PaymentsPanel.tsx:84" \
  --state "Billing dropdown open" --x 0.5 --y 0.78 --author agent \
  --body "CTA clips at 390px dark mode; switch to min-h-11 and remove truncate."

# 7. Export prioritized open comments for a fixer subagent
bunx disposabl-kit canvas comments --open --prompt
bunx disposabl-kit canvas comments --open --json

# 8. Re-sync/re-interact, visually verify fresh `framePath` PNGs, then resolve
bunx disposabl-kit canvas comments resolve <id> --note "Removed truncate and verified 390x844 dark frame."

# 9. Stop the local Canvas board before worktree cleanup
bunx disposabl-kit canvas stop   # or `disposabl canvas stop --local`
```

### Interactive QA & Comment-Resolution Loop
- **Visual criteria:** Inspect rendered `framePath` PNGs (`read_file`/`view_image`) + `nodesPath` against [design-craft.md](./design-craft.md#6-visual--interactive-ship-audit-pass--revise).
- **Open & closed states:** Actively exercise dropdowns, menus, popovers, selects, dialogs, sheets, drawers, collapsibles, tabs, and forms via `canvas interact` (or double-click a screen in live mode, switch to **Comment** without dismissing the overlay, and tag with `--state`).
- **Comment → Fix → Re-shoot → Resolve:** Re-run `canvas sync --fresh` / `canvas interact` and visually inspect the new `framePath` PNGs before resolving comments.
- **Browser bridge (`window.__disposablCanvas`):** `setView`, `focusScreen`, `openLive`, `exitLive`, `getNodes`, `interact`, `refresh`, and comment CRUD (`getComments`, `getPrompt`, `addComment`, `editComment`, `resolveComment`, `reopenComment`, `deleteComment`).

## 5. Customer `CHANGELOG.md` & Kit CLI

- **User-facing changes only:** Add a short plain-English entry under today's `## YYYY-MM-DD` heading at the top of `CHANGELOG.md` (optional `Platforms: iOS, Android, Mac, Web`; developer tags `API, MCP, CLI, SDK` stay behind the Developer switch / `/changelog-full`). Lead with user benefit; zero code identifiers, backticks, file paths, or package versions.
- **Skip `CHANGELOG.md`** on internal PRs (`chore:`, `ci:`, `refactor:`, `docs:`, `test:`, or `skip-changelog` label).
- **Kit CLI:** Run `bunx disposabl-kit --help` (or `npx disposabl-kit --help`) for all available subcommands.
- **Kit/platform bug or RFC?** File via `disposabl feedback report` — see [starter-services.md](./starter-services.md#reporting-bugs-improvements-feature-requests--rfcs).
