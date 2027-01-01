# Disposabl Workflow

_How agents and developers ship high-craft changes safely in an isolated worktree using Disposabl Canvas, subagent verification/comment passes, and independent PR review._

## 1. Pull `main` and create an isolated worktree

- **Already inside an isolated non-`main` worktree (e.g., T3 Code's `~/.t3/worktrees/...`):** Stay in that worktree — do not create a second worktree or sibling folder.
- **Starting from a main checkout (default):** Never edit files directly in the main checkout, and keep the parent workspace folder clean by placing agent-created worktrees under `$HOME/.disposabl/worktrees/<repo>/<slug>` using standard `git worktree add` defaults:

```sh
REPO="$(basename "$(git rev-parse --show-toplevel)")" && \
  WT="$HOME/.disposabl/worktrees/$REPO/<slug>" && \
  mkdir -p "$(dirname "$WT")" && \
  git fetch origin main && \
  git worktree add "$WT" -b disposabl/<slug> origin/main && \
  cd "$WT" && \
  if [ -f bun.lock ]; then bun install --frozen-lockfile; else bun install; fi
```

  When you run `bun run dev` inside a fresh linked worktree, `disposabl-kit platforms --dev` and `scripts/dev.ts` automatically use Convex's native per-worktree provisioning (`convex deployment create <team>:<project>:dev/<user>/<branch>-<hash> --type dev --expiration "in 5 days" --select`) to spin up an isolated expiring dev deployment keyed by the worktree branch and path hash and mirror only `VITE_CONVEX_URL` into the root `.env.local`—so `convex dev` and `one dev` connect cleanly without prompting or sharing `main`'s backend. If your worktree tool (e.g. T3 Code, Codex, Cursor) already provisioned a deployment on worktree creation, `bun run dev` uses it directly.

- **Brand-new apps (authenticate & provision immediately after scaffolding):** Scaffold with `bunx create-disposabl-app@latest <dir>` and run `bun install` (which installs `@disposabl/cli` locally). Check `bunx disposabl whoami --no-update` (or `bunx disposabl login status` on CLI builds that support it) — if signed out, run `bunx disposabl login` and share the approval link so the user can approve from any device. Read [get-started.md](./get-started.md) to lock `platforms` and identity in `disposabl.json`, then **immediately** run `bunx disposabl apps create --name "<Name>" --platforms <platforms> --no-update` using your final `disposabl.json` values before writing backend or UI code so the hosted app, GitHub remote, and Convex deployment are provisioned and visible right away (skip if already provisioned). Stay local-only **only** when the user explicitly asks to stay offline/local-only.
- **Testing `@disposabl/kit` changes locally before publishing:** Use `bun patch @disposabl/kit` inside a worktree, test Before vs. After (and browse `<preview-url>/docs/agent` if symlinked), then upstream the proven patch to `create-disposabl-app` and remove the patch entry once published.

Keep each branch focused on one clear change. When fixing a tracked GitHub issue, include `Fixes #<number>` in the PR body.

## 2. Build, verify on Disposabl Canvas (subagent comment/fix loop), and update `CHANGELOG.md`

1. Make minimal, clean edits in the `disposabl/<slug>` worktree. For UI changes, follow [design-craft.md](./design-craft.md) and score every primary screen `PASS / REVISE` before verifying.
2. Run **only** the verification rows that match your changed surfaces in [verify-and-ship.md](./verify-and-ship.md):
   - Always run `one check` (every platform in `disposabl.json`), `bun run check`, `bun run lint`, and `bun run build`.
   - **Docs/backend-only changes:** Skip browsers, Disposabl Canvas, and video — verify with deterministic checks, unit/integration tests, and behavioral CLI/HTTP checks.
   - **UI & interactive changes (worktree Disposabl Canvas loop):** Use Disposabl Canvas inside your worktree (each worktree gets its own deterministic board port, `.disposabl/canvas/<appId>/comments.json`, and shared frame cache) to control, test, verify, and polish every changed screen before opening a PR:
     1. **Launch & sync the changed screens (never block on servers):** Start or reuse the worktree board detached (`bunx disposabl-kit canvas open --no-open --detach`, or `disposabl canvas open --no-open --detach`; if you start `bun run dev` / `one dev` from an agent shell, launch it asynchronously via `nohup <cmd> </dev/null >/tmp/<name>.log 2>&1 &`, read its actual bound URL/port from `/tmp/<name>.log`, and poll that URL in a bounded loop until ready rather than blocking on foreground output). Capture the changed routes across affected targets (`web-desktop`, `web-mobile`, `macos` on Apple Silicon Macs when enabled — skipped automatically on Linux/Ubuntu — plus `ios`, `ios-duo`, `android` whenever mobile is affected) in `light` and `dark`:
        ```sh
        bunx disposabl-kit canvas sync --route /,/changed --target web-desktop,web-mobile --theme light,dark --fresh --json
        ```
        Pass `--connect` (or run `disposabl canvas start`) when mobile targets need a stopped cloud sandbox booted; already-running sandboxes attach automatically for free. Also run `one verify --fps --json` and local `e2e` (when configured).
     2. **Verify, control screens & pin comments with fresh subagents:** Spawn fresh-context verification subagents (zero author reasoning; run in parallel by surface/lens — e.g., Web visual/UX craft, interactive flow/state QA, and Native iOS/Android/Duo parity). Each subagent:
        - Focuses and controls the changed screens on Canvas via `bunx disposabl-kit canvas view --route <route> --target <target> --theme <light|dark>` (or browser `window.__disposablCanvas.setView` / `openLive`), **actively exercises interactive open/closed states** (opening and closing affected dropdowns, menus, popovers, selects, dialogs, sheets, drawers, tabs, and forms — never auditing static resting screenshots alone) via `bunx disposabl-kit canvas interact --route <route> --target <target> --theme <mode> --steps '[...]' --json` (add `--session signed-in` to auto-mint a dev Canvas user for auth-gated routes; omit `--route` on native mobile targets and navigate via `tap-text` steps; plus `disposabl-canvas` for iPad / 10-device sweeps when needed), and visually inspects the captured `framePath` PNGs (`read_file`/`view_image`) + DOM `data-one-source` nodes (`nodesPath`) against [design-craft.md](./design-craft.md) and the 9-point audit in [verify-and-ship.md](./verify-and-ship.md).
        - Pins every concrete defect, layout overlap, contrast failure, broken interaction, or craft gap directly onto Canvas as a comment (file-locked for safe parallel writes alongside human comments; include `--state "<open/closed state>"` for interactive state bugs):
          ```sh
          bunx disposabl-kit canvas comments add --route /changed --target web-mobile --theme dark \
            --selector "button.primary" --label "Save" --source "apps/app/components/Form.tsx:48" \
            --state "Menu open" --x 0.5 --y 0.82 --author agent --body "<concrete issue and expected fix>"
          ```
     3. **Address all Canvas comments with a dedicated fixer subagent & re-verify:** Once all verification subagents finish, read the consolidated prompt with `bunx disposabl-kit canvas comments --open --prompt` (and `--open --json`) and spawn a fixer subagent to resolve every open comment in priority order (**human Canvas comments first**, then functional/blocking defects, then visual/craft polish). After editing code in the same worktree, re-sync and re-test the affected screens (`bunx disposabl-kit canvas sync --route ... --fresh --json` and `interact`), visually confirm the fresh `framePath` screenshots actually fixed the pixels, and mark each verified item resolved:
        ```sh
        bunx disposabl-kit canvas comments resolve <id> --note "<what changed and how it was verified>"
        ```
        Repeat until `bunx disposabl-kit canvas comments --open --json` returns `[]` (cap at 2–3 focused passes).
     4. **Stop the local Canvas board** when finished (`bunx disposabl-kit canvas stop` or `disposabl canvas stop --local`) so no background dev server holds the worktree open.
3. For user-facing changes, add a short plain-English entry at the top of `CHANGELOG.md` (skip for internal `chore:`/`ci:`/`refactor:`/`docs:`/`test:` PRs).

## 3. Open the PR and run CI + fresh-subagent review in parallel

Push the worktree branch and open a PR against `main`:

```sh
git push -u origin HEAD
gh pr create --base main --title "<type>: <concise title>" --body "<summary>"
```

Opening the PR triggers CI checks, optional preview deployment (same-repo PRs with `CONVEX_DEPLOY_KEY_PREVIEW` configured), and any configured review bots. **While CI runs, work in parallel:**

1. **Verify the preview (with local fallback):** When CI publishes a preview URL and UI/docs changed, verify the affected routes against it without touching the main checkout (you can point `disposabl canvas sync --dev-url <preview-url> --route <changed> --fresh --json` at the preview, and post Proof v2 via `verify-proof.ts --post-pr` when configured). For repos without preview deployments, rely on local worktree Disposabl Canvas verification instead of waiting.
2. **Run an independent Disposabl review** in parallel with other review bots using [code-review.md](./code-review.md) — spawn a **fresh subagent** with no author conversation or reasoning (giving it read-only repo access at PR head with no code edits, the PR diff, current review threads, any Disposabl Canvas / E2E / visual proof artifacts, matching `.github/review-kb/*.md` files, and `code-review.md`) to post concise inline `path:line` review threads and one upserted `<!-- disposabl_code_review -->` PR summary comment directly on the PR (re-fetching open threads right before posting to avoid duplicating parallel bots). Never skip Round 1 on fast, urgent, or large PRs, never wait until right before merge to spawn the initial review, and never skip posting the review, let the author agent review/update its own review, or replace it with an author-written paraphrase. Before merging, confirm a `<!-- disposabl_code_review -->` summary exists for `headSha` (never merge on an external bot alone, even after closing or superseding earlier PRs). In plain CLI sessions without subagent support, request an independent human/separate reviewer and hold the PR until they review `headSha`.
3. **Wait for both CI checks and PR reviews:** `gh pr checks <pr> --watch` only watches check runs, not PR reviews.
   - **In an agent harness with a reactive PR watch tool (preferred):** Watch the PR reactively so check completions, bot reviews, and human comments wake you without polling.
   - **In plain CLI sessions:** Wait for checks with `gh pr checks <pr> --watch`, then inspect review state via `gh pr view <pr> --json headRefOid,reviews,reviewDecision,comments`, `gh api repos/{owner}/{repo}/pulls/<pr>/reviews`, and a paginated GraphQL `reviewThreads` query (`gh api graphql --paginate` reading each thread's `isResolved` and inline comments, since `gh pr view` and `/reviews` omit inline thread resolution state). Hold the PR if `reviewThreads` state cannot be read.
   - **No bot or stalled bot:** If no external review bot is configured, rely on the independent Step 3.2 review. If an installed review bot stalls past ~5 minutes on `headSha`, retrigger once; if it still does not respond, exclude **only that timed-out bot** on a **low-risk** PR when CI and the independent review are green (all requested human reviewers must still review `headSha`).

## 4. Address comments and fix CI issues

Resolve feedback in strict priority order:

1. **Human review comments (highest priority):** Always treat human comments (on the PR or on Disposabl Canvas) as authoritative. Address every human request first, or reply clearly if a trade-off needs a decision.
2. **CI failures and `P0`/`P1` findings:** Fix failing checks, type/lint/test errors, visual/Canvas/E2E failures, and real bugs raised by Disposabl review or review bots.
3. **Lightweight `P2` findings:** Fix clean edge cases; if a bot comment is factually wrong against the live spec or code, reply concisely with evidence and move on.

Push updates to the same `disposabl/<slug>` branch, re-sync/re-verify affected UI screens on Disposabl Canvas when visuals changed, spawn a fresh subagent to re-review the new head (updating the single `<!-- disposabl_code_review -->` summary comment in place, resolving verified-fixed independent threads, and explicitly running the **Adversarial Fix-Delta Pass** from `code-review.md` on **every fixup push** — never skipping intermediate commits, and specifically testing inverse edge cases of fixes to our own prior suggestions, dangling flags/callers, new global listeners/locks, and producer/consumer symmetry), and re-verify until CI is green and every expected reviewer covers the latest `headSha`. Once a PR is approved, do not bolt unrelated refactors or new subsystems onto it — merge and open a follow-up PR so review state stays small and converges. Cap autonomous repair loops at 2–3 focused pushes before escalating to a human.

## 5. Auto-merge or hold, then delete the worktree

- **Auto-merge** when CI is green, inline `reviewThreads` resolution state has been verified (hold if unreadable), all human comments and worktree Canvas comments are resolved, zero unresolved `P0`/`P1` findings remain across all reviewers (never treat an automated bot's numeric score or `5/5` alone as sufficient while a peer reviewer's `P0`/`P1` thread remains open or only partially mitigated — even an outdated bot `P1` thread blocks auto-merge until the bot approves `headSha` or a human explicitly resolves/dismisses it with rationale), a `<!-- disposabl_code_review -->` comment explicitly covers the current 7-char `headSha` alongside every expected reviewer (excluding only a timed-out external bot under the Step 3 low-risk exception — never a requested human reviewer), **and** either:
  - the PR is **low-risk** (docs, copy, isolated UI polish, tests, or small contained fixes with Disposabl review Confidence `>= 4/5`), **or**
  - the PR / code review is **approved** (human approval, or bot + Disposabl review approval at `>= 4/5` for non-sensitive changes).
- **Hold for human merge** when the PR changes sensitive areas without **explicit human approval** (DB schema cutovers, auth, payments, secrets, release CI, verifier gates) or leaves an open product question.

Verify fail-closed that a `<!-- disposabl_code_review -->` comment covers the current 7-char `headSha`, stop any running local Canvas board (`bunx disposabl-kit canvas stop 2>/dev/null || disposabl canvas stop --local 2>/dev/null || true`), merge without `--delete-branch` while the linked worktree is still attached, confirm GitHub reports `MERGED`, and only then remove the worktree, delete the branch, and fast-forward the main checkout:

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

## 6. Improve reviews continuously

Whenever another reviewer catches a real recurring bug class or design gap that `code-review.md` missed (or a rule causes false positives), fold universal reasoning passes or bug classes back into `code-review.md` in the next `@disposabl/kit` update and record repo-specific operational invariants in compact, path-scoped `.github/review-kb/<subsystem>.md` files (`<= 45` lines each) inside that repository. To file Disposabl / `@disposabl/kit` bugs, improvements, or RFCs from any repo, see [starter-services.md](./starter-services.md#reporting-bugs-improvements-feature-requests--rfcs).
