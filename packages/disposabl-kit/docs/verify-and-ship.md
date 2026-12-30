# Verify, Test & Ship

_Run only the verification that matches the surfaces you actually changed — never waste time recording Before/After UI videos for docs/backend PRs or unaffected platforms._

## 1. Affected-Surface Verification Matrix (Pick Your Row First)

| What changed | Proof mode | What to run (and what to skip) |
| --- | --- | --- |
| **Docs, copy, comments, internal chores** | `checks_only` | `bun run check`, `bun run lint`, `bun run build` (validates docs/links). **Skip browsers, Disposabl Canvas, E2E, and video.** |
| **Backend, Convex, state machines, CLI, MCP, webhooks** | `behavioral` | `bun run check`, `bun run lint`, backend/unit tests (`convex-test`, CLI/HTTP round-trip). For `fix:` PRs, verify new regression test fails on base and passes on head. **Skip UI Before/After video.** |
| **Brand-new app or brand-new route/feature** | `after_only` | Run checks + **After-only** E2E/visual capture across enabled platforms in `disposabl.json`. **No Before capture** (nothing existed before). |
| **Web-only UI (`*.web.tsx`, `*.web.css`, `/docs`, `/pricing`)** | `before_after` | `one check` (web), `one verify --fps --json`, Web E2E + Before/After browser screenshots across desktop, tablet, and phone on affected route(s) only. **Skip mobile/Canvas/macOS.** |
| **Single-OS native UI (`*.ios.tsx`, `*.android.tsx`, `*.macos.tsx`)** | `before_after` | `one check --target <os>` + verify on **that OS only** (Disposabl Canvas `ios-17-pro` for iOS, `and-pixel-10` for Android, local Mac build for macOS). |
| **Shared UI (`apps/app/components/*`, `globals.css`, `(tabs)`)** | `before_after` | `one check` (all `disposabl.json` targets), `one verify --fps --json`, Web E2E + Before/After visuals, **and** Disposabl Canvas (iOS + Android + Foldable Duo). |
| **3D / Game (`one/game`, shaders)** | `after_only` or `before_after` | `one check` (all targets), deterministic simulation tests (`bun test ./tests/`), `one verify --fps --json`. **Web check:** verify WebGPU Chromium visuals & FPS whenever Web ships playable gameplay (web-only games or explicitly requested web builds), or verify the Web **landing page** (desktop + mobile, light + dark) when Web is a marketing page for a mobile game. **Mobile check (`ios`/`android`):** test mobile UI/HUD and live 3D gameplay on **Disposabl Canvas** (`ios`/`android` slots — macOS Disposabl Canvas renders live WebGPU `one/game` 3D worlds directly), and run a built `.app`/`.apk` gameplay pass on the affected target when running on headless Linux/cloud Canvas without GPU so the 3D engine is actually exercised. |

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

## 4. Mobile & Desktop Runtime Verification (Disposabl Canvas & macOS)

- **iOS + Android + iPad + Foldable Duo (Disposabl Canvas — required for any app targeting `ios` or `android`):**
  - Headless Web Chromium does **not** catch native iOS/Android layout overlaps, iPadOS floating top-tab collisions, missing native `<Stack.Header>`/`<Stack.Toolbar>` actions, or native input/select clipping — always verify on Disposabl Canvas whenever `ios` or `android` is affected.
  - Runs 10 simulated devices (`ios-17-pro`, `ios-16`, `ios-se`, `ios-ipad-11`, `and-pixel-10`, `and-pixel-8-3btn`, `and-s24`, `and-s24-ultra`, `ios-duo-closed`, `ios-duo-book`) with zero Xcode or Android KVM:
    - **Cloud sandbox:** `disposabl-canvas status|load 3100|capture --dir /tmp/qa --fresh|record ios-17-pro --output /tmp/demo.mp4`
    - **Laptop → cloud sandbox:** `disposabl-kit canvas` (or `bun run dev`, which opens your website + Canvas automatically and attaches to running Disposabl sandboxes); manage cloud sandbox lifecycle directly with `disposabl canvas start|status|heartbeat|stop`
    - **Local macOS (with Disposabl Canvas runtime installed):** `bun scripts/disposabl-canvas.ts serve --no-open` → `load <port> --slots all` → `capture --dir /tmp/qa --fresh` → `stop`.
  - **Minimum native QA pass:** Load the running `one dev --port <port>` server (`--slots all|ios|android|duo|<id1,id2>`), visually inspect `ios-17-pro`, `and-pixel-10`, `ios-ipad-11`, and `ios-duo-book` in both light and dark (`settings --theme dark`), verify zero horizontal overflow at `390×844` and clean rendering of any edited native-backed `one/ui` controls (`Switch`, `Slider`, `Progress`, `Spinner`, `Tabs`, `Toggle`, `Select`, `DateField`, `AlertDialog`), tap through primary tabs (`do tap-text "<Tab>" --first` — `--first` avoids duplicate matches on iOS Liquid Glass floating tab lenses), toggle foldable posture (`ios-duo-book device posture open`), and confirm `--slots all get errors 5` reports zero runtime errors. On macOS, Disposabl Canvas launches Metal WebGPU Chromium so `one/game` 3D scenes render live inside iOS, Android, iPad, and Foldable slots.
- **macOS Desktop:** `one check --target macos` runs on Linux and macOS. On an Apple Silicon Mac with Xcode, verify live with `one build --target macos --outdir ./build-macos` and `one test --target macos --app ./build-macos/*.app`.

## 5. Visual Hill-Climb, Before/After Proof v2 & Customer `CHANGELOG.md`

- **Never ship UI blind — Multi-device 9-point audit + re-capture loop:** Before delivery on any UI change, capture and inspect actual rendered screenshots in **light + dark** (where themed) via `view_image` / `read_file` for each affected surface in §1 — **desktop (`~1440×900`), tablet (`~768×1024`), and phone (`~390×844`)** in a real browser whenever Web UI changed, and the applicable **Disposabl Canvas** slots for affected enabled mobile OSes (`ios-17-pro`, `ios-ipad-11`, `ios-duo-book` for iOS; `and-pixel-10` for Android; full set when shared UI affects both) — against both the `Floor → Reflex → Finish` gate in [design-craft.md](./design-craft.md) and these **9 visual checks**:
  1. **Corner radius:** scaled by component size, consistent per type, concentric when nested, not lazily uniform `rounded-full` everywhere (respecting native OS chrome such as iOS Liquid Glass and intentional brand shape systems).
  2. **Spacing & whitespace:** 4px rhythm, tighter inside groups than between, text comfortably inset from card edges, no large dead whitespace voids.
  3. **Alignment & icons:** strict axis/baseline alignment of headings, copy, icons, and buttons; consistent icon size, stroke weight, and text gap; indented nested menus.
  4. **Visual focal points:** one unmistakable focal point per section; weights restrained (not everything bold).
  5. **Decoration & depth:** no unearned AI-slop blue-purple glow gradients, no colored box behind every icon, no nested bordered cards, and clean, intentional depth/elevation free of muddy or heavy shadows.
  6. **Information density:** balanced density with varied proportions by importance (not uniform equal-sized card grids).
  7. **Color & states:** readable secondary text (`>= 4.5:1`), purposeful palette & accent usage, and non-color cues (icon/label/shape) for every state.
  8. **Multi-screen adaptation:** clean transitions across phone, tablet/iPad, foldable, and desktop with zero overflow, clipping, or awkward empty gutters.
  9. **Product identity & zero boilerplate:** designed from the ground up for this domain (never inheriting starter `globals.css` palette/button or layout defaults out of inertia), consistent brand/typography/interaction voice, and real grounded content (no fabricated stats/features).
  - **Fix and re-shoot (never assume a code edit fixed the pixels):** Whenever the audit catches an issue, fix it and capture **fresh screenshots** to verify the fix visually before shipping. For major UI or 3D/motion changes, have a **fresh subagent with zero author context** inspect the screenshots or multi-frame contact sheet and list **what looks fake, generic, or misaligned** (and verify smooth frame-to-frame continuity with no sudden pops).
- **Proof v2 (`scripts/verify-proof.ts`, when present):**
  - Fast contact sheet: `bun scripts/verify-proof.ts --sheet --routes "/,<changed>" --viewports mobile,desktop` (add `--base origin/main` for side-by-side Before/After).
  - PR video & SHA-bound manifest: `bun scripts/verify-proof.ts --base origin/main --routes "/<changed>" --steps steps.json --preview-url "<url>" --pr <n> --summary "..." --post-pr`.
- **Customer `CHANGELOG.md` rules (user-facing changes only):**
  - Add a short plain-English entry under today's `## YYYY-MM-DD` heading at the top of `CHANGELOG.md` (optional single `Platforms: iOS, Android, Mac, Web` line; developer-only tags `API, MCP, CLI, SDK` stay hidden behind the Developer switch / `/changelog-full`).
  - Lead with user benefit; **zero** code identifiers, backticks, file paths, or internal package versions.
  - **Skip `CHANGELOG.md`** on internal PRs (`chore:`, `ci:`, `refactor:`, `docs:`, `test:` or `skip-changelog` label) — those already appear automatically on `/changelog-full`.
- **Kit CLI (`disposabl-kit`):** Run `disposabl-kit --help` for `changelog`, `static-docs`, `seo`, `build-mcp-apps`, `platforms`, `diagrams`, `plan-release`, `check-changelog`, `publish-ota`, `store-version`, `macos-build`, `proof-contract`, and `eslint-config`.
- **Kit or platform bug / RFC?** File it with `disposabl feedback report` — see [starter-services.md](./starter-services.md#reporting-bugs-improvements-feature-requests--rfcs).
