# Disposabl Workflow

_How agents and developers ship changes safely in an isolated worktree without touching the main checkout._

## 1. Pull `main` and create an isolated worktree

Never edit files directly in the main checkout. Always fetch the latest `origin/main` and branch onto a clean `disposabl/<branch-name>` worktree:

```sh
git fetch origin main
git worktree add ../<repo>-<slug> -b disposabl/<slug> origin/main
cd ../<repo>-<slug>
bun install --frozen-lockfile
```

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

Opening the PR triggers CI checks, the automatic preview deployment, and any configured review bots (such as Greptile). **While CI runs, do not sit idle — work in parallel:**

1. **Verify the preview** once the preview URL is ready (confirm the changed route/flow works cleanly without touching the main checkout).
2. **Run a Disposabl code review** in parallel with Greptile and other review bots using [code-review.md](./code-review.md) — post concise inline code comments and a PR summary comment.
3. **Wait for CI and reviews** using reactive watches (`gh pr checks <pr> --watch` or your agent harness's PR watch tool; never busy-poll or sleep).

## 4. Address comments and fix CI issues

Resolve feedback in strict priority order:

1. **Human review comments (highest priority):** Always treat comments from humans as authoritative. Address every human request first, or reply clearly if a trade-off needs a decision.
2. **CI failures and `P0`/`P1` findings:** Fix failing checks, type/lint/test errors, and real bugs raised by Disposabl code review, Greptile, or other bots.
3. **Lightweight `P2` findings:** Fix clean, low-effort edge cases; if a bot comment is factually wrong against the live spec or code, reply concisely with evidence and move on.

Push updates to the same `disposabl/<branch-name>` branch and re-verify until CI is green (cap autonomous repair loops at 2–3 focused pushes before escalating to a human).

## 5. Auto-merge or hold, then delete the worktree

- **Auto-merge** (`gh pr merge <pr> --squash --delete-branch`) when CI is green, all human comments are resolved, zero unresolved `P0`/`P1` findings remain, **and** either:
  - the PR is **low-risk** (docs, copy, isolated UI polish, tests, or small contained fixes with Confidence `>= 4/5`), **or**
  - the PR / code review is **approved** (human approval, or bot + Disposabl review approval at `>= 4/5`).
- **Hold for human merge** when the PR changes sensitive areas without approval (DB schema cutovers, auth, payments, secrets, release CI) or leaves an open product question.

Immediately after merging, remove the worktree and fast-forward the main checkout:

```sh
cd <main-checkout>
git worktree remove ../<repo>-<slug>
git pull --ff-only origin main
```

## 6. Improve reviews continuously

When running Disposabl code review alongside Greptile and human reviewers, watch for recurring stack-specific catches that our review missed (or noisy rules that cause false positives) and fold one-line refinements back into [code-review.md](./code-review.md). Over 50–100 reviews, the shared guide stays light while catching the issues that actually matter in this codebase.
