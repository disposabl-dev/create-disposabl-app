---
name: disposabl-cicd
description: CI/CD and release workflow for Disposabl apps — local-first dev with optional cloud emulators, first push to main, preview PRs thereafter, OTA-first deploys, low-impact auto-publish, lite multi-agent council review, and app.live gating.
---

# Disposabl CI/CD — Local Dev, Previews, Council Review & Production

## 1. Flexible Development Modes

Disposabl decouples coding, previews, and mobile emulators so you can mix only what you need:
- **Local dev + Cloud emulators (recommended):** Code locally in your editor/agent, deploy hosted previews via GitHub PRs (`disposabl previews`), and run cloud iOS/Android/Duo emulators on demand (`disposabl devices start` + `agent-device`) with zero remote coding agent required.
- **Local dev + Local/no emulators:** Code and verify fully locally.
- **Disposabl Cloud AI + Emulators:** Optional hosted remote agent workspace when explicitly requested.

## 2. Environments

| Environment | Trigger | What runs | Status sync |
| --- | --- | --- | --- |
| **Local** | Fast iteration | `bun run dev`, `./exact.mjs contract build`, `./exact.mjs test web`, `bun run typecheck` | Local only |
| **Preview / PR** | Same-repo PR | GitHub Actions (`deploy.yml`) builds & deploys enabled **Web, API, MCP** | Automatic via OIDC under `<appSlug>-<branchSlug>-<pr>` (`disposabl previews get`) |
| **Production (`main`)** | Push / merge to `main` | Fast lane (~90s): **Web, API, MCP, signed Exact OTA**. Separate fallback lane: native builds only when native code/manifests/icons/deps change. Agent plugins published automatically. | Automatic via `DISPOSABL_PUBLISH_KEY` |

## 3. Publishing Lifecycle & Review Policy

### First Push (`main` directly)

When a repository has no published code yet (initial build / `app.prod === null && app.live === null`), **push directly to `main`** so GitHub Actions provisions the backend, web hosting, OTA signing keys, and initial native bases right away.

### All Subsequent Changes (Preview PR by Default)

Once initial code is on `main`, **PR = Preview**. Use an isolated git worktree and same-repo PR for almost everything:

1. **Sync fresh base:** Run `git fetch --prune origin`, prune merged worktrees, and branch from fresh `origin/main` (`preview/<topic>` or `fix/<topic>`).
2. **Run fast local checks:** Run contract build/web tests/typecheck, update any affected `packages/preview-e2e/tests/*.e2e.ts` assertions before pushing, and smoke-test any changed CLI/OpenAPI command.
3. **Push & open PR early; parallelize verification:** Add a `.changelog/<YYYY-MM-DD>-<slug>.md` fragment for user-visible changes ([disposabl-changelog](../disposabl-changelog/SKILL.md)). Do **not** wait for CI before starting mobile checks — kick off `disposabl devices start` (or local simulators/emulators) and build iOS + Android in parallel with CI.
4. **Attach clear PR verification:** Embed one clean 5–30s verification video in the PR body's `## Verification` block ([disposabl-verify-preview](../disposabl-verify-preview/SKILL.md)) and read the live preview URL via `disposabl previews get --previewSlug <appSlug>-<branchSlug>-<pr>` (or MCP `previews_internal_get`).

### Auto-Publish vs. Lite Council of Reviewers vs. Human Review

Once CI checks and `## Verification` are green:

1. **Low-impact preview → Auto-publish automatically**
   - Bug fix, copy/locale/layout polish, docs/changelog, or small isolated refactor (`≤ 5` files, `≤ 150` changed lines, zero edits to `schema.ts`, `convex.config.ts`, `auth*`, `billing*`, `.github/**`, `disposabl.json`, or dependencies/lockfiles) with green CI and verification → squash-merge to `main` automatically.
   - **Auto-publish low-impact previews automatically once green unless the user explicitly asks to keep the PR open / wait for approval** (even when the prompt starts with *"Create a disposabl preview..."*).
2. **High-impact preview → Lite Council of Reviewers**
   - Larger features, multi-file refactors, or schema/auth/billing/CI/config/dependency/native changes.
   - Run **2–3 parallel read-only reviews** using the most diverse frontier models available on the machine — maximize distinct harnesses first (Codex, Claude Code, Antigravity), and if only one harness is installed, use distinct frontier models within it (e.g., via `orchestrator_capabilities` + `delegate_task` `role: "review"`, or installed CLIs `codex` / `claude` / `agy` against `git diff origin/main...HEAD`).
   - Keep it lite: pass only the diff, changed files, and verification summary. Each reviewer checks **(a) correctness & regressions** (including platform differences like Android vs. iOS), **(b) code quality** (no dead code or unnecessary env vars), and **(c) verdict (`APPROVE` / `REQUEST_CHANGES`) + whether human review is needed**. Fix valid findings and re-verify before merging.
3. **Live-user gate (`app.live`)**
   - Check `app.live` via `disposabl apps get --appSlug <slug>` (CLI) or `apps_internal_get` (MCP):
     - **`app.live` is `null` / absent:** Not a live user-facing app yet — if the council gives sufficient confidence and checks are green, **publish to `main` automatically**.
     - **`app.live` exists:** Live app with real users — **publish automatically** when the council confirms human review is not required; **pause for human review** when the change impacts many live users (breaking UX, risky migration, auth/billing/security risk, or council uncertainty).
4. **Clean up:** After merge/close, remove the worktree and branch (`git worktree remove` + `git worktree prune` + `git branch -D`) and refresh `main`.

## 4. CLI & TypeScript SDK Auto-Publishing (GitHub Actions + npm Trusted Publishing)

CLI (`packages/cli`) and generated TypeScript SDK (`packages/sdk`) auto-publishing **runs exclusively on GitHub Actions** via **npm Trusted Publishing (OIDC `id-token: write`)** — zero static `NPM_TOKEN` secrets and no third-party CI providers (npm OIDC binds directly to the GitHub repository + workflow filename):

- **Generated apps (`create-disposabl-app`):** Ship `.github/workflows/publish-packages.yml` (which runs directly in the app's repository — never as a reusable caller, because npm OIDC verifies the repository's own workflow filename). It triggers automatically after `Deploy app` succeeds on `main` (so `/openapi.json` is fresh) or when `packages/cli/**` / `packages/sdk/**` changes, builds `packages/sdk` against `apiOrigin`, hashes packed output against npm to skip unchanged builds, and auto-bumps patch versions before `npm publish --access public --provenance`.
- **One-time npm Trusted Publishing setup per package:**
  1. Ensure `packages/sdk/package.json` (and optional `packages/cli/package.json`) has a unique public package name (e.g. `@<org>/<app>-sdk` or `<app>-sdk`) and `"repository": { "type": "git", "url": "git+https://github.com/<owner>/<repo>.git" }`.
  2. In `npmjs.com` → Package Settings → **Trusted Publisher** → select **GitHub Actions** and bind `<owner>/<repo>` + workflow filename `publish-packages.yml` (or `publish-cli.yml` / `publish-sdk.yml` for dedicated workflows).
  3. Merge to `main` — GitHub Actions automatically mints a short-lived OIDC token and publishes every API/CLI change with provenance.

## 5. CI Hygiene

- **OTA-first:** Contract, TypeScript, strings, web CSS, and non-icon asset changes ship in ~90s via Web/Convex + signed Exact OTA without native rebuilds.
- **No sleep-polling:** Use event-driven PR watching (`watch_pull_request`) rather than timed sleep loops. Cancel superseded queued `main` runs if an older run blocks a newer deploy unnecessarily.
- **Batch releases:** Use [disposabl-triage](../disposabl-triage/SKILL.md) to selectively combine approved previews into one atomic release.
