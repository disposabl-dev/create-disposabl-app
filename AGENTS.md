# Working in This Repo

Read [`.agents/skills/disposabl/SKILL.md`](.agents/skills/disposabl/SKILL.md) before making changes.

- **Set up identity and icon first** (`disposabl.json` + a 1024×1024 opaque PNG at `apps/app/public/app-icon.png`) before building features.
- **Check One docs before coding:** look up APIs in `apps/app/.one/docs/` (or `one mcp`) instead of guessing from React Native or Next.js.
- **Theme from one file:** edit tokens in `apps/app/styles/globals.css` — it is imported once in `apps/app/layout.tsx` and applies natively across Web, iOS, Android, and macOS.
- **Build on owned UI primitives:** import and freely customize Tailwind + `one/ui` primitives in `apps/app/components/ui/` (and `cn` from `apps/app/lib/utils.ts`). Auth, Settings, Feedback, and MCP Consent UIs also live in `apps/app/components/` backed by headless `@disposabl/kit` hooks.
- **Work on a branch** off `main`, and verify with `one check`, `bun run build`, and `one verify --json` before finishing.
