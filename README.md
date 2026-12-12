# Create a Disposabl app

Generate a One app with Convex and optional authentication, payments, API and MCP.

```sh
npx create-disposabl-app@latest my-app
cd my-app
bun run dev
```

See the [generator guide](packages/create-disposabl-app/README.md) for requirements, platform choices and unattended commands.

## Development

Use Node.js 22.12 or later. Run `npm test` for the offline package checks. With Bun and One 3.2.5 installed, `CHECK_ONE=1 npm test` also installs and checks generated projects and exports the web apps.

The [generator](packages/create-disposabl-app) ships the [Disposabl skill](packages/skills/disposabl/SKILL.md) to Codex and Claude Code. Managed provisioning imports the same functions as the CLI.

```js
import { createStarter } from "create-disposabl-app/starter.mjs";
import { normalizeOptions } from "create-disposabl-app/options.mjs";
import { reportWorkflow } from "create-disposabl-app/deploy.mjs";
```

`createStarter({ name, slug, platforms, features }, receiver)` returns a map of relative paths to text. The optional receiver is the managed backend’s Convex site URL. Omit it for a standalone project. `reportWorkflow` pins the public reusable workflow to a specific commit.

## Releases

Run the **One app generator** workflow manually on main in the canonical repository. The publish job uses npm trusted publishing and the exact tarball that passed tests. Pull requests and pushes run verification only.
