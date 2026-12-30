# Disposabl Code Review

_A lightweight code, design, and verification review guide tailored to the Disposabl stack (`One`, `React 19`, `Tailwind v4`, `Convex`, `@convex-dev/state-machines`, `@disposabl/kit`, and `create-disposabl-app`)._

## Principles & review priority

- **Always use a fresh subagent and post its review directly:** Never let the author agent review its own code, update its own review, or paraphrase an offline review inside an author summary. Always spawn a **fresh subagent** with no prior author conversation or reasoning — give it read-only access to the repository at the PR head (no code edits), the PR diff, current PR review threads, any E2E/visual proof artifacts, and this guide — and post its review directly on the PR for both the initial review and every re-review after fixes.
- **Read repo context and trace callers outside the diff:** Read the PR description's stated scope/cutover notes, root and workspace `AGENTS.md`, and relevant architecture specs (`docs/diagrams.md`, `platforms.generated.json`) before commenting. For every renamed, removed, or modified symbol, table, route, tool name, or `disposabl.json` field, search callers, tests, CI workflows, and docs outside the diff so indirect breakages are caught.
- **Keep it light, factual, and bug-focused:** Flag real bugs, regressions, security holes, broken contracts, and clear UX/visual defects. Verify external APIs, CLI flags, and framework hooks against live docs (`node_modules/`, `.one/docs/`, or live specs) before filing a finding. Skip style nitpicks, speculative refactors, and formatting bikeshedding already handled by lint/check.
- **Human comments always come first:** Comments from humans carry higher importance than Disposabl code review or any automated review bot. Never override or ignore a human reviewer's direction.
- **Work cleanly alongside review bots (dedup right before posting):** Run Disposabl code review in parallel with other review bots. Re-fetch open PR review threads **immediately before posting** (not only when starting the review) and skip duplicating any finding another reviewer already posted on the same line unless adding concrete new evidence or a better fix. If new context or a live spec proves one of our findings wrong, retract it plainly on the thread and resolve it.

## Tone, presentation & single-summary upsert

Keep both the **PR summary comment** and **inline code comments** calm, crisp, and scannable:

- **Upsert one PR summary comment:** Tag the summary with `<!-- disposabl_code_review -->`. On re-reviews, **edit that single summary comment in place** (updating `Reviews (N)` and the reviewed commit SHA) instead of posting a new top-level summary on every push. When attaching inline review threads via a PR review, keep the review's own body to one short pointer line (e.g., `Reviewed <sha> — inline findings attached; see updated Disposabl Code Review summary.`) and update the single marked summary comment. (If the host tool cannot edit comments, post a compact delta comment that still includes `<!-- disposabl_code_review -->` and the reviewed `headSha` so the merge gate recognizes the latest review.)
- **Keep summaries short (aim for `<= 140` words of prose):** Lead with behavior and outcomes rather than file-by-file changelogs. Include a clickable `### Findings` list for *open* in-diff findings only (never duplicate `### Comments Outside Diff` entries), summarize resolved threads in 1–3 brief bullets under `### Previous-thread outcomes` on re-reviews, omit custom "Review history" blocks, and disclose what was actually checked vs. not rerun in the footer.

### PR summary comment

````markdown
<!-- disposabl_code_review -->

## Confidence Score: 4/5

**[Low | Medium | High impact]** One-sentence verdict on merge readiness and any open blocker.

### Findings

1. **P2** · Short symptom headline — [`path/to/file.ts:42`](<thread-or-blob-url>)

### Summary

One plain sentence describing the user or system outcome.

- Concrete behavior change 1
- Concrete behavior change 2

### Previous-thread outcomes

- Resolved: short note on fixed or retracted finding (re-reviews only; omit on first pass).

### Comments Outside Diff

- **P1** · Short symptom headline (`path/outside/diff.ts:18`) — 1–2 sentences for bugs on unchanged lines/files or CI/merge blockers only; never dump in-diff findings here.

<details open>
<summary>Diagram</summary>

```mermaid
flowchart LR
  Client["Client / CLI"] -->|"request"| API["Convex API"]
  API -->|"verify"| External["External provider"]
  API -->|"persist"| DB["Convex state"]
```

</details>

<sub>Disposabl Code Review · Reviews (1) · Reviewed `abc1234` · Checked: diff, callers, CI (tests/visuals not rerun)</sub>
````

- **Consistent header & PR-scoped impact:** Always use `## Confidence Score: X/5` (no mixed verdict suffixes). Scope impact to the **entire PR**: `Low` (docs, copy, deps, tiny isolated fix), `Medium` (single-subsystem feature or UI), `High` (cross-service, billing, auth, native bridge, or migration).
- **Confidence scale (use the full `1–5` range):**
  - `5/5` — 0 open `P0`/`P1`/`P2` (or only explicitly acknowledged non-blocking tradeoffs); safe to merge cleanly.
  - `4/5` — 0 open `P0`/`P1`, minor `P2` polish only; safe after quick cleanup.
  - `3/5` — 1–2 open `P1`s, failing CI check, or merge conflict blocking CI; fix before merge.
  - `2/5` — 3+ open `P1`s or broad contract/data breakage; needs a full pass before merge.
  - `1/5` — Open `P0` (security flaw, cross-user data leak/deletion, data loss, or guaranteed crash).
- **Simple diagram (when flow or architecture changed):** Include a compact `mermaid` diagram inside `<details open><summary>Diagram</summary>...</details>` whenever architecture, data flow, state transitions, or multi-actor request/webhook lifecycles changed meaningfully — on in-place re-review edits, keep the existing diagram (updating it only if architecture changed), and omit it on docs, copy, dependency bumps, tiny single-file fixes, or fallback delta comments.
  - Use `flowchart LR` or `flowchart TD` (5–9 nodes) for architecture, pipelines, or data flows; use `sequenceDiagram` (3–5 participants, with `alt`/`Note` only to highlight a key branch or failure path) for cross-service or webhook interactions.
  - Keep syntax plain and GitHub-safe: quote labels with punctuation (`API["paymentsApi (V8)"]`, `-->|"sync receipt"|`), avoid raw HTML tags, and omit custom themes/CSS so GitHub adapts automatically to light and dark mode.

### Inline code comments (`path:line`)

Always submit in-diff findings as inline PR review threads on the exact `path:line` — never dump in-diff findings into the summary comment. Resolve verified-fixed independent threads on re-review so merged PRs do not retain dangling unresolved threads.

```markdown
**P1 · Short 4–6 word symptom headline**

Explain the exact trigger in this line/path and its concrete user or system consequence in 1–2 sentences. Give the minimal fix directly (add a `suggestion` block when the patch is exact and <= 6 lines).

_Verified by:_ Optional 1-line pointer to the caller, test, or live spec confirming this bug.
```

- **`P0`** — Security flaw, cross-user data leak/deletion, data loss, or guaranteed crash.
- **`P1`** — Real functional bug, broken contract, race/retry duplication, half-baked/broken core user flow, or CI/build break.
- **`P2`** — Concrete UX/visual defect, edge-case regression, or missing test/changelog coverage for a visible change.
- Target **`<= 80` words** (2–4 plain sentences) with a symptom-first headline (e.g., `Button edge presses fail`, `Old sandbox keys escape cleanup`). No lecturing, no praise padding, no hypothetical edge cases.

## Stack checklist (lightweight)

Scan the diff against the checks that apply to the changed files — not every PR touches every area.

### 1. Convex backend, auth & state machines

- **Auth, ownership, privacy & error boundaries:** Derive callers via `requireUserId()` server-side; never trust client- or workflow-supplied `userId`, URLs, or optional metadata — verify target ownership (such as `projectId` and deployment type), validate uploaded artifacts server-side, and never delete a caller-supplied `_storage` ID on validation failure or overwrite without proving ownership (clone validated bytes into an owned blob). Keep operator, debug, and migration functions `internal*`, log unexpected exceptions server-side instead of leaking raw `Error.message` in public `ConvexError`, keep ZDR-generated bytes out of non-ZDR follow-up model turns, and redact secrets *before* truncating or chunking command output so tokens are never split across cutoffs.
- **Retries, concurrency, webhooks & timeouts:** Actions, Workpool workers, and webhooks retry, arrive out of order, and can time out (Convex 600s action cap). Claim state and merge unchanged fields atomically inside mutations rather than overwriting pre-async snapshots (superseding active OAuth/in-flight flows on disconnect), store monotonic `opSeq`/`configSeq` counters on the permanent parent row (never a deletable child row), re-check `opSeq`/state *after* external calls using freshly fetched state (not a pre-probe snapshot), and re-check row/app/user existence inside late async cache or receipt mutations so deletions never resurrect orphaned rows. Bound every upstream `fetch`/OAuth call inside a leased worker to a timeout shorter than the lease TTL, reschedule `tick`/watchdog chains whenever discarding a stale stop/pause after recovery, treat probe timeouts, malformed JSON, or missing capability fields (such as `clients`) as *not idle* (fail closed, including browser clients alongside tunnels), and never tighten an existing live-service readiness marker in a way that restarts active sessions. Tie resource recovery to an explicit ownership marker or persisted attempt ID, treat rate-limited `403`s (`x-ratelimit-remaining: 0` / `retry-after`) as transient instead of permanent auth errors (never swallow retryable errors with `.catch(() => null)`), never treat an installation-scoped `404` as proof a remote resource is absent, and checkpoint multi-step remote deletes so overlapping retries cannot roll back an in-flight delete. For webhooks (PR close, branch delete, etc.), handle events arriving while `pending` or before row creation, use monotonic watermarks with inclusive 1-second tie cutoffs (`<` rather than `<=` with `-1` hacks), durably enqueue retries on transient upstream errors instead of returning `502`, and ensure multi-stage action waits/watchdogs respect the 10-minute action limit without killing active work.
- **Reactivity, queries & system tables:** Convex queries cache on DB dependencies only — never rely on `Date.now()` inside a query for expiry or readiness (return timestamps for client checks or drive expiry via scheduled transitions). Use `.paginate({ numItems, cursor })` (never cursor-less `.take()` loops) for non-destructive batch scans (destructive delete loops that remove every returned row are exempt; Convex caps `.paginate()` to one per function), and never scan `_scheduled_functions` or large tables with unindexed `.filter()` (use per-entity lock rows or indexed queries).
- **Simplicity & OpenAPI/REST hygiene:** Flag PR bloat and unnecessary hand-rolled clients or duplicate cache tables when an official SDK or existing primitive fits. For typed OpenAPI/REST clients, require exhaustive enum records (no loose `Set<string>`), explicit `explode: false` serialization checks, and fail-fast status checks on every call.
- **Destructive ops & platform spec:** Mark permanent deletes `destructive: true` (so CLI requires `--yes` and HTTP maps to `DELETE`), and regenerate `packages/backend/platforms.generated.json` when exposed operations or `ui` bindings change.
- **Partial failures, cutovers & override semantics:** Validate and sync/attach replacements *before* deleting old credentials or plans; when a local key/secret is removed, clear its remote targets too. Persist paid billing settlements or external purchases *before* downstream writes that can throw, and disable automatic SDK retries (`maxRetries: 0`) on non-idempotent billable POSTs. Never conflate clearing a per-app override (`null`) with disabling a feature — store an explicit `*Disabled` flag, honor it across *every* sync path (`setApp` and `syncApp`), and preserve saved credentials on disable or blank re-save. If a DB mutation commits before a remote sync can fail, reload updated rows before syncing and keep retries able to re-sync instead of returning a no-op success. Apply identical input normalization on write and lookup/revoke paths, check slug/hostname uniqueness across active tables before returning live URLs, and avoid dropping in-flight jobs or clobbering existing user-owned metadata. When renaming tables, component mounts, scheduled function paths, MCP tool names, or managed key names, verify in-flight `_scheduled_functions`, MCP `.callTool()` widgets, and legacy cleanup paths (checking PR notes first for explicitly documented pre-launch clean breaks).

### 2. Payments, StoreKit & Play Billing

- **Catalog & native bridge parity:** Pass explicit `basePlanId`/`interval` through native StoreKit/Play Billing bridges — never fall back to the first or default (`monthly`) offer when another interval or base plan was configured.
- **Sandbox/live isolation & subscription sync:** Fail closed on sandbox vs. live gating: test deployments must reject live or unmarked receipts (`if (sandbox && !purchase.sandbox)`), and sandbox receipts on production deployments must never replace active live paid subscriptions. Handle same-order expiry extensions (Play billing deferral), and catch per-receipt errors inside restore/recovery loops so one bad receipt cannot abort remaining purchases.
- **Mobile paywall load & retry states:** Treat unresolved mobile payment status and store offers as loading so iOS/Android never flash hardcoded USD catalog prices or enabled buy buttons, and always expose an inline retry path when `store.load()` fails instead of locking purchases permanently.

### 3. One, React 19 & Tailwind v4 UI (`apps/app`)

- **Native scrolling & sheets:** Wrap scrollable mobile forms and sheets in One's `<UI.Scroll>` or `<UI.VirtualList>` rather than relying on bare `overflow-auto`. Dismiss iOS sheets cleanly before swapping root navigators.
- **Tailwind v4, RTL, hit-test geometry & single CSS:** Keep styles in `apps/app/styles/globals.css` with pure Tailwind v4 (no legacy `.css` files). Avoid Tailwind `rtl:` (`:dir(rtl)` is unsupported in One native CSS) and broad `[[dir=rtl]_&]` ancestor selectors — prefer inherited `--dir` custom properties (`1`/`-1`) and verify `dir="ltr"` nested inside `dir="rtl"` plus `dir="ltr"` on chart/time steppers. Remember Tailwind v4's `scale-*` and `translate-*` utilities animate standalone `scale`/`translate` CSS properties — include them in `transition-[...]` and gate transitions/fills with `motion-reduce:`. Never put `active:scale-*` directly on an interactive `<button>` hit target (shrinking the hit box drops edge clicks and cancels press-and-hold interactions on `pointerleave` — scale an inner visual layer instead). Avoid main-thread `background-color` transitions on scrolled rows/cards.
- **Async, listeners, date bounds & React state safety:** Mount push and deep-link listeners at the shared root layout (gated on provider availability and auth hydration), evict LRU at hard device caps instead of throwing, and require queue+ack handshakes for *both* newly opened windows and already-open loading tabs. Clamp/validate `min`/`max` date/time bounds before saving empty or partial drafts, keep minute steppers at `±1` unless overridden, and guard DST spring-forward negative hour steps. Cancel active timers or hold actions if `disabled` turns `true` mid-interaction, catch async handler rejections so buttons never stay stuck confirmed, derive headings/UI from live state rather than initial props, prevent background async tasks from clearing a shared `busy` lock, and ensure failed initial loads provide recovery rather than trapping actions disabled.
- **Mobile, desktop parity, charts & craft floor:** Keep mobile tap targets `>= 44px` (`h-11` / `min-h-11`, `48dp` on Android) on every new button (including icon remove/reveal/share/copy/resume controls and legal links), pair matching `sm:min-h-*` overrides (`tailwind-merge` keeps `sm:min-h-10` beside `min-h-12`, shrinking tablet rows) and match `ModalCloseSpacer` width per platform close button. Guard horizontal carousels and `role="tablist"` with `grid-cols-1` + `min-w-0`, keep `5+` mobile filter chips in an edge-faded horizontal rail instead of wrapping onto 3+ tall rows, align spacing to the 4px grid, verify WCAG AA contrast (`>= 4.5:1`) on secondary text and tinted badges/pills in both light and dark modes, verify visible `focus-visible` outlines (`outline-2 outline-offset-2 outline-ring`) on interactive controls, and ensure new user settings/pickers are reachable on Web and macOS rather than hidden inside mobile-only sheets. On SVG charts, verify midpoint hit-rects, missing-sample path breaks, round-cap gap extension, `opacity` (not `fillOpacity`/`strokeOpacity`) with `transition-opacity`, per-item axis slots, scale-aware tick precision, keyboard focusability/labels, and max tile cap on narrow grids. Catch nested bordered cards, lazy uniform pill-shaping across every control (respecting native OS chrome like iOS Liquid Glass and intentional brand shape systems) or inconsistent radii across same-type controls, crowded 3–4 button rows missing a kebab menu, text sitting flush against card edges or large dead whitespace voids, inconsistent icon sizes/stroke weights or unindented nested menus, color-only state indicators (missing icon/label/shape), missing contrast scrims over bright photo/3D overlays, unearned AI-slop blue-purple glow gradients or muddy/heavy shadows, fabricated stats/features, eyebrow+subtitle coaching sandwiches, decorative colored left borders on cards, decorative non-exception badges, unrestrained bolding that breaks typographic hierarchy (bolding body blocks or every label), missing `tabular-nums` or misaligned numeric columns, low-contrast spinners inside primary buttons (`text-current`), and menus that lose Escape/keyboard focus return.
- **Rules of Hooks & unmount handoffs:** Flag conditional or short-circuited hooks (`a || useHook()`) and verify async handoffs transfer or copy ephemeral state (object URLs, refs, attachments) before synchronous unmount revokes it.
- **UI composition & refactor parity:** Prefer `@disposabl/kit/client/ui` and `one/ui` primitives over raw `<button>`/`<input>`, and verify every sample/variant branch survives consolidation edits.
- **Tailwind v4 specificity & platform overrides:** Watch unlayered utilities against Tailwind v4 `:where(.divide-y)` / `@layer base` defaults (`border-0`, `--dir`), and **never** delete `*.android.tsx`/`*.ios.tsx`/`*.macos.tsx` overrides without verifying `one build --target <platform>` (not just `one check`, since some `one/*` modules like `one/markdown` ship types for all platforms while `@one/native-compiler` lacks a platform runtime file).

### 4. `@disposabl/kit`, i18n, CLI, native releases & CI hygiene

- **Shims, kit upgrades, release planning & native releases:** Keep web/MCP shims faithful to runtime contracts (async methods return promises, `disabled`/layout props are forwarded, hooks subscribe to resize/theme changes, and newly imported `one` helpers are exported). Whenever adding a `disposabl.json` field (`orientation`, `locales`, etc.) or shared kit runtime module (`i18n.ts`), verify `plan-release.ts` (`detectNativeChanges` / `detectFrontendChanges`) covers **every affected platform (including Android)** and `resolveApp()` widens JSON inputs (`string`) before runtime narrowing. Whenever native bridge signatures change — including via a `@disposabl/kit` bump that updates gitignored generated files such as `PlayBilling.kt` — verify `updates.runtimeVersion` in `disposabl.json` is bumped so CI builds a new binary instead of pushing an incompatible OTA JS bundle. Don't let staged pack files shadow live workspace specs, and refresh `platforms.generated.json` *before* its first build consumer (`one export`, `static-docs`, `build:mcp-apps`).
- **Web/MCP shim prop forwarding & a11y:** Verify shims (`one-mcp-shim.web.tsx`) match `one/ui` hook return types, strip non-DOM props before rendering, and forward `...rest`/`aria-*` props on interactive primitives.
- **i18n & localization:** Check placeholder and rich-tag parity **per plural form** (including `=n` exact overrides), parse rich tags *before* interpolating params so untrusted values cannot inject tags, format fallback text with `defaultLocale` plural rules (not the target locale's), keep `document.documentElement` `dir`/`lang` matched to rendered text while a locale loads, and retry failed offline fetches on reconnect/foreground without re-subscribing native `One.Network` / `One.AppState` listeners in a loop.
- **Fail-closed scripts, CLI & cleanup:** Never fall back silently on failed CLI/git commands (`--frozen-lockfile`, `git diff`, or branch/worktree deletion before GitHub confirms `MERGED`). Distinguish omitted `--flag` from explicit blank `--flag ""`/`--flag=`, set non-zero exit codes before formatting `--json` output (ensuring error paths emit valid JSON), rotate revoked managed CLI keys on `401` via the active signed-in session without falling back when an explicit API key was supplied, and close WebSockets before posting shutdown endpoints while tearing down heartbeats, tunnels, and timers on error paths so failed commands do not exit early or keep billing.
- **CI step secret-scoping:** Keep check steps (`one check`, `lint`, `test`) and external CLI steps (`one updates publish`) free of unrelated release/deploy secrets (`CONVEX_DEPLOY_KEY`, keystores, store keys).
- **Shell pathspecs, `wait`, & registry lookups:** Single-quote magic git pathspecs (`':(top)...'`), collect all background `wait` exit codes (`rc=0; wait "$p1" || rc=$?; wait "$p2" || rc=$?`), and add bounded timeout/retry + explicit `E404`-only handling to `npm view` calls (never `2>/dev/null || true` into a silent version reset).
- **Zero-dep bundling & side-effect guards:** Import pure submodules (`_semver.mjs`) when bundling CLI/lib code (or assert bundles exclude `process.argv`/`readFileSync(0)`), and run `node --check` per script / `bash -n` per shell step.
- **CI, Turbo & concurrency:** Include backend sources and external CLI versions (`ONE_VERSION`) in Turbo/cache inputs when build steps read them, bound worker concurrency in batch scripts instead of unbounded `Promise.all`, verify moved test directories still run in CI, and avoid racing version checks across concurrent release workflows.
- **Test reality, docs & changelog hygiene:** Keep tests minimal, critical, and free of vendor codenames or narrative comment prose. Verify integration tests exercise real entrypoints and producer → consumer round-trips (not brittle source-text greps or uncoupled mocks), compile real CSS with brace-scoped `[^{}]*` checks when testing generated rules, compare `toLocaleString()` outputs dynamically across locales, and pass explicit `./tests/` paths to `bun test` (bare `tests` acts as a substring filter). Verify documented CLI commands, shell subshells (`(cd apps/app && ...)`), relative paths (`~/workspace/app/...` vs `$HOME`), component names, variants, and config overrides (`eslint.config.mjs` vs `-c`) against the live repo, and confirm new defaults don't silently drop existing project targets (such as `macos`). Keep customer-facing `CHANGELOG.md` entries free of internal package versions or file paths, and verify new `docs/` files don't hijack `/docs` landing sort order.

### 5. Visual proof, Disposabl Canvas & completeness (UI & new-feature PRs)

- **Inspect real evidence & Canvas comment resolution for affected surfaces:** When UI or interactive flows changed, verify the matching evidence from [verify-and-ship.md](./verify-and-ship.md) exists and is clean — **Disposabl Canvas** verification across affected targets (`web-desktop` + `web-mobile`, plus tablet/`ios-ipad-11` when responsive/iPad layout changed, and enabled native mobile targets `ios`, `ios-duo`, `android` in `light` + `dark`), interactive screen checks (`interact` / `one verify --fps --json` / local `e2e` where configured), zero unresolved Canvas comments (all human and verification-subagent Canvas comments fixed, visually re-captured after the final UI edit, and resolved), and zero iPad top-tab collisions, missing native toolbar actions, detached icons, or clipped `Select` rows. Do not demand UI screenshots/videos for docs/backend-only PRs.
- **Completeness, authenticity & "what looks fake?" check:** Inspect rendered screenshots/contact sheets with fresh eyes and list anything that looks fake, generic, or misaligned — flagging starter-template leftovers (extended `Home.tsx`, untouched starter `/sign-in` `AccountPanel` cards, default `SettingsSheet`, or apps inheriting starter `globals.css` palette/monochrome-button defaults out of inertia instead of a ground-up brand palette), half-baked 1-screen prototypes, `localStorage`-only mocks where Convex persistence belongs, missing loading/empty/error states, default starter icons on newly generated apps, crude placeholder game geometry lacking art direction or physical feedback, uncontained game boundaries or collider/visual drift (players, pieces, projectiles, or cameras escaping playable bounds, clipping through floors/walls/ceilings/obstacles, tunneling at high speed, or soft-locking on hazards instead of sharing one geometry/collision source of truth), overlapping game HUD/transient callouts, or obvious visual clipping/overflow/contrast regressions.

## Growing this guide

Keep this guide improving continuously alongside human reviewers and automated review bots:

1. After every PR (or periodically across recent PRs), audit Disposabl's comments against human and bot review findings using a read-only subagent.
2. Whenever another reviewer catches a real recurring bug class that this guide missed, fold **one concise bullet** into the matching section above in the next `@disposabl/kit` update.
3. Remove or tighten any bullet that becomes redundant with lint/check or produces noise so the guide stays sharp, compact, and trustworthy on its own.
