# Native Apps & Games

## Native UI

- **Look up One APIs first:** Read `apps/app/.one/docs/` (or use `one mcp`) instead of guessing from React Native or Next.js.
- **Native `<Tabs>` by default on mobile:** When `disposabl.json` includes `ios` or `android` and the user did not request another layout, put top-level app sections in `apps/app/routes/(tabs)/_layout.tsx` using `<Tabs>` and `<Tabs.Screen>` (with cross-platform SVG `tabBarIcon`) from `'one'`, and remove the root `routes/index.tsx` / `routes/index.web.tsx` so `/` maps to `routes/(tabs)/index.tsx`. Root `NativeAuthProvider` and `WebAuthProvider` render `<Slot />`, so `(tabs)` nests cleanly inside both; use `<Stack>` for detail screens, and optionally pass a custom web nav child using `useScreen()` (native ignores it automatically). Reserve `components/ui/tabs` for in-page segmented filters, not bottom navigation.
- **Orientation:** Defaults to `"orientation": "default"` in `disposabl.json` (portrait + landscape so phones, foldables, and tablets rotate freely); only set `"portrait"` or `"landscape"` when the user requests it or the app/game genuinely needs a locked aspect ratio. `resolveApp` wires it into `native.app.orientation`; use `One.ScreenOrientation.lock(...)` for per-screen overrides when `"orientation": "default"` is kept.
- **Platform controls & touch targets:** Use `apps/app/components/ui/*` (`one/ui`) so iOS renders SwiftUI/Liquid Glass, Android renders Material 3, and macOS renders AppKit; keep mobile tap targets `>= 44px`.
- **Cross-platform safety:** Use `useAppScheme()` from `@disposabl/kit/client/auth/hooks` for appearance (macOS-safe), isolate platform-only code in `.ios/.android/.macos/.web.tsx`, and keep `/` usable on launch alongside `/login`, `/legal/*`, and `/changelog`.

## Games & 3D

- **Real 3D & physics:** Use `one/game` (WebGPU/Metal/Vulkan 3D ECS, PBR lighting, `Scene.glb`, Jolt `Physics`) for 3D games instead of falling back to flat 2D canvas; add `typegpu` to `apps/app/package.json` (`bun add typegpu`) when importing `one/game`, and read `apps/app/.one/docs/game.md` and `game-systems.md`.
- **Orientation:** Keep `"orientation": "default"` when the game adapts to portrait, landscape, and foldables; only set `"orientation": "landscape"` or `"portrait"` in `disposabl.json` when gameplay requires a fixed aspect ratio.
- **Touch & HUD craft:** Support multi-touch via `pointerId` + `touch-action: none`, hide desktop keyboard hints on touch screens, and keep the live gameplay HUD compact (`<= 15%` of the viewport).
