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

The [pipeline](.github/workflows/pipeline.yml) builds the starter without secrets. Pull requests only build the web app and can deploy a web preview. Merges and direct pushes to `main` build web and the platforms selected in [disposabl.json](disposabl.json). Only these pushes can publish production or mobile updates.

Add the secrets for the features you want under **Settings → Secrets and variables → Actions**. No repository variables are required.

| Repository secret | Purpose |
| --- | --- |
| `CONVEX_DEPLOY_KEY` | Deploy the production backend and website. The workflow reads the cloud and site URLs from Convex for the native builds. |
| `CONVEX_DEPLOY_KEY_PREVIEW` | Deploy same-repository PRs using a [Convex preview key](https://docs.convex.dev/production/multiple-deployments). Branch `feat/search` on PR #42 reuses `feat-search-42`. The workflow summary links to the preview. |
| `ANDROID_KEYSTORE_BASE64` | Base64 contents of a single-key Android keystore. |
| `ONE_ANDROID_KEYSTORE_PASSWORD` | Password shared by the keystore and its signing key. |
| `OTA_SIGNING_KEY_PEM` | Ed25519 private key in PEM format for signing mobile updates. |

### Native builds

- iOS produces an IPA for physical devices. Re-sign it with your Apple certificate and provisioning profile before installing.
- macOS produces a ZIP containing the app bundle.
- Android produces a debug APK by default. With both Android secrets, it produces a release-signed APK and a signed AAB for Google Play. It uses the workflow run number as the Android version code. The workflow uploads these files as artifacts.

Keep the same [Android signing key](https://developer.android.com/studio/publish/app-signing) for future releases. For a new app, run the following outside the project and keep a secure backup of the keystore and password.

```sh
keytool -genkeypair -alias upload -keyalg RSA -keysize 3072 -validity 10000 -storetype PKCS12 -keystore upload.p12
```

Use `openssl base64 -A -in upload.p12` for `ANDROID_KEYSTORE_BASE64`. Set both Android secrets together. Switching from a debug APK to a release APK requires uninstalling the debug copy first, which removes its local data.

### Over-the-air updates

With `CONVEX_DEPLOY_KEY` and `OTA_SIGNING_KEY_PEM`, the pipeline enables iOS updates. Android updates also require both Android signing secrets. Debug APKs skip OTA. Generate a new OTA key once outside the repository. Store the entire `ota.pem` file as the PEM secret and keep a secure backup.

```sh
bun -e '
  const { privateKey } = require("node:crypto").generateKeyPairSync("ed25519")
  const pem = privateKey.export({ type: "pkcs8", format: "pem" })
  require("node:fs").writeFileSync("ota.pem", pem, { mode: 0o600, flag: "wx" })
'
```

The pipeline derives `ONE_UPDATES_PUBLIC_KEY` from that private key and sets the update URL to the production Convex site plus `/ota`. A separate `otaHosting` component serves [signed updates](https://onestack.dev/docs/guides-ota-updates) independently of website deployments. No public key variable or URL in `disposabl.json` is needed.

Install the first release build to receive updates. After successful native builds, the pipeline publishes signed mobile bundles. The app downloads updates on launch or return to the foreground and applies them on the next cold start. For native code, permission or One runtime changes, bump `updates.runtimeVersion` and ship new binaries. Omit `updates` from `disposabl.json` to disable OTA.
