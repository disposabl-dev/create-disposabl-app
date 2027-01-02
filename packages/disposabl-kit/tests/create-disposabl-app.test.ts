import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "../../..");
const cdaDir = join(repoRoot, "packages/create-disposabl-app");

function createPackedHarness() {
  const root = mkdtempSync(join(tmpdir(), "cda-onboarding-"));
  const cliDir = join(root, "cli");
  mkdirSync(cliDir, { recursive: true });
  copyFileSync(join(cdaDir, "index.mjs"), join(cliDir, "index.mjs"));
  writeFileSync(join(cliDir, "kit.json"), JSON.stringify({ version: "1.2.3" }, null, 2) + "\n");
  execFileSync(
    "tar",
    [
      "-cf",
      join(cliDir, "starter.tar"),
      "package.json",
      "disposabl.json",
      "AGENTS.md",
      "packages/cli/package.json",
      "packages/backend/platforms.generated.json",
    ],
    { cwd: repoRoot },
  );
  return { root, cliEntry: join(cliDir, "index.mjs") };
}

function createNoBunPath(root: string): string {
  const binDir = join(root, "no-bun-bin");
  mkdirSync(binDir, { recursive: true });
  for (const cmd of ["tar", "which"]) {
    const resolved = execFileSync("which", [cmd], { encoding: "utf8" }).trim();
    symlinkSync(resolved, join(binDir, cmd));
  }
  return binDir;
}

describe("create-disposabl-app onboarding & CLI wiring", () => {
  test("prints complete onboarding steps, Canvas dev loop, npx fallback note, and preserves @disposabl/cli in scaffolded package.json", () => {
    const { root, cliEntry } = createPackedHarness();
    try {
      const stdout = execFileSync("node", [cliEntry, "focus-tasks"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, CI: "1" },
      });

      expect(stdout).toContain("Created ");
      expect(stdout).toContain("(Focus Tasks · dev.disposabl.focustasks).");
      expect(stdout).toContain("1. cd focus-tasks && bun install");
      expect(stdout).toContain("Check Disposabl auth: `bunx disposabl whoami`");
      expect(stdout).toContain("bunx disposabl login status");
      expect(stdout).toContain("bunx disposabl login");
      expect(stdout).toContain("approve from any device");
      expect(stdout).toContain("Disposabl Canvas");
      expect(stdout).toContain("bun run dev");
      expect(stdout).toContain(
        "3. Read AGENTS.md and node_modules/@disposabl/kit/docs/get-started.md, then lock final identity/platforms in disposabl.json.",
      );
      expect(stdout).toContain(
        "4. Provision the app before writing backend or UI code (update --name/--platforms below if you edited disposabl.json):",
      );
      expect(stdout).toContain(
        "bunx disposabl apps create --name 'Focus Tasks' --platforms web,android,ios,macos",
      );
      expect(stdout).not.toContain("--no-update");
      expect(stdout).toContain("npx disposabl ...");
      expect(stdout).toContain("npx -y @disposabl/cli ...");
      expect(stdout.indexOf("get-started.md")).toBeLessThan(
        stdout.indexOf("bunx disposabl apps create"),
      );

      const appDir = join(root, "focus-tasks");
      const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
      expect(pkg.devDependencies["@disposabl/cli"]).toMatch(/^\^?\d+\.\d+\.\d+/);
      expect(pkg.devDependencies["@disposabl/kit"]).toBe("^1.2.3");

      const agentsMd = readFileSync(join(appDir, "AGENTS.md"), "utf8");
      expect(agentsMd).toContain("bunx disposabl whoami");
      expect(agentsMd).toContain("bunx disposabl login");
      expect(agentsMd).toContain("bunx disposabl apps create");
      expect(agentsMd).toContain("bun run dev");
      expect(agentsMd).toContain("Disposabl Canvas");
      expect(agentsMd).not.toContain("--no-update");
      expect(agentsMd).toContain("npx create-disposabl-app@latest");
      expect(agentsMd).toContain("npx -y @disposabl/cli");
      expect(agentsMd).toContain("node_modules/@disposabl/kit/docs/get-started.md");
      expect(agentsMd.indexOf("get-started.md")).toBeLessThan(
        agentsMd.indexOf("bunx disposabl apps create"),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === "win32")(
    "switches next-steps CLI commands to npx -y @disposabl/cli when bun is not installed",
    () => {
      const { root, cliEntry } = createPackedHarness();
      try {
        const nodeBin = execFileSync("which", ["node"], { encoding: "utf8" }).trim();
        const noBunPath = createNoBunPath(root);
        const stdout = execFileSync(nodeBin, [cliEntry, "orbit-notes", "--platforms", "web,ios"], {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, PATH: noBunPath, CI: "1" },
        });

        expect(stdout).toContain("curl -fsSL https://bun.sh/install | bash");
        expect(stdout).toContain("Check Disposabl auth: `npx -y @disposabl/cli whoami`");
        expect(stdout).toContain("npx -y @disposabl/cli login");
        expect(stdout).toContain(
          "npx -y @disposabl/cli apps create --name 'Orbit Notes' --platforms web,ios",
        );
        expect(stdout).not.toContain("--no-update");
        expect(stdout).toContain("npx disposabl");
        expect(stdout).not.toContain("bunx disposabl");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test("rejects reserved Disposabl / disposabl-app names case-insensitively before creating files, with --allow-reserved-name override", () => {
    const { root, cliEntry } = createPackedHarness();
    try {
      const rejectedCases = [
        ["disposabl"],
        ["Disposabl"],
        ["disposabl-app"],
        ["my-app", "--name", "Disposabl"],
        ["my-app", "--name", "disposabl-app"],
        ["my-app", "--name", "Disposabl App"],
        ["my-app", "--name", "DISPOSABL_APP"],
      ];
      for (const args of rejectedCases) {
        const res = spawnSync("node", [cliEntry, ...args], {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, CI: "1" },
        });
        expect(res.status).toBe(1);
        expect(res.stderr).toContain("Disposabl is the platform, not your app's name");
        expect(res.stderr).toContain("--allow-reserved-name");
        expect(existsSync(join(root, args[0]!))).toBe(false);
      }

      // Directory named "disposabl" is allowed when --name provides a real product name
      const renamedOut = execFileSync("node", [cliEntry, "disposabl", "--name", "Focus Notes"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, CI: "1" },
      });
      expect(renamedOut).toContain("(Focus Notes · dev.disposabl.focusnotes).");

      // Non-reserved names containing "disposabl" as part of a distinct product name are allowed
      const distinctOut = execFileSync("node", [cliEntry, "disposabl-notes"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, CI: "1" },
      });
      expect(distinctOut).toContain("(Disposabl Notes · dev.disposabl.disposablnotes).");

      // Explicit override allows reserved names for intentional testing
      const overrideOut = execFileSync(
        "node",
        [cliEntry, "disposabl-app", "--allow-reserved-name"],
        {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, CI: "1" },
        },
      );
      expect(overrideOut).toContain("(Disposabl App · dev.disposabl.disposablapp).");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("omits cd when scaffolding into '.' and shell-quotes special directory, name, and platforms", () => {
    const { root, cliEntry } = createPackedHarness();
    try {
      const inPlaceDir = join(root, "in-place");
      mkdirSync(inPlaceDir);
      const inPlaceOut = execFileSync(
        "node",
        [cliEntry, ".", "--name", "Bob's $App", "--platforms", "web,ios"],
        {
          cwd: inPlaceDir,
          encoding: "utf8",
          env: { ...process.env, CI: "1" },
        },
      );
      expect(inPlaceOut).toContain("1. bun install\n");
      expect(inPlaceOut).not.toContain("cd .");
      expect(inPlaceOut).toContain(
        "bunx disposabl apps create --name 'Bob'\\''s $App' --platforms web,ios",
      );
      expect(inPlaceOut).not.toContain("--no-update");

      const spacedOut = execFileSync(
        "node",
        [
          cliEntry,
          "--name",
          "disposabl",
          "--allow-reserved-name",
          "--platforms",
          "web",
          "--",
          "-my app",
        ],
        {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, CI: "1" },
        },
      );
      expect(spacedOut).toContain("1. cd -- '-my app' && bun install");
      expect(spacedOut).toContain("bunx disposabl apps create --name disposabl --platforms web");
      expect(spacedOut).not.toContain("--no-update");

      // Reserved bin guard: app named "disposabl" must never shadow @disposabl/cli's bin
      const appCliPkg = JSON.parse(
        readFileSync(join(root, "-my app/packages/cli/package.json"), "utf8"),
      );
      expect(appCliPkg.bin).toEqual({ "disposabl-app": "./index.mjs" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("omits analytics from disposabl.json by default and forwards --features analytics into provisioning when requested", () => {
    const { root, cliEntry } = createPackedHarness();
    try {
      const defaultOut = execFileSync("node", [cliEntry, "default-app"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, CI: "1" },
      });
      const defaultManifest = JSON.parse(
        readFileSync(join(root, "default-app/disposabl.json"), "utf8"),
      );
      expect(defaultManifest.features).toEqual(["authentication"]);
      expect(defaultManifest.features).not.toContain("analytics");
      expect(defaultOut).not.toContain("--features");
      expect(defaultOut).not.toContain("analytics enable");

      const trackedOut = execFileSync(
        "node",
        [cliEntry, "tracked-app", "--features", "authentication,analytics"],
        {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, CI: "1" },
        },
      );
      const trackedManifest = JSON.parse(
        readFileSync(join(root, "tracked-app/disposabl.json"), "utf8"),
      );
      expect(trackedManifest.features).toEqual(["authentication", "analytics"]);
      expect(trackedOut).toContain(
        "bunx disposabl apps create --name 'Tracked App' --platforms web,android,ios,macos --features authentication,analytics",
      );
      expect(trackedOut).not.toContain("--no-update");
      expect(trackedOut).toContain("disposabl analytics enable --app tracked-app");

      const noneOut = execFileSync("node", [cliEntry, "minimal-app", "--features", "none"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, CI: "1" },
      });
      const minimalManifest = JSON.parse(
        readFileSync(join(root, "minimal-app/disposabl.json"), "utf8"),
      );
      expect(minimalManifest.features).toEqual([]);
      expect(noneOut).toContain("--features '[]'");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
