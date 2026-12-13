# Create a Disposabl app

This starter kit is being rebuilt around the [Disposabl app](https://github.com/disposabl-dev/disposabl).

The starter will contain the app code. A small CLI in `packages/create-disposabl-app` will handle installation and provisioning through `npm create disposabl-app@latest`.

Apps will use `disposabl.json` to configure automatic updates, authentication, and payments.

See the [backend guide](packages/backend/README.md) to expose internal functions through the HTTP API and MCP, create API keys, and configure browser consent.

GitHub Actions runs checks, tests, and a web build on pull requests and pushes to `main`. You can also run the [web workflow](.github/workflows/web.yml) manually.
