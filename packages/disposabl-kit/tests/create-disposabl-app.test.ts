import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("create-disposabl-app onboarding & CLI wiring", () => {
  test("prints complete onboarding steps and preserves @disposabl/cli in scaffolded package.json", () => {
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
      expect(stdout).toContain("Check Disposabl auth: `bunx disposabl whoami --no-update`");
      expect(stdout).toContain("bunx disposabl login status");
      expect(stdout).toContain("bunx disposabl login");
      expect(stdout).toContain("approve from any device");
      expect(stdout).toContain(
        "3. Read AGENTS.md and node_modules/@disposabl/kit/docs/get-started.md, then lock final identity/platforms in disposabl.json.",
      );
      expect(stdout).toContain(
        "4. Provision the app before writing backend or UI code (update --name/--platforms below if you edited disposabl.json):",
      );
      expect(stdout).toContain(
        "bunx disposabl apps create --name 'Focus Tasks' --platforms web,android,ios,macos --no-update",
      );
      expect(stdout.indexOf("get-started.md")).toBeLessThan(
        stdout.indexOf("bunx disposabl apps create"),
      );

      const appDir = join(root, "focus-tasks");
      const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
      expect(pkg.devDependencies["@disposabl/cli"]).toMatch(/^\^?\d+\.\d+\.\d+/);
      expect(pkg.devDependencies["@disposabl/kit"]).toBe("^1.2.3");

      const agentsMd = readFileSync(join(appDir, "AGENTS.md"), "utf8");
      expect(agentsMd).toContain("bunx disposabl whoami --no-update");
      expect(agentsMd).toContain("bunx disposabl login");
      expect(agentsMd).toContain("bunx disposabl apps create");
      expect(agentsMd).toContain("node_modules/@disposabl/kit/docs/get-started.md");
      expect(agentsMd.indexOf("get-started.md")).toBeLessThan(
        agentsMd.indexOf("bunx disposabl apps create"),
      );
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
        "bunx disposabl apps create --name 'Bob'\\''s $App' --platforms web,ios --no-update",
      );

      const spacedOut = execFileSync(
        "node",
        [cliEntry, "--name", "disposabl", "--platforms", "web", "--", "-my app"],
        {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, CI: "1" },
        },
      );
      expect(spacedOut).toContain("1. cd -- '-my app' && bun install");
      expect(spacedOut).toContain(
        "bunx disposabl apps create --name disposabl --platforms web --no-update",
      );

      // Reserved bin guard: app named "disposabl" must never shadow @disposabl/cli's bin
      const appCliPkg = JSON.parse(
        readFileSync(join(root, "-my app/packages/cli/package.json"), "utf8"),
      );
      expect(appCliPkg.bin).toEqual({ "disposabl-app": "./index.mjs" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
