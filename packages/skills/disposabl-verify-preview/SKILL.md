---
name: disposabl-verify-preview
description: Attach one clean 5–30 second verification video to the PR body as a native GitHub inline video player across every affected platform (Codex Capture/Cirro or built-in universal walkthrough compositor across Codex, Claude Code, and Antigravity). Never dump text walls or GitHub Actions zip links.
---

# Verify a Disposabl Preview with Video Proof

The clearest verification for any PR (human or automated review) is **one clean 5–30 second video embedded directly in the PR body as a native GitHub video player**. Never write walls of verification prose or link GitHub Actions `.zip` artifacts.

Every app created with `create-disposabl-app` ships this universal verification toolkit in `.agents/skills/disposabl-verify-preview/scripts/` and `.claude/skills/disposabl-verify-preview/scripts/` (working identically across **Codex, Claude Code, and Antigravity**), plus automatic CI walkthrough fallback in `deploy.yml`.

## 1. Choose the Format (5–30s)

- **Bug fix, UI, or theme change (`"mode": "before-after"`):** Side-by-side **Before vs After** across every affected enabled platform (Desktop Web, Mobile Web, iOS, Android, Desktop) in the same state and color scheme — either one split-screen video or a 2-column `| Before | After |` native video table (`--before-video` + `--after-video`).
- **New feature (`"mode": "feature"`):** Short **live interactive walkthrough demo** (10–30s) showing the real cursor/tap interaction, response, and result across platforms.
- **Backend, API, CLI, skills, or infra-only change (`"mode": "backend"`):** 5–20s **animated architecture/flow visualization** showing before-vs-after behavior and real executed checks.

## 2. Capture Every Affected Platform (Start Early, Run in Parallel)

Check `disposabl.json` for enabled platforms. **Any PR changing mobile UI or `apps/apps/*.contract` MUST be verified on real native iOS and Android runtimes before handback or merge** — never rely solely on web screenshots, because native hosts catch real OS-only issues (such as Android `<dialog>` surface refusals or foldable layout widths). Exercise the real changed interaction; never fabricate frames.

- **Cloud Emulators from Local Dev (`disposabl devices start` + `agent-device`):**
  - You do **not** need remote agentic development to use cloud emulators. Run `disposabl devices start` right when you push or open the PR (in parallel with CI and local builds — never wait for CI first) to warm your 6-device cloud pool (`android-1/2`, `ios-1/2`, foldable `duo-1` unfolded + `duo-2` folded) and auto-connect local `agent-device`.
  - Check readiness with `disposabl devices status` (or pass `--waitReady true` only when blocking). If exit code `2` returns a Stripe `checkoutUrl`, surface it to the user.
  - **Fast fallback on cloud 5xx:** Do not stall debugging cloud infra — immediately file a bug via [disposabl-feedback](../disposabl-feedback/SKILL.md) (`disposabl feedback submit --kind bug ...`) and fall back to booted local iOS Simulator / Android Emulator (via T3 Code `device_open` or local `agent-device`).
  - Drive devices via `agent-device` (`devices`, `install <apk|ipa|.app> --platform android|ios`, `open <bundleId>`, `snapshot -i`, `press @e1 --settle`, `fold open|half-open|closed --device duo-1`, `settings appearance dark`, `screenshot <out.png>`, `record start|stop`).
  - Run `disposabl devices stop` when done to disconnect `agent-device` and stop/snapshot the cloud pool.
- **Web (`1280×800` desktop & `390×844` mobile):** Resolve the live preview URL via `disposabl previews get --previewSlug <appSlug>-<branchSlug>-<pr>`. Record a live interactive walkthrough (or Before vs After against `origin/main` / production) using the universal walkthrough recorder or Codex Capture below.
- **Android & iOS (build in parallel, never sequentially):**
  - **Android:** Build/repack (`bun exact.mjs android --abis x86_64 --no-install` for cloud x86_64 or `arm64-v8a` for Apple Silicon local emulators), install, verify Light & Dark modes and Material 3 dialogs/bars, and capture (`screenshot` or `record start|stop`).
  - **iOS:** Build/install `.ipa` or simulator `.app` (`--device duo-1` for unfolded wide `951×669 pt` iPhone Duo and `--device duo-2` for folded `466×678 pt` cover screen; both support `fold open|half-open|closed`) and capture (`agent-device screenshot|record` or `bun exact.mjs agent ios --chrome platform` on macOS).
- **Desktop (`macos` / `linux` / `windows`):** Capture native windows on a matching host (`bun exact.mjs agent macos --chrome platform` on macOS, `bun exact.mjs linux` on Linux); label honestly if a host cannot run a desktop binary natively.
- **Checks:** Run contract tests, backend lint/tests, affected `packages/preview-e2e/tests/*.e2e.ts` specs (updating intentional selector changes before push), and real CLI smoke tests for changed CLI/OpenAPI endpoints.

## 3. Record, Edit & Publish (Universal Across Codex, Claude Code & Antigravity)

Use the bundled `proof-video.mjs` CLI (`bun .agents/skills/disposabl-verify-preview/scripts/proof-video.mjs`, `.claude/skills/disposabl-verify-preview/scripts/proof-video.mjs`, or `$HOME/.local/bin/disposabl-proof-video`):

### Option A — Codex Capture (`cirro`) Studio Polish (when installed on host)

OpenAI's **Capture** plugin (`capture@openai-curated-remote`) ships the `cirro` video editor (smooth cursor animations, click ripples, deliberate zooms, ASD-STE100 captions, privacy masks, and cover frames). It works from **Codex, Claude Code, and Antigravity** once installed (`codex plugin add capture@openai-curated-remote`):

```bash
# Check if Cirro is installed on this machine (returns launcher path & version)
bun .agents/skills/disposabl-verify-preview/scripts/proof-video.mjs cirro-status

# Record cursor-free raw footage + synchronized event journal for Cirro
bun .agents/skills/disposabl-verify-preview/scripts/capture-walkthrough.mjs \
  --url "https://<preview-url>" --out-dir /tmp/proof-raw --raw-for-cirro

# Render with Cirro (VP9 WebM) and publish directly to the PR as a native GitHub <video> player
sh "<cirro-launcher>" render /tmp/screenplay.json -o /tmp/proof-out/demo.webm --json
bun .agents/skills/disposabl-verify-preview/scripts/proof-video.mjs publish \
  --pr <PR_NUMBER> --video /tmp/proof-out/demo.webm --preview-url "https://<preview-url>"
```

In Codex with Capture enabled, you can also invoke `@Capture` directly and pass the rendered `.webm` to `proof-video.mjs publish --video ...`.

### Option B — Built-in Universal Walkthrough & Multi-Platform Compositor (Zero Extra Setup)

Works out of the box in **Codex, Claude Code, Antigravity, Boat, and GitHub Actions** with zero proprietary dependencies:

```bash
# 1) Live interactive Desktop + Mobile web walkthrough (with smooth cursor glide, click ripples & optional Before vs After)
bun .agents/skills/disposabl-verify-preview/scripts/proof-video.mjs walkthrough \
  --url "https://<preview-url>" \
  [--before-url "http://127.0.0.1:4173"] \
  [--actions /tmp/actions.json] \
  --title "Short summary of change" \
  --out-dir /tmp/proof-out

# 2) Or compose multi-platform (Web + iOS + Android + Desktop) or backend visualizations from a manifest
bun .agents/skills/disposabl-verify-preview/scripts/proof-video.mjs compose \
  --manifest /tmp/proof-manifest.json --out-dir /tmp/proof-out

# 3) Publish to the PR (uploads as a native GitHub inline <video> player first; falls back to disposabl-proof branch in CI)
bun .agents/skills/disposabl-verify-preview/scripts/proof-video.mjs publish \
  --pr <PR_NUMBER> --dir /tmp/proof-out --preview-url "https://<preview-url>"

# Or publish a side-by-side 2-column Before / After native GitHub video table:
bun .agents/skills/disposabl-verify-preview/scripts/proof-video.mjs publish \
  --pr <PR_NUMBER> --before-video /tmp/before.webm --after-video /tmp/after.webm \
  --before-caption "Previous behavior" --after-caption "Fixed behavior" \
  --preview-url "https://<preview-url>"
```

### Manifest Format (`/tmp/proof-manifest.json`)

```json
{
  "mode": "before-after",
  "title": "Pure black dark mode across platforms",
  "subtitle": "Before vs After · Web, iOS, Android",
  "previewUrl": "https://<preview-url>",
  "scenes": [
    { "platform": "Desktop Web (1280×800)", "caption": "Dark background updated to #000000", "before": "/tmp/proof/before-web.png", "after": "/tmp/proof/after-web.png" },
    { "platform": "iOS", "caption": "Native Liquid Glass in pure black", "before": "/tmp/proof/before-ios.png", "after": "/tmp/proof/after-ios.png" },
    { "platform": "Android", "caption": "Material 3 dark surfaces", "before": "/tmp/proof/before-android.png", "after": "/tmp/proof/after-android.png" }
  ]
}
```

For `"mode": "backend"`, pass `"backend": { "summary": "...", "flow": ["A", "B", "C"], "metrics": [{ "label": "...", "before": "...", "after": "..." }], "checks": ["..."] }`.

`publish` uploads directly via GitHub's native video attachment API (`uploads.github.com/user-attachments/assets`) so reviewers get an inline HTML5 `<video>` player with scrubbing and fullscreen right inside the PR description, falling back automatically to the `disposabl-proof` branch + prerelease when running under CI tokens without attachment scope. Generated apps also run an automatic `preview-video` CI fallback (`--only-if-missing`) on UI PRs so every preview PR ships with a video even when opened manually.

## 4. Keep PRs & Chat Replies Clean

- **PR body:** 2–4 line summary + `## Verification` video block (+ 1-line council verdict if high-impact). No text essays or `.zip` links.
- **Chat reply:** PR URL, preview URL, embedded video (`![Verification video](/abs/path/verify.mp4)`), and 1–2 concise sentences.
- **Out-of-scope bugs:** Report immediately via [disposabl-feedback](../disposabl-feedback/SKILL.md) instead of silently dropping them or mixing them into the PR diff.
