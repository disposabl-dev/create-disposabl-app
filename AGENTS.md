<!-- BEGIN:disposabl-agent-rules -->

## Disposabl Kit & Starter Conventions

Start by reading `node_modules/@disposabl/kit/docs/get-started.md` (prerequisite checklist), then `node_modules/@disposabl/kit/docs/what-to-use-when.md` and `node_modules/@disposabl/kit/docs/index.md`.

- **Source of truth (`disposabl.json`):** Respect every target in `platforms` (keep all defaults unless the user asks for specific ones) and set real `name`, `id`, `scheme`, `iconBackgroundColor`, and `orientation` (`portrait` / `landscape` / `default`).
- **App vs. game & native tabs:** Use `apps/app/components/ui/*` + `apps/app/styles/globals.css` for apps, and `one/game` (+ `typegpu`) for 3D games. When `ios` or `android` is in `disposabl.json` and no other nav is requested, use route-level `<Tabs>` from `'one'` (`routes/(tabs)/_layout.tsx`) for native bottom tabs.
- **App icon:** Always replace `apps/app/public/app-icon.png` with a custom 1024×1024 px opaque square PNG (`< 1 MB`).
- **Verify before finishing:** Run `one check` for every platform in `disposabl.json`, `bun run check && bun run lint && bun run build`, and `cd apps/app && one verify --json`.
- **Framework docs & scripts:** One (`apps/app/.one/docs/README.md` or `one mcp`), Convex (`packages/backend/node_modules/convex/docs/what-to-use-when.md`), Kit CLI (`disposabl-kit --help`).

<!-- END:disposabl-agent-rules -->
