import { chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

if (process.platform === "win32") process.exit(0);

// Delegate to @disposabl/kit when installed; fall back to standalone bootstrap before `bun install`.
for (const rel of [
  "../packages/disposabl-kit/scripts/install-one.ts",
  "../node_modules/@disposabl/kit/scripts/install-one.ts",
]) {
  const target = resolve(import.meta.dir, rel);
  if (existsSync(target)) {
    await import(target);
    process.exit(0);
  }
}

const strict = process.argv.includes("--strict") || process.env.CI === "true";
const pin = process.env.ONE_VERSION?.trim().replace(/^[~^=v]+/, "");
const target =
  pin && pin !== "latest" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pin) ? pin : undefined;
const cliPath = join(process.env.ONE_CLI_PREFIX || join(homedir(), ".local"), "bin", "one");
const readVer = () => {
  if (!existsSync(cliPath)) return null;
  const r = Bun.spawnSync([cliPath, "version"], { stdout: "pipe", stderr: "pipe" });
  return r.exitCode === 0
    ? (r.stdout.toString().match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/)?.[1] ?? null)
    : null;
};
const cur = readVer();
if (cur && (!target || cur === target)) {
  try {
    chmodSync(cliPath, 0o755);
  } catch {}
  process.exit(0);
}
const env = { ...process.env, ONE_NO_MODIFY_PATH: "1", ...(target ? { ONE_VERSION: target } : {}) };
const ok =
  (cur &&
    Bun.spawnSync([cliPath, "upgrade", ...(target ? ["--to", target] : [])], {
      env,
      stdio: "inherit",
    }).exitCode === 0 &&
    (!target || readVer() === target)) ||
  (Bun.spawnSync(["sh", "-c", "curl -fsSL https://onestack.dev/install.sh | sh"], {
    env,
    stdio: "inherit",
  }).exitCode === 0 &&
    Boolean(readVer()) &&
    (!target || readVer() === target));
if (ok) {
  try {
    chmodSync(cliPath, 0o755);
  } catch {}
  process.exit(0);
}
if (cur && !target) {
  console.warn(`Could not upgrade One CLI (continuing with v${cur}).`);
  process.exit(0);
}
console[strict ? "error" : "warn"](
  `Could not auto-install One CLI${target ? ` v${target}` : ""}; run: ${target ? `ONE_VERSION=${target} ` : ""}curl -fsSL https://onestack.dev/install.sh | sh`,
);
if (strict) process.exit(1);
