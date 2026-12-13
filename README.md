# Create a Disposabl app

Create a [Disposabl](https://github.com/disposabl-dev/disposabl) project with a One app and a Convex backend. Run any one of these commands.

```sh
bunx create-disposabl-app@latest my-app
bun create disposabl-app my-app
npx create-disposabl-app@latest my-app
npm create disposabl-app@latest my-app
```

The CLI copies the starter into a new or empty directory. Omit the directory to use `my-app`, or pass `.` to use the current directory. Each release includes the committed repository except the CLI and its publishing workflow.

## Run the web app

Install [Bun](https://bun.com) and [One](https://onestack.dev), then run these commands from your new project.

```sh
bun install
bun run dev:web
```

Open the local URL printed by One. Edit [Home.tsx](apps/app/components/Home.tsx) and save to see your changes. The starter page works without Convex or an environment file.

## Connect Convex (optional)

Copy [`.env.example`](.env.example) to `.env.local` at the project root. Set `CONVEX_DEPLOYMENT` and `VITE_CONVEX_URL` for the same development deployment. Run `bun run dev` from the root to start both workspaces. Bun loads the file and Turbo passes the values to the app and backend. Only the public URL goes into the app bundle.

See the [backend guide](packages/backend/README.md) to create a deployment. GitHub Actions gets the production URL from the deployment automatically.

For new static pages, list their clean URLs in [the HTTP router](packages/backend/convex/http.ts). For example, pass `["/about"]` as the third argument to `createHttpRouter` to serve `about.html` at `/about` on Convex.

## Accounts and API access

Set `name` in [disposabl.json](disposabl.json) to change the name shown in the app, on the login and consent pages, and in MCP clients. Replace [app-icon.png](apps/app/public/app-icon.png) to change the logo.

Include `"authentication"` in `features` for accounts, desktop browser sign-in and authenticated API access. Omit it to run the app without sign-in. See [authentication setup](packages/backend/README.md#authentication) for provider settings and how to change this later.

See the [backend guide](packages/backend/README.md) to expose internal functions through the HTTP API and MCP, create API keys, and configure browser consent.

The web sign-in dialog links to `/legal/privacy` and `/legal/terms-of-use`. Before launch, adapt the [starter policies](packages/disposabl-kit/client/legal/Legal.web.tsx) to your app’s operator, contact information, data practices and terms.

## Platforms

Edit [disposabl.json](disposabl.json) to set the app name, ID, URL scheme, and platforms.
Web is always included. Remove any unwanted native targets from `"platforms": ["web", "android", "ios", "macos"]`.
Replace [app-icon.png](apps/app/public/app-icon.png) to update the logo on the home, account, consent and legal pages, the favicon and the native app icon.
Native builds and over-the-air updates use the same Convex deployment as the production website.

- `bun run dev` restarts One when you save the manifest. The config is read directly on startup.
- `bun run build` exports the website to `apps/app/dist/static` for every platform selection.

## GitHub Actions

The [pipeline](.github/workflows/pipeline.yml) runs checks before building the app.

- **Pull requests** deploy only a web preview. Set the repository secret `CONVEX_DEPLOY_KEY_PREVIEW` to a [Convex preview deploy key](https://docs.convex.dev/production/multiple-deployments). Each PR reuses its own `<branch>-<number>` deployment, for example `feat-search-42` for branch `feat/search` on PR #42. The workflow summary links to the preview. Forks and repositories without a preview key check and build the website without deploying it.
- **Merges and direct pushes to `main`** build the website and the selected native apps. Set `CONVEX_DEPLOY_KEY` to the production deploy key to publish the website and its Convex backend. Native builds are uploaded as workflow artifacts. Only these pushes can publish signed mobile updates.

Artifact filenames use the app name from `disposabl.json`, which defaults to `Disposabl`.

- iOS produces `Disposabl.ipa` for physical devices. Re-sign it with your Apple certificate and provisioning profile before installing.
- Android produces a debug-signed `Disposabl.apk`.
- macOS produces `Disposabl.zip` containing the app bundle.

## Over-the-air updates

Leave `updates.url` empty to keep updates off. To enable signed updates for iOS and Android, set up each app separately.

1. Deploy `packages/backend` to the app's Convex project. Set `updates.url` in `disposabl.json` to its HTTPS site URL followed by `/ota`, for example `https://example.convex.site/ota`.
2. Generate an [Ed25519 key pair with One](https://onestack.dev/docs/guides-ota-updates) outside the repository. In GitHub Actions, set the repository variable `ONE_UPDATES_PUBLIC_KEY` to the base64-encoded raw public key. Store the private PEM as the secret `OTA_SIGNING_KEY_PEM` and the production deploy key as `CONVEX_DEPLOY_KEY`.
3. Build and install a new binary with the public key embedded. After successful builds on `main`, GitHub Actions publishes signed bundles to Convex. The app downloads updates on launch and when it returns to the foreground, then applies them on the next cold start.

Bump `updates.runtimeVersion` and ship new binaries for changes to native code, permissions, or the One runtime.
