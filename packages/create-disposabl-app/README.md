# create-disposabl-app

Run `bunx create-disposabl-app@latest my-app` (or `bun create disposabl-app my-app`). If `bun` is not installed, fall back to `npx create-disposabl-app@latest my-app` (or `npm create disposabl-app@latest my-app`) — the scaffolder runs on Node.js directly. It uses the system `tar` command and requires a new or empty directory.

Choose platforms and features at the prompts or pass them directly. For example, `bunx create-disposabl-app@latest my-app --platforms ios,android --features payments` includes web, both mobile apps, authentication, and payment controls. Web is always included. Use `--features none` to start without accounts or billing. Unattended installs default to all supported platforms with authentication. Pass a real product name (the scaffolder rejects `"Disposabl"` / `"disposabl-app"` by default since Disposabl is the platform; pass `--allow-reserved-name` only for intentional testing).

## Next steps

1. `cd my-app && bun install` — installs `@disposabl/cli` and `@disposabl/kit` locally (install [Bun](https://bun.com) first via `curl -fsSL https://bun.sh/install | bash` if not present).
2. Check auth with `bunx disposabl whoami` (or `bunx disposabl login status`). If signed out, run `bunx disposabl login` and share the approval link so the user can approve from any device — or click one-click **Sign in** for the CLI right inside Disposabl Canvas when running `bun run dev`. Without `bun`, use `npx disposabl ...` after install or `npx -y @disposabl/cli ...` anywhere.
3. Read `AGENTS.md` and `node_modules/@disposabl/kit/docs/get-started.md`, then lock `name`, `id`, `scheme`, and `platforms` in `disposabl.json`.
4. Provision before writing backend or UI code using your final `disposabl.json` values: `bunx disposabl apps create --name "<Name>" --platforms <platforms>` (or `npx disposabl apps create ...` / `npx -y @disposabl/cli apps create ...`).
5. Run `bun run dev` to launch your app alongside **Disposabl Canvas** (one-click Sign in for the CLI, live all-platform preview, and pinned visual comments) for an effortless run/test/verify loop.

## Maintaining the starter

Edit the starter directly in the repository. During `npm pack`, `pack.mjs` archives the committed files at `HEAD` and excludes the CLI and its publishing workflow. Run `npm pack` in this directory to build the archive.

Each push to `main` publishes the packaged CLI to npm. The workflow reads the version and source commit from `create-disposabl-app@latest` and applies the largest bump since that commit.

- A breaking change such as `feat!:` or a `BREAKING CHANGE:` footer bumps the major version.
- A `feat:` or scoped `feat(web):` commit bumps the minor version.
- Other changes bump the patch version.

The workflow sets the version in its checkout only. Rerunning an already published commit skips publication.
