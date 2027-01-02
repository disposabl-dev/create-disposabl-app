import { describe, expect, test } from "bun:test";
import { spawnSync, type spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isWorkspaceCheckout } from "../cli/auth.mjs";
import { extractGlobalFlags } from "../cli/commands.mjs";
import {
  BG_UPDATE_ARG,
  detectInstaller,
  findCachedInstall,
  managedCacheBaseDir,
  maybeSelfUpdate,
  pruneOldCacheVersions,
  readUpdateState,
  resolveRegistry,
  resolveUpdateCheckIntervalMs,
  runBackgroundUpdate,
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

async function startMockRegistry(
  workDir: string,
  { pkgName, binName }: { pkgName: string; binName: string },
) {
  const tgz120 = makeTgzPackage(workDir, { name: pkgName, version: "1.2.0", binName });
  const tgz130 = makeTgzPackage(workDir, { name: pkgName, version: "1.3.0", binName });
  const regScript = join(workDir, "mock-registry.ts");
  const tgz120Path = join(workDir, "1.2.0.tgz");
  const tgz130Path = join(workDir, "1.3.0.tgz");
  const stateFile = join(workDir, "registry-state.json");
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
  const stop = async () => {
    serverProc.kill();
    await serverProc.exited.catch(() => {});
  };
  return { registry: `http://127.0.0.1:${port}`, readState, setLatest, stop };
}

function captureReexecSpawn() {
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
}

function captureBgSpawns() {
  const calls: Array<{
    cmd: string;
    args: string[];
    opts: any;
    unreffed: boolean;
  }> = [];
  const spawnBackgroundImpl = ((cmd: string, args: string[], opts: any) => {
    const rec = { cmd, args, opts, unreffed: false };
    calls.push(rec);
    return {
      on() {},
      unref() {
        rec.unreffed = true;
      },
    };
  }) as unknown as typeof spawn;
  return { calls, spawnBackgroundImpl };
}

function cacheRootFor(pkgName: string, registry: string, env: Record<string, string>) {
  const base = managedCacheBaseDir(env)!;
  const safeName = pkgName.replace(/[^a-zA-Z0-9._-]+/g, "_");
  const regHash = createHash("sha256").update(registry).digest("hex").slice(0, 12);
  return join(base, `${safeName}-${regHash}`);
}

describe("CLI zero-latency background self-update and managed cache", () => {
  test("detectInstaller separates global managers, ephemeral runners, managed cache, and project-local node_modules", () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-detect-"));
    try {
      const proj = join(tmp, "my-app");
      const localEntry = join(proj, "node_modules/@disposabl/cli/dist/index.mjs");
      mkdirSync(join(proj, "node_modules/@disposabl/cli/dist"), { recursive: true });
      writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "my-app", private: true }));
      writeFileSync(localEntry, "#!/usr/bin/env node\n");

      const localInst = detectInstaller(localEntry, { XDG_CACHE_HOME: join(tmp, "cache") });
      expect(localInst.mode).toBe("local");
      expect(localInst.local).toBe(true);

      const pnpmEntry = join(
        proj,
        "node_modules/.pnpm/@disposabl+cli@7.34.3/node_modules/@disposabl/cli/dist/index.mjs",
      );
      mkdirSync(
        join(proj, "node_modules/.pnpm/@disposabl+cli@7.34.3/node_modules/@disposabl/cli/dist"),
        { recursive: true },
      );
      writeFileSync(pnpmEntry, "#!/usr/bin/env node\n");
      expect(detectInstaller(pnpmEntry, { XDG_CACHE_HOME: join(tmp, "cache") }).mode).toBe("local");

      const bunGlobalRoot = join(tmp, "home/.bun/install/global");
      const bunEntry = join(bunGlobalRoot, "node_modules/@disposabl/cli/dist/index.mjs");
      mkdirSync(join(bunGlobalRoot, "node_modules/@disposabl/cli/dist"), { recursive: true });
      writeFileSync(join(bunGlobalRoot, "package.json"), JSON.stringify({ dependencies: {} }));
      writeFileSync(bunEntry, "#!/usr/bin/env node\n");
      const bunInst = detectInstaller(bunEntry, { XDG_CACHE_HOME: join(tmp, "cache") });
      expect(bunInst.mode).toBe("global");
      expect(bunInst.manager).toBe("bun");
      expect(bunInst.local).toBe(false);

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
        { recursive: true },
      );
      writeFileSync(cachedEntry, "#!/usr/bin/env node\n");
      const cacheInst = detectInstaller(cachedEntry, { XDG_CACHE_HOME: cacheHome });
      expect(cacheInst.mode).toBe("local");
      expect(cacheInst.manager).toBe("cache");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("isWorkspaceCheckout, shouldAutoUpdate opt-outs, silent --no-update, and interval clamping", () => {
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
      expect(
        shouldAutoUpdate({
          pkg: { name: "demo-cli", version: "1.0.0" },
          pkgDir: localUnscoped,
          flags: { noUpdate: true },
          env: {},
        }),
      ).toBe(false);
      expect(
        shouldAutoUpdate({
          pkg: { name: "demo-cli", version: "1.0.0" },
          pkgDir: localUnscoped,
          env: { DISPOSABL_NO_AUTO_UPDATE: "1" },
        }),
      ).toBe(false);
      expect(
        shouldAutoUpdate({
          pkg: { name: "demo-cli", version: "1.0.0" },
          pkgDir: localUnscoped,
          env: { CI: "true" },
        }),
      ).toBe(false);
      expect(
        shouldAutoUpdate({
          pkg: { name: "demo-cli", version: "1.0.0" },
          pkgDir: localUnscoped,
          env: { DISPOSABL_UPDATED: "1" },
        }),
      ).toBe(false);

      // --no-update remains silently accepted by extractGlobalFlags
      expect(extractGlobalFlags(["--no-update", "whoami"])).toEqual({
        origin: undefined,
        noUpdate: true,
        help: false,
        version: false,
        rest: ["whoami"],
      });

      // Interval clamping
      expect(resolveUpdateCheckIntervalMs({})).toBe(5 * 60 * 1000);
      expect(resolveUpdateCheckIntervalMs({ DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "0" })).toBe(0);
      expect(resolveUpdateCheckIntervalMs({ DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "-100" })).toBe(0);
      expect(resolveUpdateCheckIntervalMs({ DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "1234.9" })).toBe(
        1234,
      );
      expect(
        resolveUpdateCheckIntervalMs({ DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "not-a-num" }),
      ).toBe(5 * 60 * 1000);
      expect(resolveUpdateCheckIntervalMs({ DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "Infinity" })).toBe(
        5 * 60 * 1000,
      );
      expect(
        resolveUpdateCheckIntervalMs({
          DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "99999999999999999999",
        }),
      ).toBe(Number.MAX_SAFE_INTEGER);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("foreground maybeSelfUpdate makes zero blocking network calls and schedules detached unref'd background check", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-fg-zero-"));
    try {
      const cacheHome = join(tmp, "cache");
      const env = { XDG_CACHE_HOME: cacheHome };
      let foregroundFetches = 0;
      const forbidFetch = (async () => {
        foregroundFetches += 1;
        throw new Error("foreground must never fetch");
      }) as unknown as typeof fetch;

      const bg = captureBgSpawns();
      const res = await maybeSelfUpdate({
        pkg: { name: "@disposabl/cli", version: "1.0.0" },
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        argv: ["status"],
        env,
        fetchImpl: forbidFetch,
        spawnBackgroundImpl: bg.spawnBackgroundImpl,
      });

      expect(foregroundFetches).toBe(0);
      expect(res).toEqual({ updated: false, backgroundScheduled: true });
      expect(bg.calls).toHaveLength(1);
      expect(bg.calls[0].cmd).toBe(process.execPath);
      expect(bg.calls[0].args).toEqual([
        "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        BG_UPDATE_ARG,
      ]);
      expect(bg.calls[0].opts.detached).toBe(true);
      expect(bg.calls[0].opts.stdio).toBe("ignore");
      expect(bg.calls[0].opts.env.DISPOSABL_UPDATED).toBe("1");
      expect(bg.calls[0].opts.env.DISPOSABL_BG_UPDATE).toBe("1");
      expect(bg.calls[0].unreffed).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("project-local node_modules CLI stages updates in background and activates in 0ms on the next run", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-local-bg-"));
    const pkgName = "@disposabl/test-local-cli";
    const binName = "test-local-cli";
    const cacheHome = join(tmp, "cache");
    const projectDir = join(tmp, "generated-app");
    const localPkgDir = join(projectDir, "node_modules/@disposabl/test-local-cli");
    const localEntry = join(localPkgDir, "dist/index.mjs");
    const reg = await startMockRegistry(tmp, { pkgName, binName });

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

      const baseEnv: Record<string, string> = {
        PATH: process.env.PATH || "",
        HOME: tmp,
        XDG_CACHE_HOME: cacheHome,
        DISPOSABL_UPDATE_REGISTRY: reg.registry,
      };
      const pkg = { name: pkgName, version: "1.0.0" };
      const forbidFetch = (async () => {
        throw new Error("foreground must not call fetch");
      }) as unknown as typeof fetch;

      // Run 1 (cold cache): 0 foreground network calls, schedules background check, does not block
      const bg1 = captureBgSpawns();
      const res1 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["status"],
        env: baseEnv,
        fetchImpl: forbidFetch,
        spawnBackgroundImpl: bg1.spawnBackgroundImpl,
      });
      expect(res1).toEqual({ updated: false, backgroundScheduled: true });
      expect(bg1.calls).toHaveLength(1);
      expect(reg.readState().latestHits).toBe(0);
      expect(readFileSync(join(projectDir, "package.json"), "utf8")).toBe(projectPkgJson);

      // Background worker runs via maybeSelfUpdate intercept (even though DISPOSABL_UPDATED=1!)
      const nestedBg = captureBgSpawns();
      const bgWorkerRes = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: [BG_UPDATE_ARG],
        env: bg1.calls[0].opts.env,
        spawnBackgroundImpl: nestedBg.spawnBackgroundImpl,
      });
      expect(bgWorkerRes).toEqual({ updated: true, exitCode: 0, background: true });
      expect(nestedBg.calls).toHaveLength(0); // Fork-bomb guard
      expect(reg.readState().latestHits).toBe(1);
      expect(findCachedInstall(pkgName, binName, { env: baseEnv })?.version).toBe("1.2.0");

      const rootDir = cacheRootFor(pkgName, reg.registry, baseEnv);
      expect(existsSync(join(rootDir, "update.lock"))).toBe(false);
      const stateAfter1 = readUpdateState(pkgName, { env: baseEnv });
      expect(stateAfter1?.latest).toBe("1.2.0");
      if (process.platform !== "win32") {
        expect(statSync(join(rootDir, "update-state.json")).mode & 0o777).toBe(0o600);
      }

      // Run 2 (within 5m TTL): 0 network calls, 0 bg spawns, 0ms activation of cached 1.2.0!
      const bg2 = captureBgSpawns();
      const cap2 = captureReexecSpawn();
      const res2 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["whoami"],
        env: baseEnv,
        fetchImpl: forbidFetch,
        spawnImpl: cap2.spawnImpl,
        spawnBackgroundImpl: bg2.spawnBackgroundImpl,
      });
      expect(res2).toEqual({ updated: true, exitCode: 0, latest: "1.2.0" });
      expect(bg2.calls).toHaveLength(0);
      expect(reg.readState().latestHits).toBe(1);
      expect(JSON.parse(cap2.invocations[0].stdout)).toEqual({
        version: "1.2.0",
        argv: ["whoami"],
        updated: "1",
      });

      // Run 3 (cacheOnly --version/--help even when interval is 0): 0 bg spawns, activates cached 1.2.0
      const bg3 = captureBgSpawns();
      const cap3 = captureReexecSpawn();
      const res3 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["--version"],
        env: { ...baseEnv, DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "0" },
        cacheOnly: true,
        fetchImpl: forbidFetch,
        spawnImpl: cap3.spawnImpl,
        spawnBackgroundImpl: bg3.spawnBackgroundImpl,
      });
      expect(res3).toEqual({ updated: true, exitCode: 0, latest: "1.2.0" });
      expect(bg3.calls).toHaveLength(0);
      expect(JSON.parse(cap3.invocations[0].stdout).version).toBe("1.2.0");

      // Run 4 (registry ships 1.3.0, TTL expired): activates 1.2.0 immediately AND schedules bg check for 1.3.0
      reg.setLatest("1.3.0");
      const bg4 = captureBgSpawns();
      const cap4 = captureReexecSpawn();
      const res4 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["apps", "list"],
        env: { ...baseEnv, DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "0" },
        fetchImpl: forbidFetch,
        spawnImpl: cap4.spawnImpl,
        spawnBackgroundImpl: bg4.spawnBackgroundImpl,
      });
      expect(res4).toEqual({
        updated: true,
        exitCode: 0,
        latest: "1.2.0",
        backgroundScheduled: true,
      });
      expect(bg4.calls).toHaveLength(1);
      expect(JSON.parse(cap4.invocations[0].stdout).version).toBe("1.2.0");

      // Background worker stages 1.3.0 (once check interval elapses)
      const bgResult2 = await runBackgroundUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        env: { ...baseEnv, DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "0" },
      });
      expect(bgResult2).toEqual({
        updated: true,
        previous: "1.2.0",
        latest: "1.3.0",
        location: "cache",
      });
      expect(findCachedInstall(pkgName, binName, { env: baseEnv })?.version).toBe("1.3.0");

      // Run 5: activates 1.3.0 immediately in 0ms!
      const bg5 = captureBgSpawns();
      const cap5 = captureReexecSpawn();
      const res5 = await maybeSelfUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        argv: ["status"],
        env: baseEnv,
        fetchImpl: forbidFetch,
        spawnImpl: cap5.spawnImpl,
        spawnBackgroundImpl: bg5.spawnBackgroundImpl,
      });
      expect(res5).toEqual({ updated: true, exitCode: 0, latest: "1.3.0" });
      expect(bg5.calls).toHaveLength(0);
      expect(JSON.parse(cap5.invocations[0].stdout)).toEqual({
        version: "1.3.0",
        argv: ["status"],
        updated: "1",
      });

      // Prune grace window + never prune strictly newer sibling
      const cached = findCachedInstall(pkgName, binName, { env: baseEnv })!;
      const versionsDir = join(cached.pkgDir, "../../../..");
      expect(readdirSync(versionsDir).sort()).toEqual(["1.2.0", "1.3.0"]);
      const oldTime = new Date(Date.now() - 20 * 60 * 1000);
      utimesSync(join(versionsDir, "1.2.0"), oldTime, oldTime);
      mkdirSync(join(versionsDir, "1.4.0"), { recursive: true });
      utimesSync(join(versionsDir, "1.4.0"), oldTime, oldTime);
      pruneOldCacheVersions(versionsDir, "1.3.0");
      expect(readdirSync(versionsDir).sort()).toEqual(["1.3.0", "1.4.0"]);
      rmSync(join(versionsDir, "1.4.0"), { recursive: true, force: true });

      // Remove cached 1.3.0 -> explicit `update` installs synchronously in foreground
      rmSync(join(versionsDir, "1.3.0"), { recursive: true, force: true });
      let explicitErr = "";
      const explicitUpdated = await runExplicitUpdate({
        pkg,
        pkgDir: localPkgDir,
        entryPath: localEntry,
        bin: binName,
        env: baseEnv,
        stderr: {
          write: (s: string) => {
            explicitErr += s;
          },
        } as any,
      });
      expect(explicitUpdated).toEqual({
        updated: true,
        previous: "1.0.0",
        latest: "1.3.0",
        location: "cache",
      });
      expect(explicitErr).toContain(`Updating ${pkgName} 1.0.0 -> 1.3.0...`);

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
      await reg.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  test("end-to-end detached background child stages update and activates on next real CLI run", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-e2e-bg-"));
    const pkgName = "@disposabl/test-e2e-bg-cli";
    const binName = "test-e2e-bg-cli";
    const cacheHome = join(tmp, "cache");
    const projectDir = join(tmp, "app");
    const localPkgDir = join(projectDir, "node_modules/@disposabl/test-e2e-bg-cli");
    const localEntry = join(localPkgDir, "dist/index.mjs");
    const updateModulePath = join(import.meta.dir, "../cli/update.mjs");
    const reg = await startMockRegistry(tmp, { pkgName, binName });

    try {
      mkdirSync(join(localPkgDir, "dist"), { recursive: true });
      writeFileSync(
        join(projectDir, "package.json"),
        JSON.stringify({ name: "app", private: true }),
      );
      writeFileSync(
        join(localPkgDir, "package.json"),
        JSON.stringify({
          name: pkgName,
          version: "1.0.0",
          type: "module",
          bin: { [binName]: "./dist/index.mjs" },
        }),
      );
      writeFileSync(
        localEntry,
        `#!/usr/bin/env node
import { maybeSelfUpdate } from ${JSON.stringify(updateModulePath)};
const u = await maybeSelfUpdate({
  pkg: { name: ${JSON.stringify(pkgName)}, version: "1.0.0" },
  pkgDir: ${JSON.stringify(localPkgDir)},
  entryPath: ${JSON.stringify(localEntry)},
  bin: ${JSON.stringify(binName)},
  argv: process.argv.slice(2),
});
if (u.updated) process.exit(u.exitCode ?? 0);
console.log(JSON.stringify({ version: "1.0.0", argv: process.argv.slice(2), updated: process.env.DISPOSABL_UPDATED || "" }));
`,
      );
      chmodSync(localEntry, 0o755);

      const env = {
        PATH: process.env.PATH || "",
        HOME: tmp,
        XDG_CACHE_HOME: cacheHome,
        DISPOSABL_UPDATE_REGISTRY: reg.registry,
      };

      // Run 1: returns immediately on 1.0.0 while detached background child stages 1.2.0
      const run1 = spawnSync(process.execPath, [localEntry, "ping"], { env, encoding: "utf8" });
      expect(run1.status).toBe(0);
      expect(run1.stderr).toBe("");
      expect(JSON.parse(run1.stdout.trim())).toEqual({
        version: "1.0.0",
        argv: ["ping"],
        updated: "",
      });

      // Wait for real detached background worker to finish staging 1.2.0
      const deadline = Date.now() + 15_000;
      let staged = findCachedInstall(pkgName, binName, { env });
      while (!staged && Date.now() < deadline) {
        await Bun.sleep(100);
        staged = findCachedInstall(pkgName, binName, { env });
      }
      expect(staged?.version).toBe("1.2.0");

      // Run 2: activates 1.2.0 immediately in 0ms!
      const run2 = spawnSync(process.execPath, [localEntry, "ping"], { env, encoding: "utf8" });
      expect(run2.status).toBe(0);
      expect(run2.stderr).toBe("");
      expect(JSON.parse(run2.stdout.trim())).toEqual({
        version: "1.2.0",
        argv: ["ping"],
        updated: "1",
      });
    } finally {
      await reg.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  test("runCliMain handles --__disposabl-bg-update cleanly, omits --no-update from help, and still accepts --no-update silently", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-cli-main-bg-"));
    const pkgName = "@disposabl/test-main-cli";
    const binName = "test-main-cli";
    const cacheHome = join(tmp, "cache");
    const projectDir = join(tmp, "app");
    const localPkgDir = join(projectDir, "node_modules/@disposabl/test-main-cli");
    const localEntry = join(localPkgDir, "dist/index.mjs");
    const cliIndexPath = join(import.meta.dir, "../cli/index.mjs");
    const reg = await startMockRegistry(tmp, { pkgName, binName });

    try {
      mkdirSync(join(localPkgDir, "dist"), { recursive: true });
      writeFileSync(
        join(projectDir, "package.json"),
        JSON.stringify({ name: "app", private: true }),
      );
      writeFileSync(
        join(localPkgDir, "package.json"),
        JSON.stringify({
          name: pkgName,
          version: "1.0.0",
          type: "module",
          bin: { [binName]: "./dist/index.mjs" },
        }),
      );
      writeFileSync(
        join(localPkgDir, "platforms.generated.json"),
        JSON.stringify({
          app: { name: "Test Main", scheme: "test-main" },
          cli: { name: "Test Main", bin: binName, scheme: "test-main" },
          operations: [],
        }),
      );
      writeFileSync(
        localEntry,
        `#!/usr/bin/env node\nimport { runCliMain } from ${JSON.stringify(cliIndexPath)};\nawait runCliMain(import.meta.url);\n`,
      );
      chmodSync(localEntry, 0o755);

      const env = {
        PATH: process.env.PATH || "",
        HOME: tmp,
        XDG_CACHE_HOME: cacheHome,
        DISPOSABL_UPDATE_REGISTRY: reg.registry,
      };

      // Root --help does not advertise --no-update clutter, and --no-update still works silently
      const helpRun = spawnSync(process.execPath, [localEntry, "--help"], {
        env,
        encoding: "utf8",
      });
      expect(helpRun.status).toBe(0);
      expect(helpRun.stdout).toContain("Test Main CLI (1.0.0)");
      expect(helpRun.stdout).not.toContain("--no-update");
      expect(reg.readState().latestHits).toBe(0);

      const noUpdateRun = spawnSync(process.execPath, [localEntry, "--no-update", "--version"], {
        env,
        encoding: "utf8",
      });
      expect(noUpdateRun.status).toBe(0);
      expect(noUpdateRun.stdout.trim()).toBe("1.0.0");

      // Background worker invocation through runCliMain exits 0 silently and stages 1.2.0
      const bgRun = spawnSync(process.execPath, [localEntry, BG_UPDATE_ARG], {
        env: { ...env, DISPOSABL_UPDATED: "1", DISPOSABL_BG_UPDATE: "1" },
        encoding: "utf8",
      });
      expect(bgRun.status).toBe(0);
      expect(bgRun.stdout).toBe("");
      expect(bgRun.stderr).toBe("");
      expect(findCachedInstall(pkgName, binName, { env })?.version).toBe("1.2.0");

      // Subsequent --version delegates to cached 1.2.0 in 0ms
      const verRun = spawnSync(process.execPath, [localEntry, "--version"], {
        env,
        encoding: "utf8",
      });
      expect(verRun.status).toBe(0);
      expect(JSON.parse(verRun.stdout.trim())).toEqual({
        version: "1.2.0",
        argv: ["--version"],
        updated: "1",
      });
    } finally {
      await reg.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  test("TTL gating retries when state.latest is newer than effectiveVersion and not yet installed", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-ttl-"));
    try {
      const cacheHome = join(tmp, "cache");
      const registry = "https://registry.npmjs.org";
      const pkg = { name: "@disposabl/cli", version: "1.0.0" };
      const env = { XDG_CACHE_HOME: cacheHome };
      const rootDir = cacheRootFor(pkg.name, registry, env);
      mkdirSync(rootDir, { recursive: true, mode: 0o700 });

      // Case 1: Fresh state says latest === 1.0.0 -> do NOT spawn background check
      writeFileSync(
        join(rootDir, "update-state.json"),
        JSON.stringify({ checkedAt: Date.now(), latest: "1.0.0" }),
      );
      const bgFresh = captureBgSpawns();
      const r1 = await maybeSelfUpdate({
        pkg,
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        argv: ["status"],
        env,
        spawnBackgroundImpl: bgFresh.spawnBackgroundImpl,
      });
      expect(r1).toEqual({ updated: false });
      expect(bgFresh.calls).toHaveLength(0);

      // Case 2: Fresh state says latest === 1.2.0 (newer than 1.0.0 and not yet installed) -> trigger retry!
      writeFileSync(
        join(rootDir, "update-state.json"),
        JSON.stringify({ checkedAt: Date.now(), latest: "1.2.0" }),
      );
      const bgPending = captureBgSpawns();
      const r2 = await maybeSelfUpdate({
        pkg,
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        argv: ["status"],
        env,
        spawnBackgroundImpl: bgPending.spawnBackgroundImpl,
      });
      expect(r2).toEqual({ updated: false, backgroundScheduled: true });
      expect(bgPending.calls).toHaveLength(1);

      // Case 3: Expired state (> 5 min) -> trigger check
      writeFileSync(
        join(rootDir, "update-state.json"),
        JSON.stringify({ checkedAt: Date.now() - 6 * 60 * 1000, latest: "1.0.0" }),
      );
      const bgExpired = captureBgSpawns();
      const r3 = await maybeSelfUpdate({
        pkg,
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        argv: ["status"],
        env,
        spawnBackgroundImpl: bgExpired.spawnBackgroundImpl,
      });
      expect(r3).toEqual({ updated: false, backgroundScheduled: true });
      expect(bgExpired.calls).toHaveLength(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("lockfile concurrency guard prevents duplicate background work and clears stale locks", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-lock-"));
    try {
      const cacheHome = join(tmp, "cache");
      const registry = "https://registry.npmjs.org";
      const pkg = { name: "@disposabl/cli", version: "1.0.0" };
      const env = { XDG_CACHE_HOME: cacheHome };
      const rootDir = cacheRootFor(pkg.name, registry, env);
      mkdirSync(rootDir, { recursive: true, mode: 0o700 });
      const lockPath = join(rootDir, "update.lock");

      // Active fresh lock prevents both foreground spawning and background execution
      writeFileSync(lockPath, "99999:active\n", { mode: 0o600 });
      let fetchCount = 0;
      const countingFetch = (async () => {
        fetchCount += 1;
        return new Response(JSON.stringify({ version: "1.0.0" }), { status: 200 });
      }) as unknown as typeof fetch;

      const bgWhileLocked = captureBgSpawns();
      const fgLocked = await maybeSelfUpdate({
        pkg,
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        argv: ["status"],
        env,
        spawnBackgroundImpl: bgWhileLocked.spawnBackgroundImpl,
      });
      expect(fgLocked).toEqual({ updated: false });
      expect(bgWhileLocked.calls).toHaveLength(0);

      const bgLocked = await runBackgroundUpdate({
        pkg,
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        env,
        fetchImpl: countingFetch,
      });
      expect(bgLocked).toEqual({ updated: false, skipped: "locked" });
      expect(fetchCount).toBe(0);
      expect(existsSync(lockPath)).toBe(true); // Did not delete another process's active lock

      // Stale lock (> 5 min old) is cleared atomically and cleaned up in finally
      const old = new Date(Date.now() - 10 * 60 * 1000);
      utimesSync(lockPath, old, old);
      const bgRecovered = await runBackgroundUpdate({
        pkg,
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        env,
        fetchImpl: countingFetch,
      });
      expect(bgRecovered).toEqual({ updated: false, latest: "1.0.0" });
      expect(fetchCount).toBe(1);
      expect(existsSync(lockPath)).toBe(false);

      // Queued worker running immediately after fresh state is skipped inside the lock (0 extra fetches)
      const queuedFresh = await runBackgroundUpdate({
        pkg,
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        env,
        fetchImpl: countingFetch,
      });
      expect(queuedFresh).toEqual({ updated: false, skipped: "fresh", latest: "1.0.0" });
      expect(fetchCount).toBe(1);

      // Simultaneous concurrent runBackgroundUpdate calls (when TTL elapsed): only one wins the lock
      let slowFetchHits = 0;
      const slowFetch = (async () => {
        slowFetchHits += 1;
        await Bun.sleep(50);
        return new Response(JSON.stringify({ version: "1.0.0" }), { status: 200 });
      }) as unknown as typeof fetch;
      const [c1, c2] = await Promise.all([
        runBackgroundUpdate({
          pkg,
          pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
          entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
          bin: "disposabl",
          env: { ...env, DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "0" },
          fetchImpl: slowFetch,
        }),
        runBackgroundUpdate({
          pkg,
          pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
          entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
          bin: "disposabl",
          env: { ...env, DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "0" },
          fetchImpl: slowFetch,
        }),
      ]);
      expect(slowFetchHits).toBe(1);
      expect([c1, c2].filter((r) => r.skipped === "locked")).toHaveLength(1);
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("ephemeral (bunx/npx) installs stage into managed cache in background and activate in 0ms next run", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-eph-bg-"));
    const pkgName = "@disposabl/test-eph-cli";
    const binName = "test-eph-cli";
    const cacheHome = join(tmp, "cache");
    const ephPkgDir = join(tmp, ".npm/_npx/hash123/node_modules/@disposabl/test-eph-cli");
    const ephEntry = join(ephPkgDir, "dist/index.mjs");
    const reg = await startMockRegistry(tmp, { pkgName, binName });

    try {
      mkdirSync(join(ephPkgDir, "dist"), { recursive: true });
      writeFileSync(
        join(ephPkgDir, "package.json"),
        JSON.stringify({ name: pkgName, version: "1.0.0", bin: { [binName]: "./dist/index.mjs" } }),
      );
      writeFileSync(ephEntry, "#!/usr/bin/env node\nconsole.log('eph-1.0.0');\n");

      const env: Record<string, string> = {
        PATH: process.env.PATH || "",
        HOME: tmp,
        XDG_CACHE_HOME: cacheHome,
        DISPOSABL_UPDATE_REGISTRY: reg.registry,
      };
      const pkg = { name: pkgName, version: "1.0.0" };

      // Run 1: foreground does not block or run npx --yes; triggers bg staging
      const bg = captureBgSpawns();
      const res1 = await maybeSelfUpdate({
        pkg,
        pkgDir: ephPkgDir,
        entryPath: ephEntry,
        bin: binName,
        argv: ["whoami"],
        env,
        spawnBackgroundImpl: bg.spawnBackgroundImpl,
      });
      expect(res1).toEqual({ updated: false, backgroundScheduled: true });
      expect(bg.calls).toHaveLength(1);

      // Background worker stages 1.2.0 into managed cache
      const staged = await runBackgroundUpdate({
        pkg,
        pkgDir: ephPkgDir,
        entryPath: ephEntry,
        bin: binName,
        env,
      });
      expect(staged).toEqual({
        updated: true,
        previous: "1.0.0",
        latest: "1.2.0",
        location: "cache",
      });

      // Run 2: activates cached 1.2.0 directly via process.execPath in 0ms!
      const cap = captureReexecSpawn();
      const bg2 = captureBgSpawns();
      const res2 = await maybeSelfUpdate({
        pkg,
        pkgDir: ephPkgDir,
        entryPath: ephEntry,
        bin: binName,
        argv: ["whoami"],
        env,
        spawnImpl: cap.spawnImpl,
        spawnBackgroundImpl: bg2.spawnBackgroundImpl,
      });
      expect(res2).toEqual({ updated: true, exitCode: 0, latest: "1.2.0" });
      expect(bg2.calls).toHaveLength(0);
      expect(cap.invocations[0].cmd).toBe(process.execPath);
      expect(JSON.parse(cap.invocations[0].stdout)).toEqual({
        version: "1.2.0",
        argv: ["whoami"],
        updated: "1",
      });
    } finally {
      await reg.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  test("global install and DISPOSABL_UPDATE_COMMAND run installer silently in background and fail open offline", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-global-bg-"));
    try {
      const cacheHome = join(tmp, "cache");
      const env = { XDG_CACHE_HOME: cacheHome };
      const pkg = { name: "@disposabl/cli", version: "1.0.0" };
      const pkgDir = "/usr/local/lib/node_modules/@disposabl/cli";
      const entryPath = "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs";

      // Global background install succeeds silently with DISPOSABL_UPDATED=1 and no DISPOSABL_BG_UPDATE
      const installerCalls: Array<{ cmd: string; args: string[]; opts: any }> = [];
      const mockSpawn = ((cmd: string, args: string[], opts: any) => {
        installerCalls.push({ cmd, args, opts });
        return { status: 0, signal: null, stdout: "", stderr: "" };
      }) as unknown as typeof spawnSync;

      const okRes = await runBackgroundUpdate({
        pkg,
        pkgDir,
        entryPath,
        bin: "disposabl",
        env: { ...env, DISPOSABL_BG_UPDATE: "1", DISPOSABL_UPDATED: "1" },
        fetchImpl: (async () =>
          new Response(JSON.stringify({ version: "2.0.0" }), {
            status: 200,
          })) as unknown as typeof fetch,
        spawnImpl: mockSpawn,
      });
      expect(okRes).toEqual({
        updated: true,
        previous: "1.0.0",
        latest: "2.0.0",
        location: "global",
      });
      expect(installerCalls).toHaveLength(1);
      expect(installerCalls[0].args).toContain("@disposabl/cli@2.0.0");
      expect(installerCalls[0].opts.env.DISPOSABL_UPDATED).toBe("1");
      expect(installerCalls[0].opts.env.DISPOSABL_BG_UPDATE).toBeUndefined();
      expect(installerCalls[0].opts.timeout).toBe(240_000);
      expect(readUpdateState(pkg.name, { env })?.latest).toBe("2.0.0");
      expect(readUpdateState(pkg.name, { env })?.failedAt).toBeUndefined();

      // Offline network failure fails open silently and records checkedAt with latest: null
      const offlineRes = await runBackgroundUpdate({
        pkg,
        pkgDir,
        entryPath,
        bin: "disposabl",
        env: { ...env, DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "0" },
        fetchImpl: (async () => {
          throw new Error("ENOTFOUND");
        }) as unknown as typeof fetch,
        spawnImpl: mockSpawn,
      });
      expect(offlineRes).toEqual({ updated: false, latest: null });
      expect(readUpdateState(pkg.name, { env })?.latest).toBeNull();

      // Installer throwing synchronously fails open silently, releases lock, and backs off for intervalMs
      const throwingSpawn = (() => {
        const e: any = new Error("spawnSync npm.cmd EINVAL");
        e.code = "EINVAL";
        throw e;
      }) as unknown as typeof spawnSync;
      const failOpenRes = await runBackgroundUpdate({
        pkg,
        pkgDir,
        entryPath,
        bin: "disposabl",
        env: { ...env, DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "0" },
        fetchImpl: (async () =>
          new Response(JSON.stringify({ version: "2.0.0" }), {
            status: 200,
          })) as unknown as typeof fetch,
        spawnImpl: throwingSpawn,
      });
      expect(failOpenRes).toEqual({ updated: false, latest: "2.0.0" });
      const failedState = readUpdateState(pkg.name, { env });
      expect(typeof failedState?.failedAt).toBe("number");
      expect(failedState?.checkedAt).toBe(failedState?.failedAt);
      expect(
        existsSync(join(cacheRootFor(pkg.name, "https://registry.npmjs.org", env), "update.lock")),
      ).toBe(false);

      // Foreground run and queued worker both respect failedAt backoff within intervalMs
      const backoffBg = captureBgSpawns();
      const fgDuringBackoff = await maybeSelfUpdate({
        pkg,
        pkgDir,
        entryPath,
        bin: "disposabl",
        argv: ["whoami"],
        env,
        spawnBackgroundImpl: backoffBg.spawnBackgroundImpl,
      });
      expect(fgDuringBackoff).toEqual({ updated: false });
      expect(backoffBg.calls).toHaveLength(0);

      let queuedRetryFetches = 0;
      const queuedRetry = await runBackgroundUpdate({
        pkg,
        pkgDir,
        entryPath,
        bin: "disposabl",
        env,
        fetchImpl: (async () => {
          queuedRetryFetches += 1;
          return new Response(JSON.stringify({ version: "2.0.0" }), { status: 200 });
        }) as unknown as typeof fetch,
        spawnImpl: throwingSpawn,
      });
      expect(queuedRetry).toEqual({ updated: false, skipped: "fresh", latest: "2.0.0" });
      expect(queuedRetryFetches).toBe(0);

      // DISPOSABL_UPDATE_COMMAND override invokes custom command in background (once interval elapses) and clears failedAt
      const customCalls: Array<{ cmd: string; args: string[] }> = [];
      const customRes = await runBackgroundUpdate({
        pkg,
        pkgDir,
        entryPath,
        bin: "disposabl",
        env: {
          ...env,
          DISPOSABL_UPDATE_CHECK_INTERVAL_MS: "0",
          DISPOSABL_UPDATE_COMMAND: JSON.stringify(["/bin/custom-up", "--quiet"]),
        },
        fetchImpl: (async () =>
          new Response(JSON.stringify({ version: "2.1.0" }), {
            status: 200,
          })) as unknown as typeof fetch,
        spawnImpl: ((cmd: string, args: string[]) => {
          customCalls.push({ cmd, args });
          return { status: 0, signal: null, stdout: "", stderr: "" };
        }) as unknown as typeof spawnSync,
      });
      expect(customRes).toEqual({
        updated: true,
        previous: "1.0.0",
        latest: "2.1.0",
        location: "global",
      });
      expect(readUpdateState(pkg.name, { env })?.failedAt).toBeUndefined();
      expect(customCalls).toEqual([
        { cmd: "/bin/custom-up", args: ["--quiet", "@disposabl/cli@2.1.0"] },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("fork-bomb prevention and opt-out flags disable background checks and installs", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-guard-"));
    try {
      const env = { XDG_CACHE_HOME: join(tmp, "cache") };
      const common = {
        pkg: { name: "@disposabl/cli", version: "1.0.0" },
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        argv: ["status"],
      };

      // DISPOSABL_UPDATED=1 stops normal foreground run from spawning another child
      const bg1 = captureBgSpawns();
      const r1 = await maybeSelfUpdate({
        ...common,
        env: { ...env, DISPOSABL_UPDATED: "1" },
        spawnBackgroundImpl: bg1.spawnBackgroundImpl,
      });
      expect(r1).toEqual({ updated: false });
      expect(bg1.calls).toHaveLength(0);

      // --no-update / DISPOSABL_NO_AUTO_UPDATE / CI disable both foreground and background worker
      for (const override of [
        { flags: { noUpdate: true }, env },
        { flags: {}, env: { ...env, DISPOSABL_NO_AUTO_UPDATE: "1" } },
        { flags: {}, env: { ...env, CI: "true" } },
      ]) {
        const bg = captureBgSpawns();
        const fg = await maybeSelfUpdate({
          ...common,
          ...override,
          spawnBackgroundImpl: bg.spawnBackgroundImpl,
        });
        expect(fg).toEqual({ updated: false });
        expect(bg.calls).toHaveLength(0);

        let fetched = false;
        const worker = await runBackgroundUpdate({
          ...common,
          ...override,
          fetchImpl: (async () => {
            fetched = true;
            return new Response(JSON.stringify({ version: "2.0.0" }), { status: 200 });
          }) as unknown as typeof fetch,
        });
        expect(worker).toEqual({ updated: false, skipped: "disabled" });
        expect(fetched).toBe(false);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("hardens registry URLs, empty HOME cache disablement, corrupted state, and synchronous spawn throws", async () => {
    expect(resolveRegistry({ DISPOSABL_UPDATE_REGISTRY: "https://registry.example.com/" })).toBe(
      "https://registry.example.com",
    );
    expect(resolveRegistry({ DISPOSABL_UPDATE_REGISTRY: "file:///etc/passwd" })).toBe(
      "https://registry.npmjs.org",
    );
    expect(resolveRegistry({ DISPOSABL_UPDATE_REGISTRY: "https://evil.test/&calc" })).toBe(
      "https://registry.npmjs.org",
    );

    expect(managedCacheBaseDir({ HOME: "" })).toBeNull();
    expect(managedCacheBaseDir({})).toBeNull();

    const tmp = mkdtempSync(join(tmpdir(), "dsp-harden-"));
    try {
      const proj = join(tmp, "app");
      const localEntry = join(proj, "node_modules/@disposabl/cli/dist/index.mjs");
      mkdirSync(join(proj, "node_modules/@disposabl/cli/dist"), { recursive: true });
      writeFileSync(join(proj, "package.json"), "{}");
      writeFileSync(localEntry, "#!/usr/bin/env node\n");

      // Empty HOME disables cache & background spawning cleanly without touching /tmp
      const bgNoHome = captureBgSpawns();
      const noHomeRes = await maybeSelfUpdate({
        pkg: { name: "@disposabl/cli", version: "1.0.0" },
        pkgDir: join(proj, "node_modules/@disposabl/cli"),
        entryPath: localEntry,
        bin: "disposabl",
        argv: ["status"],
        env: { HOME: "" },
        spawnBackgroundImpl: bgNoHome.spawnBackgroundImpl,
      });
      expect(noHomeRes).toEqual({ updated: false });
      expect(bgNoHome.calls).toHaveLength(0);

      // Corrupted or malicious update-state.json fails open safely (treated as stale)
      const cacheHome = join(tmp, "cache");
      const env = { XDG_CACHE_HOME: cacheHome };
      const rootDir = cacheRootFor("@disposabl/cli", "https://registry.npmjs.org", env);
      mkdirSync(rootDir, { recursive: true, mode: 0o700 });
      writeFileSync(join(rootDir, "update-state.json"), "{corrupt json");
      expect(readUpdateState("@disposabl/cli", { env })).toBeNull();
      writeFileSync(
        join(rootDir, "update-state.json"),
        JSON.stringify({ checkedAt: Date.now(), latest: "../../etc/passwd" }),
      );
      expect(readUpdateState("@disposabl/cli", { env })?.latest).toBeNull();

      // Synchronous spawnBackgroundImpl throw fails open cleanly
      const throwingBgSpawn = (() => {
        throw new Error("EACCES");
      }) as unknown as typeof spawn;
      const bgThrowRes = await maybeSelfUpdate({
        pkg: { name: "@disposabl/cli", version: "1.0.0" },
        pkgDir: "/usr/local/lib/node_modules/@disposabl/cli",
        entryPath: "/usr/local/lib/node_modules/@disposabl/cli/dist/index.mjs",
        bin: "disposabl",
        argv: ["status"],
        env: { XDG_CACHE_HOME: join(tmp, "cache2") },
        spawnBackgroundImpl: throwingBgSpawn,
      });
      expect(bgThrowRes).toEqual({ updated: false });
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
