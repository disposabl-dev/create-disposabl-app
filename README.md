# Create a Disposabl app

This starter kit is being rebuilt around the [Disposabl app](https://github.com/disposabl-dev/disposabl).

The starter will contain the app code. A small CLI in `packages/create-disposabl-app` will handle installation and provisioning through `npm create disposabl-app@latest`.

Set `name` in [disposabl.json](disposabl.json) to change the name shown in the app, on the login and consent pages, and in MCP clients.

Include `"authentication"` in `features` for accounts, desktop browser sign-in and authenticated API access. Omit it to run the app without sign-in. See [authentication setup](packages/backend/README.md#authentication) for provider settings and how to change this later.

See the [backend guide](packages/backend/README.md) to expose internal functions through the HTTP API and MCP, create API keys, and configure browser consent.

GitHub Actions runs checks, tests, and a web build on pull requests and pushes to `main`. You can also run the [web workflow](.github/workflows/web.yml) manually.
