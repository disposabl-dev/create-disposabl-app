# Publishing

_First-time App Store (TestFlight) / Google Play setup for native mobile builds and npm Trusted Publishing (OIDC) for CLI & SDK packages._

## 1. App Store (TestFlight) & Google Play First-Time Setup

Neither Apple nor Google allows creating a brand-new store app record purely via REST APIs, so first-time store creation is always an explicit one-time step outside CI.

- **Opt-in store delivery & non-blocking CI preflight:** Store delivery on merges to `main` is opt-in via repository secrets (`APP_STORE_CONNECT_*` + signing secrets for TestFlight; `GOOGLE_PLAY_SERVICE_ACCOUNT` + Android keystore for Google Play). When secrets are unset, native builds still run and upload artifacts while skipping store delivery cleanly. When secrets **are** configured, CI builds and uploads artifacts independently, then preflights store readiness — if the app record (or Google Play's first manual `.aab` upload) does not exist yet, the build still **succeeds** and reports **Setup required** in the workflow summary.
- **Guided CLI setup:** Run `disposabl publish setup` to print the exact app name, Bundle ID / Package Name, suggested SKU, console URLs, and checklist (pass `--open` to open the store pages):
  ```sh
  disposabl publish setup --app <slug>
  disposabl publish setup --app <slug> --store apple --open
  disposabl publish setup --app <slug> --store play --open
  ```
- **Connect & trigger first store build:**
  - **Apple:** Register the Bundle ID (`id` in `disposabl.json`), create the app record once in App Store Connect, then run `disposabl publish connect --app <slug> --store apple` (this also syncs `APPLE_APP_ID` so your web deploys automatically emit the iOS Smart App Banner `<meta name="apple-itunes-app">`).
  - **Google Play:** Create the app in Play Console, upload the **first signed `.aab`** manually to Internal Testing (Play's API returns `404 Package not found` until then), grant your service account access, and run `disposabl publish connect --app <slug> --store play`.
  - Because JS-only merges ship via OTA once a native baseline exists, run **Actions → Pipeline → Run workflow** (`force_native: true`) or merge a native change to send the first store build immediately.

For full store walkthroughs, metadata staging, previews, dry-runs, and review tracking, see [App Store & Google Play Publishing](https://www.disposabl.dev/docs/publishing).

## 2. npm Trusted Publishing (OIDC)

Publish CLI and SDK packages from GitHub Actions using **npm Trusted Publishing (OIDC)** — no long-lived `NPM_TOKEN` secrets.

### One-Time Local Setup

Requirements: Node.js `>= 22.14.0`, npm `>= 11.5.1`, and npm 2FA enabled.

1. Sign in locally: `npm login`
2. If the package has never been published to npm, bootstrap it once from the package directory (`npm trust github` requires the package to exist first):
   ```sh
   npm publish --access public
   ```
3. Register the GitHub Actions workflow as a trusted publisher (case-sensitive `--repo` and exact workflow filename inside `.github/workflows/`; add `--env <name>` if the job uses a deployment environment, or `--yes` to skip prompts):
   ```sh
   npm trust github <package-name> \
     --repo <owner>/<repo> \
     --file <workflow.yml> \
     --allow-publish
   ```
4. Verify the trust link:
   ```sh
   npm trust list <package-name>
   ```
   *(To revoke an old entry later: `npm trust revoke <package-name> --id=<trust-id>`.)*

### Required Workflow Configuration

Grant OIDC permissions in `.github/workflows/<workflow>.yml` and publish with provenance (no `NPM_TOKEN`):

```yaml
permissions:
  contents: read
  id-token: write

steps:
  - run: npm publish --provenance --access public
```

If a repo publishes both a shared library/SDK and a dependent CLI or starter package on the same push, sequence the jobs (`needs:`) so the library finishes publishing before downstream packages pack or publish against it.
