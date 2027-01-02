# Disposabl Workflow

_Ship changes in an isolated worktree using Disposabl Canvas verification, parallel CI + fresh-subagent PR review, and fail-closed auto-merge cleanup._

## 1. Worktree & New-App Provisioning

- **Already in an isolated non-`main` worktree (e.g. `~/.t3/worktrees/...`):** Stay there; do not create a nested worktree.
- **Starting from a main checkout:** Never edit `main` directly. Create an isolated worktree under `$HOME/.disposabl/worktrees/<repo>/<slug>`:

```sh
REPO="$(basename "$(git rev-parse --show-toplevel)")" && \
  WT="$HOME/.disposabl/worktrees/$REPO/<slug>" && \
  mkdir -p "$(dirname "$WT")" && \
  git fetch origin main && \
  git worktree add "$WT" -b disposabl/<slug> origin/main && \
  cd "$WT" && \
  if [ -f bun.lock ]; then bun install --frozen-lockfile; else bun install; fi
```

  On `bun run dev` inside a fresh linked worktree, `disposabl-kit platforms --dev` and `scripts/dev.ts` auto-provision an expiring per-worktree Convex dev deployment and mirror `VITE_CONVEX_URL` into root `.env.local` (reusing any deployment already created by your worktree tool).

- **Brand-new apps (authenticate & provision before coding):** Scaffold with `bunx create-disposabl-app@latest <dir>` (if `bun` isn't installed, use `npx create-disposabl-app@latest <dir>`, then install [Bun](https://bun.com) via `curl -fsSL https://bun.sh/install | bash`) and run `bun install` (installs `@disposabl/cli` locally). Without `bun`, substitute `npx disposabl ...` after install or `npx -y @disposabl/cli ...` anywhere:
  1. Check auth with `bunx disposabl whoami` (or `bunx disposabl login status`). If signed out, run `bunx disposabl login` and share the approval link so the user can approve from any device (or click one-click **Sign in** for the CLI right inside Disposabl Canvas when `bun run dev` is running).
  2. Read [get-started.md](./get-started.md) and lock `name`, `id`, `scheme`, and `platforms` in `disposabl.json`.
  3. Immediately run `bunx disposabl apps create --name "<Name>" --platforms <platforms>` using your final `disposabl.json` values before writing backend or UI code (skip only if already provisioned or if the user explicitly asks to stay offline/local-only).
  4. Start `bun run dev` to launch your app together with **Disposabl Canvas** (one-click CLI Sign in, live all-platform preview, and pinned visual comments) for an effortless run/test/verify loop.
- **Testing `@disposabl/kit` locally:** Use `bun patch @disposabl/kit` inside a worktree, verify Before vs. After, upstream the patch to `create-disposabl-app`, and remove the patch once published.

Keep each branch scoped to one change. Include `Fixes #<number>` in the PR body for tracked issues.

## 2. Build, Verify & `CHANGELOG.md`

1. Make minimal, clean edits in `disposabl/<slug>`. For UI work, follow [design-craft.md](./design-craft.md).
2. Run only the matching rows in [verify-and-ship.md](./verify-and-ship.md):
   - Always run `one check` (all `disposabl.json` platforms), `bun run check`, `bun run lint`, and `bun run build`.
   - **Docs/backend-only:** Skip browsers, Canvas, and video — use deterministic checks and unit/CLI/HTTP tests.
   - **UI & interactive changes (Canvas CLI reference in [verify-and-ship.md](./verify-and-ship.md#4-disposabl-canvas-worktree-studio-screen-control--comments)):**
     1. Launch Canvas detached (`--no-open --detach`) and `sync` only changed routes/targets in `light` + `dark` (plus `one verify --fps --json` and `e2e`).
     2. Spawn fresh-context verification subagents (zero author context, parallel by surface) to audit `framePath` PNGs, exercise open/closed interactive states via `canvas interact`, and pin concrete findings as Canvas comments.
     3. Run a fixer subagent on `canvas comments --open --prompt` (**human Canvas comments first**, then functional defects, then visual polish), re-sync/re-interact to confirm pixels visually before resolving, and repeat until open comments are `[]` (max 2–3 passes).
     4. Stop Canvas (`canvas stop`) when done.
3. For user-facing changes, update `CHANGELOG.md` per [verify-and-ship.md](./verify-and-ship.md#5-customer-changelogmd--kit-cli) (skip internal PRs).

## 3. Open PR, CI & Fresh-Subagent Review in Parallel

```sh
git push -u origin HEAD
gh pr create --base main --title "<type>: <concise title>" --body "<summary>"
```

While CI and external review bots run:

1. **Preview (if configured):** Point `disposabl canvas sync --dev-url <preview-url> --route <changed> --fresh --json` at the preview URL when UI/docs changed; otherwise rely on local Canvas verification.
2. **Fresh-subagent review:** Immediately run an independent read-only subagent per [code-review.md](./code-review.md) (zero author context/reasoning; pass PR diff, open threads, Canvas/E2E proof, and `.github/review-kb/*.md`) to post inline `path:line` threads and one upserted `<!-- disposabl_code_review -->` PR summary for `headSha`. Never self-review or merge on an external bot alone. In plain CLI sessions without subagents, request a human/independent reviewer and hold.
3. **Wait for checks and reviews:** Use reactive PR watch in an agent harness. In plain CLI, wait with `gh pr checks <pr> --watch` and verify `gh pr view`, `/pulls/<pr>/reviews`, and paginated GraphQL `reviewThreads` (`isResolved`; hold if unreadable). If an installed external bot stalls >5 min on `headSha`, retrigger once; on a **low-risk** PR with green CI and green independent review, exclude only that timed-out bot (never a requested human reviewer).

## 4. Address Feedback & Re-Verify

Priority order: **(1) Human PR & Canvas comments** (authoritative), **(2) CI failures & `P0`/`P1` findings**, **(3) Lightweight `P2` edge cases** (reply with evidence if a bot is factually wrong).

Push fixes to the same branch, re-verify affected visuals on Canvas, and run a fresh subagent re-review on the new `headSha` (including the Adversarial Fix-Delta Pass in [code-review.md](./code-review.md)). Do not bolt unrelated refactors onto approved PRs; cap autonomous repair loops at 2–3 pushes.

## 5. Auto-Merge or Hold, Then Clean Up

- **Auto-merge** when ALL hold: CI is green; GraphQL `reviewThreads` are verified; all human/Canvas comments are resolved; zero unresolved `P0`/`P1` findings exist across any reviewer (an outdated bot `P1` blocks until that bot approves `headSha` or a human explicitly resolves it); `<!-- disposabl_code_review -->` covers the current 7-char `headSha` alongside expected reviewers; **and** the PR is either **low-risk** (docs, copy, isolated UI polish, tests, small fixes with Confidence `>= 4/5`) or approved (human, or bot + Disposabl review `>= 4/5` for non-sensitive changes).
- **Hold for human merge** on sensitive changes without explicit human approval (schema cutovers, auth, payments, secrets, release CI, verifier gates) or open product decisions.

Verify fail-closed, stop Canvas, squash-merge without `--delete-branch`, confirm `MERGED`, then remove the worktree and fast-forward `main`:

```sh
WT="$(git rev-parse --show-toplevel)" && \
  HEAD7="$(gh pr view <pr> --json headRefOid --jq '.headRefOid[0:7]')" && \
  gh pr view <pr> --json comments --jq '[.comments[].body | select(contains("<!-- disposabl_code_review -->") and contains("'"$HEAD7"'"))] | length' | grep -qx '[1-9][0-9]*' && \
  (bunx disposabl-kit canvas stop 2>/dev/null || disposabl canvas stop --local 2>/dev/null || true) && \
  gh pr merge <pr> --squash && \
  [ "$(gh pr view <pr> --json state --jq .state)" = "MERGED" ] && \
  cd <main-checkout> && \
  git worktree remove "$WT" && \
  git branch -D disposabl/<slug> && \
  (git push origin --delete disposabl/<slug> 2>/dev/null || true) && \
  git pull --ff-only origin main
```

## 6. Continuous Review Improvement

Fold universal recurring bug classes into `code-review.md` in `@disposabl/kit`, and keep repo-local invariants in `.github/review-kb/<subsystem>.md` (`<= 45` lines). File kit/platform bugs or RFCs per [starter-services.md](./starter-services.md#reporting-bugs-improvements-feature-requests--rfcs).
