---
name: disposabl-visual-qa
description: Zero-Disturbance real-user flow gate (5.5/10 cap on any disturbance), diagnostic Clarity Meter, two-session isolation/share/deletion tests, published-artifact verification, --chrome platform native audits, and independent fresh-context grading.
---

# Disposabl Visual & Functional QA — Zero Disturbances, Real Proof, Design Award Bar

**One disturbance in a real user journey caps the overall score at `5.5 / 10` and blocks sign-off.** A reviewer who taps a primary action and sees the screen wipe to `"Loading..."`, a clipped button label, a broken Back button, a stale starter APK, or a dropped edit has found enough to apply the cap — strong visuals or passing tests on another device cannot average it away. **The builder records no numeric scores.** `.exact/studio-qa.md` logs factual diagnostics and `PASS` / `FAIL` / `UNVERIFIED` rows (with revision, release asset, target, fixture, action, expected, observed, and evidence path); only independent fresh-context reviewers assign axis scores (`≥ 8.5/10` per axis ship bar).

## 0. Diagnostic Clarity Meter (Run on Every Route at `1440×900` & `390×844`, Light & Dark)

Counts are **diagnostics** (never strip user data, units, or bespoke domain instruments to chase low numbers); however, clipped controls, horizontal overflow, implementation leaks, micro-money, rubric headings, weak Hero H1, or missing SSR `og:image` remain hard defects:

```js
(() => {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && +s.opacity > 0 &&
      !(s.clipPath && s.clipPath !== 'none') && r.bottom > 0; };
  const all = [...document.body.querySelectorAll('*')].filter(vis);
  const text = all.flatMap(e => [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent)).join(' ');
  const words = (text.match(/[\p{L}\p{N}$][\p{L}\p{N}.,'’$%/-]*/gu) || []).length;
  const controls = all.filter(e => e.matches('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=tab],[role=switch],[role=checkbox],[role=radio]')).length;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const toRGB = c => { const d = document.createElement('i'); d.style.color = c; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; };
  const A = accent && toRGB(accent);
  const accentFills = A ? all.filter(e => getComputedStyle(e).backgroundColor === A).length : null;
  const accentOutlines = A ? all.filter(e => { const s = getComputedStyle(e);
    return (parseFloat(s.borderTopWidth) > 0 && s.borderTopColor === A) || (s.outlineStyle !== 'none' && s.outlineColor === A && document.activeElement !== e); }).length : null;
  const shareish = all.filter(e => e.matches('button,a,[role=button]') && /share|permalink|copy link|share card/i.test(e.textContent)).length;
  // Detection patterns — never render in UI copy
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
  return { words, controls, accentFills, accentOutlines, shareish, leaks, microMoney, rubric, h1Px, navBrandPx, clippedControls, overflowX };
})();
```
Verify: `overflowX === false`, `accentOutlines === 0`, `shareish <= 1` per artifact, `leaks`/`microMoney`/`rubric`/`clippedControls` empty, hero top `< 160px`, on `/` `h1Px >= 36` and `(!navBrandPx || h1Px >= navBrandPx * 1.6)`, and raw non-JS HTML at `/` contains `<meta property="og:image">` resolving to `200` (`1200×630`).

## 1. Zero-Disturbance Real-User Journey & Falsifiable Gates (P0)

Run every applicable gate end-to-end with **exclusive isolated browser profiles** and dedicated devices:

1. **Uninterrupted Cold-Start, Scroll & Optimistic UX Journey (Web + Native):**
   - Open the app cold in **both empty (0-record) and populated states**, perform its primary action, verify vertical scrolling moves content cleanly on every scrollable screen (especially native iOS/Android!), edit the result, navigate away and Back (checking preserved tab, selection, scroll, and draft), delete an item, Undo, and relaunch/reload (confirming web reload stays inside the workspace rather than bouncing to marketing).
   - Repeat the write under a **delayed response** and an **injected rejection**: frame 0 acknowledges the tap optimistically without double-counting deltas on settlement, the workspace and draft never blank to `"Loading..."`, success toasts fire only on server confirmation, and rejection restores prior state with a local explanation. Background account refresh must leave cold screens free of error text, and opening/closing Profile must never tear down the live backend connection.
   - At `390×844` AND on an actual unfolded foldable target, enter a **20-character name**, verify the entire primary action label reads unclipped, type in the adjacent field, and activate it.
   - Verify `icon.png` (`1024×1024`) and `og-share.png` (`1200×630`) decode with genuine non-blank pixel variance (reject solid black/white assets).
   - When an automated E2E suite (`scripts/e2e-verify.mjs`) and/or pre-coding visual design spec (`.exact/design/`) exists, run the full E2E suite against both local and live deployed URLs AND visually diff **both Web and native screenshots** (empty + populated, Light + Dark) against the design spec until every defect is resolved.
2. **Compact Native Profile & Two-Account Deletion Gate:**
   - Open the top-right Profile sheet; confirm compact grouped list rows with right-aligned native dropdowns for **Appearance** (`System / Light / Dark` via `setScheme`) and **Accent color** (updating the **actual native tab bar, nav bar, controls, and web controls**, never stuck on `#007AFF`), persisting across reload/relaunch without colliding dialogs.
   - Open Privacy Policy, Terms, and verify promised data export actually downloads/delivers data.
   - **Two-account purge test:** Seed Account A (parent record, child/history, uploaded file, issued share) and Account B (own marker). Sign A out → relaunch → confirm A's workspace is locked; sign A back in → confirm A's data survived sign-out (and first signed-in write binds to A's workspace without prompting again). Cancel Delete Account → confirm all fixtures remain. Confirm Delete Account → wait for completion → verify old session loses access, re-registration/re-login behaves cleanly (auth credential rows purged too), AND **independently inspect storage** confirming zero A-owned records, children, blobs, and share payloads remain while Account B keeps its marker.
3. **Two-Session Isolation & Immutable Share Gate:**
   - Clean Profile A creates a private record + private-only sentinel and taps `Share`. Clean Profile B cannot list, read, or mutate A's private record, creates its own record, opens the **exact copied public URL**, sees A's frozen snapshot (never sentinel or B's data), and hard-reloads cleanly. Unknown slug returns `null` / HTTP `404`.
4. **Domain-Specific Truth Gates:**
   - **Personal Life / Journal (Topology F):** Exercise all distinct instruments (e.g., Health vitality, Wealth & Investments, Relationships, Journal) with real entries, optimistic frame-0 updates, edit + Undo, and zero fabricated check-ins on fresh start.
   - **Media Editor (Topology B):** Trim an unfamiliar **single-GOP short H.264 clip** at two interior boundaries with **live video preview inside Trim**, per-clip rename, export via `saveFile`, and independently inspect decoded endpoints, duration, and audio sync.
   - **Creator Studio (Topology H):** Race the final seat across **preview + two distinct public shares** on one 6-seat dinner (exact 1 winner, organizer & shares agree on `6`), and create a poll with explicit choices (*"tea or coffee"*) verifying those exact options render on the ballot.
   - **Console / Developer Infra (Topology E):** Verify real command execution (`false` → `exit 1`, unfamiliar computation, stderr), soft-delete + reload-safe Undo preserving historical usage with zero downtime charge, and clean-shell run of every advertised CLI command mapped to real live `/openapi.json` operations.
   - **2.5D / 3D GPU Game:** Pass all **8 Rust invariants** (`./exact.mjs test-rust`), traverse foreground obstructions on a phone checking clear jump arcs, attempt goal bypass before defeating the boss, verify real checkpoint `Continue` across relaunch, verify silent-start full-half split touch (`Region::Left`/`Right`) with zero keyboard strings, and open/close Profile from pause cleanly.
5. **Pricing & Commerce Truth Gate:** Map every single bullet on `/pricing` to an enforcement test (allow Nth, reject N+1; verify paid gates or remove unbuilt bullets). Test empty Restore (`"No purchases to restore."`), unavailable store, canceled sign-in (app stays alive and responsive!), and direct return-URL navigation — none may elevate the tier.

## 2. Clean Builds, Published Binaries & `--chrome platform` Native Audits

Never grade source alone when customer downloads exist:
- **Clean Lock & Build Check:** Confirm clean APK build with lock-writing disabled (`gradle.lockfile` & `gradle-verification.xml` verified) and clean desktop build (no missing template modules).
- **Published Release Asset Proof (every advertised APK & IPA):** Download the exact GitHub Release artifact for the reviewed revision, record its URL and SHA-256 digest, inspect its package/bundle identity, install it on a clean device/emulator, cold-launch, and complete one real product action — **reject any starter fallback shell such as `TemplateBase`**.
- **Native Runtime Chrome (`--chrome platform`):**
  - **iOS 26/27 & Foldables:** Run `./exact.mjs agent ios --chrome platform`; confirm cold launch opens the app shell, native `UITabBarController` / `UISearchTab` + hold-drag tab switching, brand/selected accent tint (not `#007AFF` fallback), and zero clipped unfolded labels.
  - **macOS:** Run `./exact.mjs agent macos --chrome platform`; confirm `native: "sidebar-row"`, `state window.split`, single toolbar (`headerKept === null`, zero duplicated header), File → Import/Export menus, and cold `⌘K` capturing the **very first keystroke** and executing on Enter.
  - **Android:** Run installed APK on the Canvas host; inspect `state.bars` and screenshot across M3 navigation, top bar, sheets, and Back.

## 3. Independent Fresh-Context Council Grading (6 Axes, `≥ 8.5/10` Ship Bar)

Apply the **Zero-Disturbance Cap (`≤ 5.5/10` overall)** first if any real-user flow disturbance occurred. Lift it only after re-testing the fixed revision.

1. **Design Award Craft, Motion & Art Direction** (generic bordered card-in-card slop or interchangeable template clichés capped at `4.0/10`; clean but sterile motionless plain-text list capped at `6.0/10`; unforgettable, domain-authored Creative Direction with living bespoke instruments, dual-polarity assets, optical precision, and tactile spring choreography `8.5–10/10`).
2. **Clarity & Calm** (Hero H1 dominance, quiet chrome, Friend & Anxiety tests, readable units & labels).
3. **Core Workflow, Optimistic UX & Real Execution** (zero loading wipes, frame-0 optimistic writes, domain depth, Edit + Undo, universal Profile + Delete Account).
4. **Native Platform Authenticity** (published binary proof + `--chrome platform` runtime evidence, root `accent-color` tint, unstyled `<header>` single toolbar, cold `⌘K`, unfolded Duo fit).
5. **Honesty, Pricing & Isolation** (two-session privacy & account purge, immutable shares, enforced `/pricing` bullets, truthful CLI/SSR OG/launch kit).
6. **Game Feel & Visual Fidelity** *(games only — 8 Rust invariants, genre-matched 2.5D/3D camera sightline, sculpted PBR + WGSL terrain/water, grounded animation, real checkpoint `Continue`, full-half touch)*.
