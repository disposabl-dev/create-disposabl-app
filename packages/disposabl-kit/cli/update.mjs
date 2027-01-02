import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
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
const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const STALE_LOCK_MS = 5 * 60 * 1000;
const BG_INSTALL_TIMEOUT_MS = 240_000; // Strictly < STALE_LOCK_MS so a slow install never outlives its lock.
const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const SHELL_META_RE = /[\r\n\0\s&|;<>^%!"'`$()]/;

export const BG_UPDATE_ARG = "--__disposabl-bg-update";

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

export function resolveUpdateCheckIntervalMs(env = process.env) {
  const raw = env.DISPOSABL_UPDATE_CHECK_INTERVAL_MS;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return DEFAULT_UPDATE_CHECK_INTERVAL_MS;
  }
  const parsed = Number(String(raw).trim());
  if (!Number.isFinite(parsed)) return DEFAULT_UPDATE_CHECK_INTERVAL_MS;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(parsed)));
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

const isTrustedCachePath = (cacheRoot, env = process.env) => {
  if (!cacheRoot) return false;
  const base = managedCacheBaseDir(env);
  if (base && !isTrustedOwnedDir(base)) return false;
  return isTrustedOwnedDir(cacheRoot);
};

function ensureTrustedCacheRoot(pkgName, registry, env = process.env) {
  const cacheRoot = managedCacheRoot(pkgName, registry, env);
  if (!cacheRoot || !isTrustedCachePath(cacheRoot, env)) return null;
  try {
    mkdirSync(cacheRoot, { recursive: true, mode: 0o700 });
  } catch {
    return null;
  }
  if (!isTrustedCachePath(cacheRoot, env)) return null;
  return cacheRoot;
}

export function readUpdateState(
  pkgName,
  { env = process.env, registry = resolveRegistry(env) } = {},
) {
  const cacheRoot = managedCacheRoot(pkgName, registry, env);
  if (!cacheRoot || !existsSync(cacheRoot) || !isTrustedCachePath(cacheRoot, env)) return null;
  const statePath = join(cacheRoot, "update-state.json");
  try {
    const st = lstatSync(statePath);
    if (!st.isFile()) return null;
    const raw = JSON.parse(readFileSync(statePath, "utf8"));
    if (typeof raw?.checkedAt !== "number" || !Number.isFinite(raw.checkedAt) || raw.checkedAt < 0)
      return null;
    const latest = raw?.latest == null ? null : isSafeSemver(raw.latest) ? raw.latest : null;
    const failedAt =
      typeof raw?.failedAt === "number" && Number.isFinite(raw.failedAt) && raw.failedAt >= 0
        ? raw.failedAt
        : null;
    return { checkedAt: raw.checkedAt, latest, ...(failedAt !== null ? { failedAt } : {}) };
  } catch {
    return null;
  }
}

function writeUpdateState(pkgName, registry, state, env = process.env) {
  const cacheRoot = ensureTrustedCacheRoot(pkgName, registry, env);
  if (!cacheRoot) return false;
  const statePath = join(cacheRoot, "update-state.json");
  const tmpPath = join(
    cacheRoot,
    `.update-state.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`,
  );
  const payload = {
    checkedAt:
      typeof state?.checkedAt === "number" && Number.isFinite(state.checkedAt)
        ? state.checkedAt
        : Date.now(),
    latest: isSafeSemver(state?.latest) ? state.latest : null,
    ...(typeof state?.failedAt === "number" &&
    Number.isFinite(state.failedAt) &&
    state.failedAt >= 0
      ? { failedAt: state.failedAt }
      : {}),
  };
  try {
    writeFileSync(tmpPath, JSON.stringify(payload), { mode: 0o600, flag: "wx" });
    renameSync(tmpPath, statePath);
    return true;
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {}
    return false;
  }
}

function isUpdateLockActive(cacheRoot, now = Date.now(), staleMs = STALE_LOCK_MS) {
  if (!cacheRoot) return false;
  const lockPath = join(cacheRoot, "update.lock");
  try {
    const st = lstatSync(lockPath);
    if (!st.isFile()) return true;
    const ageMs = now - st.mtimeMs;
    return ageMs >= -60_000 && ageMs < staleMs;
  } catch {
    return false;
  }
}

function acquireUpdateLock(cacheRoot, staleMs = STALE_LOCK_MS) {
  const lockPath = join(cacheRoot, "update.lock");
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  const tryCreate = () => {
    writeFileSync(lockPath, `${token}\n`, { flag: "wx", mode: 0o600 });
    return { lockPath, token };
  };
  try {
    return tryCreate();
  } catch (err) {
    if (err?.code !== "EEXIST") return null;
  }
  let st;
  try {
    st = lstatSync(lockPath);
  } catch {
    try {
      return tryCreate();
    } catch {
      return null;
    }
  }
  const ageMs = Date.now() - st.mtimeMs;
  if (!st.isFile() || (ageMs >= -60_000 && ageMs < staleMs)) return null;
  // Serialize stale-lock reclamation with an exclusive reclaim lock and re-check mtime inside it
  // so two contenders cannot race and unlink a brand-new lock created by the winner.
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimToken = `${token}:reclaim`;
  const tryAcquireReclaim = () => {
    try {
      writeFileSync(reclaimPath, `${reclaimToken}\n`, { flag: "wx", mode: 0o600 });
      return true;
    } catch (err) {
      if (err?.code !== "EEXIST") return false;
      try {
        const rst = lstatSync(reclaimPath);
        if (!rst.isFile() || Date.now() - rst.mtimeMs < 10_000) return false;
        rmSync(reclaimPath, { force: true });
        writeFileSync(reclaimPath, `${reclaimToken}\n`, { flag: "wx", mode: 0o600 });
        return true;
      } catch {
        return false;
      }
    }
  };
  if (!tryAcquireReclaim()) return null;
  try {
    try {
      const freshSt = lstatSync(lockPath);
      const freshAgeMs = Date.now() - freshSt.mtimeMs;
      if (!freshSt.isFile() || (freshAgeMs >= -60_000 && freshAgeMs < staleMs)) return null;
      rmSync(lockPath, { force: true });
    } catch (err) {
      if (err?.code !== "ENOENT") return null;
    }
    try {
      return tryCreate();
    } catch {
      return null;
    }
  } finally {
    try {
      const rst = lstatSync(reclaimPath);
      if (rst.isFile() && readFileSync(reclaimPath, "utf8").trim() === reclaimToken) {
        rmSync(reclaimPath, { force: true });
      }
    } catch {}
  }
}

function releaseUpdateLock(lock) {
  if (!lock) return;
  try {
    const st = lstatSync(lock.lockPath);
    if (!st.isFile()) return;
    if (readFileSync(lock.lockPath, "utf8").trim() === lock.token) {
      rmSync(lock.lockPath, { force: true });
    }
  } catch {}
}

function parseJsonCommand(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((x) => typeof x === "string")) {
      return parsed;
    }
  } catch {}
  return null;
}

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

const runInstaller = (inst, spec, env, spawnImpl, { timeoutMs } = {}) => {
  const timeoutOpt = typeof timeoutMs === "number" && timeoutMs > 0 ? { timeout: timeoutMs } : {};
  if (env.DISPOSABL_UPDATE_COMMAND) {
    const parsed = parseJsonCommand(env.DISPOSABL_UPDATE_COMMAND);
    if (!parsed) {
      return {
        status: null,
        signal: null,
        stdout: "",
        stderr: "",
        error: new Error("Invalid DISPOSABL_UPDATE_COMMAND."),
      };
    }
    const [cmd, ...args] = parsed;
    return safeSpawn(spawnImpl, cmd, [...args, spec], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      ...timeoutOpt,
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
        ...timeoutOpt,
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
    ...timeoutOpt,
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

const reexecCachedEntry = (entryPath, argv, childEnv, spawnImpl) => {
  if (childEnv.DISPOSABL_UPDATE_REEXEC) {
    const parsed = parseJsonCommand(childEnv.DISPOSABL_UPDATE_REEXEC);
    if (parsed) {
      const [cmd, ...a] = parsed;
      return reexecChild(cmd, [...a, ...argv], childEnv, spawnImpl);
    }
  }
  return reexecChild(process.execPath, [entryPath, ...argv], childEnv, spawnImpl);
};

function triggerBackgroundUpdate({ entryPath, env, spawnBackgroundImpl }) {
  if (!entryPath) return false;
  const bgEnv = { ...env, DISPOSABL_UPDATED: "1", DISPOSABL_BG_UPDATE: "1" };
  try {
    const child = spawnBackgroundImpl(process.execPath, [entryPath, BG_UPDATE_ARG], {
      detached: true,
      stdio: "ignore",
      env: bgEnv,
      windowsHide: true,
    });
    child?.on?.("error", () => {});
    child?.unref?.();
    return true;
  } catch {
    return false;
  }
}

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
  if (!cacheRoot || !isTrustedCachePath(cacheRoot, env)) return null;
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

function installIntoManagedCache({
  pkgName,
  preferredBin,
  version,
  registry,
  env,
  spawnImpl,
  timeoutMs,
}) {
  if (!isSafeSemver(version)) throw new Error(`Invalid target version "${version}".`);
  const cacheRoot = ensureTrustedCacheRoot(pkgName, registry, env);
  if (!cacheRoot) throw new Error("No trusted user cache directory available.");
  const versionsDir = join(cacheRoot, "v");
  mkdirSync(versionsDir, { recursive: true, mode: 0o700 });
  if (!isTrustedOwnedDir(versionsDir)) {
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
  const installEnv = { ...env, npm_config_update_notifier: "false", DISPOSABL_UPDATED: "1" };
  delete installEnv.DISPOSABL_BG_UPDATE;

  const timeoutOpt = typeof timeoutMs === "number" && timeoutMs > 0 ? { timeout: timeoutMs } : {};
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
      {
        cwd: stagingDir,
        env: installEnv,
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        ...timeoutOpt,
      },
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
          ...timeoutOpt,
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
          ...timeoutOpt,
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

const canRunAutoUpdate = ({ pkg, pkgDir, env = process.env, flags = {} }) =>
  !(
    pkg.private ||
    flags.noUpdate ||
    ["1", "true"].includes(env.DISPOSABL_NO_AUTO_UPDATE) ||
    ["1", "true"].includes(env.CI)
  ) && Boolean(env.DISPOSABL_FORCE_AUTO_UPDATE || !isWorkspaceCheckout(pkgDir));

export const shouldAutoUpdate = ({ pkg, pkgDir, env = process.env, flags = {} }) =>
  env.DISPOSABL_UPDATED !== "1" && canRunAutoUpdate({ pkg, pkgDir, env, flags });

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

function shouldCheckForUpdate(state, effectiveVersion, intervalMs, now = Date.now()) {
  if (!state) return true;
  if (now - state.checkedAt >= intervalMs || state.checkedAt - now > 60_000) return true;
  const failedRecently = Boolean(
    typeof state.failedAt === "number" &&
    now - state.failedAt < intervalMs &&
    state.failedAt - now <= 60_000,
  );
  if (failedRecently) return false;
  return Boolean(state.latest && compareSemver(state.latest, effectiveVersion) > 0);
}

export async function runBackgroundUpdate({
  pkg,
  pkgDir,
  entryPath,
  bin,
  env = process.env,
  flags = {},
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  staleLockMs = STALE_LOCK_MS,
  respectInterval = true,
  installTimeoutMs = BG_INSTALL_TIMEOUT_MS,
}) {
  if (!canRunAutoUpdate({ pkg, pkgDir, env, flags })) {
    return { updated: false, skipped: "disabled" };
  }

  const inst = detectInstaller(entryPath, env);
  const usesManagedCache = (inst.local || inst.ephemeral) && !env.DISPOSABL_UPDATE_COMMAND;
  const registry = resolveRegistry(env);
  const cacheRoot = ensureTrustedCacheRoot(pkg.name, registry, env);
  if (!cacheRoot) {
    return { updated: false, skipped: "no-cache-dir" };
  }

  const lock = acquireUpdateLock(cacheRoot, staleLockMs);
  if (!lock) {
    return { updated: false, skipped: "locked" };
  }

  try {
    const cached = usesManagedCache ? findCachedInstall(pkg.name, bin, { env }) : null;
    const effectiveVersion =
      cached && compareSemver(cached.version, pkg.version) > 0 && existsSync(cached.entryPath)
        ? cached.version
        : pkg.version;

    // Recheck persisted timestamps inside the lock so queued workers don't repeat checks or failed installs.
    if (respectInterval) {
      const existingState = readUpdateState(pkg.name, { env, registry });
      const intervalMs = resolveUpdateCheckIntervalMs(env);
      if (!shouldCheckForUpdate(existingState, effectiveVersion, intervalMs, Date.now())) {
        return { updated: false, skipped: "fresh", latest: existingState?.latest ?? null };
      }
    }

    const latest = await fetchLatestVersion(pkg.name, { env, fetchImpl });
    const checkedAt = Date.now();
    writeUpdateState(pkg.name, registry, { checkedAt, latest }, env);

    if (!latest || compareSemver(latest, effectiveVersion) <= 0) {
      return { updated: false, latest };
    }

    const installEnv = { ...env, npm_config_update_notifier: "false", DISPOSABL_UPDATED: "1" };
    delete installEnv.DISPOSABL_BG_UPDATE;

    if (usesManagedCache) {
      try {
        installIntoManagedCache({
          pkgName: pkg.name,
          preferredBin: bin,
          version: latest,
          registry,
          env: installEnv,
          spawnImpl,
          timeoutMs: installTimeoutMs,
        });
        writeUpdateState(pkg.name, registry, { checkedAt: Date.now(), latest }, env);
        return { updated: true, previous: effectiveVersion, latest, location: "cache" };
      } catch {
        const failedAt = Date.now();
        writeUpdateState(pkg.name, registry, { checkedAt: failedAt, latest, failedAt }, env);
        return { updated: false, latest };
      }
    }

    const spec = `${pkg.name}@${latest}`;
    const r = runInstaller(inst, spec, installEnv, spawnImpl, { timeoutMs: installTimeoutMs });
    if (r.error || r.status !== 0) {
      const failedAt = Date.now();
      writeUpdateState(pkg.name, registry, { checkedAt: failedAt, latest, failedAt }, env);
      return { updated: false, latest };
    }
    writeUpdateState(pkg.name, registry, { checkedAt: Date.now(), latest }, env);
    return { updated: true, previous: effectiveVersion, latest, location: "global" };
  } catch {
    return { updated: false };
  } finally {
    releaseUpdateLock(lock);
  }
}

export async function maybeSelfUpdate({
  pkg,
  pkgDir,
  entryPath,
  bin,
  argv = [],
  env = process.env,
  flags = {},
  cacheOnly = false,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  spawnBackgroundImpl = spawn,
}) {
  // Detached background worker mode: intercept BEFORE shouldAutoUpdate rejects DISPOSABL_UPDATED=1.
  if (Array.isArray(argv) && argv[0] === BG_UPDATE_ARG && env.DISPOSABL_BG_UPDATE === "1") {
    await runBackgroundUpdate({
      pkg,
      pkgDir,
      entryPath,
      bin,
      env,
      flags,
      fetchImpl,
      spawnImpl,
    });
    return { updated: true, exitCode: 0, background: true };
  }

  if (!shouldAutoUpdate({ pkg, pkgDir, env, flags })) return { updated: false };

  const inst = detectInstaller(entryPath, env);
  const usesManagedCache = (inst.local || inst.ephemeral) && !env.DISPOSABL_UPDATE_COMMAND;
  const registry = resolveRegistry(env);
  const cacheRoot = managedCacheRoot(pkg.name, registry, env);

  // Step 1 (0ms local check): detect any already-staged newer version in the managed cache.
  const cached = usesManagedCache ? findCachedInstall(pkg.name, bin, { env }) : null;
  const hasNewerCached = Boolean(
    cached && compareSemver(cached.version, pkg.version) > 0 && existsSync(cached.entryPath),
  );
  const effectiveVersion = hasNewerCached ? cached.version : pkg.version;

  // Step 2 (non-blocking background check & pre-stage): never block foreground commands on I/O.
  let backgroundScheduled = false;
  if (!cacheOnly && cacheRoot && isTrustedCachePath(cacheRoot, env)) {
    const state = readUpdateState(pkg.name, { env, registry });
    const intervalMs = resolveUpdateCheckIntervalMs(env);
    const now = Date.now();
    const isStale = shouldCheckForUpdate(state, effectiveVersion, intervalMs, now);
    if (isStale && !isUpdateLockActive(cacheRoot, now)) {
      backgroundScheduled = triggerBackgroundUpdate({
        entryPath,
        env,
        spawnBackgroundImpl,
      });
    }
  }

  // Activate a pre-staged cached version immediately in 0ms.
  if (hasNewerCached) {
    touchDirBestEffort(cached.versionDir);
    const childEnv = { ...env, DISPOSABL_UPDATED: "1" };
    delete childEnv.DISPOSABL_BG_UPDATE;
    const c = reexecCachedEntry(cached.entryPath, argv, childEnv, spawnImpl);
    if (!c.error) {
      return {
        updated: true,
        exitCode: childExitCode(c),
        latest: cached.version,
        ...(backgroundScheduled ? { backgroundScheduled: true } : {}),
      };
    }
  }

  return {
    updated: false,
    ...(backgroundScheduled ? { backgroundScheduled: true } : {}),
  };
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
  const usesManagedCache = (inst.local || inst.ephemeral) && !env.DISPOSABL_UPDATE_COMMAND;
  const cached = usesManagedCache ? findCachedInstall(pkg.name, bin, { env }) : null;
  const current =
    cached && compareSemver(cached.version, pkg.version) > 0 ? cached.version : pkg.version;

  const registry = resolveRegistry(env);
  const latest = await fetchLatestVersion(pkg.name, { env, timeoutMs: 10_000, fetchImpl });
  if (!latest) throw new Error(`Could not check latest version of ${pkg.name}.`);
  writeUpdateState(pkg.name, registry, { checkedAt: Date.now(), latest }, env);
  if (compareSemver(latest, current) <= 0) return { updated: false, current, latest };

  const spec = `${pkg.name}@${latest}`;
  if (usesManagedCache) {
    if (!managedCacheBaseDir(env)) {
      return inst.ephemeral
        ? {
            updated: false,
            current,
            latest,
            hint: `Run \`${inst.command} ${spec}\` to use the latest version.`,
          }
        : { updated: false, current, latest, reason: "no-cache-dir" };
    }
    stderr.write(`Updating ${pkg.name} ${current} -> ${latest}...\n`);
    installIntoManagedCache({
      pkgName: pkg.name,
      preferredBin: bin,
      version: latest,
      registry,
      env,
      spawnImpl,
    });
    return { updated: true, previous: current, latest, location: "cache" };
  }

  stderr.write(`Updating ${pkg.name} ${current} -> ${latest}...\n`);
  const r = runInstaller(inst, spec, env, spawnImpl);
  if (r.error || r.status !== 0)
    throw new Error(`Update failed: ${r.error?.message || r.stderr?.trim() || `exit ${r.status}`}`);
  return { updated: true, previous: current, latest };
}
