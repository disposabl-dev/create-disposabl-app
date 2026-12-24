# create-disposabl-app

Run `bun create disposabl-app my-app` or `npm create disposabl-app@latest my-app` to copy the [Disposabl starter](https://github.com/disposabl-dev/create-disposabl-app). The CLI uses the system `tar` command and requires a new or empty directory.

Choose platforms and features at the prompts or pass them directly. For example, `bun create disposabl-app my-app --platforms ios,android --features payments` includes web, both mobile apps, authentication, and payment controls. Configure the catalog and provider credentials before taking payments. Web is always included. Use `--features none` to start without accounts or billing. Unattended installs default to all supported platforms with authentication.

## Maintaining the starter

Edit the starter directly in the repository. During `npm pack`, `pack.mjs` archives the committed files at `HEAD` and excludes the CLI and its publishing workflow. Run `npm pack` in this directory to build the archive.

Each push to `main` publishes the packaged CLI to npm. The workflow reads the version and source commit from `create-disposabl-app@latest` and applies the largest bump since that commit.

- A breaking change such as `feat!:` or a `BREAKING CHANGE:` footer bumps the major version.
- A `feat:` or scoped `feat(web):` commit bumps the minor version.
- Other changes bump the patch version.

The workflow sets the version in its checkout only. Rerunning an already published commit skips publication.
