import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isWorkspaceCheckout } from "../cli/auth.mjs";
import {
  detectInstaller,
  findCachedInstall,
  managedCacheBaseDir,
  maybeSelfUpdate,
  pruneOldCacheVersions,
  resolveRegistry,
  runExplicitUpdate,
  shouldAutoUpdate,
} from "../cli/update.mjs";

function makeTgzPackage(
  workDir: string,
  { name, version, binName }: { name: string; version: string; binName: string },
) {
  const stage = join(workDir, `pkg-${version}`);
  const pkgRoot = join(stage, "package");
  mkdirSync(join(pkgRoot, "dist"), { recursive: true });
  writeFileSync(
    join(pkgRoot, "package.json"),
    JSON.stringify({
      name,
      version,
      type: "module",
      bin: { [binName]: "./dist/index.mjs" },
    }),
  );
  writeFileSync(
    join(pkgRoot, "dist/index.mjs"),
    `#!/usr/bin/env node\nconsole.log(JSON.stringify({ version: ${JSON.stringify(version)}, argv: process.argv.slice(2), updated: process.env.DISPOSABL_UPDATED || "" }));\n`,
  );
  chmodSync(join(pkgRoot, "dist/index.mjs"), 0o755);
  const tgzPath = join(workDir, `${version}.tgz`);
  const tar = spawnSync("tar", ["-czf", tgzPath, "-C", stage, "package"], { encoding: "utf8" });
  if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`);
  const bytes = readFileSync(tgzPath);
  const shasum = createHash("sha1").update(bytes).digest("hex");
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  return { bytes, shasum, integrity };
}

describe("CLI every-run self-update and local node_modules cache", () => {
  test("detectInstaller separates global managers, ephemeral runners, managed cache, and project-local node_modules", () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-detect-"));
    try {
      // Project-local scoped install
      const proj = join(tmp, "my-app");
      const localEntry = join(proj, "node_modules/@disposabl/cli/dist/index.mjs");
      mkdirSync(join(proj, "node_modules/@disposabl/cli/dist"), { recursive: true });
      writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "my-app", private: true }));
      writeFileSync(localEntry, "#!/usr/bin/env node\n");

      const localInst = detectInstaller(localEntry, { XDG_CACHE_HOME: join(tmp, "cache") });
      expect(localInst.mode).toBe("local");
      expect(localInst.local).toBe(true);

      // pnpm nested node_modules/.pnpm layout is still project-local
      const pnpmEntry = join(
        proj,
        "node_modules/.pnpm/@disposabl+cli@7.34.3/node_modules/@disposabl/cli/dist/index.mjs",
      );
      mkdirSync(
        join(proj, "node_modules/.pnpm/@disposabl+cli@7.34.3/node_modules/@disposabl/cli/dist"),
        {
          recursive: true,
        },
      );
      writeFileSync(pnpmEntry, "#!/usr/bin/env node\n");
      expect(detectInstaller(pnpmEntry, { XDG_CACHE_HOME: join(tmp, "cache") }).mode).toBe("local");

      // Global Bun install (even though ~/.bun/install/global/package.json exists!)
      const bunGlobalRoot = join(tmp, "home/.bun/install/global");
      const bunEntry = join(bunGlobalRoot, "node_modules/@disposabl/cli/dist/index.mjs");
      mkdirSync(join(bunGlobalRoot, "node_modules/@disposabl/cli/dist"), { recursive: true });
      writeFileSync(join(bunGlobalRoot, "package.json"), JSON.stringify({ dependencies: {} }));
      writeFileSync(bunEntry, "#!/usr/bin/env node\n");
      const bunInst = detectInstaller(bunEntry, { XDG_CACHE_HOME: join(tmp, "cache") });
      expect(bunInst.mode).toBe("global");
      expect(bunInst.manager).toBe("bun");
      expect(bunInst.local).toBe(false);

      // Custom BUN_INSTALL prefix is also classified as global
      const customBunRoot = join(tmp, "opt-bun");
      const customBunEntry = join(
        customBunRoot,
        "install/global/node_modules/@disposabl/cli/dist/index.mjs",
      );
      mkdirSync(join(customBunRoot, "install/global/node_modules/@disposabl/cli/dist"), {
        recursive: true,
      });
      writeFileSync(join(customBunRoot, "install/global/package.json"), "{}");
      writeFileSync(customBunEntry, "#!/usr/bin/env node\n");
      expect(
        detectInstaller(customBunEntry, {
          BUN_INSTALL: customBunRoot,
          XDG_CACHE_HOME: join(tmp, "cache"),
        }).mode,
      ).toBe("global");

      // Global npm /lib/node_modules/ prefix
      expect(
        detectInstaller("/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs", {}).mode,
      ).toBe("global");
      expect(
        detectInstaller("/Users/me/.npm/_npx/abc/node_modules/@disposabl/cli/dist/index.mjs", {})
          .mode,
      ).toBe("ephemeral");
      expect(detectInstaller("/tmp/bunx-501-@disposabl/cli/dist/index.mjs", {}).mode).toBe(
        "ephemeral",
      );

      // Managed cache dir is classified as local cache
      const cacheHome = join(tmp, "cache");
      const cachedEntry = join(
        managedCacheBaseDir({ XDG_CACHE_HOME: cacheHome }),
        "_disposabl_cli-abc/v/7.35.0/node_modules/@disposabl/cli/dist/index.mjs",
      );
      mkdirSync(
        join(
          managedCacheBaseDir({ XDG_CACHE_HOME: cacheHome }),
          "_disposabl_cli-abc/v/7.35.0/node_modules/@disposabl/cli/dist",
        ),
        {
          recursive: true,
        },
      );
      writeFileSync(cachedEntry, "#!/usr/bin/env node\n");
      const cacheInst = detectInstaller(cachedEntry, { XDG_CACHE_HOME: cacheHome });
      expect(cacheInst.mode).toBe("local");
      expect(cacheInst.manager).toBe("cache");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("isWorkspaceCheckout returns false for packages installed under node_modules (including unscoped)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-ws-"));
    try {
      writeFileSync(join(tmp, "disposabl.json"), JSON.stringify({ name: "Demo" }));
      const workspaceCli = join(tmp, "packages/cli");
      const localUnscoped = join(tmp, "node_modules/demo-cli");
      const localScoped = join(tmp, "node_modules/@disposabl/cli");
      mkdirSync(workspaceCli, { recursive: true });
      mkdirSync(localUnscoped, { recursive: true });
      mkdirSync(localScoped, { recursive: true });

      expect(isWorkspaceCheckout(workspaceCli)).toBe(true);
      expect(isWorkspaceCheckout(localUnscoped)).toBe(false);
      expect(isWorkspaceCheckout(localScoped)).toBe(false);
      expect(
        shouldAutoUpdate({
          pkg: { name: "demo-cli", version: "1.0.0" },
          pkgDir: localUnscoped,
          env: {},
        }),
      ).toBe(true);
      expect(
        shouldAutoUpdate({
          pkg: { name: "demo-cli", version: "1.0.0" },
          pkgDir: workspaceCli,
          env: {},
        }),
      ).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("checks npm on every run without a 12-hour cache and fails open when offline", async () => {
    let fetches = 0;
    const fetchImpl = async () => {
      fetches += 1;
      return new Response(JSON.stringify({ version: "1.0.0" }), { status: 200 });
    };
    const common = {
      pkg: { name: "@disposabl/cli", version: "1.0.0" },
      pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
      entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
      bin: "disposabl",
      argv: ["status"],
      env: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    };
    const r1 = await maybeSelfUpdate(common);
    const r2 = await maybeSelfUpdate(common);
    expect(r1).toEqual({ updated: false, latest: "1.0.0" });
    expect(r2).toEqual({ updated: false, latest: "1.0.0" });
    expect(fetches).toBe(2);

    // Offline / network error fails open immediately
    const offline = await maybeSelfUpdate({
      ...common,
      fetchImpl: (async () => {
        throw new Error("ENOTFOUND");
      }) as unknown as typeof fetch,
    });
    expect(offline).toEqual({ updated: false, latest: null });
  });

  test("project-local node_modules CLI self-updates on every run via managed cache without modifying project files", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-local-update-"));
    const pkgName = "@disposabl/test-local-cli";
    const binName = "test-local-cli";
    const cacheHome = join(tmp, "cache");
    const projectDir = join(tmp, "generated-app");
    const localPkgDir = join(projectDir, "node_modules/@disposabl/test-local-cli");
    const localEntry = join(localPkgDir, "dist/index.mjs");
    const tgz120 = makeTgzPackage(tmp, { name: pkgName, version: "1.2.0", binName });
    const tgz130 = makeTgzPackage(tmp, { name: pkgName, version: "1.3.0", binName });

    const regScript = join(tmp, "mock-registry.ts");
    const tgz120Path = join(tmp, "1.2.0.tgz");
    const tgz130Path = join(tmp, "1.3.0.tgz");
    const stateFile = join(tmp, "state.json");
    writeFileSync(stateFile, JSON.stringify({ latest: "1.2.0", latestHits: 0 }));
    writeFileSync(
      regScript,
      `
import { readFileSync, writeFileSync } from "node:fs";
const pkgName = ${JSON.stringify(pkgName)};
const binName = ${JSON.stringify(binName)};
const stateFile = ${JSON.stringify(stateFile)};
const tgz120 = { bytes: readFileSync(${JSON.stringify(tgz120Path)}), shasum: ${JSON.stringify(tgz120.shasum)}, integrity: ${JSON.stringify(tgz120.integrity)} };
const tgz130 = { bytes: readFileSync(${JSON.stringify(tgz130Path)}), shasum: ${JSON.stringify(tgz130.shasum)}, integrity: ${JSON.stringify(tgz130.integrity)} };
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    const origin = \`http://127.0.0.1:\${server.port}\`;
    const st = JSON.parse(readFileSync(stateFile, "utf8"));
    const makeMeta = (ver: string, tgz: typeof tgz120) => ({
      name: pkgName,
      version: ver,
      bin: { [binName]: "./dist/index.mjs" },
      dist: { tarball: \`\${origin}/tarballs/\${ver}.tgz\`, shasum: tgz.shasum, integrity: tgz.integrity },
    });
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === \`/\${pkgName}/latest\`) {
      st.latestHits += 1;
      writeFileSync(stateFile, JSON.stringify(st));
      return Response.json(st.latest === "1.3.0" ? makeMeta("1.3.0", tgz130) : makeMeta("1.2.0", tgz120));
    }
    if (pathname === \`/\${pkgName}\`) {
      return Response.json({
        name: pkgName,
        "dist-tags": { latest: st.latest },
        versions: {
          "1.2.0": makeMeta("1.2.0", tgz120),
          ...(st.latest === "1.3.0" ? { "1.3.0": makeMeta("1.3.0", tgz130) } : {}),
        },
      });
    }
    if (url.pathname === "/tarballs/1.2.0.tgz") return new Response(tgz120.bytes, { headers: { "Content-Type": "application/gzip" } });
    if (url.pathname === "/tarballs/1.3.0.tgz") return new Response(tgz130.bytes, { headers: { "Content-Type": "application/gzip" } });
    return Response.json({ error: "not found" }, { status: 404 });
  },
});
console.log(String(server.port));
`,
    );
    const serverProc = Bun.spawn(["bun", regScript], { stdout: "pipe", stderr: "pipe" });
    const reader = serverProc.stdout.getReader();
    const { value: portChunk } = await reader.read();
    reader.releaseLock();
    const port = Number(new TextDecoder().decode(portChunk).trim());
    if (!Number.isFinite(port) || port <= 0) {
      throw new Error(
        `Mock registry failed to start: ${await new Response(serverProc.stderr).text()}`,
      );
    }
    const readState = () =>
      JSON.parse(readFileSync(stateFile, "utf8")) as { latest: string; latestHits: number };
    const setLatest = (ver: string) => {
      const st = readState();
      st.latest = ver;
      writeFileSync(stateFile, JSON.stringify(st));
    };

    try {
      mkdirSync(join(localPkgDir, "dist"), { recursive: true });
      const projectPkgJson = JSON.stringify(
        { name: "generated-app", private: true, devDependencies: { [pkgName]: "^1.0.0" } },
        null,
        2,
      );
      writeFileSync(join(projectDir, "package.json"), projectPkgJson);
      writeFileSync(
        join(localPkgDir, "package.json"),
        JSON.stringify({ name: pkgName, version: "1.0.0", bin: { [binName]: "./dist/index.mjs" } }),
      );
      writeFileSync(localEntry, "#!/usr/bin/env node\nconsole.log('local-1.0.0');\n");

      const registry = `http://127.0.0.1:${port}`;
      const baseEnv: Record<string, string> = {
        PATH: process.env.PATH || "",
        HOME: tmp,
        XDG_CACHE_HOME: cacheHome,
        DISPOSABL_UPDATE_REGISTRY: registry,
      };
      const pkg = { name: pkgName, version: "1.0.0" };

      const captureSpawn = () => {
        const invocations: Array<{ cmd: string; args: string[]; stdout: string }> = [];
        const spawnImpl = ((cmd: string, args: string[], opts: any) => {
          const isReexec = opts?.stdio === "inherit";
          const res = spawnSync(
            cmd,
            args,
            isReexec ? { ...opts, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" } : opts,
          );
          if (isReexec) {
            invocations.push({ cmd, args, stdout: String(res.stdout || "").trim() });
          }
          return res;
        }) as unknown as typeof spawnSync;
        return { invocations, spawnImpl };
      };

      // Run 1: local 1.0.0 sees 1.2.0 on registry -> updates cache, executes 1.2.0, leaves project package.json untouched
      let stderr1 = "";
      const cap1 = captureSpawn();
      const res1 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["status"],
        env: baseEnv,
        spawnImpl: cap1.spawnImpl,
        stderr: {
          write: (s: string) => {
            stderr1 += s;
          },
        } as any,
      });
      expect(res1).toEqual({ updated: true, exitCode: 0, latest: "1.2.0" });
      expect(stderr1).toContain(`Updating ${pkgName} 1.0.0 -> 1.2.0...`);
      expect(JSON.parse(cap1.invocations[0].stdout)).toEqual({
        version: "1.2.0",
        argv: ["status"],
        updated: "1",
      });
      expect(readFileSync(join(projectDir, "package.json"), "utf8")).toBe(projectPkgJson);
      expect(findCachedInstall(pkgName, binName, { env: baseEnv })?.version).toBe("1.2.0");

      // Run 2: registry still 1.2.0 -> checks registry again (every run), delegates silently to cached 1.2.0
      let stderr2 = "";
      const cap2 = captureSpawn();
      const res2 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["whoami"],
        env: baseEnv,
        spawnImpl: cap2.spawnImpl,
        stderr: {
          write: (s: string) => {
            stderr2 += s;
          },
        } as any,
      });
      expect(res2).toEqual({ updated: true, exitCode: 0, latest: "1.2.0" });
      expect(stderr2).toBe("");
      expect(readState().latestHits).toBe(2);
      expect(JSON.parse(cap2.invocations[0].stdout)).toEqual({
        version: "1.2.0",
        argv: ["whoami"],
        updated: "1",
      });

      // Run 3: cacheOnly (--version / --help) -> 0 network calls, delegates directly to cached 1.2.0
      const cap3 = captureSpawn();
      const res3 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["--version"],
        env: baseEnv,
        cacheOnly: true,
        spawnImpl: cap3.spawnImpl,
      });
      expect(res3).toEqual({ updated: true, exitCode: 0, latest: "1.2.0" });
      expect(readState().latestHits).toBe(2);
      expect(JSON.parse(cap3.invocations[0].stdout).version).toBe("1.2.0");

      // Run 4: offline -> registry fails, still delegates to cached 1.2.0
      const cap4 = captureSpawn();
      const res4 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["offline-cmd"],
        env: baseEnv,
        fetchImpl: (async () => {
          throw new Error("offline");
        }) as unknown as typeof fetch,
        spawnImpl: cap4.spawnImpl,
      });
      expect(res4).toEqual({ updated: true, exitCode: 0, latest: "1.2.0" });
      expect(JSON.parse(cap4.invocations[0].stdout).version).toBe("1.2.0");

      // Run 5: registry ships 1.3.0 -> immediately updates 1.2.0 -> 1.3.0 and prunes 1.2.0
      setLatest("1.3.0");
      let stderr5 = "";
      const cap5 = captureSpawn();
      const res5 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["apps", "list"],
        env: baseEnv,
        spawnImpl: cap5.spawnImpl,
        stderr: {
          write: (s: string) => {
            stderr5 += s;
          },
        } as any,
      });
      expect(res5).toEqual({ updated: true, exitCode: 0, latest: "1.3.0" });
      expect(stderr5).toContain(`Updating ${pkgName} 1.2.0 -> 1.3.0...`);
      expect(JSON.parse(cap5.invocations[0].stdout)).toEqual({
        version: "1.3.0",
        argv: ["apps", "list"],
        updated: "1",
      });
      const cached = findCachedInstall(pkgName, binName, { env: baseEnv });
      expect(cached?.version).toBe("1.3.0");
      // 1.2.0 is retained inside the concurrent-reader grace window, then pruned once aged past grace
      const versionsDir = join(cached!.pkgDir, "../../../..");
      expect(readdirSync(versionsDir).sort()).toEqual(["1.2.0", "1.3.0"]);
      const oldTime = new Date(Date.now() - 20 * 60 * 1000);
      utimesSync(join(versionsDir, "1.2.0"), oldTime, oldTime);
      // A strictly newer sibling (e.g. from a concurrent install) must never be pruned
      mkdirSync(join(versionsDir, "1.4.0"), { recursive: true });
      utimesSync(join(versionsDir, "1.4.0"), oldTime, oldTime);
      pruneOldCacheVersions(versionsDir, "1.3.0");
      expect(readdirSync(versionsDir).sort()).toEqual(["1.3.0", "1.4.0"]);
      rmSync(join(versionsDir, "1.4.0"), { recursive: true, force: true });

      // Run 6: mid-flight deletion of cached version during fetch must not crash on deleted path
      const cap6 = captureSpawn();
      const res6 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["status"],
        env: baseEnv,
        fetchImpl: (async () => {
          rmSync(join(versionsDir, "1.3.0"), { recursive: true, force: true });
          throw new Error("timeout");
        }) as unknown as typeof fetch,
        spawnImpl: cap6.spawnImpl,
      });
      expect(res6).toEqual({ updated: false, latest: null });
      expect(cap6.invocations).toEqual([]);

      // Re-install 1.3.0 via explicit `update` on a project-local install
      const explicitUpdated = await runExplicitUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        env: baseEnv,
      });
      expect(explicitUpdated).toEqual({
        updated: true,
        previous: "1.0.0",
        latest: "1.3.0",
        location: "cache",
      });

      // Explicit `update` reports already up to date at 1.3.0
      const explicitUpToDate = await runExplicitUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        env: baseEnv,
      });
      expect(explicitUpToDate).toEqual({ updated: false, current: "1.3.0", latest: "1.3.0" });
      expect(existsSync(join(projectDir, "bun.lock"))).toBe(false);
    } finally {
      serverProc.kill();
      await serverProc.exited.catch(() => {});
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  test("hardens registry URLs, empty HOME cache disablement, and synchronous spawn throws", async () => {
    // Registry URL validation rejects non-HTTP(S) and shell metacharacters
    expect(resolveRegistry({ DISPOSABL_UPDATE_REGISTRY: "https://registry.example.com/" })).toBe(
      "https://registry.example.com",
    );
    expect(resolveRegistry({ DISPOSABL_UPDATE_REGISTRY: "file:///etc/passwd" })).toBe(
      "https://registry.npmjs.org",
    );
    expect(resolveRegistry({ DISPOSABL_UPDATE_REGISTRY: "https://evil.test/&calc" })).toBe(
      "https://registry.npmjs.org",
    );

    // Empty HOME without XDG_CACHE_HOME disables managed cache (never falls back to /tmp)
    expect(managedCacheBaseDir({ HOME: "" })).toBeNull();
    expect(managedCacheBaseDir({})).toBeNull();

    const tmp = mkdtempSync(join(tmpdir(), "dsp-harden-"));
    try {
      const proj = join(tmp, "app");
      const localEntry = join(proj, "node_modules/@disposabl/cli/dist/index.mjs");
      mkdirSync(join(proj, "node_modules/@disposabl/cli/dist"), { recursive: true });
      writeFileSync(join(proj, "package.json"), "{}");
      writeFileSync(localEntry, "#!/usr/bin/env node\n");

      // Local install with HOME="" fails open cleanly without touching /tmp
      const noHomeRes = await maybeSelfUpdate({
        pkg: { name: "@disposabl/cli", version: "1.0.0" },
        pkgDir: join(proj, "node_modules/@disposabl/cli"),
        entryPath: localEntry,
        bin: "disposabl",
        argv: ["status"],
        env: { HOME: "" },
        fetchImpl: (async () =>
          new Response(JSON.stringify({ version: "2.0.0" }))) as unknown as typeof fetch,
      });
      expect(noHomeRes).toEqual({ updated: false });

      // Synchronous spawnSync throw (e.g. Windows EINVAL on .cmd) fails open instead of crashing
      let errOut = "";
      const throwingSpawn = (() => {
        const e: any = new Error("spawnSync npm.cmd EINVAL");
        e.code = "EINVAL";
        throw e;
      }) as unknown as typeof spawnSync;
      const globalFailOpen = await maybeSelfUpdate({
        pkg: { name: "@disposabl/cli", version: "1.0.0" },
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        argv: ["status"],
        env: {},
        fetchImpl: (async () =>
          new Response(JSON.stringify({ version: "2.0.0" }))) as unknown as typeof fetch,
        spawnImpl: throwingSpawn,
        stderr: {
          write: (s: string) => {
            errOut += s;
          },
        } as any,
      });
      expect(globalFailOpen).toEqual({ updated: false });
      expect(errOut).toContain("Auto-update failed");

      let ephErr = "";
      const ephFailOpen = await maybeSelfUpdate({
        pkg: { name: "@disposabl/cli", version: "1.0.0" },
        pkgDir: "/Users/me/.npm/_npx/123/node_modules/@disposabl/cli",
        entryPath: "/Users/me/.npm/_npx/123/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        argv: ["status"],
        env: {},
        fetchImpl: (async () =>
          new Response(JSON.stringify({ version: "2.0.0" }))) as unknown as typeof fetch,
        spawnImpl: throwingSpawn,
        stderr: {
          write: (s: string) => {
            ephErr += s;
          },
        } as any,
      });
      expect(ephFailOpen).toEqual({ updated: false });
      expect(ephErr).toContain("Auto-update skipped");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("semver.mjs executes its CLI entrypoint when invoked through a symlinked node_modules path", () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-semver-sym-"));
    try {
      const repoDir = join(tmp, "repo");
      mkdirSync(join(repoDir, "node_modules/@disposabl"), { recursive: true });
      const kitDir = join(import.meta.dir, "..");
      symlinkSync(kitDir, join(repoDir, "node_modules/@disposabl/kit"));
      writeFileSync(
        join(repoDir, "package.json"),
        JSON.stringify({ name: "demo", version: "1.0.0" }),
      );
      const git = (args: string[]) => {
        const r = spawnSync("git", args, {
          cwd: repoDir,
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
          },
          encoding: "utf8",
        });
        if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
      };
      git(["init", "-q"]);
      git(["add", "package.json"]);
      git(["commit", "-q", "-m", "feat(cli): initial release"]);

      const run = spawnSync("node", ["node_modules/@disposabl/kit/scripts/semver.mjs"], {
        cwd: repoDir,
        input: "",
        encoding: "utf8",
      });
      expect(run.status).toBe(0);
      expect(run.stdout.trim()).toBe("v1.0.0");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
