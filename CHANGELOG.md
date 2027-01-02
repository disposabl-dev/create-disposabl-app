# Changelog

<!-- Human-readable updates shown on /changelog. Add new dates at the top. -->

## 2027-01-02

### Faster cloud mobile sandbox connect, reliable query-string route capture, and cleaner mobile diagnostics in Canvas
Platforms: Web, iOS, Android, Mac

Connecting Disposabl Cloud mobile simulators and capturing multi-route signed-in screens on Canvas is now significantly faster and cleaner across iOS, Android, iPhone Duo, and Mac.

- Starts cloud mobile sandboxes directly in parallel with local dev server startup and credit balance checks instead of waiting on sequential status and balance roundtrips.
- Preserves query-string routes (such as `/?demo=1`) on native iOS, Android, and macOS captures, skips redundant navigation polling and per-route simulator setup roundtrips on warm slots, and avoids rebooting simulators after a single soft route error.
- Adds a brief post-auth settle window on macOS and mobile signed-in transitions so authenticated data finishes painting before capture, and filters benign Chromium `ResizeObserver loop` WebView warnings out of mobile runtime error banners.
- Fixes `auth:mintCanvasSession` access-token lifetime (`3600s` max required by `@convex-dev/auth`), keeps the Connect Mobile Sandbox button responsive during background credit checks, and centers the folded iPhone Duo animation in the sandbox modal.

### PostHog analytics, feature flags, session replay, crash tracking, and privacy controls
Platforms: Web, iOS, Android, Mac, CLI

Added opt-in PostHog analytics across web, mobile, desktop, backend, API, and command-line surfaces with built-in privacy controls and zero overhead when disabled.

- Adds web session replay, heatmaps, dead-click detection, web performance metrics, surveys, product tours, error tracking, structured logs, and metrics alongside native mobile and desktop analytics, lifecycle tracking, crash recovery context, and feature flags.
- Supports turning analytics on or off dynamically after an app is already live without requiring a new client build, plus backend event, feature flag, API, tool-call, and AI usage tracking.
- Adds command-line usage and crash diagnostics that respect do-not-track settings, and automatically shows a usage analytics and crash reports privacy toggle in app settings whenever analytics is enabled.

### Instant background CLI updates and one-click local Disposabl sign-in in Canvas
Platforms: Web, iOS, Android, Mac, CLI

Disposabl command-line tools (including apps created from the Disposabl starter) now check for and stage updates quietly in the background without slowing down commands, and local Canvas sessions include built-in one-click Disposabl sign-in.

- Checks for newer CLI releases and stages updates in a background process so commands run immediately with zero startup delay and activate new versions automatically on the next run.
- Adds a Sign in button and approval dialog directly inside local Disposabl Canvas (showing the one-click approval link, confirmation code, and live credit balance on completion) so signed-out local users can authenticate the CLI and unlock cloud mobile simulators without leaving Canvas.
- Streamlines new-app onboarding around launching Disposabl Canvas to run, preview, and verify across platforms.

### Cloud mobile simulators, frameless captures, multi-state views, and locked topbar in Canvas
Platforms: Web, iOS, Android, Mac

Disposabl Canvas now connects mobile simulators through Disposabl's cloud sandbox by default, removes dark bezel borders around mobile captures, renders Signed-in mobile screens automatically during local `one dev`, locks the topbar in place, and lets you view and persist multiple screen states at once.

- Routes local machines to Disposabl Cloud Sandbox for interactive iPhone, Android, and iPhone Duo simulators (with seamless sign-in, credit balance checks, and top-up prompts when clicking a screen), while serving unchanged screens straight from cache without spinning up simulators.
- Captures edge-to-edge frameless iPhone, Android, and iPhone Duo screens with no black corners or border slivers, and enables Signed-in mobile captures automatically during local `one dev` without any extra dev environment variable.
- Locks the Canvas topbar into a fixed two-tier layout so platform tabs stay completely still when switching platforms or auth states, and adds persistent **Stack** and **Group** multi-state views (Signed out, Signed in, Light, Dark, and saved interactive states).

### Cleaner all-platform Canvas overview and reliable multi-device capture
Platforms: Web, iOS, Android, Mac

Opening Disposabl Canvas now shows Web, Mac, iPhone, Android, iPhone Duo, and Mobile Web screens together in one calm overview without cluttering every tab and card with loading spinners.

- Fits all enabled platforms into the default overview with readable section headers and side-by-side native mobile rows, while clicking any platform focuses in at full reading zoom.
- Replaces dozens of per-platform and per-card spinners with a single quiet refresh indicator in the toolbar and calm placeholders while screens capture.
- Prevents parallel local mobile and web captures from interrupting each other and stops temporary dev-server startup errors from getting stuck in the Canvas frame cache.

### Faster Canvas interactions and more room for mobile forms
Platforms: Web, Android

Canvas sends consecutive simulator actions together and reuses the open browser for local captures. On Android browsers that support keyboard resizing, forms can use the visible space above the keyboard.

### Automatic iOS Smart App Banners for generated web apps
Platforms: Web, iOS

Visiting a Disposabl web app in Safari on iPhone or iPad can now show Apple's native Smart App Banner at the top of the page so visitors can open or download the iOS app in one tap.

- Automatically adds the Apple App Store banner tag across every page of new apps once an Apple App Store ID is configured or linked through App Store Connect.
- Keeps unlinked apps clean until an App Store ID is set, and preserves custom deep-link arguments on individual pages without duplicating tags.

## 2027-01-01

### One-click desktop and CLI sign-in approval from any device
Platforms: Web, Mac, CLI

Approving a desktop app or command-line sign-in now takes a single click from any browser or phone without manually typing an eight-character code.

- Includes the verification code in desktop and command-line sign-in links so opening the link on your computer, phone, or another device pre-fills approval and preserves it across Google or Apple sign-in redirects.
- Keeps older desktop and command-line clients working smoothly with a fallback prompt when a sign-in link does not include a code.
- Adds a login status command with scriptable output and non-blocking sign-in options for remote shells and automated workflows.

### Native builds stay green before first-time TestFlight and Google Play setup
Platforms: iOS, Android

Merging to main no longer fails native builds when your developer account is connected but a brand-new app has not yet been created in App Store Connect or Google Play Console.

- Preflights App Store Connect and Google Play readiness before attempting store delivery, preserving uploaded native build artifacts and marking store delivery as setup required instead of failing the build.
- Adds clear first-time setup guidance for registering an Apple Bundle ID, creating the App Store Connect app record, and completing the initial Google Play Console upload.

## 2026-12-31

### Restored 3D iPhone Duo showcase, Disposabl credits, and reliable mobile simulators on Canvas
Platforms: Web, iOS, Android, Mac

Disposabl Canvas now shows every mobile platform clearly in the toolbar, brings back the 3D folding iPhone Duo preview and live credit balance when connecting, and renders iPhone, iPhone Duo, and Android screens reliably right inside Canvas.

- Restored the animated 3D folding iPhone Duo showcase with your app icon and live Disposabl account credit balance (with one-click balance refresh and billing link) in the Connect dialog and top status bar.
- Always displays clear icons and labels for Web, Mobile Web, iPhone, Duo, and Android in the toolbar, prioritizes the platform you click first, and supports tapping, swiping, and typing directly on connected mobile screens inside Canvas.
- Fixed Android simulator auth startup by preferring synchronous secure storage with a timeout fallback so apps no longer stay stuck on the loading splash screen.

## 2026-12-30

### Automatic isolated backend environments in git worktrees
Platforms: Web, iOS, Android, Mac

Starting local development inside a git worktree now automatically provisions an isolated, auto-expiring Convex development environment for that worktree without prompting to create a new project, and keeps your main workspace folder clean by placing new worktrees in a dedicated directory.

- Automatically creates and selects a dedicated temporary Convex dev environment per worktree (reusing any environment already provisioned by your editor or worktree setup) without sharing your main branch's data or copying secrets.
- Updates worktree setup guidance to keep sibling project directories uncluttered and reuse active worktrees when already isolated.

### Smoother Disposabl Canvas navigation, live interactive commenting, and automatic dev sign-in
Platforms: Web, iOS, Android, Mac

Disposabl Canvas now stays cleanly styled, collapsed by default, and responsive while you pan, zoom, switch into signed-in previews, and pin comments directly onto open dropdowns or dialogs.

- Automatically creates and reuses a local development user when switching to Signed in—no manual sign-in popup—and preserves your Canvas session cleanly across dev server restarts.
- Arranges screens in a clean horizontal row collapsed to viewport height by default, adds one-click expand and collapse controls per screen and across the whole board, and delivers smooth cursor-anchored zoom and pan without triggering browser page zoom.
- Lets you interact with a live screen and switch straight to commenting without dismissing open menus, popovers, or dialogs, tagging each comment with its interactive state, while accurately inheriting aliased custom theme variables from your app stylesheet.

### Scoped screen control, interactive testing, and comment-driven verification on Disposabl Canvas
Platforms: Web, iOS, Android, Mac, CLI

Disposabl Canvas now lets you and coding agents focus on only the screens that changed, drive live interactions directly from the board or command line, and run end-to-end comment-and-fix passes per worktree.

- Scope captures to specific routes, platforms, themes, and orientations instead of recapturing every screen in your app, with direct frame and element metadata paths for instant inspection.
- Control the live Canvas view remotely to switch platforms, themes, routes, and interactive previews, and run automated screen interactions that verify clicks, form inputs, assertions, layout overflow, and runtime errors across Web and connected mobile simulators.
- Pin comments to exact coordinates and signed-in sessions from the command line, reliably connect cloud mobile simulator tunnels, and follow updated worktree verification guides built around Disposabl Canvas.

### Disposabl Canvas live preview board and element-linked comments
Platforms: Web, iOS, Android, Mac

Starting local development now opens both your app and a personalized Disposabl Canvas board styled with your own design theme, so you can inspect Web and Mobile Web screens side by side, leave element-linked comments for humans or AI agents, and seamlessly connect to cloud mobile simulators on demand.

- Automatically launches your website and Disposabl Canvas together in two browser tabs during local development, with automatic refresh as you edit screens or styles.
- Works locally for desktop Web and Mobile Web out of the box, including interactive double-click live previews, DevTools-style element inspection pinned to exact source locations, persistent per-worktree comments, and one-click AI prompt copying.
- Connects automatically for free whenever a Disposabl cloud mobile sandbox is already running, streams iPhone, iPhone Duo, and Android screens as soon as connected, and displays a clear red reconnect or billing prompt if a sandbox stops or runs out of credits.

### Smoother native alerts, store restores, and settings controls
Platforms: iOS, Android, Mac, Web

Confirmation alerts, purchase restores, notification permission prompts, and settings controls now match native platform behavior cleanly across mobile, desktop, and web.

- Simplified native confirmation dialogs so destructive actions register cleanly on iOS and Android while keeping web dialogs open during async actions.
- Quietly dismisses cancelled store purchase restores without spurious errors and surfaces clear connection and notification permission messages.
- Improved feedback report-type tabs with full mobile touch targets, replaced the appearance dropdown chevron with a crisp icon, and opted root styles into automatic light and dark color schemes.

## 2026-12-28

### Automated link previews, search and AI discovery, and transparent light and dark logos
Platforms: Web, iOS, Android, Mac

Newly generated apps now include search-engine and AI-agent discovery files, per-page social sharing previews, and transparent light and dark logos automatically on every build.

- Automatically generates social preview cards for every public page, including live release highlights on the changelog page with cache-safe preview links.
- Generates search crawler rules, an XML sitemap, an RSS release feed, a web app manifest, and AI-readable documentation summaries out of the box.
- Replaced the white-boxed starter icon with transparent light and dark brand icons and adaptive browser favicons so logos look sharp on both light and dark surfaces.

## 2026-12-27

### Segmented device approval codes and expanded sign-in and embedded app UI
Platforms: iOS, Android, Mac, Web

Browser sign-in approval now uses an eight-box segmented code input with keyboard navigation and paste support, and embedded agent views now support the full set of dialogs, sheets, menus, switches, and form controls.

- Upgraded desktop and command-line approval pages with an eight-character segmented code input and clearer terminal sign-in prompts.
- Expanded shared sign-in, account management, and embedded view components so apps can offer email verification, password recovery, masked account badges, confirmation dialogs, and rich interactive controls consistently across platforms.

### Whole-number credit balances
Platforms: iOS, Android, Mac, Web

Credit balances returned by the payments service and client hooks are now always rounded to whole numbers so apps never display fractional credit values.

### Scheduled notifications with images, links, and delivery insights
Platforms: iOS, Android, Web

Apps can now offer push notifications with images and links to specific screens. Developers can schedule alerts, cancel pending sends, and inspect per-device acceptance, delivery receipts, opens, and aggregate insights.

### Right-to-left switches, indeterminate progress animation, and accessible Android calendar dates
Platforms: iOS, Android, Mac, Web

Indeterminate progress bars now animate reliably on web and desktop while respecting reduced-motion settings, switch thumbs stay inside their tracks in right-to-left languages, and Android calendar days announce their full localized date to screen readers.

- Registered indeterminate progress motion so unknown-progress bars animate smoothly and turn off cleanly under reduced-motion preferences.
- Added right-to-left switch thumb alignment on web and macOS, and added full localized date labels to each day button in the Android date picker.

### Native mobile switches, pickers, spinners, tabs, and confirmation alerts
Platforms: iOS, Android, Mac, Web

Native iOS and Android controls now render cleanly with their own system sizing and styling instead of colliding with web dimensions or borders.

- Fixed clipped switches and background halos on iOS, unlocked native Material 3 switches and sliders on Android, and aligned switch thumbs cleanly on desktop and web.
- Fixed clipped indeterminate progress indicators on iOS, added smooth indeterminate progress motion on Android and web, improved loading spinner contrast inside buttons on iOS, and made loading spinners clearly visible on Android.
- Removed double tracks and nested boxes around native tabs, toggles, pickers, and date fields on iOS, added a working calendar and time picker sheet for Android date fields, and prevented confirmation alerts from crashing on iOS.

### Built-in charts, smooth expanding sections, and cleaner component styling rules
Platforms: iOS, Android, Mac, Web

New apps now start with built-in bar, line, donut, and activity heatmap charts that work across every platform, smoother expanding sections and status text swaps, and clearer styling guidance for right-to-left languages.

- Added portable interactive bar, line, donut, and heatmap charts with clean numeric scales and tap-to-inspect readouts that adapt automatically to light and dark themes.
- Upgraded accordion and collapsible sections with smooth height reveal transitions, added a subtle reduced-motion-safe text transition for status changes, and documented variant-first component customization and logical spacing for right-to-left layouts.

### Larger mobile touch targets and cleaner sign-in screens
Platforms: iOS, Android, Mac, Web

Buttons, mobile legal links, password visibility toggles, and feedback attachment removal buttons now meet comfortable mobile touch sizes, and web sign-in headings stay in sync when switching modes or viewing your account.

- Enlarged default, large, and icon button targets on mobile screens along with legal links, password visibility controls, and feedback attachment removal chips.
- Kept web sign-in page titles synced when switching between sign-in, account creation, and signed-in account views, softened verification code styling, and prevented a brief missing-price flash on mobile billing screens.

### Tactile button press, cleaner rolling counters, and sharper design guides
Platforms: iOS, Android, Mac, Web

Buttons now respond with subtle tactile press feedback, rolling number counters preserve spacing on prefixes and suffixes, and the built-in design, motion, and mobile simulator guides include stricter quality and anti-slop rules.

- Added gentle press feedback to starter buttons while respecting reduced-motion settings, and fixed prefix and suffix spacing in animated rolling numbers so adjacent units never run together.
- Expanded the design, motion, native mobile, and verification guides with stricter copy and chart clarity standards, tuned spring presets, interruptible transition rules, native safe-area and glass tips, and live 3D simulator testing on Mac.

### Richer design standards, native simulator checks, and animated counters
Platforms: iOS, Android, Mac, Web

New apps now start with richer status colors, rolling numeric counters, animated confirmation checkmarks, improved mobile dropdowns, and upgraded design, 3D game, and mobile simulator guides.

- Added accessible success, warning, and info badge styles, smooth rolling numbers for live totals, stroke-drawn confirmation checkmarks, and larger mobile-friendly select triggers that wrap cleanly at enlarged text sizes.
- Upgraded the built-in design, 3D game, workflow, and verification guides with distinct visual surface styles, sculpted 3D art direction, and native simulator checks across iPhone, iPad, Android, and foldable devices.

### Reliable Android, OTA, and macOS builds on One 3.26+
Platforms: Android, iOS, Mac

Updated `@disposabl/kit` native build integration for One 3.26+ so Android Play Billing builds, mobile OTA updates, and macOS Sparkle releases build cleanly.

- Removed trailing commas in `PlayBilling.kt` exported method signatures (workaround for One parser bug `onejs/one#1664`) and switched Android Play Billing dependencies to a colocated `generated/play-billing/one.android.json` manifest instead of the removed `native.androidModules` option.
- Updated `macos/build.mjs` to locate both npm-namespaced (`OneSwiftPackage__disposabl_kit_AppMenu.dylib`) and local (`OneSwiftPackage_AppMenu.dylib`) AppMenu dylibs when verifying Sparkle linkage.

## 2026-12-26

### Cleaner zero-compat payments and sharper code review guide
Platforms: iOS, Android, Mac, Web, CLI

Removed legacy payment compatibility shims for a clean zero-table setup and expanded the built-in code review guide with recurring bug patterns and compact Mermaid PR diagrams.

- Removed legacy `storeAccounts` compatibility shims, migration helpers, `?key=` webhook alias, and unused receipt fields so mobile payments stay minimal on `users.storeToken`.
- Updated the code review guide with an inline collapsible Mermaid diagram format for flow/architecture PRs, a dedicated Payments/StoreKit/Play Billing checklist, native `updates.runtimeVersion` bridge checks, and concurrency/testing patterns distilled from recent reviews.

### Zero-table payments, CLI Stripe links, and payments design guide
Platforms: iOS, Android, Mac, Web, CLI

Payments in `@disposabl/kit` now require zero separate database tables, auto-expose Stripe checkout and billing portal links to every app's CLI, fix TestFlight and Play License Tester verification on production deployments, and include a full payments & paywall design guide.

- Moved the opaque store account UUID onto `authTables.users` (`storeToken` + `by_storeToken`) so apps need zero separate payment tables and account deletion erases store bindings atomically; removed `legacy.ts`, `@apple/app-store-server-library`, and simulated test-store scaffolding.
- Extended `paymentsApi` with V8 `checkCredits`, `deductCredits`, and auto-exposed CLI/API/MCP `payments balance`, `payments checkout`, and `payments portal` commands powered by Autumn Stripe links, plus annual subscription (`interval: 'year'`) support and TestFlight / App Store Review / Google Play License Tester reconciliation on production deployments.
- Added `packages/disposabl-kit/docs/payments.md` covering env-var-only setup, native Apple/Play + Stripe/CLI architecture, paywall conversion craft, and App Store 3.1.2 / Google Play review compliance, and upgraded the starter `apps/app/components/PaymentsPanel.tsx` into a customizable paywall with localized price loading, per-button pending state, and store disclosures.

### Isolated worktree workflow and lightweight code review guides
Platforms: iOS, Android, Mac, Web

`@disposabl/kit` now ships built-in workflow and code review guides so agents and developers consistently ship from clean `disposabl/<branch>` worktrees, verify previews and CI in parallel with lightweight stack-grounded reviews, and continuously improve review accuracy alongside human reviewers and review bots.

- Added `packages/disposabl-kit/docs/workflow.md` covering pulling latest `main`, creating `disposabl/<slug>` worktrees, verifying previews and CI in parallel with code reviews, prioritizing human feedback, auto-merging approved/low-risk PRs, and cleaning up worktrees.
- Added `packages/disposabl-kit/docs/code-review.md` with a concise PR summary (`Confidence Score: X/5`) and inline `P0`/`P1`/`P2` review format tailored to One, React 19, Tailwind v4, Convex, state machines, and `@disposabl/kit`.
- Wired both guides into `index.md`, `what-to-use-when.md`, `get-started.md`, and `verify-and-ship.md`, and updated `disposabl devices` references to `disposabl canvas`.

### Polished UI micro-interactions, new interactive controls, and design craft guide
Platforms: iOS, Android, Mac, Web

Every new app now starts with crisper motion, concentric corners, cleaner starter auth and consent screens, and ready-to-use copy and hold-to-confirm controls across Web, iPhone, Android, and Mac.

- Added automatic gliding tab indicators, origin-aware menu/popover/select transitions, focus-staged dialog and sheet transitions, hover-expanding stacked toasts, and warmup-enabled `TooltipProvider` defaults in `apps/app/components/ui/*`.
- Added cross-platform `CopyButton` and keyboard-accessible `HoldButton` primitives plus `prefers-reduced-motion`-safe `animate-error-shake` and `animate-pulse-confirm` helpers in `apps/app/styles/globals.css`.
- Removed decorative non-exception badges from built-in account and MCP consent screens and shipped `packages/disposabl-kit/docs/design-craft.md` with theme material recipes, anti-slop rules, and a pre-verify self-critique checklist.


### Faster CI builds, static-hosting deploys, and release publishing
Platforms: iOS, Android, Mac, Web

Starter and release workflows now deploy static sites with higher upload concurrency and parallelized maintenance calls, overlap `create-disposabl-app` smoke tests with `@disposabl/kit` publishing, and trim redundant CI work across web, OTA, and native jobs.

- Raised `@convex-dev/static-hosting` upload concurrency from 5 to 32, forwarded `--concurrency` / `-j` through `deploy`, and parallelized upload-URL generation, manifest staging, and abandoned-upload cleanup.
- Parsed deployed frontend and Convex URLs directly from `bun run deploy` output in `pipeline.yml`, keeping `lib:getUrls` as a fallback.
- Removed the blocking `@disposabl/kit@latest` CDN wait from the `create-disposabl-app` smoke test and moved exact-version npm verification into `publish` so smoke testing runs in parallel with `publish-kit`.
- Fixed Bun cache key bloat (`bun-v2-...` without loose prefix fallback), added Turborepo caching and `--ignore-scripts` where One CLI is already installed, parallelized Android/iOS OTA signing, gated extra iOS Simulator builds behind opt-in `build_ios_simulator`, avoided duplicate `one check` lint runs, and enabled blobless native checkouts.


## 2026-12-25

### Single generated platform spec across CLI, OpenAPI, and MCP Apps
Platforms: iOS, Android, Mac, Web

`disposabl-kit platforms` now writes a single source-of-truth spec (`packages/backend/platforms.generated.json`) alongside Convex's static module map, replacing the separate `disposabl-kit cli-manifest` command and redundant generated files (`openapi.generated.json`, `platforms.contract.json`, `commands.generated.json`, and `cli.generated.ts`).

- Unified OpenAPI docs, CLI commands, install config, breaking-change detection, and MCP App discovery onto `platforms.generated.json`.
- Preserved automatic legacy artifact updates for existing apps that have not yet migrated their templates.

### Payments and feedback for your own deployment
Platforms: iOS, Android, Mac, Web

Generated apps can now offer subscriptions and credit packs from one catalog. Feedback saves reports locally before forwarding them to `/api/feedback` with deployment-signed verification, or publishes straight to your GitHub repository. Account deletion also clears stored password records and store-account links.

## 2026-12-24

### Built-in account deletion, smarter bug triage, and faster file lookups
Platforms: iOS, Android, Mac, Web

Every new app now includes permanent in-app account deletion across Web, iPhone, Android, and Mac, automatic priority and category labeling for bug reports and feedback, and faster authenticated file reads.

- Added permanent Delete Account controls in Account and Settings powered by shared `@disposabl/kit` backend and headless client helpers that revoke all active sessions, clear sign-in identities, delete uploaded files, and revoke API keys.
- Upgraded feedback and bug reporting to triage submissions into structured GitHub Issues with clean priority, kind, and category labels using Gemini Decision 2 via the Convex AI Gateway.
- Added authenticated file metadata (`fileInfo`) and deletion (`deleteFile`) endpoints and sped up repeat file reads.

## 2026-12-23

### Multi-platform app IDs, Proof v2 contract, and breaking-change guards in `@disposabl/kit`
Platforms: iOS, Android, Mac, Web

`@disposabl/kit` now supports distinct per-platform bundle IDs (`androidId`, `macosId`), app `version`, custom native modules/plugins in `resolveApp`, breaking-change detection on exposed API/MCP/CLI schemas (`platforms.contract.json`), and the Proof v2 verification contract CLI (`disposabl-kit proof-contract`).

- Added `androidId`, `macosId`, `version`, and optional `androidModules` / `bunPlugins` passthrough to `resolveApp` and `resolveFeatures`.
- Added `platform-contract` breaking-change detection to `disposabl-kit platforms` and exposed `disposabl-kit proof-contract`.

### Get-started checklist and `orientation` setting in `disposabl.json`
Platforms: iOS, Android, Mac, Web

New apps now support setting `"orientation"` (`"portrait"`, `"landscape"`, or `"default"`) directly in `disposabl.json` and ship with a concise prerequisite guide (`get-started.md`) covering platform targeting, app vs. game choices, native iOS/Android bottom tabs, custom app icons, and cross-platform verification.

- Added `orientation` support and validation to `resolveApp` in `@disposabl/kit/one`.
- Added `node_modules/@disposabl/kit/docs/get-started.md` and tightened `AGENTS.md` and kit guides around `disposabl.json` as the platform source of truth and native `<Tabs>` by default on mobile.

### App logo fixed on Docs, Blog, and API Reference headers
Platforms: Web

Docs, Blog, and API Reference pages now render your app's own logo from `apps/app/components/AppLogo.tsx` cleanly across standalone `@disposabl/kit` installs.

- Passed the app-owned logo into the shared content topbar across `/docs`, `/blog`, and `/openapi` pages.

### Lighter starter apps with `@disposabl/kit` published on npm
Platforms: iOS, Android, Mac, Web

Every new app now installs `@disposabl/kit` as a single versioned npm package instead of copying the kit's source folder into your project, cutting the starter archive size by over two-thirds and bundling version-matched docs right inside `node_modules/@disposabl/kit/docs/`.

- Removed `packages/disposabl-kit/` from generated apps so `bun create disposabl-app` stays focused on your app and backend.
- Added versioned developer guides (starting with `what-to-use-when.md`, `index.md`, and `publishing.md` for npm Trusted Publishing) linked from `AGENTS.md`.
- Upgraded Convex (`1.52.0`), React (`19.3.1`), `@convex-dev/mcp` (`0.1.0`), Turbo (`2.11.17`), and linting tools to their latest versions.

### Redesigned sign-in, settings, feedback, and MCP consent screens you fully own
Platforms: iOS, Android, Mac, Web

Sign-in, mobile settings, bug reporting, and MCP connection screens have been redesigned with clean, modern layouts built on your app's own UI components instead of generic modal overlays—so every app can customize them directly while keeping authentication, OAuth, and submission plumbing handled automatically.

- Replaced web overlay popups on `/login`, `/sign-up`, `/device`, and `/connect` with focused, full-page sign-in and MCP consent cards in `apps/app/components/auth/`.
- Moved mobile Settings (`apps/app/components/SettingsSheet.tsx`) and Feedback (`apps/app/components/FeedbackDialog.tsx`) into app-owned components built on native `Sheet`, `Dialog`, `Card`, `Avatar`, `DropdownMenu`, `ToggleGroup`, and `Badge`.
- Extracted all authentication, OAuth, desktop sign-in, purchases, feedback, and MCP consent logic into clean headless hooks and providers inside `@disposabl/kit`.

### Ready-to-edit native UI components included in every new app
Platforms: iOS, Android, Mac, Web

Every new app now comes with a complete set of editable, Tailwind-styled UI components built directly on One's native controls—giving you buttons, inputs, dialogs, sheets, menus, pickers, tabs, and toasts ready to use and customize from day one.

- Added 33 editable components in `apps/app/components/ui/` covering actions, form controls, dialogs, bottom sheets, menus, popovers, tooltips, tabs, accordions, toasts, cards, badges, and loading states.
- Preserved native SwiftUI controls on iOS, Material 3 controls on Android, and native desktop behavior on Mac while styling everything from `apps/app/styles/globals.css`.

### Single-file theme styling across Web, iOS, Android, and Mac
Platforms: iOS, Android, Mac, Web

Every new app now includes a shared theme stylesheet powered by Tailwind CSS so changing colors, fonts, or corner rounding in one file updates your entire app natively across every platform.

- Added `apps/app/styles/globals.css` as the single theme stylesheet with semantic light/dark tokens compiled natively across Web, iPhone, Android, and Mac.
- Migrated built-in sign-in, settings, feedback, legal, docs, blog, OpenAPI, MCP consent, and changelog screens to Tailwind CSS so they inherit your app's theme automatically with zero separate CSS files.
- Added a concise quick-start manual (`AGENTS.md` and `.agents/skills/disposabl/SKILL.md`) covering app identity, bundle IDs, 1024×1024 app icons, and cross-platform verification.

## 2026-12-22

### Dropdown menus, pickers, and dialogs now stay neatly hidden when closed on the web
Platforms: Web

Fixed a layout issue where closed dropdown pickers, action menus, and dialog backdrops stayed visible on top of page content on web browsers.

- Select pickers, action menus, expandable panels, and dialog overlays now appear only when opened and stay hidden when closed.
- Added subtle hover highlighting, pointer cues, and calmer status banner borders for cleaner desktop and mobile interaction.

### Clearer options to delete specific data without closing your account
Platforms: iOS, Android, Mac, Web

Every new app now clearly explains how to delete specific content, chats, or uploaded files—or request deletion of some or all data—without closing your account.

- Added dedicated guidance for partial data deletion requests processed within 30 days alongside full account deletion.
- Privacy request and data deletion links now display a focused Data & Account Deletion heading covering both options.

### Built-in privacy, terms, account deletion, and support pages
Platforms: iOS, Android, Mac, Web

Every new app now includes working Privacy Policy, Terms of Use, Delete Account & Data, and Support pages — including all common short links — so app store submissions never fail on missing URLs.

- Added dedicated Delete Account & Data and Support pages alongside Privacy Policy and Terms of Use.
- All common short links for privacy, terms, account deletion, and support now serve live pages out of the box.

### Custom vector icons now replace the starter app icon everywhere
Platforms: iOS, Android, Mac, Web

Passing a vector icon when creating a new app now automatically generates the matching PNG icon so web favicons, built-in screens, and native builds use your logo instead of the Disposabl mark.

- Automatically converts vector icons into a crisp 1024×1024 app icon when creating a new app, and warns clearly if conversion tools are unavailable.
- Changing an app's vector icon or icon background color now triggers fresh native app builds automatically.

## 2026-12-21

### Real app names, package IDs, and custom icons when creating a new app

Platforms: iOS, Android, Mac, Web

New apps now start with their own display name, unique package ID, and optional custom logo right out of the box instead of generic starter branding.

- Pass a display name with spaces, package ID, and icon when scaffolding a new app.
- File downloads preserve their original filenames including spaces across web, mobile, and Mac.

### Cleaner built-in app design and expanded native controls

Platforms: iOS, Android, Mac, Web

New apps now start with cleaner typography, spacing, and native controls across every platform out of the box.

- Added native dropdown menus, filter chips, pickers, grouped lists, search fields, tabs, banners, and confirmation dialogs across iPhone, Android, Mac, and web.
- Improved default light and dark surfaces so screens feel calmer and more consistent from the first build.

## 2026-12-20

### Native iOS Liquid Glass, Android Material 3, and macOS controls

Platforms: iOS, Android, Mac, Web

Apps built with Disposabl now render native system controls automatically across every platform.

- Buttons, segmented controls, glass cards, and sheet close controls now use SwiftUI Liquid Glass on iOS, Material 3 Jetpack Compose on Android, and AppKit controls on macOS.
- Apps with custom native tab bars and navigation headers can now integrate cleanly with built-in sign-in and settings.
- iOS builds now package cleanly for direct installation with Expo Orbit.
