# Disposabl Workflow

_How agents and developers ship changes safely in an isolated worktree without touching the main checkout._

## 1. Pull `main` and create an isolated worktree

- **Repos with a remote `main` (default):** Never edit files directly in the main checkout. Fetch the latest `origin/main`, branch into a clean `disposabl/<slug>` worktree, and install dependencies (use `--frozen-lockfile` when `bun.lock` is committed):

```sh
git fetch origin main
git worktree add ../<repo>-<slug> -b disposabl/<slug> origin/main
cd ../<repo>-<slug>
[ -f bun.lock ] && bun install --frozen-lockfile || bun install
```

- **Brand-new local-only projects (`bun create disposabl-app` before provisioning a remote):** Keep working locally with `bun install` and local verification until a Git remote `main` and lockfile exist.

Keep each branch focused on one clear change. When fixing a tracked GitHub issue, include `Fixes #<number>` in the PR body.

## 2. Build, verify locally, and check the preview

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

Opening the PR triggers CI checks, optional preview deployment (same-repo PRs with `CONVEX_DEPLOY_KEY_PREVIEW` configured), and any configured review bots (such as Greptile). **While CI runs, do not sit idle — work in parallel:**

1. **Verify the preview (with local fallback):** When CI publishes a preview URL, verify the changed route/flow against it without touching the main checkout. For forks or repos without `CONVEX_DEPLOY_KEY_PREVIEW` configured (where the deploy step succeeds without publishing a URL), rely on local `one dev` / `one verify --json` + `disposabl canvas` verification instead of waiting for a preview URL.
2. **Run a Disposabl code review** in parallel with Greptile and other review bots using [code-review.md](./code-review.md) — post concise inline code comments and a PR summary comment.
3. **Wait for both CI checks and PR reviews:** `gh pr checks <pr> --watch` only watches check runs, not PR reviews from humans or bots like Greptile. Use your agent harness's PR watch tool (or `gh event listen` / `gh pr view <pr> --json reviews,reviewDecision,comments`) to confirm every configured reviewer has reviewed the current head SHA (never busy-poll or sleep). If no external review bot is installed on the repo, rely on Disposabl's fresh-context review; if an installed bot (e.g. Greptile) stalls past ~5 minutes without posting on `headSha`, retrigger or proceed only if the PR is low-risk and Disposabl's fresh-context review + CI are green (otherwise hold for human review).

## 4. Address comments and fix CI issues

Resolve feedback in strict priority order:

1. **Human review comments (highest priority):** Always treat comments from humans as authoritative. Address every human request first, or reply clearly if a trade-off needs a decision.
2. **CI failures and `P0`/`P1` findings:** Fix failing checks, type/lint/test errors, and real bugs raised by Disposabl code review, Greptile, or other bots.
3. **Lightweight `P2` findings:** Fix clean, low-effort edge cases; if a bot comment is factually wrong against the live spec or code, reply concisely with evidence and move on.

Push updates to the same `disposabl/<slug>` branch and re-verify until CI is green and reviews cover the latest `headSha` (cap autonomous repair loops at 2–3 focused pushes before escalating to a human).

## 5. Auto-merge or hold, then delete the worktree

- **Auto-merge** when CI is green, all human comments are resolved, zero unresolved `P0`/`P1` findings remain, every expected reviewer has responded on the current `headSha`, **and** either:
  - the PR is **low-risk** (docs, copy, isolated UI polish, tests, or small contained fixes with Confidence `>= 4/5`), **or**
  - the PR / code review is **approved** (human approval, or bot + Disposabl review approval at `>= 4/5` for non-sensitive changes).
- **Hold for human merge** when the PR changes sensitive areas without **explicit human approval** (DB schema cutovers, auth, payments, secrets, release CI) or leaves an open product question.

Merge without `--delete-branch` while the linked worktree is still attached (Git refuses to delete a branch checked out in an active worktree), then remove the worktree, delete the branch, and fast-forward the main checkout:

```sh
gh pr merge <pr> --squash
cd <main-checkout>
git worktree remove ../<repo>-<slug>
git branch -D disposabl/<slug>
git push origin --delete disposabl/<slug> 2>/dev/null || true
git pull --ff-only origin main
```

## 6. Improve reviews continuously

When running Disposabl code review alongside Greptile and human reviewers, watch for recurring stack-specific catches that our review missed (or noisy rules that cause false positives) and fold one-line refinements back into [code-review.md](./code-review.md). Over 50–100 reviews, the shared guide stays light while catching the issues that actually matter in this codebase.
