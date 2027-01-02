# Disposabl App CLI

Zero-dependency command-line client generated automatically from your Convex functions marked with `platforms: true` (or `platforms: { api: true }`).

## Install

When published, install the CLI using the `/install.sh` route on your app's site:

```sh
curl -fsSL https://<your-site>/install.sh | sh
```

## Local development

Run `bun run dev` from the repository root. Convex watches `packages/backend/convex/` and regenerates `packages/backend/platforms.generated.json`, while `packages/cli` links the local binary automatically.

```sh
bun run dev
```

## Authentication

Sign in via your browser (works with Google, Apple, and password accounts) or with a username and password:

```sh
disposabl login
disposabl login --username YOUR_USERNAME
disposabl whoami
disposabl logout
```

Or pass a personal API key via `DISPOSABL_API_KEY` (or `<BIN>_API_KEY`). Override the target origin with `--origin <url>` or `DISPOSABL_API_ORIGIN`.

## Automatic updates

Published CLIs stay up to date automatically with zero startup delay: update checks and downloads run silently in a detached background process (at most once every 5 minutes), and staged updates activate immediately on the next run—including project-local `node_modules` and `bunx`/`npx` runs (via a user-level cache, without modifying your repository's `package.json` or lockfile). Run `update` to check and install immediately in the foreground, or optionally opt out with `--no-update` or `DISPOSABL_NO_AUTO_UPDATE=1`.
