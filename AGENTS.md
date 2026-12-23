<!-- BEGIN:disposabl-agent-rules -->

## Disposabl Kit & Starter Conventions

Before changing app identity, icons, theming, navigation, games, docs, or backend plumbing, read `node_modules/@disposabl/kit/docs/what-to-use-when.md` first, then the relevant guide in `node_modules/@disposabl/kit/docs/`. They match the installed `@disposabl/kit` version.

`node_modules/@disposabl/kit/docs/index.md` lists every page.

- **One framework docs:** `apps/app/.one/docs/README.md` (and `one mcp`).
- **Convex backend docs:** `packages/backend/node_modules/convex/docs/what-to-use-when.md` and `index.md`.
- **Theme & UI:** Single stylesheet at `apps/app/styles/globals.css`; app-owned primitives in `apps/app/components/ui/*`.
- **Identity & icon:** `disposabl.json` and 1024×1024 px opaque square `apps/app/public/app-icon.png` (`< 1 MB`).
- **Kit scripts:** Run `disposabl-kit --help` for `changelog`, `static-docs`, `build-mcp-apps`, `platforms`, `diagrams`, and release tools.

<!-- END:disposabl-agent-rules -->
