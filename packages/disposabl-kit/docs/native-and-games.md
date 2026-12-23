# Native Apps & Games

## Native UI

- **Look up One APIs first:** Read `apps/app/.one/docs/` (or use `one mcp`) instead of guessing from React Native or Next.js.
- **Native navigation:** Use One's `<Tabs>`, `<Stack>`, `<Stack.Header>`, and `<Stack.Toolbar>` for multi-section apps instead of hand-rolled HTML bottom bars.
- **Platform controls & touch targets:** Use `apps/app/components/ui/*` (`one/ui`) so iOS renders SwiftUI/Liquid Glass, Android renders Material 3, and macOS renders AppKit; keep mobile tap targets `>= 44px`.
- **Cross-platform safety:** Use `useAppScheme()` from `@disposabl/kit/client/auth/hooks` for appearance (macOS-safe), isolate platform-only code in `.ios/.android/.macos/.web.tsx`, and keep `/` usable on launch alongside `/login`, `/legal/*`, and `/changelog`.

## Games & 3D

- **Real 3D & physics:** Use `one/game` (WebGPU/Metal/Vulkan 3D ECS, PBR lighting, `Scene.glb`, Jolt `Physics`) for 3D games instead of falling back to flat 2D canvas; read `apps/app/.one/docs/game.md` and `game-systems.md`.
- **Orientation lock:** Set `native.app.orientation` in `one.config.ts` (`'landscape'` or `'portrait'`) and call `One.ScreenOrientation.lock(...)` so games launch in the right orientation.
- **Touch & HUD craft:** Support multi-touch via `pointerId` + `touch-action: none`, hide desktop keyboard hints on touch screens, and keep the live gameplay HUD compact (`<= 15%` of the viewport).
