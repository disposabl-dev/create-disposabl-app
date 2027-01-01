# Publishing

This guide covers both **App Store (TestFlight) & Google Play first-time setup** for native mobile builds and **npm Trusted Publishing (OIDC)** for CLI and SDK packages.

## App Store (TestFlight) & Google Play First-Time Setup

Connecting your Apple Developer or Google Play credentials in **Disposabl → Connections** authorizes your developer account, not each individual app. Neither Apple nor Google allows creating a brand-new app record purely through their REST APIs, so **first-time store app creation is never auto-triggered by CI**.

- **Non-blocking CI preflight:** On merges to `main`, Disposabl CI builds and uploads your native artifacts independently of store delivery, then preflights App Store Connect and Google Play readiness. If an app has not been set up in a store yet, the build still **succeeds** and marks TestFlight or Google Play delivery as **Setup required** in the workflow summary (matching apps with no store credentials).
- **Guided CLI setup & browser auto-fill:** Run `disposabl publish setup` to print the exact app name, Bundle ID / Package Name, suggested SKU, console URLs, Disposabl Store Preview link, and step-by-step checklist (add `--open` to launch the store creation pages in your browser, or use the JSON `fields` and `urls` in a browser-assisted session to fill the forms):
  ```sh
  # From any workspace (or inside an app folder containing disposabl.json)
  disposabl publish setup --app <slug>
  disposabl publish setup --app <slug> --store apple --open
  disposabl publish setup --app <slug> --store play --open
  ```
- **Apple App Store Connect (TestFlight & App Store):**
  1. Register the exact Bundle ID (`id` in `disposabl.json`) in [Apple Developer → Identifiers](https://developer.apple.com/account/resources/identifiers/add/bundleId).
  2. Create the app record once in [App Store Connect → Apps](https://appstoreconnect.apple.com/apps) (**`+` → New App**) using that Bundle ID, app name, primary language, and unique SKU ([Apple docs](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app)).
  3. Link the app with `disposabl publish connect --app <slug> --store apple`. Once the Bundle ID and app record exist, future native builds pass CI preflight and deliver signed builds to TestFlight internal testing automatically. Because frontend-only merges to `main` ship via OTA updates when a native baseline already exists, trigger **Actions → Pipeline → Run workflow** (`force_native: true`) or merge a native change to deliver your first TestFlight build right away.
- **Google Play Console (Internal Testing & Store):**
  1. Open [Google Play Console](https://play.google.com/console) and click **Create app**.
  2. Upload your **first signed `.aab`** manually in Play Console (**Testing → Internal testing → Create new release**) matching `androidId` (or `id`) in `disposabl.json`. Google's Android Publisher API returns `404 Package not found` until this first manual upload completes ([Google docs](https://developers.google.com/android-publisher/edits)).
  3. Grant your Google Play Service Account access in Play Console → **Users and permissions**, then link with `disposabl publish connect --app <slug> --store play`. Future native builds then pass CI preflight and deliver signed `.aab` builds to Google Play Internal Testing automatically (trigger **Actions → Pipeline → Run workflow** with `force_native: true`, or merge a native change, to send an immediate store build instead of an OTA-only update).

For full store metadata staging, previews, dry-runs, review tracking, and production submissions, see [App Store & Google Play Publishing](https://www.disposabl.dev/docs/publishing).

## npm Trusted Publishing (OIDC)

Automated npm publishing runs **only on GitHub Actions runners** using **npm Trusted Publishing (OIDC)** — no long-lived `NPM_TOKEN` secrets.

### Prerequisites (One-Time Local Setup)

Before GitHub Actions can publish a **CLI** or **SDK** package seamlessly, you must first register the GitHub Actions workflow as a trusted publisher from your local machine.

- **Requirements:** Node.js `>= 22.14.0`, npm `>= 11.5.1` (`npm --version`), and **2FA enabled** on your npm account.
- **Step 1 — Sign in locally:**
  ```sh
  npm login
  ```
- **Step 2 — Bootstrap the package (first time only):**
  `npm trust github` requires the package to already exist on npm. If it has never been published, publish the initial version once from the package directory:
  ```sh
  npm publish --access public
  ```
- **Step 3 — Add the GitHub Actions trusted publisher:**
  Run `npm trust github` (exact flags for CLI and SDK are below), then confirm with `npm trust list <package>`.
- **Step 4 — Verify workflow permissions:**
  Your `.github/workflows/<workflow>.yml` job must grant OIDC token permissions and publish with provenance (no `NPM_TOKEN` secret):
  ```yaml
  permissions:
    contents: read
    id-token: write

  steps:
    - run: npm publish --provenance --access public
  ```

After this one-time setup, all releases run automatically on GitHub Actions runners.

## npm Packages

### CLI

Use this for publishing a CLI package (for example, `@disposabl/cli` via `.github/workflows/publish-cli.yml`, or an app's own generated CLI package).

1. Complete the prerequisites above (`npm login`, and first-time `npm publish --access public` if the package is brand new).
2. Add the trusted publisher locally (case-sensitive `--repo` and exact workflow filename inside `.github/workflows/`):
   ```sh
   npm trust github <cli-package-name> \
     --repo <owner>/<repo> \
     --file publish-cli.yml \
     --allow-publish
   ```
   Example for Disposabl's CLI:
   ```sh
   npm trust github @disposabl/cli \
     --repo disposabl-dev/disposabl \
     --file publish-cli.yml \
     --allow-publish
   ```
   Pass `--env <environment>` if the workflow job uses a GitHub Actions deployment environment, or `--yes` to skip confirmation prompts.
3. Verify the trust link:
   ```sh
   npm trust list <cli-package-name>
   ```
4. Push to `main` — GitHub Actions handles version bumping, packing, and `npm publish --provenance --access public`.

### SDK

Use this for publishing an SDK or shared library package (such as `@disposabl/kit` via `.github/workflows/publish-kit.yml`, or an app's own SDK package).

1. Complete the prerequisites above (`npm login`, and first-time `npm publish --access public` if the package is brand new).
2. Add the trusted publisher locally:
   ```sh
   npm trust github <sdk-package-name> \
     --repo <owner>/<repo> \
     --file publish-kit.yml \
     --allow-publish
   ```
   Example for `@disposabl/kit`:
   ```sh
   npm trust github @disposabl/kit \
     --repo disposabl-dev/create-disposabl-app \
     --file publish-kit.yml \
     --allow-publish
   ```
   Pass `--env <environment>` if the workflow job targets a GitHub Actions environment, or `--yes` to skip confirmation prompts.
3. Verify the trust link:
   ```sh
   npm trust list <sdk-package-name>
   ```
4. Push to `main` — GitHub Actions runs checks/tests, bumps SemVer automatically from Conventional Commits (`fix:`/`docs:`/`chore:` → patch, `feat:` → minor, `type!:`/`BREAKING CHANGE:` → major), packs the tarball, verifies its SHA-256 digest, and publishes with `--provenance --access public`.
5. **Release ordering:** Whenever a commit changes `packages/disposabl-kit/**`, `@disposabl/kit` must finish publishing before `create-disposabl-app` publishes (enforced automatically in `.github/workflows/create-disposabl-app.yml`).

### Managing & Revoking Trust

- List trusted publishers for a package:
  ```sh
  npm trust list <package-name>
  ```
- Revoke an old workflow or repo trust entry:
  ```sh
  npm trust revoke <package-name> --id=<trust-id>
  ```
