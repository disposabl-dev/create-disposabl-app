# Disposabl Code Review

_A lightweight code, design, and verification review guide tailored to the Disposabl stack (`One`, `React 19`, `Tailwind v4`, `Convex`, `@convex-dev/state-machines`, `@disposabl/kit`, and `create-disposabl-app`)._

## Principles & review priority

- **Always use a fresh subagent:** Never let the author agent review or update its own code review. Always spawn a **fresh subagent** with no prior author conversation or reasoning — give it read-only access to the repository at the PR head, the PR diff, current PR review threads, any E2E/visual proof artifacts, and this guide — for both the initial review and any re-review after fixes.
- **Keep it light and bug-focused:** Flag real bugs, regressions, security holes, broken contracts, and clear UX/visual defects. Skip style nitpicks, speculative refactors, and formatting bikeshedding already handled by lint/check.
- **Human comments always come first:** Comments from humans carry higher importance than Disposabl code review or any automated review bot. Never override or ignore a human reviewer's direction.
- **Work cleanly alongside review bots:** Run Disposabl code review in parallel with other review bots. Avoid posting duplicate comments if a bot already flagged the exact same line unless adding concrete evidence or a better fix. If new context or a live spec proves a finding wrong, retract it plainly.

## Tone & presentation

Keep both the **PR summary comment** and **inline code comments** calm, concise, and direct:

### PR summary comment

````markdown
## Confidence Score: 4/5

**[Low | Medium | High impact]** One-sentence verdict on merge readiness and any open blocker.

### Summary

One plain sentence describing the change.

- Concrete change 1
- Concrete change 2

<details open>
<summary>Diagram</summary>

```mermaid
flowchart LR
  Client["Client / CLI"] -->|"request"| API["Convex API"]
  API -->|"verify"| External["External provider"]
  API -->|"persist"| DB["Convex state"]
```

</details>
````

- **Confidence scale:** `5/5` safe to merge cleanly; `4/5` safe after a minor `P2` or quick verification; `3/5` real `P1` should be fixed before merge; `1–2/5` blocking `P0`, broken flow, or data-loss risk.
- **Simple diagram (when flow or architecture changed):** Include a compact `mermaid` diagram inside `<details open><summary>Diagram</summary>...</details>` whenever architecture, data flow, state transitions, or multi-actor request/webhook lifecycles changed meaningfully — omit it on docs, copy, dependency bumps, or tiny single-file fixes.
  - Use `flowchart LR` or `flowchart TD` (5–9 nodes) for architecture, pipelines, or data flows; use `sequenceDiagram` (3–5 participants, with `alt`/`Note` only to highlight a key branch or failure path) for cross-service or webhook interactions.
  - Keep syntax plain and GitHub-safe: quote labels with punctuation (`API["paymentsApi (V8)"]`, `-->|"sync receipt"|`), avoid raw HTML tags, and omit custom themes/CSS so GitHub adapts automatically to light and dark mode.

### Inline code comments (`path:line`)

```markdown
**P1 · Short symptom headline**

Explain the exact trigger in this line/path and its concrete consequence in 1–2 sentences. Give the minimal fix directly (add a `suggestion` block when the patch is small and exact).
```

- **`P0`** — Security flaw, cross-user data leak, data loss, or guaranteed crash.
- **`P1`** — Real functional bug, broken contract, race/retry duplication, half-baked/broken core user flow, or CI/build break.
- **`P2`** — Concrete UX/visual defect, edge-case regression, or missing test/changelog coverage for a visible change.
- Keep every comment to **2–4 plain sentences**. No lecturing, no praise padding, no hypothetical edge cases.

## Stack checklist (lightweight)

Scan the diff against the checks that apply to the changed files — not every PR touches every area.

### 1. Convex backend, auth & state machines

- **Auth, ownership & error boundaries:** Derive callers via `requireUserId()` server-side; never trust client- or workflow-supplied `userId`, URLs, or optional metadata — verify target ownership (such as `projectId` and deployment type) and validate uploaded artifacts server-side. Keep operator, debug, and migration functions `internal*`, and log unexpected exceptions server-side instead of leaking raw `Error.message` in public `ConvexError`.
- **Retries, concurrency & fencing:** Actions, Workpool workers, and webhooks retry and can time out. Claim state and merge unchanged fields atomically inside mutations rather than overwriting pre-async snapshots (superseding active OAuth/in-flight flows on disconnect), and re-check `opSeq`/state *after* external calls before writing. Tie resource recovery to an explicit ownership marker or persisted attempt ID, treat rate-limited `403`s (`x-ratelimit-remaining: 0` / `retry-after`) as transient instead of permanent auth errors (never swallow retryable errors with `.catch(() => null)`), never treat an installation-scoped `404` as proof a remote resource is absent, and checkpoint multi-step remote deletes so overlapping retries cannot roll back an in-flight delete.
- **Destructive ops & platform spec:** Mark permanent deletes `destructive: true` (so CLI requires `--yes` and HTTP maps to `DELETE`), and regenerate `packages/backend/platforms.generated.json` when exposed operations or `ui` bindings change.
- **Partial failures, cutovers & pagination:** Validate and sync/attach replacements *before* deleting old credentials or plans; when a local key/secret is removed, clear its remote targets too. If a DB mutation commits before a remote sync can fail, reload updated rows before syncing and keep retries able to re-sync instead of returning a no-op success. Apply identical input normalization on write and lookup/revoke paths, use `.paginate({ numItems, cursor })` (never cursor-less `.take()` loops) for batch scans, check slug/hostname uniqueness across active tables before returning live URLs, and avoid dropping in-flight jobs or clobbering existing user-owned metadata.

### 2. Payments, StoreKit & Play Billing

- **Catalog & native bridge parity:** Pass explicit `basePlanId`/`interval` through native StoreKit/Play Billing bridges — never fall back to the first or default (`monthly`) offer when another interval or base plan was configured.
- **Sandbox/live isolation & subscription sync:** Fail closed on sandbox vs. live gating: test deployments must reject live or unmarked receipts (`if (sandbox && !purchase.sandbox)`), and sandbox receipts on production deployments must never replace active live paid subscriptions. Handle same-order expiry extensions (Play billing deferral), and catch per-receipt errors inside restore/recovery loops so one bad receipt cannot abort remaining purchases.
- **Mobile paywall load & retry states:** Treat unresolved mobile payment status and store offers as loading so iOS/Android never flash hardcoded USD catalog prices or enabled buy buttons, and always expose an inline retry path when `store.load()` fails instead of locking purchases permanently.

### 3. One, React 19 & Tailwind v4 UI (`apps/app`)

- **Native scrolling & sheets:** Wrap scrollable mobile forms and sheets in One's `<UI.Scroll>` or `<UI.VirtualList>` rather than relying on bare `overflow-auto`. Dismiss iOS sheets cleanly before swapping root navigators.
- **Tailwind v4 & single CSS:** Keep styles in `apps/app/styles/globals.css`. Remember Tailwind v4's `scale-*` and `translate-*` utilities animate standalone `scale`/`translate` CSS properties — include them in `transition-[...]` and gate transitions/fills with `motion-reduce:`. Avoid main-thread `background-color` transitions on scrolled rows/cards.
- **Async & React state safety:** Cancel active timers or hold actions if `disabled` turns `true` mid-interaction, catch async handler rejections so buttons never stay stuck confirmed, derive headings/UI from live state rather than initial props, prevent background async tasks from clearing a shared `busy` lock, and ensure failed initial loads provide recovery rather than trapping actions disabled.
- **Mobile & craft floor:** Keep mobile tap targets `>= 44px` (`h-11` / `min-h-11`, `48dp` on Android), including icon remove chips and legal links. Catch nested bordered cards, eyebrow+subtitle coaching sandwiches, colored left borders, decorative non-exception badges, `font-bold` (`700`) outside display/hero text, missing `tabular-nums` on numbers, low-contrast spinners inside primary buttons (`text-current`), and menus that lose Escape/keyboard focus return.

### 4. `@disposabl/kit`, native releases & CI hygiene

- **Shims, kit upgrades & native releases:** Keep web/MCP shims faithful to runtime contracts (async methods return promises, `disabled`/layout props are forwarded, hooks subscribe to resize/theme changes). Whenever native bridge signatures change — including via a `@disposabl/kit` bump that updates gitignored generated files such as `PlayBilling.kt` — verify `updates.runtimeVersion` in `disposabl.json` is bumped so CI builds a new binary instead of pushing an incompatible OTA JS bundle. Don't let staged pack files shadow live workspace specs, and refresh `platforms.generated.json` *before* its first build consumer (`one export`, `static-docs`, `build:mcp-apps`).
- **Fail-closed scripts, CLI & cleanup:** Never fall back silently on failed CLI/git commands (`--frozen-lockfile`, `git diff`, or branch/worktree deletion before GitHub confirms `MERGED`). Set non-zero exit codes before formatting `--json` output, and tear down heartbeats, tunnels, and timers on error paths so failed commands do not keep billing.
- **CI, Turbo & concurrency:** Include backend sources and external CLI versions (`ONE_VERSION`) in Turbo/cache inputs when build steps read them, bound worker concurrency in batch scripts instead of unbounded `Promise.all`, verify moved test directories still run in CI, and avoid racing version checks across concurrent release workflows.
- **Test reality & docs/changelog hygiene:** Verify integration tests exercise real entrypoints and producer → consumer round-trips (not only isolated helpers or uncoupled mocks), and pass explicit `./tests/` paths to `bun test` (bare `tests` acts as a substring filter). Keep customer-facing `CHANGELOG.md` entries free of internal package versions or file paths, and verify new `docs/` files don't hijack `/docs` landing sort order.

### 5. Visual proof, E2E & completeness (UI & new-feature PRs)

- **Inspect real evidence for affected surfaces:** When UI or interactive flows changed, verify the matching evidence from [verify-and-ship.md](./verify-and-ship.md) exists and is clean (Before/After or After-only screenshots/video, `one verify --fps --json`, local `e2e` report/trace when configured, and **Disposabl Canvas** captures across `ios-17-pro`, `and-pixel-10`, `ios-ipad-11`, and `ios-duo-book` whenever `ios` or `android` UI changed — checking for iPad top-tab collisions, missing native toolbar actions, detached icons, or clipped `Select` rows). Do not demand UI videos for docs/backend-only PRs.
- **Completeness, authenticity & "what looks fake?" check:** Inspect rendered screenshots/contact sheets with fresh eyes and list anything that looks fake, generic, or misaligned — flagging starter-template leftovers (extended `Home.tsx`, untouched starter `/sign-in` `AccountPanel` cards, or unstyled `SettingsSheet`), half-baked 1-screen prototypes, `localStorage`-only mocks where Convex persistence belongs, missing loading/empty/error states, default starter icons on newly generated apps, blocky primitive 3D geometry without sculpted silhouettes/trails, or obvious visual clipping/overflow/contrast regressions.

## Growing this guide

Keep this guide improving continuously alongside human reviewers and automated review bots:

1. After every PR (or periodically across recent PRs), audit Disposabl's comments against human and bot review findings using a read-only subagent.
2. Whenever another reviewer catches a real recurring bug class that this guide missed, fold **one concise bullet** into the matching section above in the next `@disposabl/kit` update.
3. Remove or tighten any bullet that becomes redundant with lint/check or produces noise so the guide stays sharp, compact, and trustworthy on its own.
