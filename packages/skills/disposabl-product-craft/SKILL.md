---
name: disposabl-product-craft
description: Domain-native product topologies, mobile-safe file/media workflows, starter-inherited native Settings modal, strict Apple Liquid Glass vs Android Material 3 parity, leak ban, and compiler-verified native chrome.
---

# Disposabl Product Craft — Topologies, Real Flows & Native Chrome

Every control works (`Zero Dead Chrome`), duplicate controls reaching the same outcome are cut (`Zero Duplicate Chrome`), and user-created records support full lifecycle craft (Create, **Edit**, Archive/Delete with **Undo**, Search/Filter).

## 1. Pick the Matching Domain Topology

- **Editorial Front Door (Web `/`):** Monumental Hero (`H1 ≥ 36px`, `≥ 1.6×` nav wordmark, one sentence, one CTA, one dual-polarity visual) + `≤ 2` bands + quiet footer. Specs on `/docs`; prices on `/pricing`; never fake testimonials.
- **Media / Timeline Studio:** Full-bleed preview canvas, direct-manipulation timeline, frame-accurate Trim with live preview visible inside Trim (re-encoding interior cuts including single-GOP clips with audio sync), per-clip rename by stable ID, and real binary export.
- **Spatial Canvas / Board:** Direct card placement, zoom, and drag/reorder.
- **Conversational / Agent Workspace:** Focused expanding composer (clean 1-line → capped multi-line scroll), full-width cardless streaming assistant output (`Working for …` / `Worked for …`), OS-native user bubbles (Apple Liquid Glass on iOS/macOS, Material 3 tonal surface on Android), and undo.
- **Flat Console (Cloud / Infra / DevOps):** Search + one non-wrapping segmented filter (`≤ 4` items) + hairline rows (`name · status dot · one value`). Detail view uses native header + focused sub-tabs (one panel at a time), `≤ 1` clean chart per tab, full-height terminal (no chip walls), smart-default creation sheet (`≤ 3` visible fields + `Advanced`), and soft-delete + reload-safe Undo preserving historical usage with zero downtime charge.
- **Personal Tracker / Journal:** Today's lead action + an atmospheric living centerpiece instrument (rings, curved trajectory, cadence heatmap, or reflection card) visible above the fold on `390×844`, honest empty states, frame-0 optimistic logging, haptics, and direct-tap/icon actions (never bordered `[Edit]` / `[Share]` / `[+ Log]` text button clutter).
- **Creation Studio:** Uncluttered gallery home (no noisy top category segmented bar — tuck optional filters into a trailing `popovertarget` `symbol:filter`), prompt/spark hero + rich visual artifact cards (portrait mobile, wide 16:9 desktop/web, hidden scrollbars `scrollbar-width="none"`, zero overlay/arrow clutter), live interactive runner with docked rounded iteration bar, and native push detail screens.
- **Native 2.5D / 3D GPU Game:** Full-bleed canvas via `disposabl-game-studio`.

## 2. Mobile-Safe File, Media, Compute & Responsive Rules

- **Mobile-Safe File Import (P0):** **Never** use `<input type="file" display="none">` + `showPicker()` on mobile Web — iOS Safari anchors the Photo Library / Take Photo sheet at top-left `(0, 0)`. On **Web**, anchor `<input type="file" multiple>` directly over its trigger button inside a `position="relative"` wrapper (`position="absolute" inset=0 width="100%" height="100%" opacity=0`). Reserve `showPicker(...)` for native Apple/desktop menu commands (`-exact-menu="file"`). Support `multiple` uploads where relevant, and gate signed-out uploads with a clickable sign-in prompt.
- **Real Video/Audio & Binary Export:** Gate playback on `if clipPath != ""` bound to `app:/tmp/picked/...`. Encode real bytes to `app:/tmp/export.<ext>` and call `saveFile(...)`; canceling preserves state with no success toast.
- **Real Compute:** Evaluate supported expressions/commands truthfully with real stdout, stderr, and exit codes (`false` exits `1`); report unsupported inputs honestly.
- **Responsive Alignment & Anti-Truncation:**
  - Set `flex-shrink=0 white-space="nowrap"` on action buttons so labels never crush on `390px` phones or foldables.
  - Pair flexible inputs with `flex=1 min-width=0` and sibling `text-overflow="ellipsis"`.
  - Align the brand logo **left** when a trailing header control (e.g. language picker) sits on the right.
  - On narrow mobile list rows, put secondary icons/metadata on a clean **second line** beneath the title so names never truncate mid-word (`"Di..."`).
  - Center desktop single-column views (`max-width=720px`, `margin="0 auto"`). Never style production UI with `[data-testid="..."]` selectors.

## 3. Starter-Inherited Settings Modal & Leak Ban (P0)

- **Extend the starter's native `/settings` modal — never rebuild bloated HTML settings:**
  - Triggered from the user's avatar (signed in) or settings icon (signed out).
  - Header: leading `×` (`symbol:close`), centered `Settings`, trailing `ⓘ` info popover (`symbol:info`) containing only real items: **Terms of use**, **Privacy policy**, **Report issue**, **Delete account** (when signed in, native `dialog role="alertdialog"` + full server purge), and a **single-line** tappable version row (`vX.Y.Z (build)`, never wrapping onto 2 lines).
  - **Stable top Account card slot:** Keep the top card in the exact same position whether signed out (Sign-in prompt) or signed in (avatar/initials, display name, email blurred by default `filter=(revealIdentity ? "none" : "blur(6px)")` with tap-to-reveal). Anchor destructive **Sign out** at the bottom.
  - **Billing (only when enabled):** Subscription + Restore purchases + cross-platform mismatch `alertdialog`.
  - **Preferences:** Appearance (`System / Light / Dark` → `setScheme`), Accent color, App language, and Haptic feedback switch — persisted in `store`.
- **Form modals & validation:** Use native icon header buttons (`×` close, accent `✓` done) instead of wordy `"Cancel"` / `"Done"` pills. Place field validation errors inline **directly below the input** in grouped section `footer` (`-exact-system-red`, `-exact-footnote`, `haptic("error")`, cleared on edit).
- **Implementation Leak Ban (P0):** User-facing copy, page titles, OG cards, and launch posts never mention internal backends, databases, physics engines, renderers, protocols, latencies in parentheses, internal slugs/paths, `/llms.txt`, or words like *mock / simulated / placeholder*.

## 4. Compiler-Verified Native Chrome (Apple Liquid Glass vs. Android Material 3)

**Say what a thing is; let each OS draw how it looks.** Never paint Apple Liquid Glass onto Android, never hand-draw `appearance="none"` header/close buttons, and never force web-only CSS/mockups onto native mobile.

- **Strict Platform Material Split (P0):**
  - **iOS & macOS (Liquid Glass):** Use `-exact-system-*` colors and text styles, `list appearance="auto" listStyle="inset-grouped"`, `buttonStyle="glass"` / `"prominent-glass"`, `backgroundMaterial="glass"` on floating overlays, and untinted modals (omitting `background-color` triggers UIKit Liquid Glass).
  - **Android (Material 3 — NEVER Glass):** Branch `if android` for Material 3 tonal surfaces, native `TopAppBar`, 80dp `NavigationBar`, and `ModalBottomSheet`. **Critical Android `<dialog>` rule:** Android refuses custom `<dialog>` modals without an authored surface `background-color`, while iOS requires omitting it for Liquid Glass — always split `if android` (M3 surface container fill) vs. `else` (untinted Apple Liquid Glass).
  - Never fake modals with `role="dialog"` on a `scroll`; use `<dialog>` or `navigationPresentation="modal"`.
- **Structural Contract Rules:**
  1. Root `main navigationKey=...` is the first element (`display="flex" flex-direction="column"`), binding `accent-color` to a dual-polarity `light-dark(lightHex, darkHex)` pair or `-exact-system-*` role (never a single-scheme hex or `var(--accent)`).
  2. Wrap every scrollable route body in `scroll id=... flex=1 min-height=0` wired to `navigationScroll=`. Keep 100% of native visual styling in `app.forma` + `app.contract` + `.ttf` fonts (never web-only `.css` / `.woff2`).
  3. Keep root `row role="tablist"` (`2..=5` tabs) as a direct horizontal in-flow child — never wrapped, never `appearance="none"`, never `position="absolute"`/`"fixed"`, never removed with `if` (toggle `display="none"` only on true full-screen routes). Detached iOS search tab: `rel="search"` last + `input type="search" autofocus` in its `header`.
  4. **Unstyled native `<header>` actions:** Keep `header` first child of every standard route (never `navigationBar="none"` or custom floating CSS pills replacing native `+`, `Settings`, `Back`, or `Share`). Keep `<header>` buttons unstyled native bar buttons (no custom backgrounds/borders/nested avatars) so iOS `UIBarButtonItem`, macOS `NSToolbar`, and Android `TopAppBar` project cleanly.
  5. **macOS AppKit:** Root `tablist` mounts `.sourceList` sidebar; pushing `list` mounts `NSSplitViewController`; wire `-exact-menu="file"` (`Meta+O`, `Meta+Shift+E`) and `-exact-menu="edit"` (`Meta+K` focusing immediately so the first keystroke enters the input). Never mix route `header` with `toolbarPlacement="window"`.
  6. **Foldables & Feedback:** Support book/laptop fold (`env(viewport-segment-left ...)`) and unfolded top-right system clearance. Keep `FeedbackSheet` reachable in `≤ 2` taps on every platform without floating badges over the canvas.
