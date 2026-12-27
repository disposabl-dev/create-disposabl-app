import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compareSemver as rawCompare, parseSemver } from "../scripts/_semver.mjs";
import { isWorkspaceCheckout } from "./auth.mjs";

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const cachePath = (n, env = process.env) =>
  join(
    env.XDG_CACHE_HOME || join(homedir() || tmpdir(), ".cache"),
    "disposabl",
    `update-check-${String(n || "cli").replace(/[^a-zA-Z0-9._-]+/g, "_")}.json`,
  );
const resolveRegistry = (env = process.env) =>
  (
    env.DISPOSABL_UPDATE_REGISTRY ||
    env.npm_config_registry ||
    "https://registry.npmjs.org"
  ).replace(/\/+$/, "");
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
export const compareSemver = (a, b) => (parseSemver(a) && parseSemver(b) ? rawCompare(a, b) : 0);
export const shouldAutoUpdate = ({ pkg, pkgDir, env = process.env, flags = {} }) =>
  !(
    pkg.private ||
    flags.noUpdate ||
    env.DISPOSABL_UPDATED === "1" ||
    ["1", "true"].includes(env.DISPOSABL_NO_AUTO_UPDATE) ||
    ["1", "true"].includes(env.CI)
  ) && Boolean(env.DISPOSABL_FORCE_AUTO_UPDATE || !isWorkspaceCheckout(pkgDir));
const readCache = (name, version, registry, env) => {
  if (env.DISPOSABL_UPDATE_COMMAND || env.DISPOSABL_FORCE_AUTO_UPDATE) return undefined;
  try {
    const d = JSON.parse(readFileSync(cachePath(name, env), "utf8"));
    if (
      d?.version === version &&
      d.registry === registry &&
      typeof d.checkedAt === "number" &&
      Date.now() - d.checkedAt < CACHE_TTL_MS
    )
      return typeof d.latest === "string" ? d.latest : null;
  } catch {}
};
const writeCache = (name, version, registry, latest, env) => {
  if (env.DISPOSABL_UPDATE_COMMAND || env.DISPOSABL_FORCE_AUTO_UPDATE) return;
  try {
    const f = cachePath(name, env);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify({ version, registry, latest, checkedAt: Date.now() }));
  } catch {}
};
export async function fetchLatestVersion(
  pkgName,
  { env = process.env, timeoutMs = 2_000, fetchImpl = globalThis.fetch } = {},
) {
  try {
    const res = await fetchImpl(`${resolveRegistry(env)}/${encodeURIComponent(pkgName)}/latest`, {
      headers: { Accept: "application/vnd.npm.install-v1+json, application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = res.ok ? await res.json() : null;
    return typeof data?.version === "string" ? data.version : null;
  } catch {
    return null;
  }
}
export function detectInstaller(entryPath, env = process.env) {
  let resolved = entryPath || "";
  try {
    if (resolved && existsSync(resolved)) resolved = realpathSync(resolved);
  } catch {}
  const norm = resolved.replaceAll("\\", "/"),
    reg = env.DISPOSABL_UPDATE_REGISTRY ? ["--registry", env.DISPOSABL_UPDATE_REGISTRY] : [];
  if (norm.includes("/_npx/") || norm.includes("/.npm/_npx/"))
    return {
      manager: "npx",
      ephemeral: true,
      command: "npx",
      runArgs: (s, a) => ["--yes", ...reg, s, ...a],
    };
  if (norm.includes("/bunx-"))
    return { manager: "bunx", ephemeral: true, command: "bunx", runArgs: (s, a) => [s, ...a] };
  if (norm.includes("/.bun/") || typeof globalThis.Bun !== "undefined")
    return {
      manager: "bun",
      ephemeral: false,
      command: "bun",
      installArgs: (s) => ["add", "-g", ...reg, s],
    };
  if (norm.includes("/pnpm/"))
    return {
      manager: "pnpm",
      ephemeral: false,
      command: "pnpm",
      installArgs: (s) => ["add", "-g", ...reg, s],
    };
  return {
    manager: "npm",
    ephemeral: false,
    command: "npm",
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
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  stderr = process.stderr,
}) {
  if (!shouldAutoUpdate({ pkg, pkgDir, env, flags })) return { updated: false };
  const reg = resolveRegistry(env),
    cached = readCache(pkg.name, pkg.version, reg, env),
    latest = cached !== undefined ? cached : await fetchLatestVersion(pkg.name, { env, fetchImpl });
  if (cached === undefined && latest) writeCache(pkg.name, pkg.version, reg, latest, env);
  if (!latest || compareSemver(latest, pkg.version) <= 0) return { updated: false, latest };
  const spec = `${pkg.name}@${latest}`,
    inst = detectInstaller(entryPath, env),
    childEnv = { ...env, DISPOSABL_UPDATED: "1" };
  stderr.write(`Updating ${pkg.name} ${pkg.version} -> ${latest}...\n`);
  if (inst.ephemeral && !env.DISPOSABL_UPDATE_COMMAND) {
    const c = spawnImpl(inst.command, inst.runArgs(spec, argv), {
      env: childEnv,
      stdio: "inherit",
    });
    return c.error
      ? (stderr.write(
          `Auto-update skipped (${c.error.message}). Continuing with ${pkg.version}.\n`,
        ),
        { updated: false })
      : { updated: true, exitCode: c.status ?? 0, latest };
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
        return spawnImpl(cmd, [...a, ...argv], { env: childEnv, stdio: "inherit" });
      })()
    : entryPath && existsSync(entryPath)
      ? spawnImpl(process.execPath, [entryPath, ...argv], { env: childEnv, stdio: "inherit" })
      : spawnImpl(bin, argv, { env: childEnv, stdio: "inherit" });
  return c.error
    ? (stderr.write(`Updated to ${latest}, but restart failed (${c.error.message}).\n`),
      { updated: false })
    : { updated: true, exitCode: c.status ?? 0, latest };
}
export async function runExplicitUpdate({
  pkg,
  pkgDir,
  entryPath,
  env = process.env,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  stderr = process.stderr,
}) {
  if (pkg.private) return { updated: false, current: pkg.version, reason: "private-package" };
  if (!env.DISPOSABL_FORCE_AUTO_UPDATE && isWorkspaceCheckout(pkgDir))
    return { updated: false, current: pkg.version, reason: "local-workspace" };
  const latest = await fetchLatestVersion(pkg.name, { env, timeoutMs: 10_000, fetchImpl });
  if (!latest) throw new Error(`Could not check latest version of ${pkg.name}.`);
  writeCache(pkg.name, pkg.version, resolveRegistry(env), latest, env);
  if (compareSemver(latest, pkg.version) <= 0)
    return { updated: false, current: pkg.version, latest };
  const spec = `${pkg.name}@${latest}`,
    inst = detectInstaller(entryPath, env);
  if (inst.ephemeral && !env.DISPOSABL_UPDATE_COMMAND)
    return {
      updated: false,
      current: pkg.version,
      latest,
      hint: `Run \`${inst.command} ${spec}\` to use the latest version.`,
    };
  stderr.write(`Updating ${pkg.name} ${pkg.version} -> ${latest}...\n`);
  const r = runInstaller(inst, spec, env, spawnImpl);
  if (r.error || r.status !== 0)
    throw new Error(`Update failed: ${r.error?.message || r.stderr?.trim() || `exit ${r.status}`}`);
  return { updated: true, previous: pkg.version, latest };
}
