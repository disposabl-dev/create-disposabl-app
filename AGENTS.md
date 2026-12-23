# Disposabl App — Agent & Developer Quick Start

Read [`.agents/skills/disposabl/SKILL.md`](.agents/skills/disposabl/SKILL.md) before making changes. It is the concise manual for app identity, icons, single-source styling, One native conventions, `disposabl` CLI workflows, and multi-platform verification.

## First Step Before Building Any App

Configure app identity and the app icon **first** so iOS, macOS, Android, and Web builds never break on invalid bundle IDs, executable names, or missing/undersized icons:

1. **Set `disposabl.json`**:
   - `name`: real display name starting with an ASCII letter (native iOS/macOS executable names derive from `name`).
   - `id`: unique lowercase reverse-DNS bundle/package ID (e.g. `"com.yourname.myapp"`), never `"dev.disposabl.starter"`.
   - `scheme`: lowercase deep-link URL scheme (e.g. `"myapp"`).
   - `icon`: `"./public/app-icon.png"` and `iconBackgroundColor`: hex matching your icon background.
2. **Replace `apps/app/public/app-icon.png`** with a bespoke **1024×1024 px opaque square PNG** (full-bleed background, ~18% safe padding around the center mark, no rounded-corner transparency mask, never the default starter icon).
3. **Validate immediately**: `bun run check:identity`

## Working Rules

- **One API lookup:** Never guess One APIs from React Native, Expo, or Next.js memory — check `apps/app/.one/docs/` (or the local `one mcp` server in `.mcp.json`).
- **Single-source styling:** Edit theme tokens in `apps/app/styles/globals.css` (Tailwind v4 + `light-dark()`) so changes propagate natively across Web, iOS, Android, and macOS. Put browser-only CSS in `*.web.css`.
- **Isolated branches:** Work in a feature branch or git worktree off `main` — never commit directly on `main`.
- **Verify all target platforms before finishing:**
  ```sh
  bun run check:identity
  cd apps/app && one check && one check --target ios && one check --target android && one check --target macos
  bun run build
  cd apps/app && one verify --json
  ```
  For mobile and desktop runtime checks, use `disposabl devices` (iOS & Android) and `one build --target macos` (macOS).
