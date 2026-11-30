# Disposabl CLI

Install with `bun add --global @disposabl/cli@latest` or `npm install --global @disposabl/cli@latest`, then run `disposabl` from any directory. Use Node.js 22.12 or newer and keep the package manager’s global bin directory on your `PATH`. In a generated app, `bun run disposabl` or `./node_modules/.bin/disposabl` uses the project install.

The `apps`, `previews`, `connections`, and `agent` commands use the Disposabl service, including inside a generated app. App commands use the local Convex HTTP origin when configured and the hosted app otherwise. Use `--origin <url>` or `DISPOSABL_API_ORIGIN` to choose a target explicitly.

| Command | What it does |
| --- | --- |
| `disposabl build <web\|android\|ios\|macos> [Exact options]` | Builds the current project with its Exact launcher. |
| `disposabl status` | Reports the current user and whether the app uses authentication. |
| `disposabl login` and `disposabl logout` | Manage the session for an app with authentication enabled. |
| `disposabl list` | Lists the app’s enabled commands and their operation IDs. |
| `disposabl call <operationId> '<json>'` | Invokes an operation with a JSON object. |
| `disposabl billing status` | Reads plan and credits when payments are enabled and an Autumn key is configured. |

Run `disposabl --service login` to sign in to Disposabl on this machine. The CLI saves a session for the signed-in account and renews it automatically. The session can be renewed for 30 days after each renewal. Use `--no-browser` to print a link you can open on the same machine. For temporary cross-device access, run `disposabl --service login --device --no-browser` and match the approval code. For automation, set `DISPOSABL_API_KEY` to a scoped key issued for the target app.

In a Disposabl-managed Boat sandbox, `disposabl login status` uses the session supplied for the current turn. The default target is the Disposabl service, even inside an app project.

On the Disposabl service, run `disposabl connections status` to check both providers. Run `disposabl connections github` or `disposabl connections convex` followed by `status`, `connect`, or `disconnect`. The `connect` command opens the authorization link. Use `--no-browser` to print it instead.
