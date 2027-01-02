#!/usr/bin/env bun
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

if (process.platform === "win32") process.exit(0);

const strict = process.argv.includes("--strict") || process.env.CI === "true",
  forceUpgrade = process.argv.includes("--upgrade");
const bgWorker = process.argv.includes("--background-worker"),
  bgTrigger = process.argv.includes("--background");
const offline =
  process.env.npm_config_offline === "true" || process.env.ONE_NO_AUTO_UPGRADE === "1";
const ORIGIN = (process.env.ONE_CLI_ORIGIN || "https://r2.peachsim.com/one-cli").replace(/\/+$/, ""),
  CHANNEL = process.env.ONE_CHANNEL?.trim() || "latest";
const VER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const cliPath = join(process.env.ONE_CLI_PREFIX || join(homedir(), ".local"), "bin", "one");
const stampPath = join(
  process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
  "disposabl",
  "one-upgrade-check",
);
const rawPin = process.env.ONE_VERSION?.trim().replace(/^[~^=v]+/, ""),
  pinned = rawPin && rawPin !== "latest" && VER_RE.test(rawPin) ? rawPin : undefined;

const chmodOk = () => {
  try {
    chmodSync(cliPath, 0o755);
  } catch {}
};
const touchStamp = () => {
  try {
    mkdirSync(dirname(stampPath), { recursive: true });
    writeFileSync(stampPath, `${Date.now()}\n`);
  } catch {}
};
const readVersion = () => {
  if (!existsSync(cliPath)) return null;
  try {
    const r = Bun.spawnSync([cliPath, "version"], { stdout: "pipe", stderr: "pipe" });
    return r.exitCode === 0
      ? (r.stdout.toString().match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/)?.[1] ?? null)
      : null;
  } catch {
    return null;
  }
};
const isWritable = () => {
  try {
    if (existsSync(cliPath)) accessSync(cliPath, constants.W_OK);
    if (existsSync(dirname(cliPath))) accessSync(dirname(cliPath), constants.W_OK);
    return true;
  } catch {
    return false;
  }
};
async function fetchLatest(timeoutMs = 3000) {
  try {
    const res = await fetch(`${ORIGIN}/channels/${encodeURIComponent(CHANNEL)}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const t = res.ok ? (await res.text()).trim() : "";
    return VER_RE.test(t) ? t : null;
  } catch {
    return null;
  }
}
function installOrUpgrade(cur: string | null, target: string | undefined, quiet: boolean): boolean {
  const stdio: ["ignore", "inherit" | "ignore", "inherit" | "ignore"] = quiet
    ? ["ignore", "ignore", "ignore"]
    : ["ignore", "inherit", "inherit"];
  const tryCmd = (cmd: string[], extra: Record<string, string> = {}) => {
    const r = Bun.spawnSync(cmd, {
        env: { ...process.env, ONE_NO_MODIFY_PATH: "1", ...extra },
        stdio,
      }),
      next = r.exitCode === 0 ? readVersion() : null;
    return Boolean(next && (!target || next === target)) && (chmodOk(), true);
  };
  return (
    (Boolean(cur) && tryCmd([cliPath, "upgrade", ...(target ? ["--to", target] : [])])) ||
    tryCmd(
      ["sh", "-c", "curl -fsSL https://onestack.dev/install.sh | sh"],
      target ? { ONE_VERSION: target } : {},
    )
  );
}

const installed = readVersion();
if (installed && !isWritable()) process.exit(0);
if (bgWorker) {
  if (!offline && installed) {
    const t = pinned ?? (await fetchLatest(5000));
    if (t && t !== installed) installOrUpgrade(installed, t, true);
  }
  process.exit(0);
}
if (bgTrigger || (!strict && !forceUpgrade && installed && !pinned)) {
  if (installed && !offline) {
    let fresh = false;
    try {
      fresh = Date.now() - statSync(stampPath).mtimeMs < 6 * 3600_000;
    } catch {}
    if (!fresh) {
      touchStamp();
      try {
        Bun.spawn([process.execPath, import.meta.path, "--background-worker"], {
          env: process.env,
          stdio: ["ignore", "ignore", "ignore"],
          detached: true,
        }).unref();
      } catch {}
    }
  }
  if (installed) {
    chmodOk();
    process.exit(0);
  }
}

const target =
  pinned ??
  (!offline && (strict || forceUpgrade) && installed
    ? ((await fetchLatest(3000)) ?? undefined)
    : undefined);
if (installed && (!target || installed === target)) {
  chmodOk();
  process.exit(0);
}
const hint = `${target ? `ONE_VERSION=${target} ` : ""}curl -fsSL https://onestack.dev/install.sh | sh`;
if (offline) {
  if (installed) {
    console.warn(`Offline install: using installed One v${installed}.`);
    process.exit(0);
  }
  console[strict ? "error" : "warn"](
    `One CLI not found at ${cliPath} during offline install. Install manually with:\n  ${hint}`,
  );
  process.exit(strict ? 1 : 0);
}
if (installOrUpgrade(installed, target, false)) {
  touchStamp();
  process.exit(0);
}
if (installed && !pinned) {
  console.warn(`Could not upgrade One CLI (continuing with v${installed}).`);
  process.exit(0);
}
console[strict ? "error" : "warn"](
  `Could not auto-install One CLI${target ? ` v${target}` : ""}; install manually with:\n  ${hint}`,
);
if (strict) process.exit(1);
