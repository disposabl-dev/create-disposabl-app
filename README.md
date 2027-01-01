# Create a Disposabl app

Create a [Disposabl](https://github.com/disposabl-dev/disposabl) app with a One frontend and a Convex backend.

> **Using a coding agent?** Tell your agent: `Follow https://disposabl.dev/start` to scaffold, authenticate, provision, and build your app end-to-end.
> Every `bunx` command below works with `npx` if `bun` isn't installed (`npx create-disposabl-app@latest`, `npx disposabl ...` after install, or `npx -y @disposabl/cli ...` anywhere).

```sh
bunx create-disposabl-app@latest my-app
bun create disposabl-app my-app
npx create-disposabl-app@latest my-app
npm create disposabl-app@latest my-app
```

The CLI copies the starter into a new or empty directory. Omit the directory to use `my-app`, or pass `.` to use the current directory. Pass a real product name (the scaffolder rejects `"Disposabl"` / `"disposabl-app"` since Disposabl is the platform).

Choose platforms and features at the prompts or pass them directly. For example, `bunx create-disposabl-app@latest my-app --platforms ios,android --features payments` includes web, both mobile apps, authentication, and payment controls. Web is always included. Use `--features none` to start without accounts or billing. Unattended installs default to all supported platforms with authentication.

## Get started

Before writing feature code, configure your identity, icon, and theme once (see [`AGENTS.md`](AGENTS.md) and [`node_modules/@disposabl/kit/docs/index.md`](node_modules/@disposabl/kit/docs/index.md)):

1. **Configure [`disposabl.json`](disposabl.json):** Set `name` (starts with an ASCII letter), unique lowercase reverse-DNS `id` (e.g. `com.yourname.myapp`), `scheme`, `platforms` (web is always included; remove unwanted native targets), and `iconBackgroundColor`.
2. **Replace [`apps/app/public/app-icon.png`](apps/app/public/app-icon.png):** Provide a bespoke **1024×1024 px square PNG** (`< 1 MB`, ~18% safe padding, no pre-rounded transparent corners). One automatically generates iOS `AppIcon`, macOS `.icns`, Android adaptive icons, and web favicons from that single file.
3. **Style once in [`apps/app/styles/globals.css`](apps/app/styles/globals.css):** Edit `:root` `light-dark()` tokens and Tailwind v4 utilities in one place — changes compile natively across Web, iOS, Android, and macOS.

## Run the web app

Install [Bun](https://bun.com) (`curl -fsSL https://bun.sh/install | bash`), then run these commands from your app directory. `bun install` installs `@disposabl/cli`, `@disposabl/kit`, and the latest [One CLI](https://onestack.dev) automatically.

```sh
bun install
bun run dev:web
```

Open the local URL printed by One — `bun run dev` / `bun run dev:web` also launches **Disposabl Canvas** in a second tab so you (and coding agents) can inspect Web and mobile simulators side by side, control screens, and pin source-linked comments per worktree (`bunx disposabl-kit canvas --help`). Edit [Home.tsx](apps/app/components/Home.tsx) to see live refresh. Saving `disposabl.json` restarts One automatically; `bun run build` exports the site to `apps/app/dist/static`. The starter page works without Convex or an `.env.local` file.

## Mobile starter

iOS and Android launch directly into [Home.tsx](apps/app/components/Home.tsx) with Sign in / Account (`@disposabl/kit/client/auth/ui`) and Settings (`@disposabl/kit/client/settings`) sheets built on `@disposabl/kit/client/ui` and headless hooks from `@disposabl/kit`. Customize or replace any screen directly in `apps/app/components/`.

## Payments and feedback

Use `--features payments` for hosted checkout on web and macOS, StoreKit on iOS, and Google Play Billing on Android. Edit [payments.ts](payments.ts) to match the products you sell. The separate `billing` option retains iOS subscription management and restoration only.

Set `DISPOSABL_SITE_URL` on Convex for a branded deployment. Feedback is saved to `feedbackReports` first and forwarded to `/api/feedback` using a short-lived Convex deployment JWT (`signJwt`) for automated triage and GitHub App delivery, or published directly with a configured GitHub repository and token. Users and coding agents can submit bugs, improvements, feature requests, or `[RFC]` proposals from the in-app feedback dialog, `<app-cli> feedback report --kind <bug|feedback> --title "..." --message "..."`, or MCP `feedback_report`. See [`node_modules/@disposabl/kit/docs/starter-services.md`](node_modules/@disposabl/kit/docs/starter-services.md) for provider setup, CLI flags, and account deletion.

## Connect Convex (optional)

Copy [`.env.example`](.env.example) to `.env.local` at the app root. Set `CONVEX_DEPLOYMENT` and `VITE_CONVEX_URL` for the same development deployment, then run `bun run dev` from the root to start both workspaces. Only the public URL goes into the app bundle.

See the [backend guide](packages/backend/README.md) to create a deployment, expose internal functions via HTTP/MCP, create API keys, and configure browser consent. GitHub Actions reads the production URL from the deployment automatically.

For new static pages, list their clean URLs as the third argument to `createHttpRouter` in [packages/backend/convex/http.ts](packages/backend/convex/http.ts) (for example, `["/about"]` serves `about.html` at `/about`).

## Accounts and legal pages

Include `"authentication"` in `features` for accounts, desktop browser sign-in, and authenticated API access. Omit both `authentication` and `payments` to run without sign-in. See [authentication setup](packages/backend/README.md#authentication) for provider settings.

Web and mobile sign-in link to `/legal/privacy` and `/legal/terms-of-use`. Before launch, set `developerName` and `supportEmail` in [disposabl.json](disposabl.json) and customize or replace [apps/app/web/legal.web.tsx](apps/app/web/legal.web.tsx) with your app's operator details, data practices, and terms.

## Changelog

The website serves a unified, static changelog automatically with no database tables and no CI API keys:

- **`/changelog`** (`/changelog.md`, `/changelog.json`) — Clean, non-technical **What's new** updates built from root [CHANGELOG.md](CHANGELOG.md), with a **Developer** switch next to search to reveal developer updates (`API`, `MCP`, `CLI`, `SDK`, plugins) and the full commit log.
- **`/changelog-full`** (`/changelog-full.md`, `/changelog-full.json`, `/changelog-full/<YYYY-MM-DD>.md`) — Opens with the **Developer** switch enabled and serves the full deterministic git commit log (`git log`) directly for agents and developers.

Both are regenerated automatically on `bun install`, `dev`, `lint`, `build`, and `deploy`.

## GitHub Actions

The [pipeline](.github/workflows/pipeline.yml) builds the web app without secrets. Pull requests can deploy a web preview. Merges and direct pushes to `main` deploy the production backend and website when a production key is configured. Only after that deployment succeeds do mobile and native releases run.

For Android and iOS, the pipeline is **OTA-first**: when OTA is configured, a live signed manifest already exists for the current `updates.runtimeVersion` and signing key, and no native-affecting files changed since the last deployed commit, the pipeline publishes a fast OTA update and skips `native-android` / `native-ios` builds. If OTA cannot be used or fails, it builds native binaries instead (and publishes a baseline OTA manifest after required native builds succeed). macOS builds natively for DMG and Sparkle delivery. Trigger the workflow manually (`workflow_dispatch`) to force native builds on `main`.

Add the secrets for the features you want under **Settings → Secrets and variables → Actions**. No repository variables are required.

| Repository secret | Purpose |
| --- | --- |
| `CONVEX_DEPLOY_KEY` | Your app's Convex production key. The workflow reads cloud and site URLs from that deployment for native builds and OTA. |
| `CONVEX_DEPLOY_KEY_PREVIEW` | Deploy same-repository PRs using a [Convex preview key](https://docs.convex.dev/production/multiple-deployments). Branch `feat/search` on PR #42 reuses `feat-search-42`. [cleanup-preview.yml](.github/workflows/cleanup-preview.yml) automatically cleans it up when the PR closes or merges. |
| `CONVEX_TEAM_TOKEN` | Optional Convex team/management token (`CONVEX_MANAGEMENT_TOKEN` also accepted) used by [cleanup-preview.yml](.github/workflows/cleanup-preview.yml) to permanently delete closed PR previews, expire previews older than 7 days on the daily schedule, and prune stale previews on `workflow_dispatch` instead of pausing them with `CONVEX_DEPLOY_KEY_PREVIEW`. |
| `ANDROID_KEYSTORE_BASE64` | Base64 contents of your Android keystore. |
| `ANDROID_KEYSTORE_PASSWORD` | Password shared by the keystore and its signing key. |
| `ANDROID_KEY_ALIAS` | Optional signing key alias when the keystore holds multiple keys. |
| `OTA_SIGNING_KEY_PEM` | Ed25519 private key in PEM format for signing mobile updates and deriving a separate macOS update key. |

### Native builds

Native uploads require a repository registered with Disposabl for deployment tracking. If your repository isn't connected yet, set `"platforms": ["web"]` in [disposabl.json](disposabl.json) before deploying to production to skip native jobs.

Each native job uses GitHub OIDC to request upload URLs from Disposabl and sends files directly to private Backblaze B2 storage via `disposabl-kit upload-native`. A failed upload fails the job and blocks mobile OTA. The workflow does not store native builds as GitHub Actions artifacts.

- iOS produces an IPA for physical devices. Re-sign it with your Apple certificate and provisioning profile before installing.
- macOS produces a DMG containing the ad hoc signed Apple silicon app alongside an `Applications` shortcut so users can drag it into Applications for updates. The pipeline does not perform Developer ID signing or notarization.
- Android produces a debug APK by default. With the keystore and password, it produces a release-signed APK and a signed AAB for Google Play, using the workflow run number as the Android version code.

Keep the same [Android signing key](https://developer.android.com/studio/publish/app-signing) for future releases. For a new app, run outside the repository and back up the keystore and password securely:

```sh
keytool -genkeypair -alias upload -keyalg RSA -keysize 3072 -validity 10000 -storetype PKCS12 -keystore upload.p12
```

Use `openssl base64 -A -in upload.p12` for `ANDROID_KEYSTORE_BASE64`. Switching from a debug APK to a release APK requires uninstalling the debug copy first, which removes its local data.

### Over-the-air updates

With `CONVEX_DEPLOY_KEY` and `OTA_SIGNING_KEY_PEM`, the pipeline enables iOS updates. Android updates also require the keystore and password (debug APKs skip OTA). Generate an OTA key once outside the repository and store `ota.pem` as `OTA_SIGNING_KEY_PEM`:

```sh
bun -e '
  const { privateKey } = require("node:crypto").generateKeyPairSync("ed25519")
  const pem = privateKey.export({ type: "pkcs8", format: "pem" })
  require("node:fs").writeFileSync("ota.pem", pem, { mode: 0o600, flag: "wx" })
'
```

The pipeline derives `ONE_UPDATES_PUBLIC_KEY` from that private key and serves [signed updates](https://onestack.dev/docs/guides-ota-updates) from `/ota` via `otaHosting`. No public key variable or URL in `disposabl.json` is needed.

Install the first release build to receive updates. On first deploy, after bumping `updates.runtimeVersion`, rotating `OTA_SIGNING_KEY_PEM`, changing native-affecting files, or running `workflow_dispatch` with `force_native`, the pipeline builds native binaries first and publishes the baseline OTA manifest once they succeed. Subsequent JS-only pushes publish signed mobile bundles directly and skip native builds. Omitting `updates` from `disposabl.json` disables OTA for new builds while leaving published updates in place.

To retire unsupported versions, add `"retire": ["ios/1.0", "android/1.0"]` under `updates` in `disposabl.json` and remove it after the next successful release. The pipeline stops if the combined manifest would exceed 1,800 files.

### macOS updates

Keep `macos` in `platforms` and `updates` in [disposabl.json](disposabl.json). With `CONVEX_DEPLOY_KEY` and `OTA_SIGNING_KEY_PEM` set, pushes to `main` publish the app ZIP and a signed [Sparkle 2](https://sparkle-project.org/) feed at `/updates/macos/appcast.xml` via `macosHosting` (ZIPs up to 100 MiB).

Open the first configured DMG and drag the app into Applications. **About** shows the installed version; **Check for Updates…** checks immediately. Keep the app ID, production site, and signing key stable — `disposabl-kit macos-build` uses HKDF with the app ID and a Sparkle label to derive a separate Ed25519 key, so changing either requires reinstalling manually.
