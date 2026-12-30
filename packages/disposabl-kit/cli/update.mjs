import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { compareSemver as rawCompare, parseSemver } from "../scripts/_semver.mjs";
import { isWorkspaceCheckout } from "./auth.mjs";

const STALE_TMP_MS = 10 * 60 * 1000;
const CACHE_PRUNE_GRACE_MS = 10 * 60 * 1000;
const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const SHELL_META_RE = /[\r\n\0\s&|;<>^%!"'`$()]/;

const cmdName = (name) =>
  process.platform === "win32" && ["npm", "npx", "pnpm", "yarn"].includes(name)
    ? `${name}.cmd`
    : name;

const normalizePosix = (p) => String(p || "").replaceAll("\\", "/");

const isSafeSemver = (v) =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= 128 &&
  !/[\\/\s]|\.\./.test(v) &&
  Boolean(parseSemver(v));

const isSafePkgSpec = (spec) =>
  typeof spec === "string" && spec.length > 0 && !SHELL_META_RE.test(spec);

export function resolveRegistry(env = process.env) {
  const raw = (env.DISPOSABL_UPDATE_REGISTRY || env.npm_config_registry || DEFAULT_REGISTRY).trim();
  if (!raw || SHELL_META_RE.test(raw)) return DEFAULT_REGISTRY;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return DEFAULT_REGISTRY;
    if (u.search || u.hash) return DEFAULT_REGISTRY;
    return u.href.replace(/\/+$/, "");
  } catch {
    return DEFAULT_REGISTRY;
  }
}

const safeRealpath = (p) => {
  if (!p) return "";
  try {
    return existsSync(p) ? realpathSync(p) : p;
  } catch {
    return p;
  }
};

const isPathInside = (target, base) => {
  if (!target || !base) return false;
  const normTarget = normalizePosix(safeRealpath(target)).replace(/\/+$/, "");
  const normBase = normalizePosix(safeRealpath(base)).replace(/\/+$/, "");
  if (!normBase) return false;
  if (process.platform === "win32") {
    const lt = normTarget.toLowerCase();
    const lb = normBase.toLowerCase();
    return lt === lb || lt.startsWith(`${lb}/`);
  }
  return normTarget === normBase || normTarget.startsWith(`${normBase}/`);
};

const isTrustedOwnedDir = (dir) => {
  if (!existsSync(dir)) return true;
  if (typeof process.getuid !== "function") return true;
  try {
    const st = statSync(dir);
    return st.isDirectory() && st.uid === process.getuid() && (st.mode & 0o002) === 0;
  } catch {
    return false;
  }
};

export const managedCacheBaseDir = (env = process.env) => {
  const xdg = typeof env.XDG_CACHE_HOME === "string" ? env.XDG_CACHE_HOME.trim() : "";
  if (xdg) return join(xdg, "disposabl", "cli");
  const hasExplicitHome =
    env.HOME !== undefined || (process.platform === "win32" && env.USERPROFILE !== undefined);
  const envHome =
    typeof env.HOME === "string"
      ? env.HOME.trim()
      : process.platform === "win32" && typeof env.USERPROFILE === "string"
        ? env.USERPROFILE.trim()
        : "";
  const home = hasExplicitHome ? envHome : env === process.env ? homedir().trim() : "";
  if (!home) return null;
  return join(home, ".cache", "disposabl", "cli");
};

const managedCacheRoot = (pkgName, registry, env = process.env) => {
  const base = managedCacheBaseDir(env);
  if (!base) return null;
  const safeName = String(pkgName || "cli").replace(/[^a-zA-Z0-9._-]+/g, "_");
  const regHash = createHash("sha256").update(registry).digest("hex").slice(0, 12);
  return join(base, `${safeName}-${regHash}`);
};

function safeSpawn(spawnImpl, cmd, args, opts) {
  try {
    return spawnImpl(cmd, args, opts);
  } catch (error) {
    return { status: null, signal: null, stdout: "", stderr: "", error };
  }
}

function resolveWindowsNodeScript(relPath) {
  if (process.platform !== "win32") return null;
  const candidate = join(dirname(process.execPath), relPath);
  return existsSync(candidate) ? candidate : null;
}

const runInstaller = (inst, spec, env, spawnImpl) => {
  if (env.DISPOSABL_UPDATE_COMMAND) {
    const [cmd, ...args] = JSON.parse(env.DISPOSABL_UPDATE_COMMAND);
    return safeSpawn(spawnImpl, cmd, [...args, spec], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
  }
  const installArgs = inst.installArgs(spec);
  if (process.platform === "win32" && inst.manager === "npm") {
    const npmCli = resolveWindowsNodeScript("node_modules/npm/bin/npm-cli.js");
    if (npmCli) {
      return safeSpawn(spawnImpl, process.execPath, [npmCli, ...installArgs], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
      });
    }
  }
  const needsWinShell = process.platform === "win32" && inst.command.toLowerCase().endsWith(".cmd");
  if (needsWinShell && (!isSafePkgSpec(spec) || installArgs.some((a) => SHELL_META_RE.test(a)))) {
    return {
      status: null,
      signal: null,
      stdout: "",
      stderr: "",
      error: new Error("Refusing to pass unsafe installer arguments through Windows shell."),
    };
  }
  return safeSpawn(spawnImpl, inst.command, installArgs, {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    ...(needsWinShell ? { shell: true } : {}),
  });
};

const reexecChild = (cmd, args, childEnv, spawnImpl) => {
  if (process.platform === "win32" && String(cmd).toLowerCase().endsWith(".cmd")) {
    const lower = String(cmd).toLowerCase();
    if (lower === "npx.cmd") {
      const npxCli = resolveWindowsNodeScript("node_modules/npm/bin/npx-cli.js");
      if (npxCli) {
        return safeSpawn(spawnImpl, process.execPath, [npxCli, ...args], {
          env: childEnv,
          stdio: "inherit",
        });
      }
    }
    return {
      status: null,
      signal: null,
      stdout: "",
      stderr: "",
      error: new Error(`Cannot safely execute ${cmd} with user arguments on Windows.`),
    };
  }
  return safeSpawn(spawnImpl, cmd, args, { env: childEnv, stdio: "inherit" });
};

const childExitCode = (c) => (typeof c.status === "number" ? c.status : c.signal ? 1 : 0);

const touchDirBestEffort = (dir) => {
  try {
    const now = new Date();
    utimesSync(dir, now, now);
  } catch {}
};

function resolvePackageBinEntry(pkgDir, pkgJson, preferredBin) {
  let rel = null;
  if (typeof pkgJson?.bin === "string") {
    rel = pkgJson.bin;
  } else if (pkgJson?.bin && typeof pkgJson.bin === "object") {
    if (preferredBin && typeof pkgJson.bin[preferredBin] === "string") {
      rel = pkgJson.bin[preferredBin];
    } else {
      const entries = Object.values(pkgJson.bin).filter((v) => typeof v === "string");
      if (entries.length === 1) rel = entries[0];
    }
  }
  if (!rel) return null;
  const candidate = resolve(pkgDir, rel);
  if (!existsSync(candidate)) return null;
  try {
    const realDir = realpathSync(pkgDir);
    const realEntry = realpathSync(candidate);
    if (realEntry === realDir || realEntry.startsWith(`${realDir}${sep}`)) {
      return realEntry;
    }
  } catch {}
  return null;
}

function readInstalledVersionEntry(versionDir, pkgName, preferredBin) {
  const pkgDir = join(versionDir, "node_modules", ...String(pkgName).split("/"));
  const pkgPath = join(pkgDir, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const pkgJson = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (!isSafeSemver(pkgJson?.version)) return null;
    const entryPath = resolvePackageBinEntry(pkgDir, pkgJson, preferredBin);
    if (!entryPath) return null;
    return { version: pkgJson.version, entryPath, pkgDir, versionDir };
  } catch {
    return null;
  }
}

export function findCachedInstall(pkgName, preferredBin, { env = process.env } = {}) {
  const cacheRoot = managedCacheRoot(pkgName, resolveRegistry(env), env);
  if (!cacheRoot || !isTrustedOwnedDir(cacheRoot)) return null;
  const versionsDir = join(cacheRoot, "v");
  if (!existsSync(versionsDir) || !isTrustedOwnedDir(versionsDir)) return null;
  let entries;
  try {
    entries = readdirSync(versionsDir);
  } catch {
    return null;
  }
  const versions = entries.filter(isSafeSemver).sort((a, b) => compareSemver(b, a));
  for (const ver of versions) {
    const found = readInstalledVersionEntry(join(versionsDir, ver), pkgName, preferredBin);
    if (found && found.version === ver) return found;
  }
  return null;
}

export function pruneOldCacheVersions(versionsDir, keepVersion, graceMs = CACHE_PRUNE_GRACE_MS) {
  let entries;
  try {
    entries = readdirSync(versionsDir);
  } catch {
    return;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (entry === keepVersion) continue;
    // Never delete strictly newer versions if an older install finishes concurrently.
    if (
      isSafeSemver(entry) &&
      isSafeSemver(keepVersion) &&
      compareSemver(entry, keepVersion) >= 0
    ) {
      continue;
    }
    const full = join(versionsDir, entry);
    try {
      const ageMs = now - statSync(full).mtimeMs;
      const minAgeMs = entry.startsWith(".tmp-") ? STALE_TMP_MS : graceMs;
      if (ageMs < minAgeMs) continue;
    } catch {
      continue;
    }
    try {
      rmSync(full, { recursive: true, force: true });
    } catch {}
  }
}

function installIntoManagedCache({ pkgName, preferredBin, version, registry, env, spawnImpl }) {
  if (!isSafeSemver(version)) throw new Error(`Invalid target version "${version}".`);
  const cacheRoot = managedCacheRoot(pkgName, registry, env);
  if (!cacheRoot) throw new Error("No user cache directory available.");
  const versionsDir = join(cacheRoot, "v");
  mkdirSync(versionsDir, { recursive: true, mode: 0o700 });
  if (!isTrustedOwnedDir(cacheRoot) || !isTrustedOwnedDir(versionsDir)) {
    throw new Error("Cache directory ownership or permissions are not trusted.");
  }

  const targetDir = join(versionsDir, version);
  const existing = readInstalledVersionEntry(targetDir, pkgName, preferredBin);
  if (existing && existing.version === version) {
    touchDirBestEffort(targetDir);
    return existing;
  }

  const stagingDir = join(
    versionsDir,
    `.tmp-${version}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  const spec = `${pkgName}@${version}`;
  const explicitReg = registry;
  const installEnv = { ...env, npm_config_update_notifier: "false" };

  try {
    writeFileSync(
      join(stagingDir, "package.json"),
      JSON.stringify({ name: "disposabl-cli-cache", private: true }),
      { mode: 0o600 },
    );
    let result = safeSpawn(
      spawnImpl,
      cmdName("bun"),
      [
        "add",
        "--ignore-scripts",
        "--no-save",
        "--exact",
        ...(explicitReg ? [`--registry=${explicitReg}`] : []),
        spec,
      ],
      { cwd: stagingDir, env: installEnv, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" },
    );
    if (result.error?.code === "ENOENT") {
      const npmArgs = [
        "install",
        "--no-audit",
        "--no-fund",
        "--no-save",
        "--ignore-scripts",
        ...(explicitReg ? ["--registry", explicitReg] : []),
        spec,
      ];
      const npmCli = resolveWindowsNodeScript("node_modules/npm/bin/npm-cli.js");
      if (npmCli) {
        result = safeSpawn(spawnImpl, process.execPath, [npmCli, ...npmArgs], {
          cwd: stagingDir,
          env: installEnv,
          stdio: ["ignore", "pipe", "pipe"],
          encoding: "utf8",
        });
      } else {
        const needsWinShell = process.platform === "win32";
        if (needsWinShell && (!isSafePkgSpec(spec) || npmArgs.some((a) => SHELL_META_RE.test(a)))) {
          throw new Error("Refusing to pass unsafe npm arguments through Windows shell.");
        }
        result = safeSpawn(spawnImpl, cmdName("npm"), npmArgs, {
          cwd: stagingDir,
          env: installEnv,
          stdio: ["ignore", "pipe", "pipe"],
          encoding: "utf8",
          ...(needsWinShell ? { shell: true } : {}),
        });
      }
    }
    if (result.error || result.status !== 0) {
      throw new Error(result.error?.message || result.stderr?.trim() || `exit ${result.status}`);
    }
    const staged = readInstalledVersionEntry(stagingDir, pkgName, preferredBin);
    if (!staged || staged.version !== version) {
      throw new Error(`Installed ${spec} did not contain expected binary or version.`);
    }
    try {
      renameSync(stagingDir, targetDir);
    } catch {
      const raced = readInstalledVersionEntry(targetDir, pkgName, preferredBin);
      if (raced && raced.version === version) {
        touchDirBestEffort(targetDir);
        return raced;
      }
      rmSync(targetDir, { recursive: true, force: true });
      renameSync(stagingDir, targetDir);
    }
    touchDirBestEffort(targetDir);
    pruneOldCacheVersions(versionsDir, version);
    const committed = readInstalledVersionEntry(targetDir, pkgName, preferredBin);
    if (!committed || committed.version !== version) {
      throw new Error(`Committed ${spec} cache entry could not be verified.`);
    }
    return committed;
  } finally {
    if (existsSync(stagingDir)) {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {}
    }
  }
}

export const compareSemver = (a, b) => (parseSemver(a) && parseSemver(b) ? rawCompare(a, b) : 0);

export const shouldAutoUpdate = ({ pkg, pkgDir, env = process.env, flags = {} }) =>
  !(
    pkg.private ||
    flags.noUpdate ||
    env.DISPOSABL_UPDATED === "1" ||
    ["1", "true"].includes(env.DISPOSABL_NO_AUTO_UPDATE) ||
    ["1", "true"].includes(env.CI)
  ) && Boolean(env.DISPOSABL_FORCE_AUTO_UPDATE || !isWorkspaceCheckout(pkgDir));

export async function fetchLatestVersion(
  pkgName,
  { env = process.env, timeoutMs = 2_000, fetchImpl = globalThis.fetch } = {},
) {
  try {
    const res = await fetchImpl(`${resolveRegistry(env)}/${encodeURIComponent(pkgName)}/latest`, {
      headers: {
        Accept: "application/vnd.npm.install-v1+json, application/json",
        "Cache-Control": "no-cache",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = res.ok ? await res.json() : null;
    return isSafeSemver(data?.version) ? data.version : null;
  } catch {
    return null;
  }
}

export function detectInstaller(entryPath, env = process.env) {
  const resolved = safeRealpath(entryPath || "");
  const norm = normalizePosix(resolved);
  const customReg = env.DISPOSABL_UPDATE_REGISTRY ? resolveRegistry(env) : null;
  const reg = customReg ? ["--registry", customReg] : [];
  const bunReg = customReg ? [`--registry=${customReg}`] : [];

  // 1. Ephemeral npx / bunx invocations
  if (norm.includes("/_npx/") || norm.includes("/.npm/_npx/"))
    return {
      mode: "ephemeral",
      manager: "npx",
      ephemeral: true,
      local: false,
      command: cmdName("npx"),
      runArgs: (s, a) => ["--yes", ...reg, s, ...a],
    };
  if (norm.includes("/bunx-"))
    return {
      mode: "ephemeral",
      manager: "bunx",
      ephemeral: true,
      local: false,
      command: cmdName("bunx"),
      runArgs: (s, a) => [s, ...a],
    };

  // 2. Already executing from our managed user-level auto-update cache
  const cacheBase = managedCacheBaseDir(env);
  if (cacheBase && isPathInside(norm, cacheBase)) {
    return { mode: "local", manager: "cache", ephemeral: false, local: true };
  }

  // 3. Explicit global package manager roots (checked before project-local node_modules,
  //    because e.g. ~/.bun/install/global/ has its own package.json).
  if (
    norm.includes("/.bun/install/global/") ||
    norm.includes("/.bun/bin/") ||
    Boolean(env.BUN_INSTALL && isPathInside(norm, env.BUN_INSTALL))
  )
    return {
      mode: "global",
      manager: "bun",
      ephemeral: false,
      local: false,
      command: cmdName("bun"),
      installArgs: (s) => ["add", "-g", ...bunReg, s],
    };
  if (
    norm.includes("/pnpm/global/") ||
    norm.includes("/.local/share/pnpm/global/") ||
    norm.includes("/Library/pnpm/global/")
  )
    return {
      mode: "global",
      manager: "pnpm",
      ephemeral: false,
      local: false,
      command: cmdName("pnpm"),
      installArgs: (s) => ["add", "-g", ...reg, s],
    };
  if (norm.includes("/yarn/global/") || norm.includes("/.config/yarn/global/"))
    return {
      mode: "global",
      manager: "yarn",
      ephemeral: false,
      local: false,
      command: cmdName("yarn"),
      installArgs: (s) => ["global", "add", ...reg, s],
    };
  const isGlobalNpm =
    norm.includes("/lib/node_modules/") ||
    norm.includes("/AppData/Roaming/npm/node_modules/") ||
    norm.includes("/.volta/tools/image/packages/") ||
    Boolean(env.npm_config_prefix && isPathInside(norm, env.npm_config_prefix)) ||
    (process.platform === "win32" && isPathInside(norm, dirname(process.execPath)));
  if (isGlobalNpm)
    return {
      mode: "global",
      manager: "npm",
      ephemeral: false,
      local: false,
      command: cmdName("npm"),
      installArgs: (s) => ["install", "-g", ...reg, s],
    };

  // 4. Project-local node_modules (first /node_modules/ segment handles pnpm .pnpm too)
  const nmIdx = norm.indexOf("/node_modules/");
  if (nmIdx > 0) {
    const projectRoot = norm.slice(0, nmIdx);
    if (existsSync(join(projectRoot, "package.json"))) {
      return { mode: "local", manager: "local", ephemeral: false, local: true, projectRoot };
    }
  }

  // 5. Fallback for non-node_modules paths (standalone installs / test fixtures)
  if (norm.includes("/.bun/") || typeof globalThis.Bun !== "undefined")
    return {
      mode: "global",
      manager: "bun",
      ephemeral: false,
      local: false,
      command: cmdName("bun"),
      installArgs: (s) => ["add", "-g", ...bunReg, s],
    };
  if (norm.includes("/pnpm/"))
    return {
      mode: "global",
      manager: "pnpm",
      ephemeral: false,
      local: false,
      command: cmdName("pnpm"),
      installArgs: (s) => ["add", "-g", ...reg, s],
    };
  return {
    mode: "global",
    manager: "npm",
    ephemeral: false,
    local: false,
    command: cmdName("npm"),
    installArgs: (s) => ["install", "-g", ...reg, s],
  };
}

export async function maybeSelfUpdate({
  pkg,
  pkgDir,
  entryPath,
  bin,
  argv,
  env = process.env,
  flags = {},
  cacheOnly = false,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  stderr = process.stderr,
}) {
  if (!shouldAutoUpdate({ pkg, pkgDir, env, flags })) return { updated: false };
  const inst = detectInstaller(entryPath, env);
  const childEnv = { ...env, DISPOSABL_UPDATED: "1" };

  // Project-local node_modules installs self-update into a managed user cache so
  // the user's repository package.json and lockfile stay clean on every run.
  if (inst.local && !env.DISPOSABL_UPDATE_COMMAND) {
    if (!managedCacheBaseDir(env)) return { updated: false };

    const delegateToBestCache = () => {
      const fresh = findCachedInstall(pkg.name, bin, { env });
      if (
        !fresh ||
        compareSemver(fresh.version, pkg.version) <= 0 ||
        !existsSync(fresh.entryPath)
      ) {
        return null;
      }
      touchDirBestEffort(fresh.versionDir);
      const c = reexecChild(process.execPath, [fresh.entryPath, ...argv], childEnv, spawnImpl);
      return c.error ? null : { updated: true, exitCode: childExitCode(c), latest: fresh.version };
    };

    if (cacheOnly) {
      return delegateToBestCache() ?? { updated: false };
    }

    const cachedBefore = findCachedInstall(pkg.name, bin, { env });
    const effectiveVersion =
      cachedBefore && compareSemver(cachedBefore.version, pkg.version) > 0
        ? cachedBefore.version
        : pkg.version;

    const reg = resolveRegistry(env);
    const latest = await fetchLatestVersion(pkg.name, { env, fetchImpl });

    if (latest && compareSemver(latest, effectiveVersion) > 0) {
      stderr.write(`Updating ${pkg.name} ${effectiveVersion} -> ${latest}...\n`);
      try {
        const installed = installIntoManagedCache({
          pkgName: pkg.name,
          preferredBin: bin,
          version: latest,
          registry: reg,
          env,
          spawnImpl,
        });
        const c = env.DISPOSABL_UPDATE_REEXEC
          ? (() => {
              const [cmd, ...a] = JSON.parse(env.DISPOSABL_UPDATE_REEXEC);
              return reexecChild(cmd, [...a, ...argv], childEnv, spawnImpl);
            })()
          : reexecChild(process.execPath, [installed.entryPath, ...argv], childEnv, spawnImpl);
        if (!c.error) return { updated: true, exitCode: childExitCode(c), latest };
        stderr.write(`Updated to ${latest}, but restart failed (${c.error.message}).\n`);
        return { updated: false, latest };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        stderr.write(`Auto-update failed (${reason}). Continuing with ${effectiveVersion}.\n`);
      }
    }

    return delegateToBestCache() ?? { updated: false, latest };
  }

  if (cacheOnly) return { updated: false };

  // Global & ephemeral installs check npm on every run (no TTL cache)
  const latest = await fetchLatestVersion(pkg.name, { env, fetchImpl });
  if (!latest || compareSemver(latest, pkg.version) <= 0) return { updated: false, latest };

  const spec = `${pkg.name}@${latest}`;
  stderr.write(`Updating ${pkg.name} ${pkg.version} -> ${latest}...\n`);
  if (inst.ephemeral && !env.DISPOSABL_UPDATE_COMMAND) {
    const c = reexecChild(inst.command, inst.runArgs(spec, argv), childEnv, spawnImpl);
    return c.error
      ? (stderr.write(
          `Auto-update skipped (${c.error.message}). Continuing with ${pkg.version}.\n`,
        ),
        { updated: false })
      : { updated: true, exitCode: childExitCode(c), latest };
  }

  const r = runInstaller(inst, spec, env, spawnImpl);
  if (r.error || r.status !== 0) {
    stderr.write(
      `Auto-update failed (${r.error?.message || r.stderr?.trim() || `exit ${r.status}`}). Continuing with ${pkg.version}.\n`,
    );
    return { updated: false };
  }
  const c = env.DISPOSABL_UPDATE_REEXEC
    ? (() => {
        const [cmd, ...a] = JSON.parse(env.DISPOSABL_UPDATE_REEXEC);
        return reexecChild(cmd, [...a, ...argv], childEnv, spawnImpl);
      })()
    : entryPath && existsSync(entryPath)
      ? reexecChild(process.execPath, [entryPath, ...argv], childEnv, spawnImpl)
      : reexecChild(bin, argv, childEnv, spawnImpl);
  return c.error
    ? (stderr.write(`Updated to ${latest}, but restart failed (${c.error.message}).\n`),
      { updated: false })
    : { updated: true, exitCode: childExitCode(c), latest };
}

export async function runExplicitUpdate({
  pkg,
  pkgDir,
  entryPath,
  bin,
  env = process.env,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  stderr = process.stderr,
}) {
  if (pkg.private) return { updated: false, current: pkg.version, reason: "private-package" };
  if (!env.DISPOSABL_FORCE_AUTO_UPDATE && isWorkspaceCheckout(pkgDir))
    return { updated: false, current: pkg.version, reason: "local-workspace" };

  const inst = detectInstaller(entryPath, env);
  const cached = inst.local ? findCachedInstall(pkg.name, bin, { env }) : null;
  const current =
    cached && compareSemver(cached.version, pkg.version) > 0 ? cached.version : pkg.version;

  const latest = await fetchLatestVersion(pkg.name, { env, timeoutMs: 10_000, fetchImpl });
  if (!latest) throw new Error(`Could not check latest version of ${pkg.name}.`);
  if (compareSemver(latest, current) <= 0) return { updated: false, current, latest };

  const spec = `${pkg.name}@${latest}`;
  if (inst.local && !env.DISPOSABL_UPDATE_COMMAND) {
    if (!managedCacheBaseDir(env)) {
      return { updated: false, current, latest, reason: "no-cache-dir" };
    }
    stderr.write(`Updating ${pkg.name} ${current} -> ${latest}...\n`);
    installIntoManagedCache({
      pkgName: pkg.name,
      preferredBin: bin,
      version: latest,
      registry: resolveRegistry(env),
      env,
      spawnImpl,
    });
    return { updated: true, previous: current, latest, location: "cache" };
  }
  if (inst.ephemeral && !env.DISPOSABL_UPDATE_COMMAND)
    return {
      updated: false,
      current,
      latest,
      hint: `Run \`${inst.command} ${spec}\` to use the latest version.`,
    };
  stderr.write(`Updating ${pkg.name} ${current} -> ${latest}...\n`);
  const r = runInstaller(inst, spec, env, spawnImpl);
  if (r.error || r.status !== 0)
    throw new Error(`Update failed: ${r.error?.message || r.stderr?.trim() || `exit ${r.status}`}`);
  return { updated: true, previous: current, latest };
}
