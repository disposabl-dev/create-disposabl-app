---
name: disposabl-cicd
description: Concise CI/CD guide for Disposabl apps across local development, automatic GitHub Actions PR/preview environments, and production main releases across web, API/MCP, mobile, desktop, CLI, SDK, and agent plugins.
---

# Disposabl CI/CD — Local, Preview (PR), and Production

**PR and preview are interchangeable.** Any exploratory change, bug fix, or preview request belongs on a branch in an isolated git worktree and a same-repository pull request — never directly on `main`. GitHub Actions manages building, deploying, and syncing URLs and build statuses to Disposabl's database automatically with no manual involvement.

## 1. Environments at a Glance

| Environment | Trigger | How it runs | Database & status sync |
| --- | --- | --- | --- |
| **Local** | Dev / fast verification | `bun run dev`, `./exact.mjs contract build`, `./exact.mjs test web`, `bun run typecheck` | Local backend only (`.env.local`); does not publish to Disposabl |
| **Preview / PR** | Same-repo pull request | GitHub Actions (`deploy.yml`) builds & deploys enabled **Web, API, and MCP** automatically | Automatic — GitHub Actions reports live status and URLs under `<appSlug>-<branchSlug>-<number>` to Disposabl's `previews` table via GitHub OIDC (no manual `disposabl previews create` needed) |
| **Production (`main`)** | Push or merge to `main` | GitHub Actions (`deploy.yml`) deploys **Web, API, MCP**, builds enabled **native** apps, and publishes **agent plugins** | Automatic — GitHub Actions updates Disposabl's production records via `DISPOSABL_PUBLISH_KEY` |

## 2. Preview / PR Workflow (Default for Exploration & Fixes)

1. **Always sync latest before starting**: run `git fetch --prune origin` (clone the app repository first if it is missing) and prune/remove any clean worktrees whose branches are already merged into `origin/main` or deleted upstream so you never work on a stale checkout or accumulate old worktrees.
2. **Create an isolated worktree & branch** from fresh `origin/main` (e.g. `preview/<topic>` or `fix/<topic>`) so `main` stays untouched.
3. **Keep local checks fast**: run lightweight checks (`./exact.mjs contract build app.contract`, `./exact.mjs test web`, `bun run typecheck`) when Exact is already installed locally. Do **not** block a preview on a cold local `disposabl build web` or native build — GitHub Actions builds and deploys the preview automatically.
4. **Push, open a same-repo PR, and start verification immediately** (do **not** wait for CI to finish before starting verification or provisioning emulators):
   - For user-visible changes, add a concise `.changelog/<YYYY-MM-DD>-<slug>.md` fragment per [disposabl-changelog](../disposabl-changelog/SKILL.md) so `/changelog` updates cohesively without merge conflicts.
   - Every push to the PR branch automatically rebuilds, redeploys, and updates the preview record in Disposabl.
   - Provisioning/warming cloud emulators takes ~2–3 minutes — run `disposabl devices start` right away (in parallel with CI) when mobile platforms are enabled, and start capturing local/mobile verification evidence immediately while CI deploys the hosted web preview.
5. **Read the live preview URL** from Disposabl once CI completes (to attach the live link or run any hosted-preview check):
   - CLI: `disposabl previews get --previewSlug <appSlug>-<branchSlug>-<number>` (or `disposabl previews list --appSlug <appSlug> --paginationOpts '{"cursor":null,"numItems":20}'`)
   - MCP: `previews_internal_get` / `previews_internal_list`
   - Example slug for `preview/mode-toggle` on Disposabl PR #29 is `disposabl-preview-mode-toggle-29`. Use the returned `platforms.*.url` for live links.
   - Fork and Dependabot PRs run build-only checks.
6. **Publish the verification video** with [disposabl-verify-preview](../disposabl-verify-preview/SKILL.md) (comparing base vs PR across all affected platforms and attaching the composed video to the PR body).
7. **Triage & batch-publish previews cleanly:** Use [disposabl-triage](../disposabl-triage/SKILL.md) to cluster incoming GitHub Issues into live previews, auto-ship low-impact verified fixes, and selectively compose/publish multiple approved previews in a single atomic release to `main` (while excluding and rebasing unchosen previews).
8. **Clean up merged or superseded worktrees**: once a preview PR is merged or closed (or when starting a fresh task after changes were published elsewhere), remove the old worktree and local branch (`git worktree remove <path>` + `git worktree prune` + `git branch -D <branch>`) and refresh the primary checkout to `origin/main` to avoid stale state and keep sandbox disk usage low across multiple apps.

## 3. Production (`main`) Workflow

Merge the verified PR into `main` (or push directly only when explicitly shipping to production). GitHub Actions automatically:
1. Runs `generate:platforms`, deploys the production backend, builds and uploads static web hosting, and updates Disposabl's production `web`, `api`, and `mcp` URLs.
2. Builds enabled native installers (with dedicated fallback runners when fast repack is not enough) and publishes agent plugins to `agent-plugins` + GitHub Releases, syncing every platform status and download URL to Disposabl's database automatically.

## 4. Platform Matrix

| Platform | Local | Preview / PR | Production (`main`) |
| --- | --- | --- | --- |
| **Web** | `bun run dev` / `./exact.mjs test web` | Auto-deployed at the returned `platforms.web.url` | Auto-deployed to production origin |
| **API & MCP** | Local backend HTTP origin | Auto-deployed at preview `/openapi.json` and `/mcp` | Auto-deployed at production `/openapi.json` and `/mcp` |
| **Android** | `./exact.mjs android --write-locks --no-install` (when native deps change) | Skipped (fast PR previews) | Auto-built APK & published to AppDrop / GitHub Release |
| **iOS (TestFlight)** | Local simulator / `verify ios` when available | Skipped | Auto-built IPA on macOS runner & uploaded to TestFlight when Apple is connected |
| **macOS / Windows / Linux** | Optional local smoke build when native modules change | Skipped | Auto-built installers & notarized macOS archive published automatically |
| **CLI / SDK / Agent Plugins** | `bun packages/disposabl-kit/server/plugins-build.mjs --check` | Built & validated in CI | Published to `agent-plugins` branch & GitHub Releases, synced to Disposabl |
