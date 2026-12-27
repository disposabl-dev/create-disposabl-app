# Publishing

Automated publishing runs **only on GitHub Actions runners** using **npm Trusted Publishing (OIDC)** — no long-lived `NPM_TOKEN` secrets.

This guide covers the **npm layer** (**CLI** and **SDK** packages). App store distribution guides (TestFlight, Google Play Testing, and production store releases) will be added once those flows stabilize.

## Prerequisites (One-Time Local Setup)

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
