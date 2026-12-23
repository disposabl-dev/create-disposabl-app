# Get Started (Prerequisite Checklist)

Complete these checks before building features so every app ships polished across every target.

1. **Disposabl CLI & provisioning (non-blocking):** Check `disposabl whoami` first.
   - **If signed in:** Provision the hosted app (GitHub repo, Convex project, CI/CD, previews) with `disposabl apps actions create --name "<Name>" --platforms web,android,ios,macos --package-name <id>` (see `disposabl apps actions create --help` and `disposabl apps update-branding`).
   - **If `disposabl` is not installed or not signed in:** Never block waiting for `disposabl login` — build and verify the local app first (`bun create disposabl-app <dir>`), then let the user sign in afterward (`disposabl login`), create the Disposabl app (`disposabl apps actions create ...`), and push this repo to link and deploy it.
2. **Treat `disposabl.json` as the source of truth:** Check `platforms` (`web`, `android`, `ios`, `macos`) before designing or scaffolding — keep all default platforms unless the user explicitly asks for specific ones, and set a real `name`, unique reverse-DNS `id`, `scheme`, `iconBackgroundColor`, and `orientation`.
3. **Assess app vs. game:**
   - **App:** Build with `apps/app/components/ui/*` (`one/ui` + Tailwind v4) and theme tokens in `apps/app/styles/globals.css`.
   - **Game / 3D:** Use `one/game` (WebGPU/Metal/Vulkan 3D ECS + Jolt `Physics`) instead of flat 2D canvas fallbacks, and install `typegpu` in `apps/app/package.json`.
4. **Orientation (`"default"` by default):** `disposabl.json` defaults to `"orientation": "default"` so apps and games adapt cleanly across phones, foldables, and tablets in both portrait and landscape. Only lock `"portrait"` or `"landscape"` when the user asks for it or the app/game genuinely requires a fixed aspect ratio.
5. **Use native `<Tabs>` by default on iOS & Android:** When `disposabl.json` includes `ios` or `android` and the user did not ask for another navigation layout (and it is not a full-screen game), organize top-level sections with route-level `<Tabs>` from `'one'` (`apps/app/routes/(tabs)/_layout.tsx` with `<Tabs.Screen>` + `tabBarIcon`) so iOS gets native Liquid Glass tabs and Android gets Material 3 bottom navigation. Don't confuse in-page `components/ui/tabs` with native bottom tabs.
6. **Replace the starter app icon:** Always replace `apps/app/public/app-icon.png` with a custom **1024×1024 px opaque square PNG** (**hard cap: 1 MB**, ~18% padding, no transparent corners) matching your app's palette and `iconBackgroundColor`.
7. **Polish & verify every platform in `disposabl.json`:** Keep mobile tap targets `>= 44px`, hide desktop keyboard hints on touch screens, use `useAppScheme()` from `@disposabl/kit/client/auth/hooks` for appearance, then run `one check` for every platform in `disposabl.json`, `bun run check && bun run lint && bun run build`, and `cd apps/app && one verify --json`.
