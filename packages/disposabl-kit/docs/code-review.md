# Disposabl Code Review

_A lightweight code review guide tailored to the Disposabl stack (`One`, `React 19`, `Tailwind v4`, `Convex`, `@convex-dev/state-machines`, `@disposabl/kit`, and `create-disposabl-app`)._

## Principles & review priority

- **Always use a fresh subagent:** Never let the author agent review or update its own code review. Always spawn a **fresh subagent** with no prior author conversation or reasoning — give it read-only access to the repository at the PR head, the PR diff, current PR review threads, and this guide — for both the initial review and any re-review after fixes.
- **Keep it light and bug-focused:** Flag real bugs, regressions, security holes, and broken contracts. Skip style nitpicks, speculative refactors, and formatting bikeshedding already handled by lint/check.
- **Human comments always come first:** Comments from humans carry higher importance than Disposabl code review or any automated review bot. Never override or ignore a human reviewer's direction.
- **Work cleanly alongside review bots:** Run Disposabl code review in parallel with other review bots. Avoid posting duplicate comments if a bot already flagged the exact same line unless adding concrete evidence or a better fix. If new context or a live spec proves a finding wrong, retract it plainly.

## Tone & presentation

Keep both the **PR summary comment** and **inline code comments** calm, concise, and direct:

### PR summary comment

```markdown
## Confidence Score: 4/5

**[Low | Medium | High impact]** One-sentence verdict on merge readiness and any open blocker.

### Summary

One plain sentence describing the change.

- Concrete change 1
- Concrete change 2
```

- **Confidence scale:** `5/5` safe to merge cleanly; `4/5` safe after a minor `P2` or quick verification; `3/5` real `P1` should be fixed before merge; `1–2/5` blocking `P0`, broken flow, or data-loss risk.
- Add a small `mermaid` `flowchart` inside `<details>` **only** when architecture or data flow changed meaningfully.

### Inline code comments (`path:line`)

```markdown
**P1 · Short symptom headline**

Explain the exact trigger in this line/path and its concrete consequence in 1–2 sentences. Give the minimal fix directly (add a `suggestion` block when the patch is small and exact).
```

- **`P0`** — Security flaw, cross-user data leak, data loss, or guaranteed crash.
- **`P1`** — Real functional bug, broken contract, race/retry duplication, or CI/build break.
- **`P2`** — Concrete UX defect, edge-case regression, or missing test/changelog coverage for a visible change.
- Keep every comment to **2–4 plain sentences**. No lecturing, no praise padding, no hypothetical edge cases.

## Stack checklist (lightweight)

Scan the diff against the checks that apply to the changed files — not every PR touches every area.

### 1. Convex backend, auth & state machines

- **Auth & ownership:** Derive callers via `requireUserId()` server-side; never trust a client-passed `userId`. Keep operator/debug queries (such as `viewer.ts`) `internalQuery`.
- **Retries, concurrency & fencing:** Actions, Workpool workers, and webhooks retry and can time out. Re-check `opSeq`/state *after* external API calls before writing, recover existing remote resources on retry instead of creating duplicates, separate transient `429`/`5xx` from revoked credentials, and never treat an installation-scoped `404` as proof a remote repo or resource was deleted.
- **Destructive ops & platform spec:** Mark permanent deletes `destructive: true` (so CLI requires `--yes` and HTTP maps to `DELETE`), and regenerate `packages/backend/platforms.generated.json` when exposed operations or `ui` bindings change.
- **Partial failures & cutovers:** If a DB mutation commits before a remote secret/config sync can fail, keep retries able to re-sync instead of returning a no-op success. Check slug/hostname uniqueness across active tables before returning live URLs, and avoid dropping in-flight jobs or overwriting user-owned labels/metadata during updates.

### 2. One, React 19 & Tailwind v4 UI (`apps/app`)

- **Native scrolling & sheets:** Wrap scrollable mobile forms and sheets in One's `<Screen>`, `<Scroll>`, or `<VirtualList>` rather than relying on bare `overflow-auto`. Dismiss iOS sheets cleanly before swapping root navigators.
- **Tailwind v4 & single CSS:** Keep `apps/app/styles/globals.css` as the single stylesheet (no inline `style={{`, no `backdrop-filter`, `-webkit-*`, `appearance:`, or `scroll-behavior`). Remember Tailwind v4's `scale-*` and `translate-*` utilities animate the standalone `scale`/`translate` CSS properties — include them in `transition-[...]` and gate transitions/fills with `motion-reduce:`.
- **Async & React state safety:** Cancel active timers or hold actions if `disabled` turns `true` mid-interaction. Catch async handler rejections so buttons never stay stuck in a confirmed state. Handle `Fragment` children when inspecting `Children.toArray()`, derive headings/UI from live state rather than `initialMode`, subscribe to resize/theme changes in hooks, and prevent background async tasks from clearing a shared `busy` lock.
- **Mobile & craft floor:** Keep mobile tap targets `>= 44px` (`h-11` / `min-h-11`), including icon remove chips and links. Catch nested bordered cards, decorative non-exception badges, `font-bold` (`700`) outside display/hero text, missing `tabular-nums` on numbers, and menus that lose Escape/keyboard focus return.

### 3. `@disposabl/kit`, starter & CI hygiene

- **Shims & contracts:** Keep web/MCP shims (like `one-mcp-shim.web.tsx`) faithful to their runtime contracts (async methods return promises; `disabled` is forwarded).
- **CI, Turbo & concurrency:** When build steps read backend sources or external CLI versions (`ONE_VERSION`), include them in Turbo/cache inputs so stale artifacts aren't reused. Bound worker concurrency in batch scripts instead of unbounded `Promise.all`. Verify moved test directories still run in CI, and check that user-facing changes include a short `CHANGELOG.md` entry.

## Growing this guide

Run this review in parallel with human reviewers and any configured review bots on every PR:

1. Compare Disposabl's comments against human and bot feedback after each PR.
2. When a reviewer catches a real recurring bug class that this guide missed, add **one concise bullet** to the matching section above in the next `@disposabl/kit` update.
3. Remove or tighten any bullet that produces false positives or noise so the guide stays brief, sharp, and trustworthy on its own.
