# Disposabl Workflow

_How agents and developers ship changes safely in an isolated worktree without touching the main checkout._

## 1. Pull `main` and create an isolated worktree

- **Repos with a remote `main` (default):** Never edit files directly in the main checkout. Fetch the latest `origin/main`, branch into a clean `disposabl/<slug>` worktree, and install dependencies fail-closed (`--frozen-lockfile` whenever `bun.lock` is committed):

```sh
git fetch origin main && \
  git worktree add ../<repo>-<slug> -b disposabl/<slug> origin/main && \
  cd ../<repo>-<slug> && \
  if [ -f bun.lock ]; then bun install --frozen-lockfile; else bun install; fi
```

- **Brand-new apps (provision immediately after scaffolding):** Scaffold with `bunx create-disposabl-app@latest <dir>`, lock `platforms` and identity in `disposabl.json`, and **immediately** run `disposabl apps create --no-update` back-to-back before writing backend or UI code so the hosted app, GitHub remote, and Convex deployment are provisioned and visible to the user right away. Only stay local-only when the `disposabl` CLI is absent or signed out.
- **Testing `@disposabl/kit` changes locally before publishing:** Use `bun patch @disposabl/kit` inside a worktree, test Before vs. After (and browse `<preview-url>/docs/agent` if symlinked), then upstream the proven patch to `create-disposabl-app` and remove the patch entry once published.

Keep each branch focused on one clear change. When fixing a tracked GitHub issue, include `Fixes #<number>` in the PR body.

## 2. Build, verify affected surfaces, and update `CHANGELOG.md`

1. Make minimal, clean edits. For UI changes, follow [design-craft.md](./design-craft.md) and score every primary screen `PASS / REVISE` before verifying.
2. Run **only** the verification rows that match your changed surfaces in [verify-and-ship.md](./verify-and-ship.md):
   - Always run `one check` (every platform in `disposabl.json`), `bun run check`, `bun run lint`, and `bun run build`.
   - For UI changes: run `one verify --fps --json`, visual inspection (`view_image`/`read_file`), local `e2e` (when configured), and **Disposabl Canvas** (`ios-17-pro`, `and-pixel-10`, `ios-ipad-11`, `ios-duo-book`, light + dark, tab taps + `get errors 5`) whenever `ios` or `android` is affected (After-only for brand-new features; Before/After for existing UI changes). Never rely on headless Web Chromium alone for mobile UI.
   - For docs/backend-only changes: skip browser/video proof and verify with deterministic checks, tests, and behavioral CLI/HTTP checks.
3. For user-facing changes, add a short plain-English entry at the top of `CHANGELOG.md` (skip for internal `chore:`/`ci:`/`refactor:`/`docs:`/`test:` PRs).

## 3. Open the PR and run CI + fresh-subagent review in parallel

Push the worktree branch and open a PR against `main`:

```sh
git push -u origin HEAD
gh pr create --base main --title "<type>: <concise title>" --body "<summary>"
```

Opening the PR triggers CI checks, optional preview deployment (same-repo PRs with `CONVEX_DEPLOY_KEY_PREVIEW` configured), and any configured review bots. **While CI runs, work in parallel:**

1. **Verify the preview (with local fallback):** When CI publishes a preview URL and UI/docs changed, verify the affected routes against it without touching the main checkout (and post Proof v2 via `verify-proof.ts --post-pr` when UI changed). For repos without preview deployments, rely on local verification instead of waiting.
2. **Run an independent Disposabl review** in parallel with other review bots using [code-review.md](./code-review.md) — spawn a **fresh subagent** with no author conversation or reasoning (giving it read-only repo access at PR head with no code edits, the PR diff, current review threads, any E2E/visual proof artifacts, and `code-review.md`) to post concise inline `path:line` review threads and one upserted `<!-- disposabl_code_review -->` PR summary comment directly on the PR (re-fetching open threads right before posting to avoid duplicating parallel bots). Never skip posting the review, let the author agent review/update its own review, or replace it with an author-written paraphrase. Before merging, confirm a `<!-- disposabl_code_review -->` summary exists for `headSha` (never merge on an external bot alone, even after closing or superseding earlier PRs). In plain CLI sessions without subagent support, request an independent human/separate reviewer and hold the PR until they review `headSha`.
3. **Wait for both CI checks and PR reviews:** `gh pr checks <pr> --watch` only watches check runs, not PR reviews.
   - **In an agent harness with a reactive PR watch tool (preferred):** Watch the PR reactively so check completions, bot reviews, and human comments wake you without polling.
   - **In plain CLI sessions:** Wait for checks with `gh pr checks <pr> --watch`, then inspect review state via `gh pr view <pr> --json headRefOid,reviews,reviewDecision,comments`, `gh api repos/{owner}/{repo}/pulls/<pr>/reviews`, and a paginated GraphQL `reviewThreads` query (`gh api graphql --paginate` reading each thread's `isResolved` and inline comments, since `gh pr view` and `/reviews` omit inline thread resolution state). Hold the PR if `reviewThreads` state cannot be read.
   - **No bot or stalled bot:** If no external review bot is configured, rely on the independent Step 3.2 review. If an installed review bot stalls past ~5 minutes on `headSha`, retrigger once; if it still does not respond, exclude **only that timed-out bot** on a **low-risk** PR when CI and the independent review are green (all requested human reviewers must still review `headSha`).

## 4. Address comments and fix CI issues

Resolve feedback in strict priority order:

1. **Human review comments (highest priority):** Always treat human comments as authoritative. Address every human request first, or reply clearly if a trade-off needs a decision.
2. **CI failures and `P0`/`P1` findings:** Fix failing checks, type/lint/test errors, visual/E2E failures, and real bugs raised by Disposabl review or review bots.
3. **Lightweight `P2` findings:** Fix clean edge cases; if a bot comment is factually wrong against the live spec or code, reply concisely with evidence and move on.

Push updates to the same `disposabl/<slug>` branch, spawn a fresh subagent to re-review the new head (updating the single `<!-- disposabl_code_review -->` summary comment in place, resolving verified-fixed independent threads, and explicitly auditing the fix delta itself for regressions when touching state machines, leases, or health probes), and re-verify until CI is green and every expected reviewer covers the latest `headSha`. Once a PR is approved, do not bolt unrelated refactors or new subsystems onto it — merge and open a follow-up PR so review state stays small and converges. Cap autonomous repair loops at 2–3 focused pushes before escalating to a human.

## 5. Auto-merge or hold, then delete the worktree

- **Auto-merge** when CI is green, inline `reviewThreads` resolution state has been verified (hold if unreadable), all human comments are resolved, zero unresolved `P0`/`P1` findings remain across all reviewers (never treat an automated bot's numeric score alone as sufficient while an open `P0`/`P1` thread exists — even an outdated bot `P1` thread blocks auto-merge until the bot approves `headSha` or a human explicitly resolves/dismisses it with rationale), every expected reviewer including Disposabl Code Review (excluding only a timed-out external bot under the Step 3 low-risk exception — never a requested human reviewer) has covered `headSha`, **and** either:
  - the PR is **low-risk** (docs, copy, isolated UI polish, tests, or small contained fixes with Disposabl review Confidence `>= 4/5`), **or**
  - the PR / code review is **approved** (human approval, or bot + Disposabl review approval at `>= 4/5` for non-sensitive changes).
- **Hold for human merge** when the PR changes sensitive areas without **explicit human approval** (DB schema cutovers, auth, payments, secrets, release CI, verifier gates) or leaves an open product question.

Merge without `--delete-branch` while the linked worktree is still attached, confirm GitHub reports `MERGED`, and only then remove the worktree, delete the branch, and fast-forward the main checkout:

```sh
gh pr merge <pr> --squash && \
  [ "$(gh pr view <pr> --json state --jq .state)" = "MERGED" ] && \
  cd <main-checkout> && \
  git worktree remove ../<repo>-<slug> && \
  git branch -D disposabl/<slug> && \
  (git push origin --delete disposabl/<slug> 2>/dev/null || true) && \
  git pull --ff-only origin main
```

## 6. Improve reviews continuously

Whenever another reviewer catches a real recurring bug class or design gap that `code-review.md` missed (or a rule causes false positives), fold a one-line refinement back into `code-review.md` in the next `@disposabl/kit` update so the guide stays sharp and compact. To file Disposabl / `@disposabl/kit` bugs, improvements, or RFCs from any repo, see [starter-services.md](./starter-services.md#reporting-bugs-improvements-feature-requests--rfcs).
