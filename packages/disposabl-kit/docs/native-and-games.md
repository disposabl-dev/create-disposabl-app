# Native Platforms & 3D Games

_Read `apps/app/.one/docs/*.md` (bootstrap via `cd apps/app && one check` if missing) instead of guessing from React Native or Next.js._

## 1. Mobile (iOS Liquid Glass, Android Material 3, Foldables)

### Navigation & Parity
- **Multi-section mobile apps:** When `disposabl.json` includes `ios` or `android` and the app has multiple top-level sections, put them in `apps/app/routes/(tabs)/_layout.tsx` using `<Tabs>` + `<Tabs.Screen>` (SF Symbols on iOS, vector icons on Android/Web, `tabBarActiveTintColor` matching `--primary`, `tabBarActiveIndicatorColor` on Android 12+), remove root `routes/index*.tsx` so `/` maps to `routes/(tabs)/index.tsx`, and push detail/create/edit screens onto `<Stack>` (`<Stack.Header>`, `<Stack.Toolbar>`, `presentation: 'formSheet'`). Single-focus utilities can use a `<Stack>` root instead of forcing tabs.
- **Native parity:** Never hand-roll HTML `<nav>` bottom bars on mobile or trap core actions (`+ Add`, `Settings`, `Profile`) inside a web-only sidebar — mirror them in `<Stack.Header>` / `<Stack.Toolbar>` or tab headers.
- **iOS `<Split>`:** When controlling `columnVisibility`, render your own sidebar toggle button in a column toolbar (not auto-added). Read `components-Tabs.md`, `components-Stack.md`, and `native/split-view.md`.

### Layout, Safe Areas & Native Control Gotchas
- **Scrolling:** Wrap scrollable screens/sheets in `<UI.Scroll>` or `<UI.VirtualList>` (with `itemType` for heterogeneous feeds) — bare `<div>` + `overflow-auto` does not scroll natively.
- **Safe areas & iPadOS tabs:** `<UI.SafeArea.View>` ignores `flex-row` on native Yoga — nest an inner `<div className="flex flex-row ...">`. On iPadOS, `<Tabs>` floats at the top: wrap tab screens in `<UI.SafeArea.View>` or `<Stack.Header>` and add `pt-14` clearance on custom headers.
- **Inputs & pickers:** Place search/field icons as flex siblings (never absolute-positioned over `<UI.Input>`). Native iOS `UITextField` ignores large Tailwind display sizes; `UIPopUpButton` defaults to system-blue text unless styled/replaced and shows selected `SelectItem` text directly (keep labels concise, `gap-2` flex flow). Set `autoCapitalize="none"` on usernames, domains, slugs, codes, keys, and tokens.
- **Segmented controls & row actions:** Keep native `UI.Tabs` to `<= 4` short labels; use a single horizontally scrollable edge-faded chip rail for `5+` filters. Use `Swipeable.Action` (`ios={{ icon }}`) on mobile rows with desktop menu fallbacks.

### Platform APIs & Portability
- **iOS (`*.ios.tsx`):** Use `UI.Glass` portably, or `iOS.GlassEffect` / `iOS.GlassEffectContainer`, `iOS.Form`, and Dynamic Type in `.ios.tsx` (`guides-ios-ui-liquid-glass.md`). Dismiss iOS sheets before swapping root navigators.
- **Android (`*.android.tsx`):** Prefer M3 tonal surfaces over drop shadows (`UI.Glass` renders opaque white in Android light mode — use dark translucent tonal fills over 3D/dark HUDs), keep targets `>= 48dp`, and read `guides-android-native.md` (`Android.IconButton` uses `onClick`/`enabled`, not `onPress`/`disabled`).
- **Foldables:** Keep `"orientation": "default"` unless fixed orientation is needed. Isolate `useHinge()`, `useWindowSegments()`, and `useSpanning()` (`native/adaptive-layout.md`) in platform wrappers with `typeof` guards: `useSpanning()` is absent on `--target macos` and needs `<UI.ReservedRegions.Provider>` on web; unguarded `useHinge()` throws on Android simulators.
- **Theme, errors & routes:** Use `useAppScheme()` from `@disposabl/kit/client/auth/hooks` (macOS-safe), isolate platform APIs in `.ios/.android/.macos/.web.tsx`, and keep `/` usable alongside `/login`, `/legal/*`, and `/changelog`. Device APIs throw typed `One.Error` subclasses (`One.Purchases.ConnectionError`, `One.Location.PermissionError`, `One.Notifications.PermissionError`; check with `instanceof`), and `One.Motion`/`One.Location` `onError` callbacks receive `One.Error`.

## 2. Desktop (macOS AppKit)

- Declare windows in `apps/app/routes/_desktop.ts` (`defineDesktop`) and menu shortcuts in `apps/app/routes/_commands.ts` (`defineCommands`, `useCommand`, `useCommandShortcut`) — see `guides-desktop-native.md`.
- Isolate `one/macos` AppKit controls (`macOS.Button`, `macOS.SegmentedControl`, `macOS.PopUpButton`, `macOS.Toggle`), `UI.Glass` (`NSGlassEffectView`), and `openWindow`/`useWindow` (`one/desktop`) in `.macos.tsx`/`.desktop.tsx`.
- `one check --target macos` runs on Linux and macOS; `one build --target macos` and `one test --target macos` run on Apple Silicon Macs with Xcode.

## 3. 3D & 2D Games (`one/game`, `UI.Canvas`, `UI.Shader`)

Read `apps/app/.one/docs/game.md`, `game-rendering.md`, `game-systems.md`, and `graphics.md` first.

### Platform-Split Default Heuristic (Single Source of Truth)
- **New game, no platform specified:** Default `disposabl.json` to `"platforms": ["web"]` and build the playable game on Web (`routes/index.web.tsx`, or `routes/index.tsx` after removing starter `routes/index.web.tsx`).
- **New mobile game (`ios` and/or `android` requested):** Set `"platforms"` to `"web"` plus those mobile targets (omitting `macos` unless requested). Ship the playable game on native (`routes/index.tsx` / `routes/index.native.tsx`) and make `routes/index.web.tsx` a `Persuade`-mode landing page with store CTAs (skip a playable web port unless requested).
- **Existing game:** Preserve its configured `platforms` unless asked to change them.

### 3D Engine & Exact `one/game` API Gotchas
- **ECS & physics:** Use `one/game` (`World.create()`, typed `GPU.*` columns, `FixedUpdate`/`Update`, `World.StateScoped`) + `bun add typegpu` in `apps/app/package.json`. For rigid bodies, see opt-in `one/game/physics` in `game-systems.md` (verify `one export` early) or write deterministic ECS `FixedUpdate` kinematics directly on `World`.
- **API traps:**
  - Type world instances as `ReturnType<typeof World.create>` (`World` is both class and namespace).
  - Pass all 6 sampler properties (`addressModeU/V/W`, `minFilter`, `magFilter`, `mipmapFilter`) to `Scene.texture`.
  - `Scene.geometry.prism` has its local Y origin at the bottom base (`0..height`), unlike centered `box` (`-h/2..+h/2`).
  - Check `Scene.geometry.torus`/cylinder axes visually so rings/coins stay coplanar.
  - Custom `Geometry.vertices` uses stride-36 9-float layout (`[px, py, pz, nx, ny, nz, r, g, b]` linear RGB, CCW winding).
  - Keep motion deterministic from elapsed time `f(t)` / fixed timestep, calibrate `Scene.Exposure` + `Bloom.threshold`, and provide a clean `Scene.View` fallback when WebGPU is unavailable.
- **Airtight boundaries & collision parity:** Drive rendered geometry and collision/containment bounds from the **same single source of truth** (shared math, splines, tile maps, or colliders). Enforce bounds on all axes, match every rendered obstacle to its collider, use swept or sub-stepped `FixedUpdate` collision against tunneling, clamp cameras clear of walls, and handle hazards/OOB with zero soft-locks or `NaN`/`Infinity`.

### Game Loop, Controls, HUD & Simulation Tests
- **Complete loop & clarity:** Ship **Title / Mode Select → Active Play → Pause / Settings → Win / Game Over & Instant Restart** (`World.StateScoped` or entity pools for clean resets). Distinguish gameplay roles by shape, silhouette, and motion (not color alone) with calmer background contrast.
- **Controls & HUD:** Support multi-touch (`pointerId` + `touch-action: none`) on mobile and keyboard/mouse on web/desktop (hide keyboard hints on touch). Keep `"orientation": "default"` unless gameplay strictly needs a fixed aspect. Keep HUD `<= 15%` of viewport with contrast scrims (`60% → transparent`), non-overlapping callouts, explicit `tint="rgba(...)"` on iOS `UI.Glass`, and dark translucent tonal fills on Android light mode.
- **Deterministic simulation tests:** Decouple pure fixed-step physics/collision/rules kernels into TS modules tested via `bun test ./tests/` at repo root (since `one` is a standalone binary and `apps/app/tsconfig.json` sets `"types": []`) — stress-testing containment, anti-tunneling, camera bounds, OOB recovery, and restart cycles. Verify FPS and live gameplay per [verify-and-ship.md](./verify-and-ship.md).
