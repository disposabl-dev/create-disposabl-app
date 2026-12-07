---
name: disposabl-product-craft
description: Domain-native product topologies with deep interactive soul (4-instrument life/health/wealth/journal, frame-accurate media editing, flat consoles, unified-capacity creator studios), universal Profile sheet, implementation leak ban, and compiler-verified native chrome.
---

# Disposabl Product Craft — Domain Depth, Optimistic Flows & Native Chrome

Every control works (`Zero Dead Chrome`), duplicate controls reaching the same outcome are cut (`Zero Duplicate Chrome`), and every user-created record supports full lifecycle craft (Create, **Edit**, Archive/Delete with **Undo**, Search/Filter). Apply progressive disclosure to the decision at hand — on desktop and unfolded screens, closely related context may sit beside the focal instrument as long as the primary action reads clearly.

## 1. Domain-Native Topologies

- **Topology A — Editorial Front Door (Web):** Monumental Hero (`H1 ≥ 36px`, `≥ 1.6×` navbar wordmark, one sentence, one primary CTA, one dual-polarity signature visual) + `≤ 2` visual bands + quiet footer. Specs live on `/docs`; prices live on `/pricing`. Never invent testimonials.
- **Topology B — Creative Canvas & Timeline Studio (Video, Audio, Design):**
  - Full-bleed edge-to-edge workspace with live preview canvas, direct-manipulation timeline/layers, compact inspector, and real file import/export.
  - **Frame-accurate Trim with live preview:** Keep the imported video **visible inside Trim** with draggable in/out handles, a frame-step control, and playback bounded to the selection. Seek by presentation timestamp and display the actual decoded frame at the boundary. Use identical inclusive-in, exclusive-out ranges across preview, save, and export; **re-encode whenever an interior cut requires it (including single-GOP short clips)** while preserving audio sync.
  - **Per-clip Rename:** Rename by stable clip ID directly from the clip's own action without altering its media source, edits, or sibling clips.
- **Topology C — Spatial Canvas & Board:** Direct card placement, zoom, and drag/reorder.
- **Topology D — Conversational & Agent Workspace:** Single focused composer with structured live output and clean undo.
- **Topology E — Flat Console (Cloud, Infra, DevOps):**
  - **List view:** Search input + one non-wrapping segmented filter (`≤ 4` items) + hairline inventory rows (`name · status dot · one value`). Clicking opens detail; secondary actions live in swipe, context menu, or `⋯`.
  - **Detail view:** Unstyled native header actions + **sub-tabs** (`Overview · Terminal · Logs · Settings`), one focused panel visible at a time. At most one clean chart per tab (3 axis ticks, segmented range `≤ 3`); full-height terminal with zero preset chip walls.
  - **Creation sheet:** Smart defaults (`≤ 3` visible fields + `Advanced`), one muted footer estimate (*"About $26/mo if left running"*), and one verb+noun button (`Create sandbox`).
  - **Soft-delete & Undo preserving usage (P0):** Deleting hides the resource immediately, shows a reload-safe Undo banner with a server-backed deadline, stops billable runtime, closes its open usage interval once, and **keeps historical accrued usage intact**. Undo restores the exact resource ID without charging for downtime.
- **Topology F — Personal Life, Health, Wealth, Relationships & Journal (Four Distinct Soulful Instruments):**
  - Never collapse distinct life domains into bare text filter labels or a sterile list of text rows! Keep today's lead action plus **a breathtaking, atmospheric centerpiece instrument** fully visible above the fold on `390×844` (soft multi-stop radial/linear atmospheric wash, bold tabular numerals, sculptural concentric rings or year-progress arc, warm human status whisper), and craft each pillar with tactile visual artifacts, honest empty states, optimistic frame-0 logging (`overlay` + `refreshes`), haptics, and clean icon-only / direct-tap actions (NEVER clutter cards with bordered `[Edit]` / `[Share]` / `[+ Log]` text button rectangles!):
    1. **Health:** Sculptural animated concentric vitality rings, 7-day dot/bar cadence heatmap, direct tap-to-toggle ring check-ins (`-exact-press-haptic="impact-medium"`, `haptic("success")` on ring closure), and clean swipe/tap editing.
    2. **Wealth & Investments:** Atmospheric tinted Vault/Trajectory hero card with bold tabular net worth, smooth cubic-Bezier growth curve with milestone markers, sleek proportional allocation capsule, and clean circular tinted `+` log pills (`haptic("impact-medium")`).
    3. **Relationships:** Warm Care Circle with circular monogram avatars ringed by subtle live warmth halos (warm vs gently due), direct tap-to-check-in (`haptic("impact-medium")`), and intimate moment memories.
    4. **Journal:** Editorial reflection cards with subtle atmospheric mood tint washes, generous typographic breathing room, direct tap-to-edit, and a single crisp icon share button (`symbol:share`).
- **Topology G — Native 2.5D / 3D GPU Game:** Genre-matched full-bleed canvas via `disposabl-game-studio`.
- **Topology H — Apps, Games & Agents Creation & Management Studio:**
  - Never reduce a full creation platform to a toy 1-card RSVP/poll form — AND **never open to a distracting `[All | Apps | Games | Agents]` segmented bar over a sterile plain-text list!** A creation studio must feel like an **inspiring, tactile gallery & workshop of living software**:
    1. **Gallery Home (Uncluttered Primary Tab):** Zero distracting top segmented filter bar cluttering Home! If filtering is needed for larger libraries, place a quiet native `popovertarget` filter icon (`symbol:filter`) in the trailing header bar. Lead with an inviting, atmospheric **Prompt / Spark Hero** (soft multi-stop ambient gradient surface + crisp prompt composer with an accent `buttonStyle="prominent-glass"` send/create icon button + tappable inspiration sparks). Below it, display creations as **rich visual artifact cards** (2-column tactile gallery tiles or full-bleed showcase cards with `-exact-press-haptic="impact-light"` and `:active { -exact-press-scale = 0.97 }`) — each card displays a bespoke color-graded visual miniature of what it actually is (live mini App progress card, glowing Game starfield/lanes, live Agent waveform + active tools), squircle icon, crisp title, and quiet live status dot.
    2. **Create & Live Project Workspace:** Choosing or describing an **App**, **Game**, or **Agent** opens a **real, working, interactive runner** front-and-center (App: real interactive controls & persisted records; Game: genuinely playable tactile mini-game with haptic feedback & score pops; Agent: configurable instructions, toggleable tools, and live interactive multi-step execution console). Pair the live surface with a sleek bottom **Liquid Glass Prompt Iteration bar** (`backgroundMaterial="glass"` + accent `prominent-glass` `symbol:send` button) so iterating a creation feels immediate and magical, and tuck Versions, Platforms (all 12 targets), and immutable Share (`/p/<slug>`) cleanly into native icon bar buttons or sheets (NEVER an ugly `<select>Preview v</select>` dropdown in the body!).
    3. **Activity Tab:** Clean, quiet timeline of real builds, prompt iterations, agent runs, and live deployments.
    4. **Settings Sheet (starter-inherited native Liquid Glass modal):** Extend the starter's `/settings` modal (`×` close, centered `Settings`, `ⓘ` Info popover with Terms/Privacy/Delete Account/Version, blurred-by-default signed-in account card, Appearance + Accent + Language + Haptics, and conditional Subscription + cross-platform guard) with any studio-specific preferences — never rebuild Settings from scratch or use wordy text dismiss buttons.

## 2. Real Media, File, Compute & Responsive Guardrails

- **Real File Import:** Hidden `<input type="file" accept="..." multiple id="media-import" display="none" change=onPicked>` + `showPicker("media-import")` delivering `app:/tmp/picked/...`. Never hard-code sample plates as the only import.
- **Real Video & Audio Playback:** Gate on `if clipPath != ""` and bind `video clipPath id="player" width="100%" height="100%" object-fit="contain" ...` directly to `app:/tmp/picked/...`. Never simulate playback with static frames.
- **Real Binary Export:** Encode the actual edited timeline on each advertised host (`modules/web/index.js`, `modules/apple/*.swift`, or native transcoder), write bytes to `app:/tmp/export.<ext>` via `storage.fs.atomicWriteFile`, then invoke `saveFile("export-target", "app:/tmp/export.<ext>", "cut.mp4", startIn="downloads")`. Canceling picker or export preserves state cleanly with no success toast.
- **Real Shell / Compute:** Evaluate supported commands honestly with real stdout, stderr, and exit codes (`false` exits `1`); report unsupported inputs truthfully and never claim a full OS guest that does not exist.
- **Responsive Wrapping & Centering (Zero Clipped Controls):**
  - Action buttons set `flex-shrink=0 white-space="nowrap"` so labels never crush to single characters (`"C"`) on `390px` phones or unfolded foldables.
  - Flexible inputs in horizontal rows pair `flex=1 min-width=0` with sibling truncation (`text-overflow="ellipsis"`) so a 20-character name never squeezes an adjacent input below `160px`.
  - Center desktop single-column forms, editors, and reading views (`max-width=720px`, `margin="0 auto"`) — never pin narrow forms flush-left across a wide canvas.
  - Never style production UI via `[data-testid="..."]` CSS selectors (stripped in production builds).

## 3. Starter-Inherited Native Settings Sheet, Privacy & Implementation Leak Ban (P0)

- **Preserve & Wire the Starter's Native Settings Modal (`/settings`) — Never Reinvent Bloated HTML Settings!**
  - `create-disposabl-app` ships a complete first-party native Liquid Glass **Settings** modal (`navigationPresentation="modal"`, `navigationScroll="settings-list"`, NO opaque `background-color` on the modal route) ready to preserve and extend:
    - **Modal Header:** Leading circular Liquid Glass **`×`** (`button id="back" buttonStyle="glass"`, `image "symbol:close"`), centered `"Settings"` title, and trailing circular Liquid Glass **`ⓘ` Info** menu button (`popovertarget="settings-info-menu"`, `buttonStyle="glass"`, `image "symbol:info"`).
    - **Info Popover (`popover="auto" role="menu"`):** Contains ONLY real links and actions — **Terms of use** (web link), **Privacy policy** (web link), destructive **Delete account** (when signed in, confirming via native `dialog role="alertdialog"` + full server purge), and tappable **App Name + Version + Build** subtitle row (copies version string). Never invent fake Help center or Privacy center items.
    - **Signed-In Account Card:** Displays profile photo (if present, else circular monogram initials), display name, and **email/username blurred by default (`filter=(revealIdentity ? "none" : "blur(6px)")`)** that toggles crisp reveal/hide on tap so personal info stays private by default.
    - **Billing & Cross-Platform Subscription Guard (ONLY when billing is enabled):** Shows **Subscription** (active plan) and **Restore purchases**. When the user purchased their subscription on a different platform than the current device (`managedOnWeb` mismatch), tapping **Subscription** opens a native `dialog role="alertdialog"` explaining they cannot modify it inside this app because it was purchased on another platform and telling them where to manage it, with a single `OK` button.
    - **Preferences Grouped Together:** **Appearance** (`System / Light / Dark` → `setScheme`), **Accent color** (live dot + curated palette → root `main accent-color=`), **App language** (dynamically matching configured locales in `strings/*.json`), and **Haptic feedback** (`input type="checkbox" switch` gating all `haptic(...)` calls) — all persisted cleanly in `store`.
  - **Form & Action Modal Headers (iOS 26/27 Liquid Glass Iconography, P0):**
    - On form/creation sheets (`New`, `Edit`, `Log`), NEVER use wordy text `"Cancel"` / `"Done"` / `"Save"` pills! Use leading `button id="back" press=back buttonStyle="glass" aria-label="Close"` (`image "symbol:close"`, `×`) and trailing **accent-filled** `button press=save buttonStyle="prominent-glass" aria-label="Done"` (`image "symbol:checkmark"`, `✓`).
- **Native Form Validation — Inline Below-Field Errors (HIG Standard, P0):**
  - Place every field validation error **directly below its input field** using the native grouped `section` `footer` (when inside `listStyle="inset-grouped"`, branch `if fieldError != ""` outside `section` so UIKit renders clean section spacing!) styled in `-exact-system-red` (`-exact-footnote`), trigger `haptic("error")` on invalid submission, and clear the error automatically as soon as the user edits the field! **Never** place form validation errors above the field or as a detached top-of-sheet banner.
- **Feature-Rich Drill-Down Depth & Responsive Polish (Zero Thin CRUD Slop, P0):**
  - Every primary entity (resolution goal, wealth holding, care-circle person, project creation) must support a rich native **pushed detail screen** (historical trend/timeline, streak/pace insights, notes, interactive preview/runner, editing, and swipe-to-delete + Undo) rather than trapping the user on flat 1-line rows.
  - **Title Synthesis & Anti-Truncation:** Synthesize concise 2–4 word titles for generated creations/cards — never dump a raw 60-character prompt chopped mid-word into a card title.
  - **Distinct Visual Card Identity:** Give adjacent visual gallery/showcase cards distinct live-data visuals, hues, or glyphs — never repeat identical static SVGs side-by-side.
  - **Floating Rounded Glass Composers & Wide-Screen Grids:** Docked bottom prompt bars must use rounded floating Liquid Glass (`border-radius=24`, `backgroundMaterial="glass"`), never sharp full-width rectangles; wide/landscape/unfolded viewports must use balanced multi-column grids rather than leaving half the screen empty.
- **Implementation Leak Ban (P0):** Visible UI copy, page titles, OG cards, and launch posts never contain backend, database, sync layer, physics engine, renderer, framework, or protocol names; latencies in parentheses; hardware ratio jargon; `"persisted / synced to..."`; internal slugs/paths; `/llms.txt`; or words like *mock / simulated / placeholder*.

## 4. True Native System-First Chrome (iOS 26/27 Liquid Glass, macOS, Android, Foldables)

**Say what a thing is; let the platform draw how it looks.** Native mobile and desktop apps must feel **indistinguishable from first-party OS-native apps** — NEVER port a flat beige web-landing mockup or hand-drawn HTML bordered boxes onto native iOS!

- **Native System Surfaces & Typography (P0):** On iOS and macOS, use Exact's real system colors (`-exact-system-background`, `-exact-secondary-system-grouped-background`, `-exact-tertiary-system-fill`, `-exact-label`, `-exact-secondary-label`, `-exact-separator`) and real system text styles (`-exact-large-title`, `-exact-title-2`, `-exact-headline`, `-exact-subheadline`, `-exact-body`, `-exact-footnote`, `-exact-caption-1`) with **`list appearance="auto" listStyle="inset-grouped"`** (`section`, native disclosure rows, `delete=` swipe-to-delete, `refresh=` pull-to-refresh, `select field-sizing="content"`, `dialog role="alertdialog"`), tinted by ONE crisp vibrant brand `accent-color` on root `main`. Reserve custom editorial web landing layouts strictly for the public Web `/` route!
- Native mobile and desktop apps boot directly into the app's real tab/workspace shell (never a web brochure).

```contract
view
  main navigationKey=`${top(nav).id}` navigationBack="back" navigate=follow accent-color=selectedAccentColor width="100%" height="100%" display="flex" flex-direction="column"
    column flex=1 min-height=0 position="relative"
      for t in nav.tabs key=t.name
        column role="tabpanel" id=`panel-${t.name}` position="absolute" inset=0
          for e in t.stack key=e.id
            column navigationKey=`${e.id}` navigationScroll=`content-${e.id}` navigationSource=(e.sourceId != "" ? e.sourceId : none) position="absolute" inset=0 display="flex" flex-direction="column"
              header
                text "Today" role="heading" aria-level=1
                button press=openProfile aria-label="Profile"
                  image "symbol:person.crop.circle"
              scroll id=`content-${e.id}` flex=1 min-height=0
                ...
    row role="tablist"
      button role="tab" aria-controls="panel-today" aria-selected=(nav.tab == "today") press=pick("today") flex=1
        image "symbol:sun"
        text "Today"
      button role="tab" rel="search" aria-controls="panel-search" aria-selected=(nav.tab == "search") press=pick("search") flex=1
        image "symbol:search"
        text "Search"
```

- **Hard Structural Rules:**
  1. Root `main navigationKey=...` must be the **first element** of the root view (`display="flex" flex-direction="column"`).
  2. **Mandatory Native `scroll` & Zero Web-Only CSS (P0):** Wrap EVERY scrollable route body in `scroll id=... flex=1 min-height=0` wired to `navigationScroll=` — browser document scrolling hides missing `scroll` containers on Web while completely freezing scrolling on iOS! When any native target (`ios`, `android`, `macos`) is enabled, **100% of visual styling MUST live in `app.forma` + `app.contract` classes + bundled `.ttf` fonts** — never put layout, colors, cards, or typography inside web-only `.css` stylesheets or `.woff2` fonts that native hosts silently ignore.
  3. **Root `accent-color` Rule (P0):** Bind `accent-color=selectedAccentColor` using a resolved dual-polarity `light-dark(lightHex, darkHex)` pair or `-exact-system-*` role — **never a single-polarity literal hex, CSS `"var(--accent)"`, or raw CSS `AccentColor`** — on root `main` so native `UITabBar`, `UINavigationBar`, and controls tint cleanly in both light and dark modes with zero `lower-colour-one-scheme` warnings.
  4. Root `row role="tablist"` (`2..=5` tabs) must be a **direct horizontal in-flow child** of root — never wrapped, never `appearance="none"`, never `position="absolute"`/`"fixed"`, never removed with `if` (toggle with `display="none"` only on true full-screen routes). Detached search tab: `rel="search"` last + `input type="search" autofocus` in that tab's root `header`. Floating glass accessory: `navigationTabAccessory="id"` placed after all tabpanels.
  5. **Unstyled Native `<header>` Action Rule (P0):** Keep `header` first child of every standard route (never `navigationBar="none"` or `appearance="none"`). Keep `<header>` buttons unstyled native bar buttons (never apply custom `background-color`, borders, or box padding to header buttons, never nest styled `<column>` avatars inside `<header> <button>`, and never put loose images/spinners inside `header`) so macOS `NSToolbar` and iOS `UIBarButtonItem` project cleanly with zero duplicated in-page headers.
  6. **macOS AppKit:** Same root `tablist` mounts `.sourceList` sidebar; pushing `list` rows mount `NSSplitViewController`; never mix route `header` with `toolbarPlacement="window"`; wire `-exact-menu="file"` (`Meta+O` Import…, `Meta+Shift+E` Export…) and `-exact-menu="edit"` (`Meta+K` opening/focusing immediately so the **first character** enters the input and `Enter` executes).
  7. **Android Material 3 Expressive:** Same root `tablist` projects to an 80dp M3 `NavigationBar`, `header` to a 64dp `TopAppBar`, and modals to bottom sheets; place essential status just below `header` inside the route body (never hide `navigationBar`).
  8. **Foldables:** Support book-fold (`env(viewport-segment-left 1 0)`), laptop-fold (`0 0` / `0 1`), and unfolded top-right system-bar clearance with zero clipped button labels.
  9. **Calm Feedback Entry Points (Always Preserved):** Keep `FeedbackSheet` from `@disposabl-kit/client` reachable in `≤ 2` taps on every platform without floating badges over the canvas: quiet footer or sidebar link on Web, native `-exact-menu="help"` on macOS, and Settings / `⋯` menu opening the modal sheet on iOS, Android, Linux, and Windows. Never cut this entry point during cleanup.
