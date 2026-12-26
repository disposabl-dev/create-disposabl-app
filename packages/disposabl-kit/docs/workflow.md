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

- **Brand-new local-only projects (`bun create disposabl-app` before provisioning a remote):** Keep working locally with `bun install` and local verification until a Git remote `main` and lockfile exist.

Keep each branch focused on one clear change. When fixing a tracked GitHub issue, include `Fixes #<number>` in the PR body.

## 2. Build, verify locally, and update the changelog

1. Make minimal, clean edits. For UI changes, run the 5-point self-critique pass in [design-craft.md](./design-craft.md).
2. Run local checks for every platform enabled in `disposabl.json` (see [verify-and-ship.md](./verify-and-ship.md)):
   ```sh
   bun run check && bun run lint && bun run build
   cd apps/app && one verify --json
   ```
   Verify live iOS and Android flows with `disposabl canvas` and macOS with `one build --target macos` when UI or native behavior changes.
3. For user-facing changes, add a short, plain-English entry under today's date at the top of `CHANGELOG.md`.

## 3. Open the PR and run CI + code review in parallel

Push the worktree branch and open a PR against `main`:

```sh
git push -u origin HEAD
gh pr create --base main --title "<type>: <concise title>" --body "<summary>"
```

Opening the PR triggers CI checks, optional preview deployment (same-repo PRs with `CONVEX_DEPLOY_KEY_PREVIEW` configured), and any configured review bots. **While CI runs, do not sit idle — work in parallel:**

1. **Verify the preview (with local fallback):** When CI publishes a preview URL, verify the changed route/flow against it without touching the main checkout. For forks or repos without `CONVEX_DEPLOY_KEY_PREVIEW` configured (where the deploy step succeeds without publishing a URL), rely on local `one dev` / `one verify --json` + `disposabl canvas` verification instead of waiting for a preview URL.
2. **Run an independent Disposabl code review** in parallel with other review bots using [code-review.md](./code-review.md) — spawn a **fresh subagent** with no author conversation or reasoning (giving it read-only access to the repo at the PR head, the PR diff, current review threads, and `code-review.md`) to post concise inline code comments and a PR summary comment. Never let the author agent review or update its own review. In plain CLI sessions without subagent support, request an independent human/separate reviewer and hold the PR until they review the current `headSha`.
3. **Wait for both CI checks and PR reviews:** `gh pr checks <pr> --watch` only watches check runs, not PR reviews from humans or review bots.
   - **In an agent harness with a reactive PR watch tool (preferred):** Watch the PR reactively so check completions, bot reviews, and human comments wake you without polling.
   - **In plain CLI sessions:** Wait for checks with `gh pr checks <pr> --watch`, then inspect review state with `gh pr view <pr> --json headRefOid,reviews,reviewDecision,comments` (and `gh api repos/{owner}/{repo}/pulls/<pr>/reviews`) to confirm expected reviewers covered the current `headSha`. If an installed bot has not posted yet, wait briefly and re-check once rather than tight-looping.
   - **No bot or stalled bot:** If no external review bot is configured on the repo, rely on the independent review from Step 3.2 (a fresh subagent in agent harnesses, or an independent human/separate reviewer in plain CLI sessions). If an installed review bot stalls past ~5 minutes without posting on the current `headSha`, retrigger it once; if it still does not respond, exclude **only that timed-out bot** on a **low-risk** PR when CI and the independent Step 3.2 review are green (all other expected reviewers — including any requested human reviewers — must still review `headSha`; otherwise hold for human review).

## 4. Address comments and fix CI issues

Resolve feedback in strict priority order:

1. **Human review comments (highest priority):** Always treat comments from humans as authoritative. Address every human request first, or reply clearly if a trade-off needs a decision.
2. **CI failures and `P0`/`P1` findings:** Fix failing checks, type/lint/test errors, and real bugs raised by Disposabl code review or review bots.
3. **Lightweight `P2` findings:** Fix clean, low-effort edge cases; if a bot comment is factually wrong against the live spec or code, reply concisely with evidence and move on.

Push updates to the same `disposabl/<slug>` branch, run an independent re-review on the new head (spawn a fresh subagent, or wait for the separate reviewer in plain CLI sessions — never reuse the author agent), and re-verify until CI is green and every expected reviewer (excluding only a timed-out bot under the Step 3 low-risk exception) has covered the latest `headSha`. Cap autonomous repair loops at 2–3 focused pushes before escalating to a human.

## 5. Auto-merge or hold, then delete the worktree

- **Auto-merge** when CI is green, all human comments are resolved, zero unresolved `P0`/`P1` findings remain, every expected reviewer (excluding only a timed-out bot under the Step 3 low-risk exception — never a requested human reviewer) has responded on the current `headSha`, **and** either:
  - the PR is **low-risk** (docs, copy, isolated UI polish, tests, or small contained fixes with Confidence `>= 4/5`), **or**
  - the PR / code review is **approved** (human approval, or bot + Disposabl review approval at `>= 4/5` for non-sensitive changes).
- **Hold for human merge** when the PR changes sensitive areas without **explicit human approval** (DB schema cutovers, auth, payments, secrets, release CI) or leaves an open product question.

Merge without `--delete-branch` while the linked worktree is still attached, confirm GitHub reports `MERGED` (not merely queued or failed), and only then remove the worktree, delete the branch, and fast-forward the main checkout:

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

When running Disposabl code review alongside human reviewers and automated review bots, compare what Disposabl caught against what other reviewers caught. Whenever another reviewer catches a real recurring bug class that [code-review.md](./code-review.md) missed (or a rule causes false positives), spawn a read-only audit subagent across recent PRs if needed and fold one-line refinements back into [code-review.md](./code-review.md) in the next `@disposabl/kit` update. Over time, the shared guide stays light while catching the issues that actually matter in this codebase.
