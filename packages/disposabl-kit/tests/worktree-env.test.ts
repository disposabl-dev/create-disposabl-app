import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWorktreeDevEnv } from "../canvas/capture.mjs";
import { resolveMainWorktreeRoot, seedWorktreeConvexEnv } from "../scripts/worktree-env";

function git(cwd: string, args: string[]) {
  execFileSync("git", args, {
    cwd,
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

describe("worktree dev Convex env seeding", () => {
  test("seeds dev-only Convex coordinates into linked worktrees without leaking secrets, custom worktree envs, prod keys, or bare repos", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "disposabl-wt-env-"));
    try {
      const mainRepo = join(sandbox, "main-repo");
      mkdirSync(join(mainRepo, "packages", "backend"), { recursive: true });
      writeFileSync(join(mainRepo, "README.md"), "hello\n");
      git(mainRepo, ["init", "-b", "main"]);
      git(mainRepo, ["add", "."]);
      git(mainRepo, ["commit", "-m", "init"]);

      // Main checkout has dev Convex coords plus a secret key that must NEVER be copied
      writeFileSync(
        join(mainRepo, "packages", "backend", ".env.local"),
        [
          "CONVEX_DEPLOYMENT=dev:sunny-fox-123 # team: demo",
          "CONVEX_URL=https://sunny-fox-123.convex.cloud",
          "CONVEX_SITE_URL=https://sunny-fox-123.convex.site",
          "CONVEX_DEPLOY_KEY=prod:secret|do-not-copy",
          "OPENROUTER_API_KEY=sk-secret",
        ].join("\n") + "\n",
      );
      writeFileSync(
        join(mainRepo, ".env.local"),
        "VITE_CONVEX_URL=https://sunny-fox-123.convex.cloud\n",
      );

      // Main checkout itself returns null / {}
      expect(resolveMainWorktreeRoot(mainRepo)).toBeNull();
      expect(seedWorktreeConvexEnv(mainRepo, {})).toEqual({});

      // 1. Fresh linked worktree inherits ONLY dev-safe Convex coordinates with 0o600 permissions,
      //    and a second sibling task (e.g. `app#dev` running right after `backend#dev`) still
      //    receives the full dev coordinates without touching `mainRepo` again.
      const wt1 = join(sandbox, "wt-fresh");
      git(mainRepo, ["worktree", "add", wt1, "-b", "feat/fresh"]);
      mkdirSync(join(wt1, "packages", "backend"), { recursive: true });
      const expectedSeeded = {
        CONVEX_DEPLOYMENT: "dev:sunny-fox-123",
        CONVEX_URL: "https://sunny-fox-123.convex.cloud",
        VITE_CONVEX_URL: "https://sunny-fox-123.convex.cloud",
        CONVEX_SITE_URL: "https://sunny-fox-123.convex.site",
      };
      expect(seedWorktreeConvexEnv(wt1, {})).toEqual(expectedSeeded);
      expect(seedWorktreeConvexEnv(wt1, {})).toEqual(expectedSeeded);
      const backendEnvPath = join(wt1, "packages", "backend", ".env.local");
      const rootEnvPath = join(wt1, ".env.local");
      expect(existsSync(backendEnvPath)).toBe(true);
      expect(existsSync(rootEnvPath)).toBe(true);
      if (process.platform !== "win32") {
        expect(statSync(backendEnvPath).mode & 0o777).toBe(0o600);
        expect(statSync(rootEnvPath).mode & 0o777).toBe(0o600);
      }
      const writtenBackend = readFileSync(backendEnvPath, "utf8");
      expect(writtenBackend).toContain("CONVEX_DEPLOYMENT=dev:sunny-fox-123");
      expect(writtenBackend).not.toContain("CONVEX_DEPLOY_KEY");
      expect(writtenBackend).not.toContain("OPENROUTER_API_KEY");

      // 2. Linked worktree with its own root `.env.local` does NOT get overwritten or polluted with main VITE_CONVEX_URL
      const wt2 = join(sandbox, "wt-custom");
      git(mainRepo, ["worktree", "add", wt2, "-b", "feat/custom"]);
      writeFileSync(
        join(wt2, ".env.local"),
        "CONVEX_DEPLOYMENT=dev:custom-owl-456\nCONVEX_URL=https://custom-owl-456.convex.cloud\n",
      );
      expect(seedWorktreeConvexEnv(wt2, {})).toEqual({
        CONVEX_DEPLOYMENT: "dev:custom-owl-456",
        CONVEX_URL: "https://custom-owl-456.convex.cloud",
        VITE_CONVEX_URL: "https://custom-owl-456.convex.cloud",
      });
      expect(existsSync(join(wt2, "packages", "backend", ".env.local"))).toBe(false);
      const loadedCustom = loadWorktreeDevEnv(wt2, wt2, {});
      expect(loadedCustom.CONVEX_DEPLOYMENT).toBe("dev:custom-owl-456");
      expect(loadedCustom.VITE_CONVEX_URL).toBe("https://custom-owl-456.convex.cloud");
      expect(loadedCustom.CONVEX_SITE_URL).toBeUndefined();

      // 3. Worktree with explicit deploy key or prod deployment never seeds or exports coords
      const wtDeployKey = join(sandbox, "wt-deploy-key");
      git(mainRepo, ["worktree", "add", wtDeployKey, "-b", "feat/deploy-key"]);
      expect(seedWorktreeConvexEnv(wtDeployKey, { CONVEX_DEPLOY_KEY: "prod:key|abc" })).toEqual({});
      expect(existsSync(join(wtDeployKey, ".env.local"))).toBe(false);
      expect(
        loadWorktreeDevEnv(wtDeployKey, wtDeployKey, { CONVEX_DEPLOY_KEY: "prod:key|abc" })
          .CONVEX_DEPLOYMENT,
      ).toBeUndefined();

      // 4. Prod deployment on main checkout is NEVER seeded into worktrees
      writeFileSync(
        join(mainRepo, "packages", "backend", ".env.local"),
        "CONVEX_DEPLOYMENT=prod:live-prod-999\nCONVEX_URL=https://live-prod-999.convex.cloud\n",
      );
      const wt3 = join(sandbox, "wt-prod");
      git(mainRepo, ["worktree", "add", wt3, "-b", "feat/prod"]);
      expect(seedWorktreeConvexEnv(wt3, {})).toEqual({});
      expect(existsSync(join(wt3, ".env.local"))).toBe(false);

      // 5. Bare repository worktree never escapes to read `../.env.local`
      const bareParent = join(sandbox, "bare-parent");
      const bareRepo = join(bareParent, "repo.git");
      const bareWt = join(sandbox, "bare-wt");
      mkdirSync(bareParent, { recursive: true });
      writeFileSync(
        join(bareParent, ".env.local"),
        "CONVEX_DEPLOYMENT=dev:parent-leak-1\nVITE_CONVEX_URL=https://parent-leak-1.convex.cloud\n",
      );
      git(sandbox, ["clone", "--bare", mainRepo, bareRepo]);
      git(bareRepo, ["worktree", "add", bareWt, "-b", "feat/bare"]);
      expect(resolveMainWorktreeRoot(bareWt)).toBeNull();
      expect(seedWorktreeConvexEnv(bareWt, {})).toEqual({});
      expect(loadWorktreeDevEnv(bareWt, bareWt, {}).CONVEX_DEPLOYMENT).toBeUndefined();
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
