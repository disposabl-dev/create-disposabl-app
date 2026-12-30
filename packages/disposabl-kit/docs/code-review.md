# Disposabl Code Review

_A sharp, bug-focused code, design, and verification review guide for the Disposabl stack (`One`, `React 19`, `Tailwind v4`, `Convex`, `@convex-dev/state-machines`, `@disposabl/kit`, and `create-disposabl-app`)._

## Principles & review priority

- **Always use a fresh subagent and post directly on every push:** Never let the author agent review its own code, update its own review, or paraphrase an offline review inside an author summary. Spawn a **fresh subagent** with no prior author conversation or reasoning — give it read-only repo access at PR head (no code edits), the PR diff, current PR review threads, any Disposabl Canvas / E2E / visual proof artifacts, matching `.github/review-kb/*.md` files, and this guide — and post its review directly on the PR for the initial push **and every subsequent fix push** (never skip fast/urgent PRs or intermediate fix commits).
- **Load repo context, local KB, and trace callers outside the diff:** Before commenting, read the PR description's stated scope/cutover notes, root and workspace `AGENTS.md`, relevant architecture specs (`docs/diagrams.md`, `platforms.generated.json`), and every repo-local `.github/review-kb/*.md` file whose path scope matches changed files. For every renamed, removed, or modified symbol, table, route, CLI flag/command, tool name, or `disposabl.json` field, grep callers, error/recovery strings, tests, CI workflows, and docs outside the diff.
- **Prove claims empirically — zero speculative false positives:** Prefer executing real checks (`node --check`, `bash -n`, compiled CSS, live Node/Bun/test repros, bundled CLI/tarball checks, real compiler typechecks) and verifying external APIs, CLI flags, and framework hooks against pinned `node_modules/`, `apps/app/.one/docs/`, or live specs before filing a finding. Skip style nitpicks, speculative refactors, and formatting bikeshedding already handled by lint/check.
- **Human comments always come first:** Comments from humans carry higher importance than Disposabl code review or any automated review bot. Never override or ignore a human reviewer's direction.
- **Work cleanly alongside review bots (dedup right before posting):** Run in parallel with other review bots. Re-fetch open PR review threads **immediately before posting** and skip duplicating any finding another reviewer already posted on the same line unless adding concrete new evidence, a stronger severity, or a better fix. Never rate `5/5` while a valid peer `P0`/`P1` thread remains open or only partially mitigated (e.g., best-effort recovery with swallowed errors). If new context or a live spec proves one of our findings wrong, retract it plainly on the thread and resolve it.

## Tone, presentation & single-summary upsert

- **Upsert one PR summary comment:** Tag the summary with `<!-- disposabl_code_review -->`. On re-reviews, **edit that single summary comment in place** — incrementing `Reviews (N)`, appending the new score to `Scores: 3/5 → 5/5` in the footer so initial-to-final progression remains auditable, and updating `Reviewed <headSha>`. When attaching inline review threads via a PR review, keep the review body to one short pointer line (`Reviewed <sha> — inline findings attached; see updated Disposabl Code Review summary.`). If the host tool cannot edit comments, post a compact delta comment that still includes `<!-- disposabl_code_review -->` and the reviewed `headSha`.
- **Keep summaries short (aim for `<= 140` words of prose):** Lead with behavior and outcomes, not file-by-file changelogs. List *open* in-diff findings under `### Findings` (never duplicate `### Comments Outside Diff`), summarize resolved threads in 1–3 brief bullets under `### Previous-thread outcomes` on re-reviews, and disclose what was checked vs. not rerun in the footer.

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

<sub>Disposabl Code Review · Reviews (1) · Scores: 4/5 · Reviewed `abc1234` · Checked: diff, callers, CI (tests/visuals not rerun)</sub>
````

- **Consistent header & PR-scoped impact:** Always use `## Confidence Score: X/5`. Scope impact to the **entire PR**: `Low` (docs, copy, deps, tiny isolated fix), `Medium` (single-subsystem feature or UI), `High` (cross-service, billing, auth, native bridge, or migration).
- **Confidence scale (use the full `1–5` range):**
  - `5/5` — 0 open `P0`/`P1`/`P2` across all reviewers (or only explicitly acknowledged non-blocking tradeoffs); safe to merge cleanly.
  - `4/5` — 0 open `P0`/`P1`, minor `P2` polish or missing non-blocking proof only; safe after quick cleanup.
  - `3/5` — 1–2 open `P1`s, failing CI check, or merge conflict blocking CI; fix before merge.
  - `2/5` — 3+ open `P1`s or broad contract/data breakage; needs a full pass before merge.
  - `1/5` — Open `P0` (security flaw, cross-user data leak/deletion, data loss, or guaranteed crash).
- **Simple diagram (when flow or architecture changed):** Include a compact GitHub-safe `mermaid` diagram (`flowchart LR/TD` with 5–9 nodes, or `sequenceDiagram` with 3–5 participants, quoted labels, no HTML/custom themes) inside `<details open><summary>Diagram</summary>...</details>` when architecture, state transitions, or multi-actor lifecycles changed. Keep it on in-place edits (updating only if architecture changed); omit on docs, copy, dep bumps, tiny fixes, or fallback delta comments.

### Inline code comments (`path:line`)

Always submit in-diff findings as inline PR review threads on the exact `path:line` — never dump in-diff findings into the summary comment. Resolve verified-fixed independent threads on re-review so merged PRs retain zero dangling threads.

```markdown
**P1 · Short 4–6 word symptom headline**

Explain the exact trigger in this line/path and its concrete user or system consequence in 1–2 sentences. Give the minimal fix directly (add a `suggestion` block when the patch is exact and <= 6 lines).

_Verified by:_ Optional 1-line pointer to the repro, caller, test, or live spec confirming this bug.
```

- **`P0`** — Security flaw (including unauthenticated non-loopback `0.0.0.0` binds/token leaks), cross-user data leak/deletion, data loss, or guaranteed build/runtime crash.
- **`P1`** — Real functional bug, broken contract, race/retry duplication, blank/broken core screen or user flow, CI/secret leak, or native/OTA build break.
- **`P2`** — Concrete UX/visual/a11y defect, edge-case regression, or missing test/changelog coverage for a visible change.
- Never under-rate unauthenticated network exposure or blank primary screens as `P2`. Target **`<= 80` words** (2–4 plain sentences) with a symptom-first headline.

## Mandatory Adversarial Fix-Delta Pass (`Reviews >= 2`)

On every re-review after fixes, **never stop at checking whether Round 1 threads were addressed**. Treat the fix delta (`prevSha..headSha`) as untrusted new code and explicitly test:

1. **Inverse edge cases of our own prior suggestions:** If a fix applied a previous review recommendation (e.g., sorting prefixes, splitting lock keys, switching cache actions), actively try to break that exact fix with an inverse input or overlapping caller before marking it verified.
2. **Dangling flags, modes, or callers after a removal fix:** If a fix deleted a capability or branch, check whether CLI flags, API inputs, UI buttons, or backend error strings still accept or advertise the removed path (silently mislabeling or no-oping).
3. **New global listeners, layer stacks, or relaxed locks:** If a fix added `document` keydown handlers, an `openLayerStack`, or split lock keys, trace nested overlays (e.g., Menu inside Dialog disabling Tab trap or Esc closing parent) and overlapping remote-mutation domains.
4. **Producer/consumer & branch symmetry:** Verify every cache `restore` has a matching `save`, every queue/retry fix covers *all* sibling branches (e.g., new window *and* existing loading tab; `BarChart` *and* `LineChart`), and every removed re-read didn't open a TOCTOU window.
5. **CLI & tool flag semantics:** Verify exact tool behavior on fixup edits (e.g., `node --check` checks only the first positional file; `git diff --no-renames` turns moves into delete+add).

## Six High-Yield Review Passes

Run only the passes matching files in the diff (plus any matching `.github/review-kb/*.md`).

### Pass 1 — Two-event interleaving, state machines & Convex backend

- **Simulate multi-event timelines explicitly:**
  - *Two rapid calls inside one poll/debounce window:* Verify omitted fields aren't reset to `null`, unread updates aren't overwritten, and merged queued updates don't cross-contaminate fields across targets/routes.
  - *Event arrives mid-flight:* Trace file edits during capture, reconnect failures before `ready`, shutdown `AbortSignal` checked per loop iteration, acquire-vs-release idle eviction timers, pause/stop during active turns, and deletions arriving before late async writebacks (re-check row/user/app existence so deletions never resurrect orphans).
  - *Multi-process, hidden-state & steady-state evolution:* Atomic file rename does not prevent cross-process read-modify-write lost updates (use a lock). Trace state across mode switches that hide controls (e.g., web signed-in `sessionId` carried to mobile), retry/dedup keys after re-login or expiry, hash-deduped pushers suppressing non-visual status transitions (`booting → ready`), and bounded caps evicting stale/404 entries instead of deadlocking.
- **Auth, ownership & privacy:** Derive callers via `requireUserId()` server-side; verify target ownership (`appId`/`projectId`, deployment type, `_storage` ownership before delete/overwrite); keep operator/migration functions `internal*`; never leak raw `Error.message` in public `ConvexError`; keep ZDR output out of non-ZDR follow-up turns; redact secrets *before* truncating or chunking logs.
- **Convex reactivity, retries & cutovers:** Never rely on `Date.now()` inside cached queries; use `.paginate()` (never cursor-less `.take()` loops) for non-destructive batch scans (destructive delete loops are exempt; max 1 `.paginate()` per function); avoid unindexed `.filter()` on large/system tables. Store monotonic `opSeq`/`configSeq` on permanent parent rows (never deletable child rows), re-check fresh state *after* external calls, bound worker `fetch` timeouts below lease TTLs, reschedule `tick`/watchdog chains when discarding stale stops, and fail closed on probe timeouts or missing capability fields. Persist paid settlements before throwable downstream writes (`maxRetries: 0` on non-idempotent billable POSTs), validate/attach replacements before deleting old credentials, distinguish clearing an override (`null`) from explicit `*Disabled` flags across every sync path, mark permanent deletes `destructive: true`, and regenerate `platforms.generated.json` when exposed operations or `ui` bindings change.
- **Payments, StoreKit & Play Billing:** Pass explicit `basePlanId`/`interval` through native bridges (never default to `monthly`), fail closed on sandbox vs. live gating (`if (sandbox && !purchase.sandbox)` and never let sandbox receipts replace active live subscriptions), isolate per-receipt restore errors, and keep unresolved mobile store offers in loading state with an inline retry path on `store.load()` failure.

### Pass 2 — Web WAI-ARIA, pointer geometry, numeric counterexamples & One UI

- **WAI-ARIA, keyboard & pointer bubbling (web overlays, forms, tabs, canvas):** On dialogs, sheets, popovers, menus, and tablists, verify focus entry/trap/restore, `aria-labelledby`/`aria-describedby`, `Field.Label` `htmlFor` ↔ input `id`, `Escape` + nested modal/menu `Tab` stacking, `tablist` arrow-key navigation, full-date `aria-label`s on calendars, URL query modes against disabled capabilities (e.g. `?mode=forgot-password`), every prop-enum branch (`inline-start`/`inline-end`), and `e.stopPropagation()` covering `mousedown`/`mouseup`/`pointerdown` (not only `click`) on interactive overlays inside pan/zoom containers.
- **Concrete numerical & locale counterexamples:** Plug concrete edge values (`0`, `1`, `2`, `6`, `90`, `0.01–0.04`, tall `>2400px` artboards, DST spring-forward, non-English CLDR locales like Japanese) into chart geometry, layout caps, date/time steppers, and `i18n` plural/rich-tag validators (checking universal per-form parity, `=n` exact overrides including translator-added keys where base is undefined, parse-before-interpolate, and `defaultLocale` fallback plural rules).
- **One, React 19 & Tailwind v4 essentials:** Wrap mobile scrollable forms/sheets in `<UI.Scroll>` / `<UI.VirtualList>`; keep styles in `apps/app/styles/globals.css`; use inherited `--dir` (`1`/`-1`) instead of `rtl:`; declare custom variant-supporting utilities with `@utility` (never `@layer utilities`); put `active:scale-*` on an inner visual layer (never on `<button>` hit targets) and include `scale`/`translate` in `transition-[...]` with `motion-reduce:`; flag conditional/short-circuited hooks (`a || useHook()`) and ephemeral object-URL/ref revocations on unmount; keep mobile tap targets `>= 44px` (`48dp` Android, pairing `sm:min-h-*`), WCAG AA contrast (`>= 4.5:1`) in light & dark, visible `focus-visible` outlines, and desktop/macOS parity.

### Pass 3 — CI secret-flow, packaging, CLI & embedded micro-syntax

- **CI secret-flow & workflow graph:** Audit step-level `env`/`secrets` blast radius on every new or compacted workflow step — never expose deploy/signing/store secrets (`CONVEX_DEPLOY_KEY`, keystores, store keys) to `one check`, `lint`, `test`, or `one updates publish`. Verify every env var read by a script is wired in YAML, path-skip filters cover all `turbo.json` inputs, concurrent PR-close/deploy workflows don't race, and `npm view` calls use bounded timeouts/retries + explicit `E404`-only handling.
- **Embedded micro-syntax & dual parsers:** Parse inline CSS shorthands inside template strings, Bash constructs (`timeout` cannot exec shell functions; single-quote magic git pathspecs `':(top)...'`; collect all background `wait` exit codes), regex edge cases (e.g., markdown URLs containing parentheses), and dual CLI flag parsers (`--flag=val` vs `--flag val`, omitted flag vs explicit blank `--flag ""`).
- **Fail-closed CLI, shims & releases:** Set non-zero exit codes before `--json` output (valid JSON on error), attach `'error'` listeners to `child_process.spawn()`, validate `http:`/`https:` before launching browsers, close WebSockets and tear down timers/process groups on error/`SIGTERM` (memoizing re-entrant `close()`), keep web/MCP shims faithful to `one/ui` hook return types and DOM prop stripping/forwarding, update `plan-release.ts` for every new `disposabl.json` field across all platforms (including Android), bump `updates.runtimeVersion` whenever native bridge signatures change, and import pure submodules (`_semver.mjs`) when bundling CLI code.

### Pass 4 — Refactor identity, platform bundlers & outside-diff callers

- **Never trust `one check` alone on platform overrides:** Never delete `*.android.tsx`/`*.ios.tsx`/`*.macos.tsx` without verifying the actual `@one/native-compiler` target implementation or `one build --target <platform>` (types can pass while native builds fail with `ENOENT`).
- **DRY refactor invariants:** When wrapping UI primitives (e.g., custom `ActionBtn` wrapping kit `Button`), verify callers don't inspect `child.type === Button` (like `extractNativeAlertParts`). When refactoring locks or helpers, verify shared synchronous ref-lock keys aren't weakened to per-op keys or stale React state, and verify every variant/export branch survives consolidation.
- **Outside-diff sweeps:** On renames/removals, grep backend error/recovery messages, MCP `.callTool()` widgets, `_scheduled_functions`, `pack.mjs` exclusions, and companion repos/scripts.

### Pass 5 — Docs end-to-end execution & test fidelity

- **Execute doc recipes mentally:** Trace edited guide steps top-to-bottom against live `package.json` scripts, CLI flags, runtime validators (e.g., `validateContent` regexes on doc JSON examples), and sibling guides for scope contradictions or silently dropped requirements.
- **Test reality & cleanup:** Keep tests minimal, critical, and free of vendor codenames or narrative prose. Verify tests exercise real entrypoints and interactive renders (not no-op mocks or brittle source-text greps), clean up spawned child process groups on timeout/error, and pass explicit `./tests/` paths to `bun test`. Keep customer-facing `CHANGELOG.md` free of internal package versions/file paths, and verify new `docs/` files don't hijack `/docs` landing sort order.

### Pass 6 — Visual proof, Disposabl Canvas & completeness (UI & new-feature PRs)

- **Inspect real evidence & Canvas comment resolution:** For UI/interactive changes, verify matching evidence from [verify-and-ship.md](./verify-and-ship.md) — **Disposabl Canvas** captures across affected targets (`web-desktop` + `web-mobile`, tablet/`ios-ipad-11` when responsive/iPad layout changed, and enabled `ios`/`ios-duo`/`android` in `light` + `dark`), interactive open/closed state checks (`interact` / `one verify --fps --json` / local `e2e`), zero unresolved Canvas comments (visually re-captured after the final UI edit), and zero iPad top-tab collisions, detached icons, or clipped `Select` rows. Skip visual proof demands on docs/backend-only PRs.
- **Completeness & "what looks fake?" check:** Inspect rendered screenshots/contact sheets for starter leftovers (`Home.tsx`, untouched `/sign-in`, default `SettingsSheet`, starter palette monoculture), half-baked 1-screen prototypes, `localStorage` mocks where Convex persistence belongs, missing loading/empty/error states, crude placeholder game geometry or uncontained bounds/collider drift, overlapping HUDs, nested bordered cards, AI-slop glow gradients, color-only status indicators, or obvious clipping/overflow/contrast regressions.

## Growing this guide & repo-local KBs

Keep reviews sharp without bloating this guide:

1. Periodically audit Disposabl's comments against human and bot findings using a read-only subagent.
2. **Universal bug classes & reasoning passes** → tighten or add one concise bullet here (keep this file compact; remove bullets made redundant by lint/check).
3. **Repo-specific operational invariants** (e.g., sandbox billing windows, `APP_SLOTS` schema rules, kit `pack.mjs` exclusions) → add to compact, path-scoped `.github/review-kb/<subsystem>.md` files (`<= 45` lines each) inside that repository so reviewers load only the invariants relevant to the diff.
