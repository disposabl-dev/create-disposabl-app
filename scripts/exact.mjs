#!/usr/bin/env bun
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { parseEnv } from "node:util";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, resolve } from "node:path";

const cache = resolve(process.env.XDG_CACHE_HOME || resolve(homedir(), ".cache"), "disposabl");
const cachedCheckout = resolve(cache, "exact");
const upstream = "https://github.com/expo/exact.git";
const isCheckout = p => p && ["scripts/app-cli.mjs", "scripts/filesystem.mjs", "packages/convex/package.json", "packages/store-update/package.json"].every(f => existsSync(resolve(p, f)));

function run(cmd, args, cwd, env = process.env) {
  const r = spawnSync(cmd, args, { cwd, env, stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.signal ?? r.status})`);
}

function checkout(app) {
  const override = process.env.EXACT || process.env.EXACT2;
  if (override) {
    const p = resolve(override);
    if (!isCheckout(p)) throw new Error(`Invalid Exact SDK at ${p}. Set EXACT to an expo/exact checkout.`);
    return p;
  }
  const exe = Bun.which("exact");
  const existing = [app && resolve(app, ".exact/checkout"), exe && dirname(dirname(realpathSync(exe))), cachedCheckout].find(isCheckout);
  if (existing) return realpathSync(existing);
  mkdirSync(cache, { recursive: true });
  const staging = mkdtempSync(resolve(cache, "exact-"));
  try {
    const sdk = resolve(staging, "sdk");
    run("git", ["clone", "--depth=1", upstream, sdk], staging);
    if (!isCheckout(sdk)) throw new Error("The upstream checkout is missing the Exact app SDK.");
    try { renameSync(sdk, cachedCheckout); } catch (e) { if (!["EEXIST", "ENOTEMPTY"].includes(e.code) || !isCheckout(cachedCheckout)) throw e; }
    return cachedCheckout;
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

function projectWrapper() {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const w = resolve(dir, "scripts/exact.mjs");
    if (existsSync(w) && existsSync(resolve(dir, "apps/apps/exact.mjs")) && existsSync(resolve(dir, "disposabl.json"))) return w;
    if (dir === dirname(dir)) return null;
  }
}

function installCli() {
  if (process.env.CI || Bun.which("exact")) return;
  const bin = resolve(process.env.BUN_INSTALL || resolve(homedir(), ".bun"), "bin");
  mkdirSync(bin, { recursive: true });
  const staging = mkdtempSync(resolve(bin, ".exact-"));
  try {
    const shim = resolve(staging, "exact");
    copyFileSync(import.meta.path, shim);
    chmodSync(shim, 0o755);
    try { linkSync(shim, resolve(bin, "exact")); if (!Bun.which("exact")) console.log(`Add ${bin} to PATH to use the exact command.`); }
    catch (e) { if (e.code !== "EEXIST") throw e; }
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

function ensureRust() {
  if (Bun.which("rustup")) return;
  const staging = mkdtempSync(resolve(tmpdir(), "exact-rustup-"));
  try {
    const installer = resolve(staging, "rustup.sh");
    run("curl", ["--fail", "--silent", "--show-error", "--location", "https://sh.rustup.rs", "--output", installer], staging);
    run("sh", [installer, "-y", "--no-modify-path", "--default-toolchain", "none"], staging);
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

async function prepareAndroid(sdk, app, args) {
  const { androidDevice, androidJavaEnv, androidJavaFix, androidToolchainEnv } = await import(resolve(sdk, "scripts/agent-android.mjs"));
  if (args.includes("--run")) process.env.ANDROID_SERIAL = androidDevice();
  const { androidAbis, ANDROID_ABIS, androidHermesDir } = await import(resolve(sdk, "scripts/android-abi.mjs"));
  const abiFlag = args.indexOf("--abis");
  const targets = androidAbis(abiFlag < 0 ? undefined : args[abiFlag + 1] ?? "").map(a => ANDROID_ABIS[a]);
  if (!args.includes("--headless")) {
    if (!androidJavaEnv()) throw new Error(androidJavaFix());
    for (const t of targets) androidToolchainEnv(process.env, process.platform, undefined, t);
  }
  const { cargoEnvironment, hermesBundle } = await import(resolve(sdk, "scripts/app.mjs"));
  const check = spawnSync(process.execPath, [resolve(sdk, "scripts/exact.mjs"), "setup", "--check", "--platform", "android"], { cwd: sdk, env: { ...process.env, EXACT_APP_DIR: app } });
  const { channel, profile, components, targets: pinned } = Bun.TOML.parse(readFileSync(resolve(sdk, "rust-toolchain.toml"), "utf8")).toolchain;
  const installed = spawnSync("rustup", ["target", "list", "--installed", "--toolchain", channel], { encoding: "utf8" });
  if (check.status === 0 && hermesBundle().installed && targets.every(t => installed.stdout?.split("\n").includes(t) && androidHermesDir(process.env, undefined, t))) return;

  ensureRust();
  run("rustup", ["toolchain", "install", channel, "--profile", profile, ...components.flatMap(c => ["--component", c]), ...[...new Set([...pinned, ...targets])].flatMap(t => ["--target", t])], sdk);
  const env = cargoEnvironment();
  run("cargo", [`+${channel}`, "fetch", "--locked"], sdk, env);
  const missing = targets.filter(t => !androidHermesDir(process.env, undefined, t));
  if (missing.length || !hermesBundle().installed) {
    run("cargo", [`+${channel}`, "run", "--locked", "--manifest-path", "vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml", "--", ...missing.flatMap(t => ["--target", t])], sdk, env);
  }
}

async function prepare(sdk, app, args) {
  if (args.some(f => f === "--help" || f === "-h") || !["dev", "web", "web-build", "android"].includes(args[0])) return;
  process.env.PATH = [resolve(process.env.CARGO_HOME || resolve(homedir(), ".cargo"), "bin"), process.env.PATH].join(delimiter);
  if (args[0] === "android") return prepareAndroid(sdk, app, args);
  const cli = resolve(sdk, "scripts/exact.mjs"), env = { ...process.env, EXACT_APP_DIR: app };
  if (spawnSync(process.execPath, [cli, "setup", "--check", "--platform", "web"], { cwd: sdk, env }).status === 0) return;
  const { prebuiltWebTools } = await import(resolve(sdk, "scripts/tools.mjs"));
  const { resolveApp } = await import(resolve(sdk, "scripts/app.mjs"));
  const { webCompilesRust } = await import(resolve(sdk, "scripts/app-shells.mjs"));
  if (webCompilesRust(resolveApp(app, { useOutput: false })) || !prebuiltWebTools?.({ download: true })) ensureRust();
  run(process.execPath, [cli, "setup", "--platform", "web"], sdk, env);
}

function publicBackendOrigins(app) {
  const local = dir => { const p = resolve(dir, ".env.local"); return existsSync(p) ? parseEnv(readFileSync(p, "utf8")) : {}; };
  const fe = local(app), be = local(resolve(app, "../../packages/backend"));
  const url = process.env.CONVEX_URL || be.CONVEX_URL || "http://127.0.0.1:3210";
  return {
    CONVEX_ORIGIN: process.env.CONVEX_ORIGIN || fe.CONVEX_ORIGIN || url.replace(/^http/, "ws"),
    CONVEX_SITE_ORIGIN: process.env.CONVEX_SITE_ORIGIN || fe.CONVEX_SITE_ORIGIN || process.env.CONVEX_SITE_URL || be.CONVEX_SITE_URL || "http://127.0.0.1:3211",
  };
}

async function launch(cli, args, cwd, env) {
  const child = spawn(process.execPath, [cli, ...args], { cwd, env, stdio: "inherit" });
  const forward = s => child.kill(s);
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  process.exitCode = await new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code, sig) => done(code ?? (sig === "SIGINT" ? 130 : 143)));
  });
}

async function main(args) {
  if (args[0] === "install-cli") return installCli();
  if (basename(import.meta.path) === "exact") return launch(projectWrapper() ?? resolve(checkout(), "scripts/exact.mjs"), args, process.cwd(), process.env);
  const app = realpathSync(resolve(import.meta.dir, "../apps/apps")), sdk = checkout(app);
  const { installLock, installedModules, withInstallLock } = await import(resolve(sdk, "scripts/filesystem.mjs"));
  const { linkCheckout } = await import(resolve(sdk, "scripts/paths.mjs"));
  const { installedFileDependencies } = await import(resolve(sdk, "scripts/file-dependencies.mjs"));

  installedModules(resolve(sdk, "node_modules"), installLock(realpathSync(sdk)));
  withInstallLock(installLock(app), () => { linkCheckout(app, undefined, sdk); run(process.execPath, ["install", "--frozen-lockfile"], app); });
  installedFileDependencies(app);
  if (args[0] === "bootstrap") return;

  if (args[0] === "run" && ["android", "windows", "linux"].includes(args[1])) {
    const flags = args.slice(2);
    args = [args[1], ...(args[1] === "linux" || flags.includes("--run") ? flags : ["--run", ...flags])];
  }
  await prepare(sdk, app, args);
  const origins = publicBackendOrigins(app);
  if (args[0] === "android" && args.includes("--run") && !args.includes("--help") && !args.includes("-h")) {
    const { androidSdk } = await import(resolve(sdk, "scripts/android-abi.mjs"));
    const binary = resolve(androidSdk(process.env), "platform-tools/adb");
    const ports = new Set(Object.values(origins).map(v => new URL(v)).filter(u => ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && u.port).map(u => u.port));
    for (const port of ports) run(existsSync(binary) ? binary : "adb", ["-s", process.env.ANDROID_SERIAL, "reverse", `tcp:${port}`, `tcp:${port}`], app);
  }
  const env = { ...process.env, ...origins, EXACT: sdk };
  for (const k of ["CONVEX_DEPLOY_KEY", "CONVEX_SELF_HOSTED_ADMIN_KEY", "CONVEX_DEPLOYMENT"]) delete env[k];
  return launch(resolve(app, "exact.mjs"), args, app, env);
}

try { await main(process.argv.slice(2)); } catch (e) { console.error(`exact: ${e.message}`); process.exitCode = 1; }
