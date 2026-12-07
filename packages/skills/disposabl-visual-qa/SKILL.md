---
name: disposabl-visual-qa
description: Zero-Disturbance real-user flow gate (5.5/10 cap on any disturbance), Diagnostic Clarity Meter, two-session isolation/share/deletion checks, mandatory real iOS/Android runtime audits, and independent fresh-context grading.
---

# Disposabl Visual & Functional QA — Zero Disturbances & Real Proof

**Any disturbance in a real user journey caps the overall score at `5.5 / 10` and blocks sign-off** — including `"Loading..."` wipes, clipped labels, broken Back buttons, top-left Safari file pickers, Android `<dialog>` refusals, stale starter binaries, or dropped edits. **The builder records no numeric scores.** Log factual `PASS` / `FAIL` / `UNVERIFIED` rows in `.exact/studio-qa.md` (revision, target, action, expected, observed, artifact path); only independent fresh-context reviewers assign axis scores (`≥ 8.5/10` per axis).

## 1. Diagnostic Clarity Meter (`1440×900` & `390×844`, Light & Dark)

Run in headless browser automation on every primary route:

```js
(() => {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && +s.opacity > 0 &&
      !(s.clipPath && s.clipPath !== 'none') && r.bottom > 0; };
  const all = [...document.body.querySelectorAll('*')].filter(vis);
  const text = all.flatMap(e => [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent)).join(' ');
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const toRGB = c => { const d = document.createElement('i'); d.style.color = c; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; };
  const A = accent && toRGB(accent);
  const accentOutlines = A ? all.filter(e => { const s = getComputedStyle(e);
    return (parseFloat(s.borderTopWidth) > 0 && s.borderTopColor === A) || (s.outlineStyle !== 'none' && s.outlineColor === A && document.activeElement !== e); }).length : null;
  const shareish = all.filter(e => e.matches('button,a,[role=button]') && /share|permalink|copy link|share card/i.test(e.textContent)).length;
  const leaks = (text.match(/\b(webmcp|mcp|sdk|cli|llms\.txt|websocket|wasm|webgpu|vcpu:ram|persisted|synced to|mock|simulated|placeholder|demo only)\b|\(\d+\s?ms\)/gi) || []);
  const microMoney = (text.match(/\$\d*\.\d{3,}/g) || []);
  const rubric = [...document.querySelectorAll('h1,h2,h3,[role=heading]')].map(h => h.textContent.trim())
    .filter(t => /^(interactive|what .+ (does|doesn'?t|does not)|candid|plain-text)|calculator|transcript|limits|specs|comparison|features$/i.test(t) || t.split(/\s+/).length > 7);
  const h1 = document.querySelector('h1,[role=heading][aria-level="1"]');
  const h1Px = h1 ? parseFloat(getComputedStyle(h1).fontSize) : null;
  const navBrand = document.querySelector('header a, nav a, header [role=heading]');
  const navBrandPx = (navBrand && navBrand !== h1) ? parseFloat(getComputedStyle(navBrand).fontSize) : null;
  const clippedControls = all.filter(e => e.matches('button,a,[role=button]') && e.scrollWidth > e.clientWidth + 2).map(e => e.textContent.trim());
  const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth;
  return { accentOutlines, shareish, leaks, microMoney, rubric, h1Px, navBrandPx, clippedControls, overflowX };
})();
```

Pass conditions: `overflowX === false`, `accentOutlines === 0`, `shareish <= 1` per artifact, `leaks`/`microMoney`/`rubric`/`clippedControls` empty, hero top `< 160px`, on `/` `h1Px >= 36` and `(!navBrandPx || h1Px >= navBrandPx * 1.6)`, and raw SSR HTML contains `<meta property="og:image">` resolving to `200` (`1200×630`).

## 2. Falsifiable Real-User & Domain Gates (P0)

1. **Cold-Start, Scroll, Optimistic UX & E2E:** Test empty and populated states cold; verify vertical scrolling on mobile, edit, Back navigation (preserving tab/scroll/draft), delete + Undo, and reload (staying in workspace). Verify delayed and rejected writes update optimistically on frame 0 without double-counting or `"Loading..."` wipes, and roll back cleanly on failure. Verify `390×844` and unfolded foldable widths with 20-character names (zero clipped labels), mobile web file pickers anchored at the trigger button (not top-left `(0, 0)`), and non-blank pixel variance on `icon.png` + `og-share.png`. Update and run `packages/preview-e2e/tests/*.e2e.ts` before pushing.
2. **Native Settings & Two-Account Deletion Purge:** Verify avatar/Settings entry, stable top Account/Sign-in slot (blurred tap-to-reveal email), `ⓘ` info popover (Terms, Privacy, Report issue, Delete account, single-line `vX.Y.Z (build)`), Appearance/Accent/Language/Haptics, and bottom `Sign out`. Seed Account A (records, children, files, share) and Account B; verify sign-out locks A, sign-in restores A, cancel Delete keeps data, and confirmed Delete purges all A-owned records/blobs/shares/credentials while leaving B intact.
3. **Two-Session Isolation & Immutable Shares:** Profile A creates a private record + private sentinel and shares it; clean Profile B cannot access A's private record, opens the copied public URL seeing A's frozen snapshot (never sentinel or B's data), and gets `404` on unknown slugs.
4. **Real Execution & Commerce:** Verify genuine domain operations (real file import/trim/export, real compute exit codes, real atomic capacity checks, real CLI `/openapi.json` commands, all 8 Rust game invariants + touch playtest). Enforce every `/pricing` bullet in code; verify empty Restore (`"No purchases to restore."`), unavailable store, canceled sign-in, and direct return URLs never elevate entitlements.

## 3. Real Mobile Devices & `--chrome platform` Native Audits

Never grade web screenshots alone when native targets are enabled. Start `disposabl devices start` (falling back immediately to local simulators/emulators + filing a bug via `disposabl feedback submit` if cloud returns 5xx) and build iOS + Android **in parallel**:

- **iOS 26/27 & Foldables:** Verify cold launch into app shell, native `UITabBarController` / `UIBarButtonItem` / Liquid Glass sheets (zero hand-drawn `appearance="none"` buttons or `navigationBar="none"`), root `accent-color` tint, and zero clipped unfolded labels (`./exact.mjs agent ios --chrome platform` or real simulator).
- **Android:** Run installed APK on real Android emulator; verify Material 3 `NavigationBar`, `TopAppBar`, `ModalBottomSheet`, Back, and every `<dialog>` (confirming zero surface refusals and zero Apple Liquid Glass leaked onto Android).
- **macOS:** Verify `native: "sidebar-row"`, `state window.split`, single toolbar (`headerKept === null`), File menus, and cold `⌘K` capturing the very first keystroke (`./exact.mjs agent macos --chrome platform`).
- **Clean Locks & Published Binaries:** Verify clean APK build with lock-writing disabled (`gradle.lockfile` + `gradle-verification.xml`), clean desktop build, and install/smoke-test actual published APK/IPA release artifacts (rejecting starter fallback shells).

## 4. Independent Fresh-Context Grading (`≥ 8.5/10` Ship Bar)

Apply the Zero-Disturbance Cap (`≤ 5.5/10`) first if any user-flow disturbance occurred. For high-impact preview PRs, also run the lite multi-agent **Council of Reviewers** (`disposabl-cicd` §3). Grade full apps across 6 axes: (1) Visual Craft & Art Direction, (2) Clarity & Calm, (3) Core Workflow & Optimistic UX, (4) Native Platform Authenticity, (5) Honesty, Pricing & Isolation, and (6) Game Feel & Visual Fidelity *(games only)*.
