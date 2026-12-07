---
name: disposabl-verify-preview
description: Attach one clean 5–30 second verification video to the PR body across every affected platform using local builds, cloud emulators (disposabl devices), or local simulators. Never dump text walls or GitHub Actions zip links.
---

# Verify a Disposabl Preview with Video Proof

The clearest verification for any PR (human or automated review) is **one clean 5–30 second video embedded directly in the PR body**. Never write walls of verification prose or link GitHub Actions `.zip` artifacts.

## 1. Choose the Format (5–30s)

- **Bug fix, UI, or theme change (`"mode": "before-after"`):** Side-by-side **Before vs After** across every affected enabled platform (Desktop Web, Mobile Web, iOS, Android, Desktop) in the same state and color scheme.
- **New feature (`"mode": "feature"`):** Short **product launch demo** (10–30s) walking through the real interaction across platforms.
- **Backend, API, CLI, skills, or infra-only change (`"mode": "backend"`):** 5–20s **animated architecture/flow visualization** showing before-vs-after behavior and real executed checks.

## 2. Capture Every Affected Platform (Start Early, Run in Parallel)

Check `disposabl.json` for enabled platforms. **Any PR changing mobile UI or `apps/apps/*.contract` MUST be verified on real native iOS and Android runtimes before handback or merge** — never rely solely on web screenshots, because native hosts catch real OS-only issues (such as Android `<dialog>` surface refusals or foldable layout widths). Exercise the real changed interaction; never fabricate frames.

- **Cloud Emulators from Local Dev (`disposabl devices start` + `agent-device`):**
  - You do **not** need remote agentic development to use cloud emulators. Run `disposabl devices start` right when you push or open the PR (in parallel with CI and local builds — never wait for CI first) to warm your 6-device cloud pool (`android-1/2`, `ios-1/2`, `duo-1/2`) and auto-connect local `agent-device`.
  - Check readiness with `disposabl devices status` (or pass `--waitReady true` only when blocking). If exit code `2` returns a Stripe `checkoutUrl`, surface it to the user.
  - **Fast fallback on cloud 5xx:** Do not stall debugging cloud infra — immediately file a bug via [disposabl-feedback](../disposabl-feedback/SKILL.md) (`disposabl feedback submit --kind bug ...`) and fall back to booted local iOS Simulator / Android Emulator (via T3 Code `device_open` or local `agent-device`).
  - Drive devices via `agent-device` (`devices`, `install <apk|ipa|.app> --platform android|ios`, `open <bundleId>`, `snapshot -i`, `press @e1 --settle`, `settings appearance dark`, `screenshot <out.png>`, `record start|stop`).
  - Run `disposabl devices stop` when done to disconnect `agent-device` and stop/snapshot the cloud pool.
- **Web (`1280×800` desktop & `390×844` mobile):** Resolve the live preview URL via `disposabl previews get --previewSlug <appSlug>-<branchSlug>-<pr>`. Capture Before (`origin/main` or production) and After (preview or local build) with Chromium/Playwright.
- **Android & iOS (build in parallel, never sequentially):**
  - **Android:** Build/repack (`bun exact.mjs android --abis x86_64 --no-install` for cloud x86_64 or `arm64-v8a` for Apple Silicon local emulators), install, verify Light & Dark modes and Material 3 dialogs/bars, and capture.
  - **iOS:** Build/install `.ipa` or simulator `.app` (`--device duo-1` for foldable iPhone Duo; verify folded vs. unfolded layouts) and capture (`agent-device screenshot` or `bun exact.mjs agent ios --chrome platform` on macOS).
- **Desktop (`macos` / `linux` / `windows`):** Capture native windows on a matching host (`bun exact.mjs agent macos --chrome platform` on macOS, `bun exact.mjs linux` on Linux); label honestly if a host cannot run a desktop binary natively.
- **Checks:** Run contract tests, backend lint/tests, affected `packages/preview-e2e/tests/*.e2e.ts` specs (updating intentional selector changes before push), and real CLI smoke tests for changed CLI/OpenAPI endpoints.

## 3. Compose & Publish the Video

Use `disposabl-proof-video` (`$HOME/.local/bin/disposabl-proof-video`, or `bun .agents/skills/disposabl-verify-preview/scripts/proof-video.mjs` / `bun .github/ci/proof-video.mjs`):

### Manifest (`/tmp/proof-manifest.json`)

```json
{
  "mode": "before-after",
  "title": "Pure black dark mode across platforms",
  "subtitle": "Before vs After · Web, iOS, Android",
  "previewUrl": "https://<preview-url>",
  "scenes": [
    {
      "platform": "Desktop Web (1280×800)",
      "caption": "Dark background updated to #000000",
      "before": "/tmp/proof/before-web.png",
      "after": "/tmp/proof/after-web.png"
    },
    {
      "platform": "iOS",
      "caption": "Native Liquid Glass in pure black",
      "before": "/tmp/proof/before-ios.png",
      "after": "/tmp/proof/after-ios.png"
    },
    {
      "platform": "Android",
      "caption": "Material 3 dark surfaces",
      "before": "/tmp/proof/before-android.png",
      "after": "/tmp/proof/after-android.png"
    }
  ]
}
```

For `"mode": "backend"`, pass `"backend": { "summary": "...", "flow": ["A", "B", "C"], "metrics": [{ "label": "...", "before": "...", "after": "..." }], "checks": ["..."] }`.

### Compose & Publish

```bash
disposabl-proof-video compose --manifest /tmp/proof-manifest.json --out-dir /tmp/proof-out
disposabl-proof-video publish --pr <PR_NUMBER> --dir /tmp/proof-out --preview-url "https://<preview-url>"
```

`publish` uploads the inline animation (`verify.webp`/`verify.gif`) to `disposabl-proof` branch, attaches HD `verify.mp4` to the `disposabl-proof` prerelease, and replaces the PR's `## Verification` block cleanly.

## 4. Keep PRs & Chat Replies Clean

- **PR body:** 2–4 line summary + `## Verification` video block (+ 1-line council verdict if high-impact). No text essays or `.zip` links.
- **Chat reply:** PR URL, preview URL, embedded video (`![Verification video](/abs/path/verify.mp4)`), and 1–2 concise sentences.
- **Out-of-scope bugs:** Report immediately via [disposabl-feedback](../disposabl-feedback/SKILL.md) instead of silently dropping them or mixing them into the PR diff.
