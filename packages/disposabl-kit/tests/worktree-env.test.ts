import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWorktreeDevEnv } from "../canvas/capture.mjs";
import {
  buildWorktreeDeploymentRef,
  isUrlForDevDeployment,
  mergeEnvWithFallback,
  resolveMainWorktreeRoot,
  seedWorktreeConvexEnv,
  type ConvexCommandRunner,
} from "../scripts/worktree-env";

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

describe("worktree Convex provisioning and env safety", () => {
  test("provisions isolated expiring Convex dev deployment per linked worktree and mirrors only VITE_CONVEX_URL to root", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "disposabl-wt-convex-"));
    try {
      const mainRepo = join(sandbox, "main-repo");
      mkdirSync(join(mainRepo, "packages", "backend"), { recursive: true });
      writeFileSync(join(mainRepo, "README.md"), "hello\n");
      git(mainRepo, ["init", "-b", "main"]);
      git(mainRepo, ["add", "."]);
      git(mainRepo, ["commit", "-m", "init"]);

      writeFileSync(
        join(mainRepo, "packages", "backend", ".env.local"),
        [
          "CONVEX_DEPLOYMENT=dev:main-swan-100 # team: yast-ai, project: disposabl-one",
          "CONVEX_URL=https://main-swan-100.convex.cloud",
          "CONVEX_SITE_URL=https://main-swan-100.convex.site",
          "OPENROUTER_API_KEY=sk-never-copy",
        ].join("\n") + "\n",
      );
      // Even if main root .env.local points to a stale prod URL, it must NEVER leak.
      writeFileSync(
        join(mainRepo, ".env.local"),
        "VITE_CONVEX_URL=https://prod-live-999.convex.cloud\n",
      );

      // Main checkout itself and subdirectories inside it are NOT linked worktrees.
      expect(resolveMainWorktreeRoot(mainRepo)).toBeNull();
      const subDir = join(mainRepo, "nested", "new-app");
      mkdirSync(subDir, { recursive: true });
      expect(resolveMainWorktreeRoot(subDir)).toBeNull();
      expect(seedWorktreeConvexEnv(mainRepo, {})).toEqual({});
      expect(seedWorktreeConvexEnv(subDir, {})).toEqual({});

      // 1. Fresh linked worktree keys off branch name + deterministic path hash and
      //    invokes `convex deployment create --type dev --expiration "in 5 days" --select`
      const wt1 = join(sandbox, "t3code-a1b2c3");
      git(mainRepo, ["worktree", "add", wt1, "-b", "feat/abc"]);
      mkdirSync(join(wt1, "packages", "backend"), { recursive: true });

      const calls: Array<{ args: string[]; cwd: string; env: Record<string, string | undefined> }> =
        [];
      const fakeConvex: ConvexCommandRunner = (args, opts) => {
        calls.push({ args, cwd: opts.cwd, env: opts.env });
        if (args[0] === "deployment" && args[1] === "create") {
          writeFileSync(
            join(opts.cwd, ".env.local"),
            [
              "CONVEX_DEPLOYMENT=dev:wt-otter-201 # team: yast-ai, project: disposabl-one",
              "CONVEX_URL=https://wt-otter-201.convex.cloud",
              "CONVEX_SITE_URL=https://wt-otter-201.convex.site",
            ].join("\n") + "\n",
          );
          return { status: 0, stdout: "Created\n", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "unexpected" };
      };

      const wt1Hash = createHash("sha256").update(realpathSync(wt1)).digest("hex").slice(0, 8);
      const expectedRef = buildWorktreeDeploymentRef(wt1, { USER: "alice" });
      expect(expectedRef).toBe(`dev/alice/feat-abc-${wt1Hash}`);

      // Distinct worktrees with colliding normalized names (`feature_one` vs `feature-one`)
      // ALWAYS get distinct refs via the path hash so they never share one backend.
      const wtCollideA = join(sandbox, "feature_one");
      const wtCollideB = join(sandbox, "feature-one");
      git(mainRepo, ["worktree", "add", wtCollideA, "-b", "feature_one"]);
      git(mainRepo, ["worktree", "add", wtCollideB, "-b", "feature-one"]);
      const refA = buildWorktreeDeploymentRef(wtCollideA, { USER: "alice" });
      const refB = buildWorktreeDeploymentRef(wtCollideB, { USER: "alice" });
      expect(refA).toMatch(/^dev\/alice\/feature-one-[0-9a-f]{8}$/);
      expect(refB).toMatch(/^dev\/alice\/feature-one-[0-9a-f]{8}$/);
      expect(refA).not.toBe(refB);

      const first = seedWorktreeConvexEnv(
        wt1,
        { USER: "alice", CONVEX_DEPLOYMENT: "", VITE_CONVEX_URL: "" },
        { runConvex: fakeConvex },
      );
      expect(calls).toHaveLength(1);
      expect(calls[0]!.args).toEqual([
        "deployment",
        "create",
        `yast-ai:disposabl-one:${expectedRef}`,
        "--type",
        "dev",
        "--expiration",
        "in 5 days",
        "--select",
      ]);
      // Deploy keys scrubbed & empty CONVEX_DEPLOYMENT removed before invoking CLI
      expect(calls[0]!.env.CONVEX_DEPLOY_KEY).toBe("");
      expect(calls[0]!.env.CONVEX_DEPLOYMENT).toBeUndefined();
      expect(first).toEqual({
        CONVEX_DEPLOYMENT: "dev:wt-otter-201",
        CONVEX_URL: "https://wt-otter-201.convex.cloud",
        VITE_CONVEX_URL: "https://wt-otter-201.convex.cloud",
        CONVEX_SITE_URL: "https://wt-otter-201.convex.site",
      });

      // Root `.env.local` has ONLY `VITE_CONVEX_URL` (no `CONVEX_DEPLOYMENT` shadowing backend!)
      const rootEnvPath = join(wt1, ".env.local");
      expect(existsSync(rootEnvPath)).toBe(true);
      const writtenRoot = readFileSync(rootEnvPath, "utf8");
      expect(writtenRoot).toBe("VITE_CONVEX_URL=https://wt-otter-201.convex.cloud\n");
      expect(writtenRoot).not.toContain("CONVEX_DEPLOYMENT");
      expect(writtenRoot).not.toContain("prod-live-999");
      if (process.platform !== "win32") {
        expect(statSync(rootEnvPath).mode & 0o777).toBe(0o600);
      }

      // Sibling `turbo run dev` task sees the already-provisioned env without invoking Convex again
      const second = seedWorktreeConvexEnv(wt1, { USER: "alice" }, { runConvex: fakeConvex });
      expect(calls).toHaveLength(1);
      expect(second).toEqual(first);

      // 2. If deployment ref already exists, falls back cleanly to `convex deployment select`
      const wt2 = join(sandbox, "wt-existing-ref");
      git(mainRepo, ["worktree", "add", wt2, "-b", "feat/existing"]);
      mkdirSync(join(wt2, "packages", "backend"), { recursive: true });
      const selectCalls: string[][] = [];
      const fallbackSelectRunner: ConvexCommandRunner = (args, opts) => {
        selectCalls.push(args);
        if (args[1] === "create") {
          return { status: 1, stdout: "", stderr: "Deployment reference already exists" };
        }
        if (args[1] === "select") {
          writeFileSync(
            join(opts.cwd, ".env.local"),
            [
              "CONVEX_DEPLOYMENT=dev:wt-reused-202 # team: yast-ai, project: disposabl-one",
              "CONVEX_URL=https://wt-reused-202.convex.cloud",
            ].join("\n") + "\n",
          );
          return { status: 0, stdout: "Selected\n", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "unexpected" };
      };
      const reused = seedWorktreeConvexEnv(
        wt2,
        { USER: "alice" },
        { runConvex: fallbackSelectRunner },
      );
      expect(selectCalls.map((c) => c[1])).toEqual(["create", "select"]);
      expect(reused).toEqual({
        CONVEX_DEPLOYMENT: "dev:wt-reused-202",
        CONVEX_URL: "https://wt-reused-202.convex.cloud",
        VITE_CONVEX_URL: "https://wt-reused-202.convex.cloud",
      });

      // 2b. Non-conflict create failures (`requires logging in`, `Could not reach`, missing default region)
      //     must NOT invoke `deployment select` or overwrite the original failure reason.
      const wtAuthFail = join(sandbox, "wt-auth-fail");
      git(mainRepo, ["worktree", "add", wtAuthFail, "-b", "feat/auth-fail"]);
      mkdirSync(join(wtAuthFail, "packages", "backend"), { recursive: true });
      const authFailCalls: string[][] = [];
      expect(
        seedWorktreeConvexEnv(
          wtAuthFail,
          { USER: "alice" },
          {
            runConvex: (args) => {
              authFailCalls.push(args);
              return { status: 1, stdout: "", stderr: "This command requires logging in." };
            },
          },
        ),
      ).toEqual({});
      expect(authFailCalls.map((c) => c[1])).toEqual(["create"]);

      // 2c. Lock timeout fails closed without running `runConvex` unlocked
      const wtLocked = join(sandbox, "wt-locked");
      git(mainRepo, ["worktree", "add", wtLocked, "-b", "feat/locked"]);
      mkdirSync(join(wtLocked, "packages", "backend"), { recursive: true });
      const lockHash = createHash("sha256")
        .update(realpathSync(wtLocked))
        .digest("hex")
        .slice(0, 16);
      const lockPath = join(tmpdir(), `disposabl-worktree-env-${lockHash}.lock`);
      writeFileSync(lockPath, `${process.pid}\n`, { mode: 0o600 });
      try {
        let calledWhileLocked = false;
        const lockedResult = seedWorktreeConvexEnv(
          wtLocked,
          { USER: "alice" },
          {
            lockWaitMs: 60,
            runConvex: () => {
              calledWhileLocked = true;
              return { status: 0, stdout: "", stderr: "" };
            },
          },
        );
        expect(lockedResult).toEqual({});
        expect(calledWhileLocked).toBe(false);
      } finally {
        rmSync(lockPath, { force: true });
      }

      // 3. Worktree where T3/user already ran `convex deployment create --select` in backend
      //    only mirrors VITE_CONVEX_URL into root `.env.local` without calling Convex.
      const wt3 = join(sandbox, "wt-preselected");
      git(mainRepo, ["worktree", "add", wt3, "-b", "feat/preselected"]);
      mkdirSync(join(wt3, "packages", "backend"), { recursive: true });
      writeFileSync(
        join(wt3, "packages", "backend", ".env.local"),
        "CONVEX_DEPLOYMENT=dev:pre-owl-303\nCONVEX_URL=https://pre-owl-303.convex.cloud\n",
      );
      let invoked = false;
      const preselected = seedWorktreeConvexEnv(
        wt3,
        {},
        {
          runConvex: () => {
            invoked = true;
            return { status: 1, stdout: "", stderr: "" };
          },
        },
      );
      expect(invoked).toBe(false);
      expect(preselected.VITE_CONVEX_URL).toBe("https://pre-owl-303.convex.cloud");
      expect(readFileSync(join(wt3, ".env.local"), "utf8")).toBe(
        "VITE_CONVEX_URL=https://pre-owl-303.convex.cloud\n",
      );

      // 4. Multi-file prod/deploy-key guard: blank placeholders or stale `dev:` in later files
      //    cannot mask `prod:` or `CONVEX_DEPLOY_KEY` in `packages/backend/.env.local`.
      const wtProdLeak = join(sandbox, "wt-prod-leak");
      git(mainRepo, ["worktree", "add", wtProdLeak, "-b", "feat/prod-leak"]);
      mkdirSync(join(wtProdLeak, "packages", "backend"), { recursive: true });
      writeFileSync(
        join(wtProdLeak, "packages", "backend", ".env.local"),
        "CONVEX_DEPLOYMENT=prod:live-prod-999\nCONVEX_URL=https://live-prod-999.convex.cloud\nCONVEX_DEPLOY_KEY=prod:secret\n",
      );
      writeFileSync(join(wtProdLeak, ".env"), "CONVEX_DEPLOYMENT=\nCONVEX_DEPLOY_KEY=\n");
      writeFileSync(join(wtProdLeak, ".env.local"), "CONVEX_DEPLOYMENT=dev:stale-1\n");
      expect(seedWorktreeConvexEnv(wtProdLeak, {})).toEqual({});

      // 5. CI never auto-provisions cloud deployments
      const wtCi = join(sandbox, "wt-ci");
      git(mainRepo, ["worktree", "add", wtCi, "-b", "feat/ci"]);
      let ciInvoked = false;
      expect(
        seedWorktreeConvexEnv(
          wtCi,
          { CI: "true" },
          {
            runConvex: () => {
              ciInvoked = true;
              return { status: 0, stdout: "", stderr: "" };
            },
          },
        ),
      ).toEqual({});
      expect(ciInvoked).toBe(false);

      // 6. Canvas `loadWorktreeDevEnv` rejects mismatched main `VITE_CONVEX_URL` and
      //    rejects `main` when backend is `prod:` even if main root `.env.local` has stale `dev:`.
      const wtCanvas = join(sandbox, "wt-canvas");
      git(mainRepo, ["worktree", "add", wtCanvas, "-b", "feat/canvas"]);
      const canvasLoaded = loadWorktreeDevEnv(wtCanvas, wtCanvas, { VITE_CONVEX_URL: "" });
      expect(canvasLoaded.CONVEX_DEPLOYMENT).toBe("dev:main-swan-100");
      expect(canvasLoaded.CONVEX_URL).toBe("https://main-swan-100.convex.cloud");
      // Mismatched `https://prod-live-999.convex.cloud` from main root `.env.local` was rejected!
      expect(canvasLoaded.VITE_CONVEX_URL).toBe("https://main-swan-100.convex.cloud");

      writeFileSync(
        join(mainRepo, "packages", "backend", ".env.local"),
        "CONVEX_DEPLOYMENT=prod:live-prod-999\nCONVEX_URL=https://live-prod-999.convex.cloud\n",
      );
      writeFileSync(
        join(mainRepo, ".env.local"),
        "CONVEX_DEPLOYMENT=dev:stale-root-1\nVITE_CONVEX_URL=https://stale-root-1.convex.cloud\n",
      );
      expect(loadWorktreeDevEnv(wtCanvas, wtCanvas, {}).CONVEX_DEPLOYMENT).toBeUndefined();
      expect(seedWorktreeConvexEnv(wtCanvas, {})).toEqual({});

      // 7. Bare repositories (including a bare repo directory literally named `.git`) never escape
      const bareParent = join(sandbox, "bare-parent");
      const bareNamedDotGit = join(bareParent, ".git");
      const bareWt = join(sandbox, "bare-wt");
      mkdirSync(bareParent, { recursive: true });
      writeFileSync(
        join(bareParent, ".env.local"),
        "CONVEX_DEPLOYMENT=dev:parent-leak-1\nVITE_CONVEX_URL=https://parent-leak-1.convex.cloud\n",
      );
      git(sandbox, ["clone", "--bare", mainRepo, bareNamedDotGit]);
      git(bareNamedDotGit, ["worktree", "add", bareWt, "-b", "feat/bare"]);
      expect(resolveMainWorktreeRoot(bareWt)).toBeNull();
      expect(seedWorktreeConvexEnv(bareWt, {})).toEqual({});
      expect(loadWorktreeDevEnv(bareWt, bareWt, {}).CONVEX_DEPLOYMENT).toBeUndefined();

      // 8. `mergeEnvWithFallback` fills missing/blank placeholders while preserving explicit values
      expect(
        mergeEnvWithFallback(
          { CONVEX_DEPLOYMENT: "dev:a", VITE_CONVEX_URL: "https://a.convex.cloud" },
          { CONVEX_DEPLOYMENT: "", VITE_CONVEX_URL: "https://explicit.convex.cloud", OTHER: "1" },
        ),
      ).toEqual({
        CONVEX_DEPLOYMENT: "dev:a",
        VITE_CONVEX_URL: "https://explicit.convex.cloud",
        OTHER: "1",
      });
      expect(isUrlForDevDeployment("https://a.convex.cloud", "dev:a", "cloud")).toBe(true);
      expect(isUrlForDevDeployment("https://other.convex.cloud", "dev:a", "cloud")).toBe(false);
      expect(isUrlForDevDeployment("http://127.0.0.1:3210", "local:demo", "cloud")).toBe(true);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
