---
name: disposabl-verify-preview
description: Produce and attach a single clean 5–30 second verification video to the PR body—Before/After across every affected platform for fixes and visual changes, a short product launch demo for new features, or an animated visualization for backend-only changes. Never dump walls of text or GitHub Actions zip artifact links.
---

# Verify a Disposabl Preview with Video Proof

Verification is proof for the reviewer, and the clearest proof is **one clean 5–30 second video embedded directly in the PR body**. Never write walls of verification text and never make the user download GitHub Actions `.zip` artifacts.

## 1. Choose the Video Format (5–30 seconds)

Match the video style to the change:

- **Bug fix, UI, or theme change (`"mode": "before-after"`):** Side-by-side **Before vs After** across **every enabled platform** affected by the change (Desktop Web, Mobile Web, iOS, Android, Desktop). Capture the exact baseline (`origin/main` or production) and the PR build in the same state and color scheme.
- **New feature (`"mode": "feature"`):** A short **product launch demo** (10–30s)—crisp title card followed by a live interactive walkthrough of the new feature across platforms.
- **Backend, API, CLI, or infra-only change (`"mode": "backend"`):** A 5–20s **animated visualization** illustrating the data-flow/architecture change, before-vs-after behavior/metrics, and real executed checks (not raw log walls).

## 2. Capture Every Enabled Platform

Read `disposabl.json` to see which platforms are enabled (`web`, `ios`, `android`, `macos`, `linux`, `windows`, `api`, `mcp`, `cli`, `sdk`, plugins). Exercise the real changed interaction—not just launch—and never fabricate frames.

- **Web (`1280×800` desktop & `390×844` mobile):** Resolve the live preview URL via `disposabl previews get --previewSlug <appSlug>-<branchSlug>-<pr>` (or PR check output). Capture **Before** from the PR base (`origin/main` web build or production origin) and **After** from the live preview URL using Chromium / Playwright (screenshots or short `.webm`/`.mp4` clips).
- **Cloud Mobile Devices from Local / External Agents (`disposabl devices start` + `agent-device`):**
  - **Do NOT wait for CI to finish before starting verification.** Provisioning/warming the 6 cloud emulators takes ~2–3 minutes — run `disposabl devices start` (without blocking on CI) right when you push or open the PR (or even while preparing builds) so emulator warmup overlaps with CI and local builds.
  - `disposabl devices start` starts/resumes your user's unified 6-device cloud sandbox (`android-1/2`, `ios-1/2`, `duo-1/2`) and automatically connects local `agent-device` via `--remote-config`. Poll `disposabl devices status` (or `agent-device devices`) while building your app/web captures; pass `--waitReady true` only when you want it to block until the first 4 devices are ready. If it exits with code `2`, surface the returned Stripe `checkoutUrl` to the user and retry after payment.
  - Begin local web, Android, and iOS verification immediately against your local build/dev server or baseline while CI runs; fetch the preview URL once deployed only to link it in the final PR verification block (or to sanity-check the hosted preview).
  - Drive all 6 cloud devices with standard `agent-device` commands (`agent-device devices`, `agent-device install <apk|ipa|.app> --platform android|ios`, `agent-device open <bundleId> --platform android|ios`, `agent-device snapshot -i`, `agent-device press @e1 --settle`, `agent-device settings appearance dark`, `agent-device screenshot <out.png>`, `agent-device record start|stop`).
  - Run `disposabl devices stop` when verification finishes to disconnect `agent-device` and snapshot/stop the sandbox.
- **Android (when `android` is enabled):**
  - Inside Boat, check `disposabl-device android-1 status` (booted automatically in the sandbox); from local/external agents, use `disposabl devices start` + `agent-device --platform android`.
  - Build/repack baseline and PR x86_64 APKs (`bun exact.mjs android --abis x86_64 --no-install` or fast repack), install via `agent-device install <apk> --platform android` (or `disposabl-device android-1 adb install -r <apk>` inside Boat), launch into the changed state (enable dark mode via `agent-device settings appearance dark` or `adb shell cmd uimode night yes`), and capture `agent-device screenshot <out.png>` / `agent-device record` (or `disposabl-device android-1 screenshot <out.png>`).
- **iOS (when `ios` is enabled):**
  - Inside Boat, check `disposabl-device ios-1 status`; from local/external agents, use `disposabl devices start` + `agent-device --platform ios` (or `--device duo-1` for foldable iPhone Duo).
  - Build/install baseline and PR `.ipa` or simulator `.app` and capture with `agent-device screenshot <out.png>` / `disposabl-device ios-1 sim screenshot <out.png>` (or `bun exact.mjs agent ios` on a macOS host). Set simulator appearance (`dark` / `light`) when verifying theme changes.
- **Desktop (`macos` / `linux` / `windows`):**
  - Capture native desktop windows on a matching host (`bun exact.mjs agent macos` on macOS, `bun exact.mjs linux` on Linux). When running on a Linux sandbox where macOS/Windows binaries cannot execute natively, capture the native Linux desktop or Exact desktop viewport (`1280×800`) and label the platform honestly.
- **Exact contract & backend checks:** Run `bun exact.mjs test` / `bun exact.mjs verify` and backend tests/lint before publishing so the video proves passing code.

## 3. Compose & Publish the Video to the PR Body

Use `disposabl-proof-video` (pre-installed in Boat at `$HOME/.local/bin/disposabl-proof-video`, or in any repo at `bun .agents/skills/disposabl-verify-preview/scripts/proof-video.mjs` / `bun .github/ci/proof-video.mjs`):

### A. Write a manifest (`/tmp/proof-manifest.json`)

For **before-after** (or **feature** using `"clip"` / `"image"` scenes):

```json
{
  "mode": "before-after",
  "title": "Pure black dark mode across all platforms",
  "subtitle": "Before vs After · Web, Mobile, iOS, Android, Desktop",
  "previewUrl": "https://<preview-url>",
  "scenes": [
    {
      "platform": "Desktop Web (1280×800)",
      "caption": "Dark background #101a32 / #141816 → #000000",
      "before": "/tmp/proof/before-desktop-web.png",
      "after": "/tmp/proof/after-desktop-web.png"
    },
    {
      "platform": "Mobile Web (390×844)",
      "caption": "Mobile header, cards, and drawer in pure black",
      "before": "/tmp/proof/before-mobile-web.png",
      "after": "/tmp/proof/after-mobile-web.png"
    },
    {
      "platform": "iOS",
      "caption": "Native iOS dark appearance updated to pure black",
      "before": "/tmp/proof/before-ios.png",
      "after": "/tmp/proof/after-ios.png"
    },
    {
      "platform": "Android",
      "caption": "Native Android dark appearance updated to pure black",
      "before": "/tmp/proof/before-android.png",
      "after": "/tmp/proof/after-android.png"
    }
  ]
}
```

For **backend-only** changes:

```json
{
  "mode": "backend",
  "title": "Indexed session lookup",
  "subtitle": "Replaced full table scan with by_tokenHash index",
  "backend": {
    "summary": "Auth verification runs in O(1) via indexed lookup",
    "flow": ["POST /api/auth", "by_tokenHash Index", "200 OK Session"],
    "metrics": [
      { "label": "Query plan", "before": "Full table scan", "after": "Indexed lookup" }
    ],
    "checks": ["bun test (59/59 passed)", "eslint (0 warnings)"]
  }
}
```

### B. Compose (5–30s HD MP4 + inline GitHub animation) and Publish to the PR

```bash
disposabl-proof-video compose --manifest /tmp/proof-manifest.json --out-dir /tmp/proof-out
disposabl-proof-video publish --pr <PR_NUMBER> --dir /tmp/proof-out --preview-url "https://<preview-url>"
```

`publish` automatically:
1. Pushes the inline-playable animation (`verify.webp` / `verify.gif`) to the isolated `disposabl-proof` branch (never touching the PR branch diff).
2. Uploads the HD `verify.mp4` to the `disposabl-proof` prerelease for direct 1-click playback (no `.zip` archive).
3. Replaces the PR body's `## Verification` block with ONLY the clean inline video + 1-line link (`Watch HD MP4 · Live preview · Platforms`).

## 4. Keep the PR Body and Chat Reply Clean

- **PR body:** Keep the PR description to a crisp 2–4 line summary of the change plus the `## Verification` video block. Do not add multi-paragraph verification essays, long platform checklists, or GitHub Actions `.zip` links.
- **Chat reply:** Share the PR URL, preview URL, and embed the video directly (`![Verification video](/abs/path/verify.mp4)` or the published URL) with 1–2 crisp sentences.
- **Out-of-scope bugs discovered during QA:** If verification uncovers a pre-existing bug or friction unrelated to the current PR, do not silently drop it or mix it into the PR diff — report it immediately via [disposabl-feedback](../disposabl-feedback/SKILL.md) (`feedback_submit` / `disposabl feedback submit --attach <capture>`) so it enters triage cleanly.
