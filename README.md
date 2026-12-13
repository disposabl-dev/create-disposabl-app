# Create a Disposabl app

Create a [Disposabl](https://github.com/disposabl-dev/disposabl) project with a One app and a Convex backend. Run any one of these commands.

```sh
bunx create-disposabl-app@latest my-app
bun create disposabl-app my-app
npx create-disposabl-app@latest my-app
npm create disposabl-app@latest my-app
```

The CLI copies the starter into a new or empty directory. Omit the directory to use `my-app`, or pass `.` to use the current directory. Each release includes the committed repository except the CLI and its publishing workflow.

## Run the web app

Install [Bun](https://bun.com) and [One](https://onestack.dev), then run these commands from your new project.

```sh
bun install
bun run --cwd apps/app dev
```

GitHub Actions runs checks, tests, and a web build on pull requests and pushes to `main`. You can also run the [web workflow](.github/workflows/web.yml) manually.
