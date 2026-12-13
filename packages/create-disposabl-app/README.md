# create-disposabl-app

Run `bun create disposabl-app my-app` or `npm create disposabl-app@latest my-app` to copy the [Disposabl starter](https://github.com/disposabl-dev/create-disposabl-app). The CLI uses the system `tar` command and requires a new or empty directory.

## Maintaining the starter

Edit the starter directly in the repository. During `npm pack`, `pack.mjs` archives the committed files at `HEAD` and excludes the CLI and its publishing workflow. Run `npm test` in this directory to compare the packaged output with that commit.

Each push to `main` publishes the tested package to npm. The workflow reads the version and source commit from `create-disposabl-app@latest` and applies the largest bump since that commit.

- A breaking change such as `feat!:` or a `BREAKING CHANGE:` footer bumps the major version.
- A `feat:` or scoped `feat(web):` commit bumps the minor version.
- Other changes bump the patch version.

The workflow sets the version in its checkout only. Rerunning an already published commit skips publication.
