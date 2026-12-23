# Get Started (Prerequisite Checklist)

Complete these checks before building features so every app ships polished across every target.

1. **Treat `disposabl.json` as the source of truth:** Check `platforms` (`web`, `android`, `ios`, `macos`) before designing or scaffolding — keep all default platforms unless the user explicitly asks for specific ones, and set a real `name`, unique reverse-DNS `id`, `scheme`, `iconBackgroundColor`, and `orientation`.
2. **Assess app vs. game:**
   - **App:** Build with `apps/app/components/ui/*` (`one/ui` + Tailwind v4) and theme tokens in `apps/app/styles/globals.css`.
   - **Game / 3D:** Use `one/game` (WebGPU/Metal/Vulkan 3D ECS + Jolt `Physics`) instead of flat 2D canvas fallbacks, and install `typegpu` in `apps/app/package.json`.
3. **Choose the right `orientation`:** Set `"orientation"` in `disposabl.json` to match the experience — `"portrait"` for phone-first utility/social apps or vertical runners, `"landscape"` for side-scrollers/racers/wide canvases, or `"default"` when both orientations make sense.
4. **Use native `<Tabs>` by default on iOS & Android:** When `disposabl.json` includes `ios` or `android` and the user did not ask for another navigation layout (and it is not a full-screen game), organize top-level sections with route-level `<Tabs>` from `'one'` (`apps/app/routes/(tabs)/_layout.tsx` with `<Tabs.Screen>` + `tabBarIcon`) so iOS gets native Liquid Glass tabs and Android gets Material 3 bottom navigation. Don't confuse in-page `components/ui/tabs` with native bottom tabs.
5. **Replace the starter app icon:** Always replace `apps/app/public/app-icon.png` with a custom **1024×1024 px opaque square PNG** (**hard cap: 1 MB**, ~18% padding, no transparent corners) matching your app's palette and `iconBackgroundColor`.
6. **Polish & verify every platform in `disposabl.json`:** Keep mobile tap targets `>= 44px`, hide desktop keyboard hints on touch screens, use `useAppScheme()` from `@disposabl/kit/client/auth/hooks` for appearance, then run `one check` for every platform in `disposabl.json`, `bun run check && bun run lint && bun run build`, and `cd apps/app && one verify --json`.
