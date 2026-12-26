# Verify & Ship

- **Isolated worktree, UI self-critique & PR review:** Follow [workflow.md](./workflow.md) (pull latest `main` into a `disposabl/<branch>` worktree, run [code-review.md](./code-review.md) in parallel with CI and review bots), run the 5-point self-critique pass in [design-craft.md](./design-craft.md), and add a short user-facing note to `CHANGELOG.md` for visible changes.
- **Platform checks (`disposabl.json` is the source of truth):** Run `one check` for every platform listed in `disposabl.json`'s `platforms` array (e.g. `web`, `ios`, `android`, `macos`):
  ```sh
  cd apps/app && one check && one check --target ios && one check --target android && one check --target macos
  ```
- **Repo build & web audit:**
  ```sh
  bun run check && bun run lint && bun run build
  cd apps/app && one verify --json
  ```
- **Native runtime:** Verify live iOS & Android with `disposabl canvas`, and test native macOS with `one build --target macos` on Apple Silicon.
- **Kit CLI (`disposabl-kit`):** Run `disposabl-kit --help` for built-in generators (`changelog`, `static-docs`, `build-mcp-apps`, `i18n`, `platforms`, `diagrams`, `plan-release`, `check-changelog`, `publish-ota`, `store-version`, `macos-build`, `eslint-config`).
