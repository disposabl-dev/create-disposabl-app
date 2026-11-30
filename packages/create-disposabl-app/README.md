# Create a Disposabl app

Run the Exact starter generator with Node.js 22.12 or newer, Git, and Bun.

```sh
bunx create-disposabl-app@latest my-app
cd my-app
bun run dev
```

The generator installs `@disposabl/cli` and checks your Disposabl sign-in. It then guides you through GitHub and Convex in order. With both providers connected, setup creates the GitHub repository and Convex project in your accounts, sets the repository as `origin`, and saves the returned `appSlug` in `disposabl.json`. `bun run dev` starts a local Convex development deployment.

The default project enables web, CLI, and authentication. Choose platforms and features at the prompts or pass comma-separated lists for unattended setup.

```sh
bunx create-disposabl-app@latest my-app --platforms web,ios --features authentication,payments
```

The generator saves your selections in `disposabl.json`. Deployment uses the platforms and features in that file. Use `--features ""` for an app without sign-in or billing.

On your machine, approve Disposabl sign-in once in your browser. The CLI renews the local session automatically for up to 30 days of inactivity. A Disposabl-managed Boat sandbox gets its session automatically. Connect GitHub and Convex once per Disposabl account. The generator reuses the saved connections for each app.

Press Ctrl+C to pause. In a non-interactive shell, open the printed provider link and resume after authorizing. From the generated project's parent directory, run `bunx create-disposabl-app@latest my-app --resume`. Setup skips providers already connected to your Disposabl account. Use `--skip-setup` to generate local files only.

Authorize your Convex team when connecting. Disposabl keeps the OAuth token encrypted and uses it to deploy to the app's project. GitHub Actions uses its workflow identity to request access to the linked deployment.

## App CLI

Generated apps install `@disposabl/cli@latest` from npm on first setup and save the resolved version in `bun.lock`. Run `bun run disposabl status` from the project directory to use that install. To run `disposabl` from any directory, install it once with `bun add --global @disposabl/cli@latest` or `npm install --global @disposabl/cli@latest`.

The CLI targets the local Convex deployment when configured, or the app’s hosted API otherwise. Override the target with `--origin <url>`. Run `bun run disposabl login` if your app uses authentication. `bun run disposabl list` shows the commands exposed by its Convex functions with `platforms: true`. For automation, use `bun run disposabl call <operationId> '<json>'` or run a named command. Apps with payments enabled and an Autumn key configured expose `bun run disposabl billing status`.

## Project skills

New projects start with empty skill folders at `.agents/skills` for Codex and `.claude/skills` for Claude Code.

1. To ship a skill with future projects, add `packages/skills/<skill-name>/SKILL.md` in this repository.
2. Stage the file and run `bun run test` from this package. The generator copies tracked skill files into both folders.

## Release from this repository

Run `bun install --frozen-lockfile` and `bun run test` in this directory to pack and test the starter with the published CLI. The **Exact app generator** workflow tests each push to `main` and publishes to npm’s default `latest` tag using the trusted publisher `disposabl-dev/create-disposabl-app` and workflow `create-disposabl-app.yml`.

The generator uses `semantic-release` with the Conventional Commits preset. Breaking changes bump the major version, `feat:` bumps the minor version, and other changes bump the patch version. Each release tags the existing commit as `create-disposabl-app-vX.Y.Z`. Tag pushes do not start the branch CI workflows.
