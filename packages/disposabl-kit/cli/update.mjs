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
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { compareSemver as rawCompare, parseSemver } from "../scripts/_semver.mjs";
import { isWorkspaceCheckout } from "./auth.mjs";

const STALE_TMP_MS = 10 * 60 * 1000;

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

const resolveRegistry = (env = process.env) =>
  (
    env.DISPOSABL_UPDATE_REGISTRY ||
    env.npm_config_registry ||
    "https://registry.npmjs.org"
  ).replace(/\/+$/, "");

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

export const managedCacheBaseDir = (env = process.env) =>
  join(env.XDG_CACHE_HOME || join(homedir() || tmpdir(), ".cache"), "disposabl", "cli");

const managedCacheRoot = (pkgName, registry, env = process.env) => {
  const safeName = String(pkgName || "cli").replace(/[^a-zA-Z0-9._-]+/g, "_");
  const regHash = createHash("sha256").update(registry).digest("hex").slice(0, 12);
  return join(managedCacheBaseDir(env), `${safeName}-${regHash}`);
};

const runInstaller = (inst, spec, env, spawnImpl) => {
  const [cmd, ...args] = env.DISPOSABL_UPDATE_COMMAND
    ? JSON.parse(env.DISPOSABL_UPDATE_COMMAND)
    : [inst.command, ...inst.installArgs(spec)];
  return spawnImpl(cmd, env.DISPOSABL_UPDATE_COMMAND ? [...args, spec] : args, {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
};

const reexecChild = (cmd, args, childEnv, spawnImpl) =>
  spawnImpl(cmd, args, { env: childEnv, stdio: "inherit" });

const childExitCode = (c) => (typeof c.status === "number" ? c.status : c.signal ? 1 : 0);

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
    return { version: pkgJson.version, entryPath, pkgDir };
  } catch {
    return null;
  }
}

export function findCachedInstall(pkgName, preferredBin, { env = process.env } = {}) {
  const versionsDir = join(managedCacheRoot(pkgName, resolveRegistry(env), env), "v");
  if (!existsSync(versionsDir)) return null;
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

function pruneOldCacheVersions(versionsDir, keepVersion) {
  let entries;
  try {
    entries = readdirSync(versionsDir);
  } catch {
    return;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (entry === keepVersion) continue;
    const full = join(versionsDir, entry);
    if (entry.startsWith(".tmp-")) {
      try {
        if (now - statSync(full).mtimeMs < STALE_TMP_MS) continue;
      } catch {
        continue;
      }
    }
    try {
      rmSync(full, { recursive: true, force: true });
    } catch {}
  }
}

function installIntoManagedCache({ pkgName, preferredBin, version, registry, env, spawnImpl }) {
  if (!isSafeSemver(version)) throw new Error(`Invalid target version "${version}".`);
  const cacheRoot = managedCacheRoot(pkgName, registry, env);
  const versionsDir = join(cacheRoot, "v");
  mkdirSync(versionsDir, { recursive: true, mode: 0o700 });

  const targetDir = join(versionsDir, version);
  const existing = readInstalledVersionEntry(targetDir, pkgName, preferredBin);
  if (existing && existing.version === version) return existing;

  const stagingDir = join(
    versionsDir,
    `.tmp-${version}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  const spec = `${pkgName}@${version}`;
  const explicitReg = env.DISPOSABL_UPDATE_REGISTRY || registry;
  const installEnv = { ...env, npm_config_update_notifier: "false" };

  try {
    writeFileSync(
      join(stagingDir, "package.json"),
      JSON.stringify({ name: "disposabl-cli-cache", private: true }),
      { mode: 0o600 },
    );
    let result = spawnImpl(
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
      result = spawnImpl(
        cmdName("npm"),
        [
          "install",
          "--no-audit",
          "--no-fund",
          "--no-save",
          "--ignore-scripts",
          ...(explicitReg ? ["--registry", explicitReg] : []),
          spec,
        ],
        { cwd: stagingDir, env: installEnv, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" },
      );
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
      if (raced && raced.version === version) return raced;
      rmSync(targetDir, { recursive: true, force: true });
      renameSync(stagingDir, targetDir);
    }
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
  let resolved = entryPath || "";
  try {
    if (resolved && existsSync(resolved)) resolved = realpathSync(resolved);
  } catch {}
  const norm = normalizePosix(resolved);
  const reg = env.DISPOSABL_UPDATE_REGISTRY ? ["--registry", env.DISPOSABL_UPDATE_REGISTRY] : [];
  const bunReg = env.DISPOSABL_UPDATE_REGISTRY
    ? [`--registry=${env.DISPOSABL_UPDATE_REGISTRY}`]
    : [];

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
  let cacheBase = managedCacheBaseDir(env);
  try {
    if (existsSync(cacheBase)) cacheBase = realpathSync(cacheBase);
  } catch {}
  if (isPathInside(norm, cacheBase)) {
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
    const cached = findCachedInstall(pkg.name, bin, { env });
    const hasNewerCache = Boolean(cached && compareSemver(cached.version, pkg.version) > 0);
    const effectiveVersion = hasNewerCache ? cached.version : pkg.version;

    if (cacheOnly) {
      if (!hasNewerCache) return { updated: false };
      const c = reexecChild(process.execPath, [cached.entryPath, ...argv], childEnv, spawnImpl);
      return c.error
        ? { updated: false }
        : { updated: true, exitCode: childExitCode(c), latest: cached.version };
    }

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
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        stderr.write(`Auto-update failed (${reason}). Continuing with ${effectiveVersion}.\n`);
      }
    }

    if (hasNewerCache) {
      const c = reexecChild(process.execPath, [cached.entryPath, ...argv], childEnv, spawnImpl);
      if (!c.error) return { updated: true, exitCode: childExitCode(c), latest: cached.version };
    }
    return { updated: false, latest };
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
