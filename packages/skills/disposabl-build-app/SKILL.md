---
name: disposabl-build-app
description: Build and publish Disposabl apps from the agent sandbox, including optional pull request previews.
---

# Build a Disposabl app

1. For a new app, run `bunx create-disposabl-app@latest <slug> --platforms <platforms> </dev/null` from the workspace. Disposabl checks GitHub and Convex on the signed-in account before starting Boat. The sandbox already has the account session. If a connection was revoked during the turn, share the missing provider's link and resume setup for the same slug with `--resume` after authorization. If the sandbox session fails, report the session error.
2. After setup saves the app slug and service origin, commit the generated scaffold and run `git push -u origin main` before editing app code. This first push starts CI for the selected platforms. Start implementation as soon as the push succeeds, while CI runs. Skip the first push if `origin/main` already exists or the user asks for preview-only work or testing before going live. If setup or the required push fails, report the blocker and preserve the workspace so it can resume.
3. For an isolated Convex deployment in Boat, run `disposabl-preview` from `packages/backend`. It refreshes preview access as needed. To test against a local backend, run `CONVEX_AGENT_MODE=anonymous bun run dev`.
4. Keep `apps/apps/app.ts` when replacing the starter UI. For an offline Contract app with no data sources, replace the starter code with `export const grants = '';` and `export function answer(source: never): never { throw new Error(String(source)); }`. Remove any app.json environment declarations the app no longer reads. Test the finished changes and push them to `main` for production delivery. When the user asks for a preview, use a worktree and branch from `main`. Push the tested changes to that branch and open a pull request to start preview CI.
5. Use `gh` to wait for CI on the exact commit. From the app directory, run `bun run disposabl --origin <serviceOrigin> apps get --appSlug <appSlug>` for production links, using the values in `disposabl.json`. For a preview, use `previews get --previewSlug <appSlug>--pr-<number>`. Share the verified links or identify the failing CI step.
