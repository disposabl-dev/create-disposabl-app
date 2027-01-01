# Disposabl Code Review

_Bug-focused code, design, and verification review guide for the Disposabl stack (`One`, `React 19`, `Tailwind v4`, `Convex`, `@convex-dev/state-machines`, `@disposabl/kit`, and `create-disposabl-app`)._

## Principles & review priority

- **Fresh subagent, direct posting on every push:** Never let the author agent review its own code, update its own review, or paraphrase an offline review. Spawn a **fresh subagent** with zero author reasoning (read-only at PR head, PR diff, open threads, visual/Canvas artifacts, matching `.github/review-kb/*.md`, and this guide) and post directly on Round 1 **and every subsequent fix push** (never skip urgent PRs or intermediate commits).
- **Load repo context, local KB & outside-diff callers:** Read PR scope/cutover notes, `AGENTS.md`, architecture specs (`docs/diagrams.md`, `platforms.generated.json`), and matching `.github/review-kb/*.md`. For every renamed, removed, or changed symbol, table, route, CLI flag, tool name, or `disposabl.json` field, grep callers, error/recovery strings, tests, CI workflows, and docs outside the diff.
- **Prove claims empirically — zero speculative false positives:** Run real checks (`node --check`, `bash -n`, compiled CSS, live Node/Bun/test repros, bundled tarball checks, typechecks) and verify external APIs, flags, and hooks against pinned `node_modules/`, `apps/app/.one/docs/`, or live specs before filing. Skip style nitpicks, speculative refactors, and lint-covered formatting.
- **Human comments first & clean bot dedup:** Human comments outrank Disposabl review and every bot — never override human direction. Run in parallel with review bots, re-fetching open PR threads **immediately before posting** to avoid duplicating same-line findings unless adding stronger evidence, severity, or a better fix. Never rate `5/5` while a valid peer `P0`/`P1` remains open or only partially mitigated. Retract plainly and resolve if disproven.

## Tone, presentation & single-summary upsert

- **Upsert one PR summary comment:** Tag with `<!-- disposabl_code_review -->`. On re-reviews, **edit it in place** — increment `Reviews (N)`, append the score (`Scores: 3/5 → 5/5`), and update `Reviewed <headSha>`. Keep the review body attached to inline threads to one pointer line (`Reviewed <sha> — inline findings attached; see updated Disposabl Code Review summary.`). If edits are unavailable, post a compact delta with `<!-- disposabl_code_review -->` and `headSha`.
- **Keep summaries `<= 140` words of prose (even on 5-round PRs):** Lead with behavior and outcomes, not file-by-file changelogs. List *open* in-diff findings under `### Findings` (never duplicate `### Comments Outside Diff`), and note what was checked vs. not rerun in the footer. On re-reviews, limit `### Previous-thread outcomes` to **only the latest round** in 1–2 bullets and collapse earlier rounds to one count (e.g., `Prior rounds: 4 resolved`).

### PR summary comment

````markdown
<!-- disposabl_code_review -->

## Confidence Score: 4/5

**[Low | Medium | High impact]** One-sentence merge-readiness verdict and any open blocker.

### Findings

1. **P2** · Short symptom headline — [`path/to/file.ts:42`](<thread-or-blob-url>)

### Summary

One plain sentence describing the user or system outcome.

- Concrete behavior change

### Previous-thread outcomes

- Resolved: latest-round fixed or retracted finding (1–2 bullets max; omit on Round 1).
- Prior rounds: N resolved (include only when Reviews >= 3).

### Comments Outside Diff

- **P1** · Short symptom headline (`path/outside/diff.ts:18`) — 1–2 sentences for unchanged-code bugs or CI/merge blockers only; never dump in-diff findings here.

<details open>
<summary>Diagram</summary>

```mermaid
flowchart LR
  Client["Client / CLI"] -->|"request"| API["Convex API"] -->|"persist"| DB["Convex state"]
```

</details>

<sub>Disposabl Code Review · Reviews (1) · Scores: 4/5 · Reviewed `abc1234` · Checked: diff, callers, CI (tests/visuals not rerun)</sub>
````

- **Header, impact & `1–5` scale:** Always use `## Confidence Score: X/5`. Scope impact to the **entire PR**: `Low` (docs/copy/deps/tiny fix), `Medium` (single subsystem/UI), `High` (cross-service, billing, auth, native bridge, migration). Scale: **`5/5`** 0 open `P0`/`P1`/`P2` across all reviewers (or acknowledged non-blocking tradeoffs); **`4/5`** 0 open `P0`/`P1`, minor `P2` or non-blocking proof gap; **`3/5`** 1–2 open `P1`s, failing CI, or merge conflict; **`2/5`** 3+ open `P1`s or broad contract/data breakage; **`1/5`** open `P0`.
- **Diagram:** Include one compact GitHub-safe `mermaid` diagram (`flowchart LR/TD` 5–9 nodes or `sequenceDiagram` 3–5 participants, quoted labels, no HTML/custom themes) inside `<details open><summary>Diagram</summary>...</details>` when architecture or multi-actor flow changed. Keep on in-place edits; omit on docs, copy, dep bumps, tiny fixes, or fallback delta comments.

### Inline code comments (`path:line`)

Post in-diff findings as inline PR review threads on exact `path:line` — never in the summary. Resolve verified-fixed independent threads on re-review.

```markdown
**P1 · Short 4–6 word symptom headline**

Exact trigger and concrete user/system consequence in 1–2 sentences. Give the minimal fix directly (add a `suggestion` block when exact and <= 6 lines).

_Verified by:_ Optional 1-line pointer to repro, caller, test, or live spec.
```

- **`P0`** — Security flaw (including unauthenticated `0.0.0.0` binds/token leaks), cross-user data leak/deletion, data loss, or guaranteed crash. **`P1`** — Functional bug, broken contract, race/retry duplication, blank/broken core flow, CI/secret leak, or native/OTA build break. **`P2`** — Concrete UX/visual/a11y defect, edge-case regression, or missing test/changelog coverage.
- Never under-rate unauthenticated network exposure or blank primary screens as `P2`. Target **`<= 80` words** (2–4 sentences), symptom-first headline.

## Mandatory Adversarial Fix-Delta Pass (`Reviews >= 2`)

On every re-review, **never stop at checking Round 1 threads** or tunnel-vision on tiny fix diffs. Treat `prevSha..headSha` as untrusted new code:

1. **Inverse edge cases of prior fixes:** Try to break fixes that followed earlier review advice (prefix sorting, split locks, cache changes) with inverse inputs or overlapping callers.
2. **Post-lock re-checks & in-flight exclusion:** After acquiring any lock/semaphore (especially split/relaxed locks), verify mutable state and deferral/exclusion guards are re-read, and exclusive modes check already in-flight work — not just queued items.
3. **Terminal/approved cycle reuse, sibling states & dangling callers:** Trace repeat mutations targeting `approved`/`live` entities and adjacent tracks/states; verify fallible prep completes before retiring live processes/credentials; after deleting a branch/capability, grep CLI flags, API inputs, UI controls, and error strings that still advertise it.
4. **Global listeners, layer stacks & branch symmetry:** Trace nested overlays (Menu inside Dialog breaking Tab trap or Esc closing parent), cache `restore`/`save` pairs, sibling & non-streaming/fallback branch parity, and TOCTOU windows from removed re-reads.
5. **CLI & tool flag semantics:** Verify exact tool behavior on fixup edits (`node --check` checks only its first positional file; `git diff --no-renames` turns moves into delete+add).

## Six High-Yield Review Passes

Run only passes matching files in the diff (plus matching `.github/review-kb/*.md`).

### Pass 1 — Concurrency, resource budgets, authz & Convex backend

- **Multi-event interleaving, post-lock re-checks & in-flight exclusion:**
  - *Rapid calls in one poll/debounce window:* Omitted fields must not reset to `null`, unread updates must not be clobbered, and merged queued updates must not cross-contaminate targets/routes.
  - *Mid-flight & post-lock races:* Trace edits during capture, reconnect failures before `ready`, per-iteration `AbortSignal`, release-not-acquire idle timers, and deletions before late writebacks (re-check existence to prevent orphan resurrection). Re-read mutable state and deferral/exclusion guards *after* acquiring locks/semaphores, and check already in-flight work (not only queued items) when entering exclusive modes.
  - *Resource budgets, backpressure & multi-process state:* Enforce streaming backpressure (`desiredSize` / drop-oldest), shared global concurrency caps across parallelized lanes, allocating heavy resources (pages/connections) *inside* semaphore permits rather than eagerly up front, and bounding sub-step timeouts below outer deadlines/lease TTLs. Lock cross-process file read-modify-write (atomic rename alone loses updates), clear hidden incompatible state across mode switches, refresh retry/dedup keys after re-login/expiry, never let hash dedup suppress non-visual status transitions, and evict stale/404 entries from bounded caps.
- **Auth, delegated credentials, webhooks & privacy:** Derive callers via `requireUserId()` server-side; verify target ownership (`appId`/`projectId`, deployment type, `_storage` before delete/overwrite); keep operator/migration functions `internal*`; never leak raw `Error.message` in public `ConvexError`; enforce privacy/retention boundaries across follow-up turns; redact secrets *before* truncating/chunking logs. Verify collaborator actions cannot redirect/consume an owner's credentials across apps or supply cross-app external resource IDs; verify inbound webhook/email sender authenticity (not just transport signature) and allowlist/isolate unknown event types instead of falling through defaults.
- **Convex reactivity, terminal cycles, destructive ordering & payments:** No `Date.now()` in cached queries; use `.paginate()` (never cursor-less `.take()` loops; destructive delete loops exempt; max 1 `.paginate()` per function); avoid unindexed `.filter()` on large/system tables. Store monotonic sequence counters on permanent parent rows (never deletable child rows), re-check fresh state *after* external calls, reschedule watchdogs when discarding stale stops, fail closed on probe timeouts/missing capabilities, persist paid settlements before throwable writes (`maxRetries: 0` on non-idempotent billable POSTs), distinguish `null` override clears from explicit `*Disabled` flags, mark permanent deletes `destructive: true`, and regenerate `platforms.generated.json` when exposed operations or `ui` bindings change. Trace repeat mutations targeting `approved`/`live` entities and adjacent tracks/states; complete fallible prep (port bind, log/file open, validation, replacement credential attach) *before* retiring healthy running processes or credentials; never downgrade startup/primary failures to exit 0 based on *planned* fallback work. In StoreKit/Play Billing, pass explicit `basePlanId`/`interval` through native bridges (never default to `monthly`), fail closed on sandbox vs. live (`if (sandbox && !purchase.sandbox)` and never overwrite active live subscriptions with sandbox receipts), isolate per-receipt restore errors, and keep unresolved offers loading with an inline retry on `store.load()` failure.

### Pass 2 — Web WAI-ARIA, pointer geometry, numeric counterexamples & One UI

- **WAI-ARIA, keyboard & pointer bubbling:** On dialogs, sheets, popovers, menus, and tablists, verify focus entry/trap/restore, `aria-labelledby`/`aria-describedby`, `Field.Label` `htmlFor` ↔ input `id`, `Escape` + nested modal/menu `Tab` stacking, `tablist` arrow-key nav, full-date `aria-label`s on calendars, URL query modes against disabled capabilities (`?mode=forgot-password`), every prop-enum branch (`inline-start`/`inline-end`), and `e.stopPropagation()` on `mousedown`/`mouseup`/`pointerdown` (not only `click`) inside pan/zoom containers.
- **Numeric & locale counterexamples:** Plug boundary values (`0`, `1`, fractional/sub-unit values, extreme container aspect ratios, DST spring-forward, non-English CLDR locales) into geometry, layout caps, date/time steppers, and `i18n` plural/rich-tag validators (per-form parity, `=n` exact overrides including undefined base keys, parse-before-interpolate, `defaultLocale` fallback plural rules).
- **One, React 19 & Tailwind v4:** Wrap mobile scrollable forms/sheets in `<UI.Scroll>` / `<UI.VirtualList>`; keep styles in `apps/app/styles/globals.css`; use inherited `--dir` (`1`/`-1`) instead of `rtl:`; declare variant-supporting utilities with `@utility` (never `@layer utilities`); keep `active:scale-*` on an inner visual layer (never `<button>` hit targets) and include `scale`/`translate` in `transition-[...]` with `motion-reduce:`; flag conditional hooks (`a || useHook()`) and premature object-URL/ref revocations; enforce `>= 44px` mobile tap targets (`48dp` Android, pairing `sm:min-h-*`), WCAG AA contrast (`>= 4.5:1`) in light & dark, visible `focus-visible` outlines, and desktop/macOS parity.

### Pass 3 — CI secret-flow, OS/process primitives, CLI & micro-syntax

- **CI secret-flow & workflow graph:** Audit step-level `env`/`secrets` blast radius — never expose deploy/signing/store secrets (`CONVEX_DEPLOY_KEY`, keystores, store keys) to `one check`, `lint`, `test`, or `one updates publish`. Verify script env vars are wired in YAML, path-skip filters cover all `turbo.json` inputs, concurrent PR-close/deploy workflows don't race, and external registry/API lookups use bounded timeouts/retries with fail-closed error classification instead of swallowing failures into defaults.
- **Embedded micro-syntax, dual parsers & normalization:** Parse inline CSS shorthands in template strings, Bash constructs (`timeout` cannot exec shell functions; single-quote magic git pathspecs `':(top)...'`; collect all background `wait` exit codes), regex edge cases (URLs with parentheses), dual CLI flag parsers (`--flag=val` vs `--flag val`, omitted vs explicit `""`), identifier normalization collisions, and non-streaming/fallback branch symmetry.
- **OS, filesystem, process-group primitives & fail-closed CLI:** Watch config parent directories rather than single file inodes (atomic rename breaks single-file `fs.watch`); resolve child stdout captures on `'close'` (not `'exit'`); signal `-pid` process groups on timeout/cleanup; avoid self-matching `pkill -f`, mismatched `sudo` temp file permissions, and `--watch` wrappers that skip `SIGTERM` cleanup. Set non-zero exit codes before `--json` output (valid JSON on error), attach `'error'` listeners to `child_process.spawn()`, validate `http:`/`https:` before launching browsers, close WebSockets and memoize re-entrant `close()` on shutdown, keep platform shims faithful to `one/ui` hook return types and DOM prop forwarding, wire new `disposabl.json` fields into release/build detection across all platforms (including Android), bump `updates.runtimeVersion` on native bridge changes, and avoid top-level CLI side effects in bundled modules.

### Pass 4 — Refactor identity, platform bundlers & outside-diff callers

- **Platform overrides & DRY invariants:** Never delete `*.android.tsx`/`*.ios.tsx`/`*.macos.tsx` on `one check` alone — verify `@one/native-compiler` target support or `one build --target <platform>`. Verify callers don't rely on component or reference identity when wrapping primitives (e.g., `child.type === Primitive`). Verify refactored locks don't weaken shared synchronous ref-lock keys to per-op keys or stale React state, and every variant/export branch survives consolidation.
- **Outside-diff sweeps:** On renames/removals, grep backend error/recovery messages, MCP `.callTool()` widgets, `_scheduled_functions`, build/package archive exclusions, and companion repos/scripts.

### Pass 5 — Docs end-to-end execution & test fidelity

- **Execute doc recipes mentally:** Trace edited guide steps against live `package.json` scripts, CLI flags, runtime schema/regex validators on doc examples, and sibling guides for scope contradictions or silently dropped requirements.
- **Test fidelity & cleanup:** Keep tests minimal and critical. Verify negative/security tests actually reach the guard under test (not rejected earlier by an unrelated check), isolate test `cwd` from live repo git tags/history, avoid POSIX-only `sh`/`&` in cross-platform suites, test real entrypoints and interactive renders rather than bypassing via internal helpers, no-op mocks, or brittle source-text greps, clean up spawned `-pid` process groups on timeout/error, and pass explicit `./tests/` paths to `bun test`. Keep customer-facing `CHANGELOG.md` free of internal versions/paths, and verify new `docs/` files don't hijack `/docs` sort order.

### Pass 6 — Visual proof, Disposabl Canvas & completeness (UI & new-feature PRs)

- **Inspect real evidence & Canvas comment resolution:** For UI/interactive changes, verify matching evidence from [verify-and-ship.md](./verify-and-ship.md) — **Disposabl Canvas** captures across affected targets (`web-desktop` + `web-mobile`, tablet/`ios-ipad-11` when responsive/iPad layout changed, and enabled `ios`/`ios-duo`/`android` in `light` + `dark`), interactive open/closed state checks (`interact` / `one verify --fps --json` / local `e2e`), zero unresolved Canvas comments (re-captured after final UI edit), and zero iPad top-tab collisions, detached icons, or clipped `Select` rows. Skip visual proof demands on docs/backend-only PRs.
- **Completeness & "what looks fake?" check:** Inspect screenshots/contact sheets for starter leftovers (`Home.tsx`, untouched `/sign-in`, default `SettingsSheet`, starter palette monoculture), half-baked 1-screen prototypes, `localStorage` mocks where Convex persistence belongs, missing loading/empty/error states, crude placeholder game geometry or collider drift, overlapping HUDs, nested bordered cards, AI-slop glow gradients, color-only status indicators, or clipping/overflow/contrast regressions.

## Growing this guide & repo-local KBs

1. Periodically audit Disposabl's comments against human and bot findings with a read-only subagent.
2. **Universal bug classes & reasoning passes** → tighten or add one concise bullet here (keep this file compact; drop rules covered by lint/check).
3. **Repo-specific operational invariants** (e.g., billing windows, schema slot rules, starter archive exclusions) → add to path-scoped `.github/review-kb/<subsystem>.md` files (`<= 45` lines each) inside that repository.
