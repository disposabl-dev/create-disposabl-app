import { LOOPBACK_HOSTS } from "./loopback.mjs";
import { killProcessGroup } from "./process.mjs";
import { parseEnvFile } from "../scripts/env.mjs";
import { navigateViaCanvasBridge } from "./navigation.mjs";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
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
import os from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { findChromiumBinary, launchCdpBrowser } from "./cdp.mjs";
import { createCanvasControlServer, createMacosDriver } from "./macos-driver.mjs";
import {
  buildSyncPlan,
  findAppDir,
  isMacosHostSupported,
  normalizeRoutePath,
  TARGET_SPECS,
} from "./planner.mjs";
import {
  createSandboxManager,
  formatUrlHost,
  isSandboxEnvironment,
  createSimulatorClient,
  mapMobileSimStep,
  probeLocalPeachRuntime,
  readLocalPeachDaemon,
} from "./sandbox.mjs";
import {
  clearSignedInSession,
  decodeJwtExpMs,
  DEFAULT_SESSION_ID,
  ensureCanvasDirs,
  extractConvexTokensFromSession,
  hasAuthState,
  lookupCacheEntry,
  makeVariantKey,
  pickAvailablePort,
  readSessionSnapshot,
  resolveSharedSessionPath,
  saveSignedInSession,
  sha256String,
  SIGNED_IN_SESSION_ID,
  withAsyncFileLock,
  writeCacheEntry,
  writeObjectBlob,
} from "./store.mjs";

const execFileAsync = promisify(execFile);
const HOME = os.homedir();
const PEACH_HOME = join(HOME, ".peach");
const IS_WIN = process.platform === "win32";
const AUTH_REDIRECT_RE = /^\/(sign-in|signin|login|log-in|get-started|auth)(\/|$)/i;

export function isLoopbackHttpUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export function computeWorkerCount(
  requested = null,
  { totalMem = os.totalmem(), cpus = os.cpus().length } = {},
) {
  if (typeof requested === "number" && Number.isInteger(requested) && requested >= 1) {
    return Math.min(6, requested);
  }
  const byMem = Math.max(1, Math.floor((totalMem / 1024 ** 3 - 2.5) / 1.1));
  const byCpu = Math.max(1, Math.floor(cpus * 0.75));
  return Math.max(1, Math.min(6, byMem, byCpu));
}

function safeRealpath(dir) {
  const abs = resolve(dir);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function resolveMainWorktreeRoot(worktreeRoot) {
  try {
    const out = execFileSync(
      "git",
      ["rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir", "--is-bare-repository"],
      {
        cwd: worktreeRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    )
      .trim()
      .split(/\r?\n/);
    if (out.length < 4) return null;
    const [toplevel, gitDir, commonDir, isBare] = out;
    if (!toplevel || !gitDir || !commonDir || isBare !== "false") return null;
    const realRoot = safeRealpath(worktreeRoot);
    if (safeRealpath(toplevel) !== realRoot) return null;

    const absGitDir = resolve(worktreeRoot, gitDir);
    const absCommon = resolve(worktreeRoot, commonDir);
    if (safeRealpath(absGitDir) === safeRealpath(absCommon)) return null;
    if (basename(absCommon) !== ".git") return null;

    const parent = dirname(absCommon);
    if (safeRealpath(parent) === realRoot) return null;

    const mainIsBare = execFileSync("git", ["rev-parse", "--is-bare-repository"], {
      cwd: parent,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return mainIsBare === "false" ? parent : null;
  } catch {
    return null;
  }
}

const OWN_CONVEX_ENV_KEYS = [
  "CONVEX_DEPLOYMENT",
  "CONVEX_URL",
  "VITE_CONVEX_URL",
  "CONVEX_SITE_URL",
  "CONVEX_DEPLOY_KEY",
  "CONVEX_DEPLOYMENT_TOKEN",
  "CONVEX_DEPLOY_CONFIG",
  "CONVEX_SELF_HOSTED_URL",
  "CONVEX_SELF_HOSTED_ADMIN_KEY",
];

const RESTRICTED_CONVEX_ENV_KEYS = [
  "CONVEX_DEPLOY_KEY",
  "CONVEX_DEPLOYMENT_TOKEN",
  "CONVEX_DEPLOY_CONFIG",
  "CONVEX_SELF_HOSTED_URL",
  "CONVEX_SELF_HOSTED_ADMIN_KEY",
];

function isUrlMatchingDevDeployment(rawUrl, deployment, kind) {
  const trimmed = String(rawUrl || "").trim();
  const match = /^(dev|local):([a-zA-Z0-9._-]+)$/.exec(String(deployment || "").trim());
  if (!trimmed || !match) return false;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const [, mode, slug] = match;
  if (mode === "local") {
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      LOOPBACK_HOSTS.has(parsed.hostname)
    );
  }
  const suffix = kind === "site" ? ".convex.site" : ".convex.cloud";
  return (
    parsed.protocol === "https:" &&
    parsed.hostname.toLowerCase() === `${slug.toLowerCase()}${suffix}`
  );
}

function mergeNonEmptyEnv(...sources) {
  const out = {};
  for (const src of sources) {
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) {
      if (v === undefined) continue;
      if (String(v).trim() || !(k in out)) {
        out[k] = v;
      }
    }
  }
  return out;
}

export function loadWorktreeDevEnv(worktreeRoot, appDir, baseEnv = process.env) {
  const localSources = [
    parseEnvFile(join(worktreeRoot, "packages", "backend", ".env")),
    parseEnvFile(join(worktreeRoot, "packages", "backend", ".env.local")),
    parseEnvFile(join(worktreeRoot, ".env")),
    parseEnvFile(join(worktreeRoot, ".env.local")),
    ...(appDir && appDir !== worktreeRoot
      ? [parseEnvFile(join(appDir, ".env")), parseEnvFile(join(appDir, ".env.local"))]
      : []),
    baseEnv ?? {},
  ];
  const localEnv = mergeNonEmptyEnv(...localSources);
  const hasOwnConvex = localSources.some((src) =>
    OWN_CONVEX_ENV_KEYS.some((key) => Boolean(String(src?.[key] || "").trim())),
  );
  // Linked worktrees don't track gitignored `.env.local`; inherit ONLY validated dev
  // Convex coordinates from the main checkout when the worktree defines none of its own.
  const mainRoot = hasOwnConvex ? null : resolveMainWorktreeRoot(worktreeRoot);
  const mainFallback = {};
  if (mainRoot) {
    const mainBackendFiles = [
      parseEnvFile(join(mainRoot, "packages", "backend", ".env")),
      parseEnvFile(join(mainRoot, "packages", "backend", ".env.local")),
    ];
    const mainExtraFiles = [
      parseEnvFile(join(mainRoot, ".env")),
      parseEnvFile(join(mainRoot, ".env.local")),
      parseEnvFile(join(mainRoot, "apps", "app", ".env")),
      parseEnvFile(join(mainRoot, "apps", "app", ".env.local")),
    ];
    const allMainFiles = [...mainBackendFiles, ...mainExtraFiles];
    const mainHasRestricted = allMainFiles.some((src) =>
      RESTRICTED_CONVEX_ENV_KEYS.some((k) => Boolean(String(src[k] || "").trim())),
    );
    const mainHasNonDev = allMainFiles.some((src) => {
      const dep = String(src.CONVEX_DEPLOYMENT || "")
        .trim()
        .split(/\s+/)[0];
      return Boolean(dep && !isDevConvexDeployment(dep));
    });
    if (!mainHasRestricted && !mainHasNonDev) {
      const mainBackend = mergeNonEmptyEnv(...mainBackendFiles);
      const mainExtra = mergeNonEmptyEnv(...mainExtraFiles);
      const dep = String(mainBackend.CONVEX_DEPLOYMENT || mainExtra.CONVEX_DEPLOYMENT || "")
        .trim()
        .split(/\s+/)[0];
      if (isDevConvexDeployment(dep)) {
        mainFallback.CONVEX_DEPLOYMENT = dep;
        const cloudUrl = mainBackend.CONVEX_URL || mainExtra.CONVEX_URL;
        const viteUrl = mainExtra.VITE_CONVEX_URL || cloudUrl;
        const siteUrl = mainBackend.CONVEX_SITE_URL || mainExtra.CONVEX_SITE_URL;
        if (isUrlMatchingDevDeployment(cloudUrl, dep, "cloud")) {
          mainFallback.CONVEX_URL = cloudUrl;
        }
        if (isUrlMatchingDevDeployment(viteUrl, dep, "cloud")) {
          mainFallback.VITE_CONVEX_URL = viteUrl;
        } else if (mainFallback.CONVEX_URL) {
          mainFallback.VITE_CONVEX_URL = mainFallback.CONVEX_URL;
        }
        if (isUrlMatchingDevDeployment(siteUrl, dep, "site")) {
          mainFallback.CONVEX_SITE_URL = siteUrl;
        }
      }
    }
  }
  const merged = mergeNonEmptyEnv(mainFallback, localEnv);
  if (!String(merged.VITE_CONVEX_URL || "").trim() && String(merged.CONVEX_URL || "").trim()) {
    merged.VITE_CONVEX_URL = merged.CONVEX_URL;
  }
  return merged;
}

export function resolveSourceKey(opts = {}, env = null) {
  const base = opts.devUrl
    ? `url:${String(opts.devUrl).replace(/\/+$/, "")}`
    : opts.devPort
      ? `port:${Number(opts.devPort)}`
      : "local";
  const convexUrl = env?.VITE_CONVEX_URL || env?.CONVEX_URL || "";
  return convexUrl ? `${base}|cx:${sha256String(convexUrl).slice(0, 8)}` : base;
}

export function prepareCommandInvocation(bin, args = [], platform = process.platform) {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    const q = (arg) => {
      const s = String(arg);
      if (!s) return '""';
      const esc = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
      return /[\s&()<>^|"%!]/.test(s) ? `"${esc}"` : s;
    };
    return {
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", `"${[q(bin), ...args.map(q)].join(" ")}"`],
      extraOpts: { windowsVerbatimArguments: true },
    };
  }
  return { command: bin, args, extraOpts: {} };
}

function resolveExecutable(name, searchDirs = []) {
  const exts = IS_WIN ? [".exe", ".cmd", ".bat", ""] : [""];
  const dirs = [
    ...searchDirs.filter(Boolean).map((d) => join(d, "node_modules", ".bin")),
    join(PEACH_HOME, "bin"),
    join(HOME, ".local", "bin"),
    join(HOME, ".bun", "bin"),
    ...(IS_WIN ? [] : ["/opt/homebrew/bin", "/usr/local/bin"]),
    ...(process.env.PATH || "").split(IS_WIN ? ";" : ":").filter(Boolean),
  ];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = join(dir, `${name}${ext}`);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

export function findChromeExecutable(platform = process.platform, env = process.env) {
  return findChromiumBinary({ headless: false, platform, env })?.executablePath ?? null;
}

export function buildBrowserArgs(platform = process.platform, spki = null) {
  const base = [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--font-render-hinting=none",
  ];
  const gpu =
    platform === "darwin"
      ? ["--use-gl=angle", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]
      : platform === "linux"
        ? [
            "--use-gl=angle",
            "--use-angle=swiftshader",
            "--enable-unsafe-swiftshader",
            "--ignore-gpu-blocklist",
          ]
        : ["--enable-gpu", "--ignore-gpu-blocklist"];
  return [...base, ...gpu, ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : [])];
}

async function launchChromium(_searchDirs, spki = null, { headless = true, signal = null } = {}) {
  const extraArgs = headless
    ? buildBrowserArgs(process.platform, spki)
    : ["--no-sandbox", ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : [])];
  try {
    return await launchCdpBrowser({ headless, spki, extraArgs, signal });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed launching Chromium via CDP (${detail}). Install Google Chrome or set DISPOSABL_CHROME_BIN.`,
    );
  }
}

export function remapLoopbackStorageState(storageState, targetUrl) {
  if (!storageState || !isLoopbackHttpUrl(targetUrl)) return storageState;
  const targetOrigin = new URL(targetUrl).origin;
  const origins = Array.isArray(storageState.origins) ? storageState.origins : [];
  if (origins.some((o) => o?.origin === targetOrigin)) return storageState;
  const src = origins.find((o) => isLoopbackHttpUrl(o?.origin) && o?.localStorage?.length > 0);
  if (!src) return storageState;
  return {
    cookies: Array.isArray(storageState.cookies) ? storageState.cookies : [],
    origins: [...origins, { origin: targetOrigin, localStorage: src.localStorage }],
  };
}

function readPngRawDimensions(buf) {
  if (Buffer.isBuffer(buf) && buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }
  return { width: 0, height: 0 };
}

function readPngCssDimensions(buf, dpr = 1, fallbackW = 0, fallbackH = 0) {
  const raw = readPngRawDimensions(buf);
  if (raw.width > 0 && raw.height > 0) {
    return {
      width: Math.round(raw.width / Math.max(1, dpr)),
      height: Math.round(raw.height / Math.max(1, dpr)),
    };
  }
  return { width: fallbackW, height: fallbackH };
}

function computeMobileCardDimensions(buf, vp) {
  const raw = readPngRawDimensions(buf);
  const displayW = vp.width;
  const displayH =
    raw.width > 0 && raw.height > 0 ? Math.round(displayW * (raw.height / raw.width)) : vp.height;
  return {
    viewportWidth: displayW,
    viewportHeight: displayH,
    contentWidth: displayW,
    contentHeight: displayH,
    pixelWidth: raw.width || Math.round(displayW * (vp.dpr ?? 2)),
    pixelHeight: raw.height || Math.round(displayH * (vp.dpr ?? 2)),
    devicePtW: vp.ptW ?? vp.width,
    devicePtH: vp.ptH ?? vp.height,
  };
}

export function computeMacosCardDimensions(buf, vp, desktopWindowSize = null) {
  const raw = readPngRawDimensions(buf);
  const fallbackW = desktopWindowSize?.width || vp?.width || 1280;
  const fallbackH = desktopWindowSize?.height || vp?.height || 840;
  if (raw.width <= 0 || raw.height <= 0) {
    return {
      viewportWidth: fallbackW,
      viewportHeight: fallbackH,
      contentWidth: fallbackW,
      contentHeight: fallbackH,
      pixelWidth: Math.round(fallbackW * (vp?.dpr ?? 2)),
      pixelHeight: Math.round(fallbackH * (vp?.dpr ?? 2)),
    };
  }
  let scale = 1;
  if (desktopWindowSize?.width > 0) {
    const ratio = raw.width / desktopWindowSize.width;
    scale = ratio >= 1.5 ? Math.max(1, Math.min(3, Math.round(ratio))) : 1;
  } else {
    scale = raw.width > 1440 ? 2 : 1;
  }
  const displayW = Math.round(raw.width / scale);
  const displayH = Math.round(raw.height / scale);
  return {
    viewportWidth: displayW,
    viewportHeight: displayH,
    contentWidth: displayW,
    contentHeight: displayH,
    pixelWidth: raw.width,
    pixelHeight: raw.height,
  };
}

export function extractMacosRuntimeError(stderr) {
  const lines = String(stderr || "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd());
  const errIdx = lines.findIndex((l) =>
    /^\s*(?:error|uncaught(?:\s+\w*error)?|\w*Error)\s*:/i.test(l),
  );
  if (errIdx < 0) return null;
  const collected = [lines[errIdx].trim()];
  for (let i = errIdx + 1; i < lines.length && collected.length < 5; i++) {
    const line = lines[i].trim();
    if (!line) break;
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/.test(line)) break;
    if (/^sandbox_extension_issue_file_to_process\b/.test(line)) break;
    collected.push(line);
  }
  return normalizeRuntimeError(collected.join("\n"));
}

export function extractMacosJobRuntimeErrors(stderr, jobCount, markerPrefix = null) {
  const out = Array.from({ length: Math.max(0, jobCount) }, () => null);
  const raw = String(stderr || "");
  if (!raw || jobCount <= 0) return out;
  if (markerPrefix) {
    const escaped = markerPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`${escaped}(\\d+)__`, "g");
    const hits = [];
    for (const m of raw.matchAll(re)) {
      const idx = Number(m[1]);
      if (Number.isInteger(idx) && idx >= 0 && idx < jobCount) {
        hits.push({ idx, start: m.index, end: m.index + m[0].length });
      }
    }
    if (hits.length > 0) {
      for (let i = 0; i < hits.length; i++) {
        const sliceStart = hits[i].end;
        const sliceEnd = i + 1 < hits.length ? hits[i + 1].start : raw.length;
        const err = extractMacosRuntimeError(raw.slice(sliceStart, sliceEnd));
        if (err && !out[hits[i].idx]) out[hits[i].idx] = err;
      }
      return out;
    }
  }
  if (jobCount === 1) {
    out[0] = extractMacosRuntimeError(raw);
  }
  return out;
}

export function parseOneTestJsonOutput(stdout) {
  const raw = String(stdout || "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.tests)) return parsed;
  } catch {
    /* noise may precede/follow JSON (e.g. macOS OSLog lines) */
  }
  let lastValid = null;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "{") continue;
    if (i > 0 && raw[i - 1] !== "\n" && raw[i - 1] !== "\r") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < raw.length; j++) {
      const ch = raw[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end > i) {
      try {
        const candidate = JSON.parse(raw.slice(i, end + 1));
        if (candidate && typeof candidate === "object" && Array.isArray(candidate.tests)) {
          lastValid = candidate;
        }
      } catch {
        /* keep scanning */
      }
      i = end;
    }
  }
  return lastValid;
}

export function spawnCommandWithCapture(
  bin,
  args,
  { cwd, env, timeoutMs = 120_000, signal = null } = {},
) {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      resolvePromise({ code: null, stdout: "", stderr: "", timedOut: false, aborted: true });
      return;
    }
    const inv = prepareCommandInvocation(bin, args);
    const child = spawn(inv.command, inv.args, {
      cwd,
      env,
      detached: !IS_WIN,
      stdio: ["ignore", "pipe", "pipe"],
      ...inv.extraOpts,
    });
    const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let exited = false;
    let exitCode = null;

    const appendBounded = (cur, chunk) => {
      const next = cur + String(chunk);
      return next.length > MAX_CAPTURE_BYTES ? next.slice(-MAX_CAPTURE_BYTES) : next;
    };
    child.stdout?.on("data", (d) => {
      stdout = appendBounded(stdout, d);
    });
    child.stderr?.on("data", (d) => {
      stderr = appendBounded(stderr, d);
    });

    let closeFallbackTimer = null;
    const cleanup = () => {
      clearTimeout(timer);
      if (closeFallbackTimer) clearTimeout(closeFallbackTimer);
      signal?.removeEventListener("abort", onAbort);
    };
    const settle = (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise({ code: code ?? exitCode ?? 1, stdout, stderr, timedOut, aborted });
    };
    const terminateProcessGroup = (sig) => {
      if (!child.pid) return;
      if (IS_WIN) {
        try {
          spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        } catch {
          /* ignore */
        }
        return;
      }
      try {
        process.kill(-child.pid, sig);
      } catch {
        /* already gone */
      }
    };
    const armCloseFallback = (delayMs) => {
      if (settled || closeFallbackTimer) return;
      closeFallbackTimer = setTimeout(() => {
        terminateProcessGroup("SIGKILL");
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle(exitCode ?? 1);
      }, delayMs);
      closeFallbackTimer.unref?.();
    };
    const forceStop = () => {
      killProcessGroup(child, 2500);
      if (exited) {
        terminateProcessGroup("SIGTERM");
        armCloseFallback(300);
      } else {
        armCloseFallback(3500);
      }
    };

    const onAbort = () => {
      aborted = true;
      forceStop();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      forceStop();
    }, timeoutMs);
    timer.unref?.();

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(err);
    });
    child.once("exit", (code) => {
      exited = true;
      exitCode = code ?? 1;
      if (timedOut || aborted) {
        terminateProcessGroup("SIGTERM");
        armCloseFallback(300);
      }
    });
    child.once("close", (code) => {
      settle(code);
    });
  });
}

function resolveBuiltMacosAppPath(macosBuildDir) {
  const macosDir = join(macosBuildDir, "macos");
  const lastAppFile = join(macosDir, "last-app");
  if (existsSync(lastAppFile)) {
    try {
      const firstLine = readFileSync(lastAppFile, "utf8").split(/\r?\n/)[0]?.trim();
      if (firstLine) {
        const candidate = resolve(macosDir, firstLine);
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      /* fall through to directory scan */
    }
  }
  for (const dir of [macosDir, macosBuildDir]) {
    if (!existsSync(dir)) continue;
    try {
      const entry = readdirSync(dir, { withFileTypes: true }).find(
        (d) => d.isDirectory() && d.name.endsWith(".app"),
      );
      if (entry) return join(dir, entry.name);
    } catch {
      /* ignore */
    }
  }
  return null;
}

const KEEP_MACOS_BUILDS = 2;
const MACOS_BUILD_LOCK_STALE_MS = 240_000;
const MACOS_USE_LEASE_STALE_MS = 10 * 60_000;

function isPidAliveLocal(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function acquireMacosBuildLease(buildsRoot, buildHash) {
  mkdirSync(buildsRoot, { recursive: true });
  const leasePath = join(
    buildsRoot,
    `.use-${buildHash}-${process.pid}-${randomBytes(4).toString("hex")}.lock`,
  );
  writeFileSync(leasePath, `${process.pid}\n`, { mode: 0o600 });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    rmSync(leasePath, { force: true });
  };
}

function isMacosBuildHashInUse(buildsRoot, buildHash) {
  const now = Date.now();
  const buildLock = join(buildsRoot, `.build-${buildHash}.lock`);
  if (existsSync(buildLock)) {
    try {
      if (now - statSync(buildLock).mtimeMs < MACOS_BUILD_LOCK_STALE_MS) return true;
    } catch {
      /* ignore race */
    }
  }
  const prefix = `.use-${buildHash}-`;
  try {
    for (const name of readdirSync(buildsRoot)) {
      if (!name.startsWith(prefix) || !name.endsWith(".lock")) continue;
      const full = join(buildsRoot, name);
      try {
        const st = statSync(full);
        const pid = Number(readFileSync(full, "utf8").trim());
        if (now - st.mtimeMs >= MACOS_USE_LEASE_STALE_MS || (pid > 0 && !isPidAliveLocal(pid))) {
          rmSync(full, { force: true });
          continue;
        }
        return true;
      } catch {
        /* ignore race */
      }
    }
  } catch {
    /* ignore */
  }
  return false;
}

export function isSafeForCanvasDevBuild(devEnv) {
  if (!devEnv || typeof devEnv !== "object") return true;
  for (const blockedVar of [
    "CONVEX_DEPLOYMENT_TOKEN",
    "CONVEX_DEPLOY_CONFIG",
    "CONVEX_SELF_HOSTED_URL",
    "CONVEX_SELF_HOSTED_ADMIN_KEY",
  ]) {
    if (String(devEnv[blockedVar] || "").trim()) return false;
  }
  const deployKey = String(devEnv.CONVEX_DEPLOY_KEY || "").trim();
  if (deployKey) {
    const keyTarget = deployKey.split("|")[0].trim();
    if (!isDevConvexDeployment(keyTarget)) return false;
  }
  const deployment = String(devEnv.CONVEX_DEPLOYMENT || "").trim();
  if (deployment) {
    return isDevConvexDeployment(deployment);
  }
  const convexUrl = normalizeConvexUrl(devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || "");
  if (convexUrl) {
    return isLoopbackHttpUrl(convexUrl);
  }
  return true;
}

function evictOldMacosBuilds(buildsRoot, keepHash, keepCount = KEEP_MACOS_BUILDS) {
  if (!existsSync(buildsRoot)) return;
  try {
    const entries = [];
    for (const ent of readdirSync(buildsRoot, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
      const full = join(buildsRoot, ent.name);
      let usedAt = 0;
      const metaFile = join(full, ".canvas-build-meta.json");
      if (existsSync(metaFile)) {
        try {
          const meta = JSON.parse(readFileSync(metaFile, "utf8"));
          const parsedTs = Date.parse(meta?.lastUsedAt || meta?.builtAt || "");
          if (Number.isFinite(parsedTs)) usedAt = parsedTs;
        } catch {
          /* fall back to mtime */
        }
      }
      if (!usedAt) {
        try {
          usedAt = statSync(full).mtimeMs;
        } catch {
          usedAt = 0;
        }
      }
      entries.push({ name: ent.name, full, usedAt });
    }
    entries.sort((a, b) => b.usedAt - a.usedAt);
    const keepSet = new Set([keepHash]);
    for (const item of entries) {
      if (keepSet.size >= Math.max(1, keepCount)) break;
      keepSet.add(item.name);
    }
    for (const item of entries) {
      if (keepSet.has(item.name)) continue;
      // Never delete an in-progress build or a build actively leased by another worktree's capture!
      if (isMacosBuildHashInUse(buildsRoot, item.name)) continue;
      rmSync(item.full, { recursive: true, force: true });
    }
  } catch {
    /* ignore cache eviction errors */
  }
}

export async function buildMacosApp(appDir, worktreeRoot, paths, opts = {}) {
  const devEnv = opts.env
    ? loadWorktreeDevEnv(worktreeRoot, appDir, opts.env)
    : loadWorktreeDevEnv(worktreeRoot, appDir);
  const canvasDev = isSafeForCanvasDevBuild(devEnv);
  const macosBuildHash = sha256String(
    [
      opts.macosFingerprint || opts.appFingerprint || "",
      opts.convexUrl || "",
      canvasDev ? "canvas-dev-1" : "canvas-dev-0",
    ].join("|"),
  ).slice(0, 24);
  const macosBuildsRoot = paths.macosBuildsDir || join(paths.appRoot, "macos-builds");
  const macosBuildDir = join(macosBuildsRoot, macosBuildHash);
  const metaPath = join(macosBuildDir, ".canvas-build-meta.json");

  const readCachedMeta = () => {
    if (!existsSync(metaPath)) return null;
    try {
      const meta = JSON.parse(readFileSync(metaPath, "utf8"));
      if (
        meta?.buildFingerprint === macosBuildHash &&
        typeof meta?.appPath === "string" &&
        existsSync(meta.appPath)
      ) {
        return meta;
      }
    } catch {
      /* ignore corrupt meta */
    }
    return null;
  };

  if (!opts.forceRebuild) {
    // Acquire optional usage lease BEFORE re-checking cached meta so eviction cannot race
    const lease = opts.holdLease ? acquireMacosBuildLease(macosBuildsRoot, macosBuildHash) : null;
    const cachedMeta = readCachedMeta();
    if (cachedMeta) {
      try {
        const tmpTouch = `${metaPath}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
        writeFileSync(
          tmpTouch,
          JSON.stringify({ ...cachedMeta, lastUsedAt: new Date().toISOString() }, null, 2) + "\n",
        );
        renameSync(tmpTouch, metaPath);
      } catch {
        /* non-fatal touch error */
      }
      return {
        appPath: cachedMeta.appPath,
        cached: true,
        buildHash: macosBuildHash,
        canvasDev,
        releaseLease: lease,
      };
    }
    lease?.();
  }

  mkdirSync(macosBuildsRoot, { recursive: true });
  return withAsyncFileLock(
    join(macosBuildsRoot, `.build-${macosBuildHash}.lock`),
    async () => {
      if (!opts.forceRebuild) {
        const lease = opts.holdLease
          ? acquireMacosBuildLease(macosBuildsRoot, macosBuildHash)
          : null;
        const postLockMeta = readCachedMeta();
        if (postLockMeta) {
          return {
            appPath: postLockMeta.appPath,
            cached: true,
            buildHash: macosBuildHash,
            canvasDev,
            releaseLease: lease,
          };
        }
        lease?.();
      }

      const oneBin = opts.oneBin || resolveExecutable("one", [appDir, worktreeRoot]);
      if (!oneBin && typeof opts.runCommand !== "function") {
        throw new Error("Could not find `one` CLI to build the macOS app.");
      }
      mkdirSync(macosBuildDir, { recursive: true });
      rmSync(metaPath, { force: true });
      const env = {
        ...devEnv,
        DISPOSABL_MACOS_BUILD: "1",
        ONE_PLATFORM: "macos",
        ...(canvasDev ? { ONE_PUBLIC_DISPOSABL_CANVAS_DEV: "1" } : {}),
        CI: "1",
      };
      const args = ["build", "--root", appDir, "--target", "macos", "--outdir", macosBuildDir];
      const res =
        typeof opts.runCommand === "function"
          ? await opts.runCommand({
              kind: "build",
              bin: oneBin || "one",
              args,
              cwd: appDir,
              env,
              buildDir: macosBuildDir,
              buildHash: macosBuildHash,
              canvasDev,
              signal: opts.signal ?? null,
            })
          : await spawnCommandWithCapture(oneBin, args, {
              cwd: appDir,
              env,
              timeoutMs: 180_000,
              signal: opts.signal ?? null,
            });
      if (res?.aborted || opts.signal?.aborted) {
        throw new Error("macOS build aborted.");
      }
      if (res?.timedOut) {
        throw new Error("Timed out building macOS app (180s).");
      }
      if (res?.code !== 0) {
        const detail = `${res?.stderr || ""}\n${res?.stdout || ""}`
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-4)
          .join(" | ")
          .slice(0, 320);
        throw new Error(`Failed building macOS app${detail ? `: ${detail}` : "."}`);
      }
      const appPath = res?.appPath || resolveBuiltMacosAppPath(macosBuildDir);
      if (!appPath || !existsSync(appPath)) {
        throw new Error(`macOS build completed but no .app bundle was found in ${macosBuildDir}.`);
      }
      const nowIso = new Date().toISOString();
      const tmpMeta = `${metaPath}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
      writeFileSync(
        tmpMeta,
        JSON.stringify(
          {
            buildFingerprint: macosBuildHash,
            appPath,
            canvasDev,
            builtAt: nowIso,
            lastUsedAt: nowIso,
          },
          null,
          2,
        ) + "\n",
      );
      renameSync(tmpMeta, metaPath);
      const lease = opts.holdLease ? acquireMacosBuildLease(macosBuildsRoot, macosBuildHash) : null;
      evictOldMacosBuilds(macosBuildsRoot, macosBuildHash, opts.keepBuilds ?? KEEP_MACOS_BUILDS);
      return { appPath, cached: false, buildHash: macosBuildHash, canvasDev, releaseLease: lease };
    },
    { timeoutMs: 210_000, staleMs: MACOS_BUILD_LOCK_STALE_MS },
  );
}

export async function captureMacosBatch(plan, jobs, paths, warnings, opts = {}) {
  if (!jobs.length || opts.signal?.aborted) return [];
  const hostPlatform = opts.platform ?? process.platform;
  const hostArch = opts.arch ?? process.arch;
  if (!isMacosHostSupported(hostPlatform, hostArch)) {
    warnings.push(
      `Skipped macOS capture: native macOS screenshots require an Apple Silicon macOS host (current host: ${hostPlatform}/${hostArch}).`,
    );
    return [];
  }

  const needsSignedIn = jobs.some((j) => j.sessionId === SIGNED_IN_SESSION_ID);
  let resolvedTokens = opts.sessionTokens ?? null;
  if (needsSignedIn && !resolvedTokens) {
    const tokenRes = await ensureFreshCanvasTokens(paths, opts.convexUrl ?? null, {
      appDir: plan.appDir,
      env: opts.env,
    });
    if (tokenRes.ok && tokenRes.tokens) {
      resolvedTokens = tokenRes.tokens;
    } else {
      warnings.push(
        tokenRes.reason ||
          "Skipped signed-in macOS capture: could not obtain fresh Canvas dev tokens.",
      );
    }
  }

  const runnable = [];
  for (const job of jobs) {
    const cleanRoute = job.route ? normalizeRoutePath(job.route) : "/";
    if (job.sessionId === SIGNED_IN_SESSION_ID) {
      if (!resolvedTokens) continue;
      if (!plan.scheme) {
        warnings.push(
          `Skipped macOS signed-in capture for ${cleanRoute}: set "scheme" in disposabl.json to enable Canvas control handoff.`,
        );
        continue;
      }
    } else if (cleanRoute !== "/" && !plan.scheme) {
      warnings.push(
        `Skipped macOS route ${cleanRoute}: set "scheme" in disposabl.json to deep-link non-root macOS routes.`,
      );
      continue;
    }
    runnable.push({ job, cleanRoute });
  }
  if (!runnable.length) return [];

  // Sort by (sessionId, theme, route) so a single warm launch performs at most 1 session switch
  // and minimal theme switches across the batch.
  runnable.sort((a, b) => {
    const sa = a.job.sessionId === SIGNED_IN_SESSION_ID ? 1 : 0;
    const sb = b.job.sessionId === SIGNED_IN_SESSION_ID ? 1 : 0;
    if (sa !== sb) return sa - sb;
    const th = String(a.job.theme || "").localeCompare(String(b.job.theme || ""));
    if (th !== 0) return th;
    if (a.cleanRoute === "/" && b.cleanRoute !== "/") return -1;
    if (b.cleanRoute === "/" && a.cleanRoute !== "/") return 1;
    return a.cleanRoute.localeCompare(b.cleanRoute);
  });

  const oneBin = opts.oneBin || resolveExecutable("one", [plan.appDir, paths.worktreeRoot]);
  if (!oneBin && typeof opts.runCommand !== "function") {
    warnings.push("Skipped macOS capture: could not find `one` CLI.");
    return [];
  }

  let appPath;
  let canvasDev = false;
  let releaseBuildLease = null;
  try {
    ({
      appPath,
      canvasDev,
      releaseLease: releaseBuildLease,
    } = await buildMacosApp(plan.appDir, paths.worktreeRoot, paths, {
      appFingerprint: plan.appFingerprint,
      macosFingerprint: plan.macosFingerprint ?? plan.appFingerprint,
      convexUrl: opts.convexUrl ?? null,
      forceRebuild: Boolean(opts.forceRebuild),
      holdLease: true,
      oneBin,
      runCommand: opts.runCommand,
      env: opts.env,
      signal: opts.signal ?? null,
    }));
  } catch (err) {
    if (!opts.signal?.aborted) {
      warnings.push(`macOS capture failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return [];
  }

  if (opts.signal?.aborted) {
    releaseBuildLease?.();
    return [];
  }

  const filteredRunnable = runnable.filter(({ job, cleanRoute }) => {
    if (job.sessionId === SIGNED_IN_SESSION_ID && !canvasDev) {
      warnings.push(
        `Skipped macOS signed-in capture for ${cleanRoute}: Canvas dev bridge is disabled on non-dev Convex deployments.`,
      );
      return false;
    }
    return true;
  });
  if (!filteredRunnable.length) {
    releaseBuildLease?.();
    return [];
  }

  const env = {
    ...loadWorktreeDevEnv(paths.worktreeRoot, plan.appDir, opts.env),
    CI: "1",
  };
  const driver = await createMacosDriver({
    appDir: plan.appDir,
    worktreeRoot: paths.worktreeRoot,
    paths,
    appPath,
    scheme: plan.scheme,
    canvasDev,
    desktopWindowSize: plan.desktopWindowSize,
    oneBin,
    env,
    runCommand: opts.runCommand,
    driver: opts.macosDriver,
    spawnApp: opts.spawnMacosApp,
    openUrl: opts.openMacosUrl,
    sendSocketCommand: opts.sendMacosSocketCommand,
    spawnCommandWithCapture,
    parseOneTestJsonOutput,
    extractMacosJobRuntimeErrors,
  });

  const results = [];
  const persistedJobs = new Set();
  const shouldUpdateCache = opts.updateCache !== false;
  const persistItem = (item) => {
    if (!item || opts.signal?.aborted) return;
    const { job, png, nodes, runtimeError } = item;
    if (persistedJobs.has(job)) return;
    persistedJobs.add(job);
    const dims = computeMacosCardDimensions(png, job.viewport, plan.desktopWindowSize);
    const frameBlob = writeObjectBlob(paths, png, "png");
    const nodesBlob = Array.isArray(nodes)
      ? writeObjectBlob(paths, Buffer.from(JSON.stringify(nodes), "utf8"), "json")
      : null;
    const entry = {
      frameHash: frameBlob.hash,
      frameFile: frameBlob.fileName,
      nodesFile: nodesBlob ? nodesBlob.fileName : null,
      ...dims,
      scrollable: false,
      hasDeviceFrame: false,
      runtimeError: runtimeError ?? null,
    };
    if (shouldUpdateCache) {
      writeCacheEntry(paths, job.inputHash, entry);
      opts.onFrameCaptured?.({ job, entry });
    }
    results.push({ job, entry });
  };
  try {
    const captured = await driver.runBatch({
      runnable: filteredRunnable,
      tokens: resolvedTokens,
      warnings,
      signal: opts.signal ?? null,
      onItemCaptured: persistItem,
    });
    for (const item of captured) {
      if (opts.signal?.aborted) break;
      persistItem(item);
    }
  } finally {
    await driver.close().catch(() => {});
    releaseBuildLease?.();
  }
  return results;
}

const TRANSIENT_BUNDLE_LOAD_ERROR_RE =
  /failed to load (?:native bundle|Expo manifest)|could not load Expo manifest|(?:\[peach\]|\bpeach\b)[^\n]*failed to load app\b(?:\s*[:(]|$)/i;

export function isTransientBundleLoadError(errorText) {
  return typeof errorText === "string" && TRANSIENT_BUNDLE_LOAD_ERROR_RE.test(errorText);
}

const PEACH_ERRORS_HEADER_RE = /^\d+\s+error\(s\):[ \t]*(?:\r?\n)*/i;
const PEACH_TIMESTAMP_LINE_RE = /^\s*\[\d{1,2}:\d{2}:\d{2}(?:[ \t]+[^\s\]][^\]]*)?\]/;
const BENIGN_RESIZE_OBSERVER_LINE_RE =
  /^(?:\[[^\]]+\]\s*)?(?:(?:uncaught\s+)?(?:error:\s*)?)?resizeobserver\s+loop\s+(?:completed\s+with\s+undelivered\s+notifications|limit\s+exceeded)\.?(?:\s+(?:https?:\S+|file:\S+|\S+:\d+(?::\d+)?))?$/i;

function isBenignResizeObserverEntry(entry) {
  const lines = String(entry || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  if (!BENIGN_RESIZE_OBSERVER_LINE_RE.test(lines[0])) return false;
  return lines.slice(1).every((l) => /^(?:at\s+|https?:|file:|\S+:\d+(?::\d+)?)/i.test(l));
}

function splitPeachErrorEntries(body) {
  const entries = [];
  let current = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (current.length > 0) {
        entries.push(current.join("\n"));
        current = [];
      }
      continue;
    }
    if (PEACH_TIMESTAMP_LINE_RE.test(line) && current.length > 0) {
      entries.push(current.join("\n"));
      current = [line];
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) {
    entries.push(current.join("\n"));
  }
  return entries;
}

export function normalizeRuntimeError(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  if (/^\(?(?:no errors(?: captured)?|standby — no errors captured)\)?\.?$/i.test(text)) {
    return null;
  }
  if (PEACH_ERRORS_HEADER_RE.test(text)) {
    const body = text.replace(PEACH_ERRORS_HEADER_RE, "");
    if (!body.trim()) return null;
    const entries = splitPeachErrorEntries(body);
    const remaining = entries.filter((entry) => !isBenignResizeObserverEntry(entry));
    if (remaining.length === 0) return null;
    if (remaining.length === entries.length) return text.slice(0, 600);
    return `${remaining.length} error(s):\n\n${remaining.join("\n\n")}`.slice(0, 600);
  }
  if (isBenignResizeObserverEntry(text)) {
    return null;
  }
  return text.slice(0, 600);
}

export function readPeachBridgeMeta(opts = {}) {
  const readJ = (files) => {
    for (const f of files) {
      if (existsSync(f)) {
        try {
          return JSON.parse(readFileSync(f, "utf8"));
        } catch {
          /* ignore */
        }
      }
    }
    return null;
  };
  const daemon = readLocalPeachDaemon(opts);
  if (!daemon) return null;
  const peachHome = opts.peachHome ?? PEACH_HOME;
  const host = daemon.host || "127.0.0.1";
  const bridgePort = daemon.port;
  const rt = daemon.activeRuntime || "";
  const transport = readJ([
    `/run/peachd/fetch-transport-${bridgePort}.json`,
    join(peachHome, "fetch-transport", `${bridgePort}.json`),
  ]);
  const tPort = Number(transport?.port || 0);
  return {
    source: daemon.source,
    host,
    bridgePort,
    token: daemon.token,
    runtimeHost: rt
      ? `http://${Buffer.from(rt, "utf8").toString("hex")}.runtime.localhost:${bridgePort}`
      : `http://${formatUrlHost(host)}:${bridgePort}`,
    fetchProxyOrigin: tPort ? `https://127.0.0.1:${tPort}` : null,
    spki: transport?.spki ? String(transport.spki) : null,
  };
}

export async function isPeachBridgeAlive(meta, opts = {}) {
  if (!meta) return false;
  const fetchImpl = typeof opts.fetchImpl === "function" ? opts.fetchImpl : fetch;
  try {
    const headers = meta.token ? { Authorization: `Bearer ${meta.token}` } : undefined;
    const res = await fetchImpl(
      `http://${formatUrlHost(meta.host || "127.0.0.1")}:${meta.bridgePort}/`,
      {
        headers,
        signal: AbortSignal.timeout(1000),
      },
    );
    return res.status < 500;
  } catch {
    return false;
  }
}

export async function resolveInteractiveTargetUrl({
  target,
  orientation,
  theme = "light",
  devUrl,
  devPort,
  sandboxStatus = null,
  sandboxBrowserUrl = null,
}) {
  const spec = TARGET_SPECS[target];
  if (spec?.engine === "macos") {
    return { kind: "static", interactive: false, url: null };
  }
  if (spec?.engine === "peach") {
    if (devPort && sandboxStatus?.localMode === "peach-daemon") {
      const meta = readPeachBridgeMeta();
      if (meta && (await isPeachBridgeAlive(meta))) {
        const isFoldable = target === "ios-duo";
        const posture = isFoldable ? orientation || "closed" : null;
        const peachOrient = isFoldable
          ? posture === "open" || posture === "laptop"
            ? "landscape"
            : "portrait"
          : orientation || "portrait";
        const qs = new URLSearchParams({
          device: spec.device,
          renderResolution: "medium",
          orientation: peachOrient,
          landscapeSide: "left",
          frameless: "1",
          showFrame: "0",
          showMenuBar: "0",
          showRail: "0",
          transparentStage: "1",
          colorScheme: theme === "dark" ? "dark" : "light",
          bundle: `http://127.0.0.1:${devPort}/native.bundle?host=peach&hot=true&platform=${target === "android" ? "android" : "ios"}`,
          ...(posture ? { posture, rest: posture } : {}),
          ...(meta.fetchProxyOrigin ? { fetchProxyOrigin: meta.fetchProxyOrigin } : {}),
        });
        return { kind: "peach", interactive: true, url: `${meta.runtimeHost}/rn/${devPort}?${qs}` };
      }
    }
    const remoteBrowserUrl = sandboxBrowserUrl || sandboxStatus?.browserUrl || null;
    if (sandboxStatus?.connected && remoteBrowserUrl) {
      return { kind: "remote-sandbox", interactive: false, url: remoteBrowserUrl };
    }
    return { kind: "unavailable", interactive: false, url: null };
  }
  return { kind: "web", interactive: true, url: devUrl };
}

async function waitForHttp(url, timeoutMs = 45_000, getAbort = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const abort = getAbort?.();
    if (abort) return { ok: false, reason: abort };
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (res.status < 500) return { ok: true, reason: null };
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { ok: false, reason: "timeout" };
}

async function resolveOrStartDevServer(appDir, worktreeRoot, opts = {}) {
  const signal = opts.signal ?? null;
  if (signal?.aborted) throw new Error("Capture aborted.");
  if (opts.devUrl) {
    const parsed = new URL(opts.devUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported dev server URL protocol "${parsed.protocol}".`);
    }
    const url = parsed.toString().replace(/\/+$/, "");
    const chk = await waitForHttp(url, 8000, () => (signal?.aborted ? "aborted" : null));
    if (!chk.ok) throw new Error(`Dev server at ${url} is not reachable (${chk.reason}).`);
    return {
      url,
      port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)),
      isLoopback: isLoopbackHttpUrl(url),
      owned: false,
      alive: () => true,
      stop: () => {},
    };
  }
  if (opts.devPort) {
    const url = `http://127.0.0.1:${opts.devPort}`;
    const chk = await waitForHttp(url, 20_000, () => (signal?.aborted ? "aborted" : null));
    if (!chk.ok)
      throw new Error(`Dev server on port ${opts.devPort} is not reachable (${chk.reason}).`);
    return {
      url,
      port: opts.devPort,
      isLoopback: true,
      owned: false,
      alive: () => true,
      stop: () => {},
    };
  }

  const oneBin = resolveExecutable("one", [appDir, worktreeRoot]);
  if (!oneBin) {
    throw new Error(
      "Could not find `one` CLI. Start your app dev server and pass `--dev-port <port>`.",
    );
  }
  const port = await pickAvailablePort(4320);
  const url = `http://127.0.0.1:${port}`;
  const inv = prepareCommandInvocation(oneBin, ["dev", "--port", String(port)]);
  const child = spawn(inv.command, inv.args, {
    cwd: appDir,
    stdio: ["ignore", "pipe", "pipe"],
    detached: !IS_WIN,
    ...inv.extraOpts,
    env: {
      ...loadWorktreeDevEnv(worktreeRoot, appDir),
      CI: "1",
      BROWSER: "none",
    },
  });
  let exited = null;
  let logs = "";
  child.on("exit", (code) => {
    exited = code ?? 1;
  });
  child.stderr?.on("data", (d) => {
    logs = (logs + String(d)).slice(-1500);
  });
  const chk = await waitForHttp(url, 45_000, () =>
    signal?.aborted ? "aborted" : exited !== null ? `exited (${exited})` : null,
  );
  if (!chk.ok || exited !== null) {
    killProcessGroup(child, 2500);
    throw new Error(`Failed starting \`one dev --port ${port}\` (${chk.reason}). ${logs.trim()}`);
  }
  return {
    url,
    port,
    isLoopback: true,
    owned: true,
    alive: () => exited === null && !child.killed,
    stop: () => killProcessGroup(child, 2500),
  };
}

export function createWarmCaptureRuntime({
  idleMs = 5 * 60 * 1000,
  maxContexts = 8,
  launchBrowserImpl = null,
  resolveDevImpl = null,
  readDefaultSpki = () => readPeachBridgeMeta()?.spki ?? null,
} = {}) {
  let dev = null;
  let devStartPromise = null;
  let browser = null;
  let browserSpki = null;
  let idleTimer = null;
  let activeLeases = 0;
  let closed = false;
  let pending = Promise.resolve();
  const contextPool = new Map();
  const browserLeases = new Map();
  const retiredBrowsers = new Set();
  const closingBrowsers = new Set();

  const clearTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const hasInUseContextForBrowser = (targetBrowser) => {
    for (const entry of contextPool.values()) {
      if (entry.browser === targetBrowser && entry.inUseCount > 0) return true;
    }
    return false;
  };

  const closeAllPooledContexts = async (predicate = null) => {
    const toClose = [];
    for (const [key, entry] of contextPool.entries()) {
      if (predicate && !predicate(key, entry)) continue;
      contextPool.delete(key);
      toClose.push(entry.ctx);
    }
    await Promise.allSettled(toClose.map((ctx) => ctx.close().catch(() => {})));
  };

  const maybeCloseRetiredBrowser = (targetBrowser) => {
    if (!targetBrowser || !retiredBrowsers.has(targetBrowser)) return Promise.resolve();
    if ((browserLeases.get(targetBrowser) ?? 0) > 0) return Promise.resolve();
    if (hasInUseContextForBrowser(targetBrowser)) return Promise.resolve();
    retiredBrowsers.delete(targetBrowser);
    browserLeases.delete(targetBrowser);
    const closing = (async () => {
      await closeAllPooledContexts((_k, entry) => entry.browser === targetBrowser);
      await targetBrowser.close().catch(() => {});
    })();
    closingBrowsers.add(closing);
    closing.finally(() => closingBrowsers.delete(closing));
    return closing;
  };

  const evictIdleContexts = async () => {
    if (contextPool.size < maxContexts) return;
    const idle = [...contextPool.entries()]
      .filter(([, entry]) => entry.inUseCount === 0)
      .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
    while (contextPool.size >= maxContexts && idle.length > 0) {
      const [oldestKey, oldest] = idle.shift();
      contextPool.delete(oldestKey);
      await oldest.ctx.close().catch(() => {});
    }
  };

  const acquireContext = async (key, createFn, targetBrowser = browser) => {
    const owner = targetBrowser ?? browser;
    if (owner && browser && owner !== browser) {
      const ctx = await createFn();
      if (closed) {
        await ctx.close().catch(() => {});
        throw new Error("Capture runtime closed.");
      }
      return { ctx, pooled: false };
    }
    const existing = contextPool.get(key);
    if (existing) {
      const ownerBrowser = existing.browser;
      const sameBrowser = !owner || !ownerBrowser || ownerBrowser === owner;
      if (sameBrowser && (!ownerBrowser || ownerBrowser.isConnected?.() !== false)) {
        existing.inUseCount += 1;
        existing.lastUsedAt = Date.now();
        return { ctx: existing.ctx, pooled: true };
      }
      if (existing.inUseCount > 0) {
        const ctx = await createFn();
        if (closed) {
          await ctx.close().catch(() => {});
          throw new Error("Capture runtime closed.");
        }
        return { ctx, pooled: false };
      }
      contextPool.delete(key);
      await existing.ctx.close().catch(() => {});
    }
    await evictIdleContexts();
    const ctx = await createFn();
    if (closed) {
      await ctx.close().catch(() => {});
      throw new Error("Capture runtime closed.");
    }
    const entry = { ctx, browser: owner, key, inUseCount: 1, lastUsedAt: Date.now() };
    contextPool.set(key, entry);
    return { ctx, pooled: true };
  };

  const releaseContext = async (key, { broken = false } = {}) => {
    const entry = contextPool.get(key);
    if (!entry) return;
    entry.inUseCount = Math.max(0, entry.inUseCount - 1);
    entry.lastUsedAt = Date.now();
    const ownerBrowser = entry.browser;
    if (
      broken ||
      closed ||
      (ownerBrowser && retiredBrowsers.has(ownerBrowser) && entry.inUseCount === 0)
    ) {
      contextPool.delete(key);
      await entry.ctx.close().catch(() => {});
    }
    if (ownerBrowser && retiredBrowsers.has(ownerBrowser)) {
      await maybeCloseRetiredBrowser(ownerBrowser);
    }
  };

  const releaseResources = () => {
    clearTimer();
    const finish = pending.then(async () => {
      if (!closed && activeLeases > 0) return;
      await closeAllPooledContexts();
      const browsersToClose = [];
      if (browser) {
        browsersToClose.push(browser);
        browser = null;
        browserSpki = null;
      }
      for (const b of retiredBrowsers) browsersToClose.push(b);
      retiredBrowsers.clear();
      browserLeases.clear();
      await Promise.allSettled([
        ...browsersToClose.map((b) => b.close().catch(() => {})),
        ...closingBrowsers,
      ]);
      if (dev) {
        const d = dev;
        dev = null;
        d.stop();
      }
      devStartPromise = null;
    });
    pending = finish.then(
      () => {},
      () => {},
    );
    return finish;
  };

  const armTimer = () => {
    clearTimer();
    if (closed || activeLeases > 0) return;
    idleTimer = setTimeout(() => {
      if (!closed && activeLeases === 0) void releaseResources();
    }, idleMs);
    idleTimer.unref();
  };

  const releaseLease = (leasedBrowser = null) => {
    activeLeases = Math.max(0, activeLeases - 1);
    if (leasedBrowser) {
      const nextCount = Math.max(0, (browserLeases.get(leasedBrowser) ?? 0) - 1);
      if (nextCount === 0) browserLeases.delete(leasedBrowser);
      else browserLeases.set(leasedBrowser, nextCount);
      if (retiredBrowsers.has(leasedBrowser) && nextCount === 0) {
        void maybeCloseRetiredBrowser(leasedBrowser);
      }
    }
    armTimer();
  };

  const holdLease = (leasedBrowser = null) => {
    activeLeases += 1;
    if (leasedBrowser) {
      browserLeases.set(leasedBrowser, (browserLeases.get(leasedBrowser) ?? 0) + 1);
    }
    clearTimer();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      releaseLease(leasedBrowser);
    };
  };

  const acquire = (appDir, worktreeRoot, opts = {}) => {
    const run = pending.then(async () => {
      if (closed || opts.signal?.aborted) throw new Error("Capture runtime closed.");
      clearTimer();
      try {
        const needDevStart = !dev || !dev.alive();
        const wantSpki = opts.spki ?? null;
        const needBrowserLaunch =
          opts.needBrowser !== false &&
          (!browser || !browser.isConnected?.() || (wantSpki && browserSpki !== wantSpki));

        let devTask = Promise.resolve(dev);
        if (needDevStart) {
          const resolveDev = resolveDevImpl ?? resolveOrStartDevServer;
          const p = resolveDev(appDir, worktreeRoot, opts).then((started) => {
            if (closed || opts.signal?.aborted) {
              started.stop();
              throw new Error("Capture runtime closed.");
            }
            dev = started;
            return started;
          });
          devStartPromise = p;
          const clearDevStart = () => {
            if (devStartPromise === p) devStartPromise = null;
          };
          p.then(clearDevStart, clearDevStart);
          devTask = p;
        }

        let browserTask = Promise.resolve(opts.needBrowser !== false ? browser : null);
        if (needBrowserLaunch) {
          const launchSpki =
            wantSpki ??
            (() => {
              try {
                return typeof readDefaultSpki === "function" ? readDefaultSpki() : null;
              } catch {
                return null;
              }
            })();
          browserTask = (async () => {
            if (browser) {
              const old = browser;
              browser = null;
              browserSpki = null;
              retiredBrowsers.add(old);
              await closeAllPooledContexts(
                (_k, entry) => entry.browser === old && entry.inUseCount === 0,
              );
              await maybeCloseRetiredBrowser(old);
            }
            const launcher = launchBrowserImpl ?? launchChromium;
            const launched = await launcher([appDir, worktreeRoot, process.cwd()], launchSpki, {
              signal: opts.signal ?? null,
            });
            if (closed || opts.signal?.aborted) {
              await launched.close().catch(() => {});
              throw new Error("Capture runtime closed.");
            }
            browser = launched;
            browserSpki = launchSpki;
            return launched;
          })();
        }

        // Launch dev server & headless Chromium IN PARALLEL at t = 0 ms!
        const [devOutcome, browserOutcome] = await Promise.allSettled([devTask, browserTask]);
        if (devOutcome.status === "rejected" || browserOutcome.status === "rejected") {
          const firstErr =
            devOutcome.status === "rejected" ? devOutcome.reason : browserOutcome.reason;
          throw firstErr;
        }
        const leasedBrowser = opts.needBrowser !== false ? browserOutcome.value : null;
        return { dev, browser: leasedBrowser, release: holdLease(leasedBrowser) };
      } catch (err) {
        armTimer();
        throw err;
      }
    });
    pending = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  return {
    acquire,
    acquireContext,
    releaseContext,
    clearContexts: closeAllPooledContexts,
    getPooledContextCount: () => contextPool.size,
    holdLease,
    releaseLease,
    getActiveLeases: () => activeLeases,
    getDevPort: () => dev?.port ?? null,
    waitForDevPort: () => {
      if (dev?.alive()) return Promise.resolve(dev.port);
      if (devStartPromise)
        return devStartPromise.then(
          (d) => d?.port ?? null,
          () => null,
        );
      return Promise.resolve(null);
    },
    close: () => {
      closed = true;
      activeLeases = 0;
      return releaseResources();
    },
  };
}

const POSTURE_ORDER = { closed: 0, open: 1, laptop: 2, book: 3, tent: 4 };
const LOADED_SLOT_TTL_MS = 10 * 60 * 1000;
const loadedSlotsByScope = new WeakMap();
const LOCAL_SERVICE_SCOPE = { id: "local:7670" };

function postureRank(orientation) {
  return POSTURE_ORDER[String(orientation || "")] ?? 99;
}

export function resolveMobileSlotId(targetId, orientation) {
  const spec = TARGET_SPECS[targetId];
  if (!spec || spec.engine !== "peach") return null;
  if (targetId === "ios-duo" && (orientation === "closed" || !orientation)) {
    return "ios-duo-closed";
  }
  return spec.slotId || targetId;
}

function getLoadedSlotMap(scopeObj) {
  const key = scopeObj && typeof scopeObj === "object" ? scopeObj : LOCAL_SERVICE_SCOPE;
  let map = loadedSlotsByScope.get(key);
  if (!map) {
    map = new Map();
    loadedSlotsByScope.set(key, map);
  }
  return map;
}

export function createSemaphore(limit) {
  const max = Math.max(1, Number(limit) || 1);
  let active = 0;
  const queue = [];
  return {
    async acquire() {
      if (active < max) {
        active += 1;
        return;
      }
      await new Promise((resolve) => queue.push(resolve));
    },
    release() {
      const next = queue.shift();
      if (next) next();
      else active = Math.max(0, active - 1);
    },
  };
}

/** Extracts visible element boxes + One's native `data-one-source` (`file:line`) for DevTools comment pinning. */
const EXTRACT_NODES_SCRIPT = `(() => {
  const out = [];
  const seen = new Set();
  const sel = (el) => {
    if (el.id) return '#' + el.id;
    const tid = el.getAttribute('data-testid');
    if (tid) return '[data-testid="' + tid + '"]';
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter((c) => c && !c.includes(':') && c.length < 30).slice(0, 2)
      : [];
    return cls.length ? tag + '.' + cls.join('.') : tag;
  };
  const q = 'button,a,input,textarea,select,[role="button"],[role="tab"],[data-testid],[data-one-source],h1,h2,h3,p,label,nav,header,footer,section,article,form,img,div';
  const maxW = window.innerWidth * 0.96;
  for (const el of document.querySelectorAll(q)) {
    if (out.length >= 450) break;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) continue;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
    const tag = el.tagName.toLowerCase();
    if (tag === 'div' && !el.getAttribute('data-one-source') && !el.getAttribute('data-testid') && !el.getAttribute('role')) {
      const hasBox = (st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent') || parseFloat(st.borderTopWidth) > 0;
      if (!hasBox || (r.width >= maxW && r.height >= window.innerHeight * 0.85)) continue;
    }
    const x = Math.round(r.left + window.scrollX);
    const y = Math.round(r.top + window.scrollY);
    const w = Math.round(r.width);
    const h = Math.round(r.height);
    const key = x + ':' + y + ':' + w + ':' + h;
    if (seen.has(key)) continue;
    seen.add(key);
    const srcEl = el.closest('[data-one-source]');
    const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
    out.push({
      tag,
      selector: sel(el),
      label: label || null,
      source: srcEl ? srcEl.getAttribute('data-one-source') : null,
      rect: { x, y, w, h },
    });
  }
  const docHeight = Math.max(document.documentElement.scrollHeight || 0, document.body?.scrollHeight || 0, window.innerHeight);
  return { docHeight, nodes: out };
})()`;

const CONVEX_SYNC_WS_RE =
  /(?:^wss?:\/\/[^/]*\.convex\.cloud\/api\/.*\/sync|\/api\/[0-9.]+\/sync(?:\?|$))/i;

function parseWsJson(payload) {
  if (typeof payload !== "string" || !payload.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(payload);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function attachConvexWsAuthTracker(page) {
  let hasConvexWs = false;
  let settled = false;
  const openResolvers = [];
  const settleResolvers = [];
  const detachFns = [];

  const markOpened = () => {
    if (hasConvexWs) return;
    hasConvexWs = true;
    while (openResolvers.length) openResolvers.shift()();
  };
  const markSettled = () => {
    if (settled) return;
    settled = true;
    while (settleResolvers.length) settleResolvers.shift()();
  };

  const onWebSocket = (ws) => {
    const wsUrl = typeof ws?.url === "function" ? String(ws.url() || "") : "";
    // Track auth version & chunk reassembly strictly per socket so pre-auth
    // transitions or unrelated sockets never prematurely mark auth settled.
    let isConvex = CONVEX_SYNC_WS_RE.test(wsUrl);
    let targetIdentityVersion = 0;
    let chunkBuf = null;
    if (isConvex) markOpened();

    const inspectTransition = (msg) => {
      const endId = msg?.endVersion?.identity;
      if (typeof endId === "number" && endId >= targetIdentityVersion) {
        markSettled();
      }
    };

    const onFrameSent = (ev) => {
      const msg = parseWsJson(ev?.payload);
      if (!msg || msg.type !== "Authenticate") return;
      isConvex = true;
      markOpened();
      if (msg.tokenType === "None") return;
      const baseVer =
        typeof msg.baseVersion === "number" &&
        Number.isInteger(msg.baseVersion) &&
        msg.baseVersion >= 0
          ? msg.baseVersion
          : 0;
      targetIdentityVersion = Math.max(targetIdentityVersion, baseVer + 1);
    };

    const onFrameReceived = (ev) => {
      if (!isConvex || targetIdentityVersion <= 0) return;
      const msg = parseWsJson(ev?.payload);
      if (!msg) return;
      if (msg.type === "Transition") {
        inspectTransition(msg);
      } else if (msg.type === "TransitionChunk") {
        const part = Number(msg.partNumber);
        const total = Number(msg.totalParts);
        if (
          !Number.isInteger(part) ||
          !Number.isInteger(total) ||
          total <= 0 ||
          part < 0 ||
          part >= total
        ) {
          chunkBuf = null;
          return;
        }
        if (
          !chunkBuf ||
          chunkBuf.transitionId !== msg.transitionId ||
          chunkBuf.totalParts !== total
        ) {
          chunkBuf =
            part === 0 ? { transitionId: msg.transitionId, totalParts: total, chunks: [] } : null;
        }
        if (!chunkBuf || part !== chunkBuf.chunks.length) {
          chunkBuf = null;
          return;
        }
        chunkBuf.chunks.push(String(msg.chunk ?? ""));
        if (chunkBuf.chunks.length === total) {
          const assembled = parseWsJson(chunkBuf.chunks.join(""));
          chunkBuf = null;
          if (assembled?.type === "Transition") inspectTransition(assembled);
        }
      } else if (msg.type === "FatalError") {
        markSettled();
      }
    };

    const onSocketError = () => {
      if (isConvex && targetIdentityVersion > 0) markSettled();
    };

    if (typeof ws?.on === "function") {
      ws.on("framesent", onFrameSent);
      ws.on("framereceived", onFrameReceived);
      ws.on("socketerror", onSocketError);
      detachFns.push(() => {
        ws.off?.("framesent", onFrameSent);
        ws.off?.("framereceived", onFrameReceived);
        ws.off?.("socketerror", onSocketError);
      });
    }
  };

  if (typeof page?.on === "function") {
    page.on("websocket", onWebSocket);
    detachFns.push(() => page.off?.("websocket", onWebSocket));
  }

  const waitWithTimeout = (alreadyDone, resolvers, timeoutMs, signal) => {
    if (alreadyDone || signal?.aborted || timeoutMs <= 0) return Promise.resolve(alreadyDone);
    return new Promise((resolve) => {
      let finished = false;
      const done = (val) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const idx = resolvers.indexOf(onReady);
        if (idx >= 0) resolvers.splice(idx, 1);
        resolve(val);
      };
      const onReady = () => done(true);
      const onAbort = () => done(false);
      const timer = setTimeout(() => done(false), timeoutMs);
      timer.unref?.();
      signal?.addEventListener("abort", onAbort, { once: true });
      resolvers.push(onReady);
    });
  };

  return {
    hasConvexWs: () => hasConvexWs,
    isSettled: () => settled,
    waitOpened: (timeoutMs, signal) =>
      waitWithTimeout(hasConvexWs, openResolvers, timeoutMs, signal),
    waitSettled: (timeoutMs, signal) =>
      waitWithTimeout(settled, settleResolvers, timeoutMs, signal),
    detach: () => {
      while (detachFns.length) {
        try {
          detachFns.pop()();
        } catch {
          /* ignore */
        }
      }
    },
  };
}

/**
 * Waits for signed-in web pages to finish Convex WebSocket / async auth hydration
 * and DOM settling within a strict bounded window so signed-in captures never
 * screenshot the transient signed-out landing page.
 */
export async function waitForSignedInPageSettle(
  page,
  { signal = null, wsTracker = null, maxWaitMs = 2800, quietMs = 300 } = {},
) {
  if (signal?.aborted) return;
  const boundedMax = Math.max(100, Math.min(5000, Number(maxWaitMs) || 2800));
  const boundedQuiet = Math.max(50, Math.min(1000, Number(quietMs) || 300));
  const deadline = Date.now() + boundedMax;

  if (wsTracker?.hasConvexWs()) {
    const wsBudget = Math.max(0, deadline - Date.now() - boundedQuiet);
    await wsTracker.waitSettled(wsBudget, signal);
  } else {
    const netBudget = Math.min(500, Math.max(0, deadline - Date.now() - boundedQuiet));
    if (netBudget > 0) {
      const racers = [];
      if (typeof page?.waitForLoadState === "function") {
        racers.push(page.waitForLoadState("networkidle", { timeout: netBudget }).catch(() => {}));
      }
      if (wsTracker) {
        racers.push(wsTracker.waitOpened(netBudget, signal));
      }
      if (racers.length > 0) {
        await Promise.race(racers).catch(() => {});
      }
    }
    if (!signal?.aborted && wsTracker?.hasConvexWs() && !wsTracker.isSettled()) {
      const wsBudget = Math.max(0, deadline - Date.now() - boundedQuiet);
      await wsTracker.waitSettled(wsBudget, signal);
    }
  }

  if (signal?.aborted) return;
  const remainingMs = Math.max(0, deadline - Date.now());
  const wsSettled = Boolean(wsTracker?.isSettled());

  const evalPromise = page
    .evaluate(
      async ({ maxMs, quiet, wsDone }) => {
        const hasAuthSettledSignal = () => {
          const w = window;
          if (w.__DISPOSABL_AUTH_SETTLED__ === true) return true;
          const st = document.documentElement?.dataset?.authState;
          return st === "authenticated" || st === "signed-in" || st === "settled";
        };
        const isBusy = () =>
          Boolean(
            document.querySelector(
              '[aria-busy="true"], [data-auth-loading="true"], [data-loading="true"]',
            ),
          );
        const hasConvexTokens = (() => {
          try {
            for (let i = 0; i < window.localStorage.length; i++) {
              const k = window.localStorage.key(i) || "";
              if (k.startsWith("__convexAuthJWT_") || k.startsWith("__convexAuthRefreshToken_")) {
                return true;
              }
            }
          } catch {
            /* ignore storage errors */
          }
          return false;
        })();

        if (maxMs > 0 && !(hasAuthSettledSignal() && !isBusy())) {
          await new Promise((resolve) => {
            const startedAt = Date.now();
            const initialHref = location.href;
            let lastMutationAt = startedAt;
            let sawMutation = false;
            let done = false;
            const noMutationWaitMs = wsDone
              ? Math.min(maxMs, quiet)
              : hasConvexTokens
                ? Math.min(maxMs, 1600)
                : Math.min(maxMs, 350);

            let observer = null;
            let pollTimer = null;
            let hardTimer = null;
            const finish = () => {
              if (done) return;
              done = true;
              observer?.disconnect();
              if (pollTimer) clearInterval(pollTimer);
              if (hardTimer) clearTimeout(hardTimer);
              resolve();
            };

            const check = () => {
              const now = Date.now();
              if (now - startedAt >= maxMs) {
                finish();
                return;
              }
              if (location.href !== initialHref) {
                sawMutation = true;
              }
              if (hasAuthSettledSignal() && !isBusy()) {
                finish();
                return;
              }
              if (isBusy()) return;
              if (sawMutation) {
                if (now - lastMutationAt >= quiet) finish();
              } else if (now - startedAt >= noMutationWaitMs) {
                finish();
              }
            };

            if (typeof MutationObserver !== "undefined" && document.documentElement) {
              observer = new MutationObserver(() => {
                sawMutation = true;
                lastMutationAt = Date.now();
              });
              observer.observe(document.documentElement, {
                childList: true,
                subtree: true,
                characterData: true,
                attributes: true,
                attributeFilter: [
                  "aria-busy",
                  "data-auth-state",
                  "data-auth-loading",
                  "data-loading",
                  "hidden",
                ],
              });
            }
            pollTimer = setInterval(check, 60);
            hardTimer = setTimeout(finish, maxMs);
            check();
          });
        }

        await document.fonts?.ready;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      },
      { maxMs: remainingMs, quiet: boundedQuiet, wsDone: wsSettled },
    )
    .catch(() => {});

  if (!signal) {
    await evalPromise;
    return;
  }
  let onAbort = null;
  try {
    await Promise.race([
      evalPromise,
      new Promise((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        onAbort = () => resolve();
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function captureWebGroup(
  browser,
  devUrl,
  jobs,
  paths,
  concurrency,
  warnings,
  signal = null,
  convexUrl = null,
  extra = {},
) {
  const {
    onFrameCaptured = null,
    semaphore = null,
    warmRuntime = null,
    signedInSettleMs = 2800,
    signedInQuietMs = 300,
  } = extra || {};
  const first = jobs[0];
  const vp = first.viewport;
  const dpr = vp.dpr ?? 1;
  if (signal?.aborted) return [];
  if (first.sessionId !== DEFAULT_SESSION_ID && !isLoopbackHttpUrl(devUrl)) {
    warnings.push(
      `Skipped ${first.variantKey}: refusing to send local auth state to non-loopback URL.`,
    );
    return [];
  }
  const snap = readSessionSnapshot(paths, first.sessionId, { convexUrl });
  if (snap.fingerprint !== first.sessionFingerprint) {
    warnings.push(`Skipped ${first.variantKey}: saved session changed before capture.`);
    return [];
  }
  const storageState = remapLoopbackStorageState(snap.storageState, devUrl);
  const devOrigin = (() => {
    try {
      return new URL(devUrl).origin;
    } catch {
      return String(devUrl);
    }
  })();
  const ctxKey = `${first.target}|${first.theme}|${first.orientation}|${first.sessionFingerprint}|${devOrigin}`;
  const createCtx = () =>
    browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: dpr,
      colorScheme: first.theme,
      isMobile: first.target === "web-mobile",
      hasTouch: first.target === "web-mobile",
      ...(storageState ? { storageState } : {}),
    });
  let ctx;
  let pooled = false;
  if (typeof warmRuntime?.acquireContext === "function") {
    ({ ctx, pooled } = await warmRuntime.acquireContext(ctxKey, createCtx, browser));
  } else {
    ctx = await createCtx();
  }
  const onAbort = () => {
    if (pooled) void warmRuntime.releaseContext?.(ctxKey, { broken: true }).catch(() => {});
    else void ctx.close().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  // Prioritize `/` hero route first so the primary card paints via SSE before secondary routes.
  const orderedJobs = [...jobs].sort((a, b) => {
    const aRoot = a.route === "/" ? 0 : 1;
    const bRoot = b.route === "/" ? 0 : 1;
    return aRoot - bRoot;
  });

  const results = [];
  let cursor = 0;
  let invalidated = false;
  let contextBroken = false;
  const maxCssH = Math.floor(14_000 / Math.max(1, dpr));
  try {
    await Promise.all(
      Array.from({ length: Math.min(concurrency, orderedJobs.length) }, async () => {
        if (semaphore) await semaphore.acquire();
        let page = null;
        try {
          if (cursor >= orderedJobs.length || signal?.aborted || invalidated) return;
          page = await ctx.newPage();
          while (cursor < orderedJobs.length && !signal?.aborted && !invalidated) {
            const job = orderedJobs[cursor++];
            const url = `${devUrl.replace(/\/+$/, "")}${job.route}`;
            const wsTracker =
              job.sessionId !== DEFAULT_SESSION_ID ? attachConvexWsAuthTracker(page) : null;
            try {
              if (signal?.aborted || invalidated) break;
              let res = await page
                .goto(url, { waitUntil: "load", timeout: 12_000 })
                .catch(() => null);
              if (!res && !signal?.aborted) {
                res = await page
                  .goto(url, { waitUntil: "domcontentloaded", timeout: 12_000 })
                  .catch(() => null);
              }
              if (signal?.aborted || !res || res.status() >= 400) {
                if (!signal?.aborted)
                  warnings.push(
                    `Skipped ${job.route} (${job.variantKey}): HTTP ${res ? res.status() : "unreachable"}.`,
                  );
                continue;
              }
              // Settle animation geometry before extracting pin coordinates.
              await page.freezeAnimations?.();
              if (job.sessionId !== DEFAULT_SESSION_ID) {
                await waitForSignedInPageSettle(page, {
                  signal,
                  wsTracker,
                  maxWaitMs: signedInSettleMs,
                  quietMs: signedInQuietMs,
                });
              } else {
                await page
                  .evaluate(async () => {
                    await document.fonts?.ready;
                    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                  })
                  .catch(() => {});
              }

              if (job.sessionId !== DEFAULT_SESSION_ID) {
                const landed = new URL(page.url()).pathname.replace(/\/+$/, "") || "/";
                if (!AUTH_REDIRECT_RE.test(job.route) && AUTH_REDIRECT_RE.test(landed)) {
                  invalidated = true;
                  contextBroken = true;
                  const cleared = snap.hasSession
                    ? clearSignedInSession(paths, {
                        expectedFingerprint: snap.fingerprint,
                        convexUrl,
                      })
                    : false;
                  warnings.push(
                    cleared
                      ? `Saved sign-in expired (redirected to ${landed}); sign in again to refresh Signed-in frames.`
                      : `Skipped ${job.route} (${job.variantKey}): saved sign-in changed during capture.`,
                  );
                  break;
                }
              }

              const meta = await page
                .evaluate(EXTRACT_NODES_SCRIPT)
                .catch(() => ({ docHeight: vp.height, nodes: [] }));
              const tooTall = (meta.docHeight || 0) > maxCssH;
              const png = tooTall
                ? await page.screenshot({
                    type: "png",
                    clip: { x: 0, y: 0, width: vp.width, height: maxCssH },
                  })
                : await page
                    .screenshot({ type: "png", fullPage: true })
                    .catch(() => page.screenshot({ type: "png", fullPage: false }));
              if (signal?.aborted) break;

              const actual = readPngCssDimensions(
                png,
                dpr,
                vp.width,
                Math.min(meta.docHeight || vp.height, maxCssH),
              );
              const frameBlob = writeObjectBlob(paths, png, "png");
              const nodesBlob = writeObjectBlob(
                paths,
                Buffer.from(JSON.stringify(meta.nodes || []), "utf8"),
                "json",
              );
              const entry = {
                frameHash: frameBlob.hash,
                frameFile: frameBlob.fileName,
                nodesFile: nodesBlob.fileName,
                viewportWidth: vp.width,
                viewportHeight: vp.height,
                contentWidth: actual.width,
                contentHeight: actual.height,
                scrollable: actual.height > vp.height + 24,
                hasDeviceFrame: false,
              };
              writeCacheEntry(paths, job.inputHash, entry);
              onFrameCaptured?.({ job, entry });
              results.push({ job, entry });
            } catch (err) {
              if (!signal?.aborted) {
                warnings.push(
                  `Capture failed for ${job.route} (${job.variantKey}): ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            } finally {
              wsTracker?.detach();
            }
          }
        } catch (err) {
          contextBroken = true;
          if (!signal?.aborted) {
            warnings.push(
              `Browser context failed for ${first.variantKey}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        } finally {
          try {
            await page?.close().catch(() => {});
          } finally {
            semaphore?.release();
          }
        }
      }),
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (pooled) {
      await warmRuntime
        .releaseContext?.(ctxKey, {
          broken: contextBroken || invalidated || Boolean(signal?.aborted),
        })
        .catch(() => {});
    } else {
      await ctx.close().catch(() => {});
    }
  }
  return results;
}

const FATAL_SLOT_NET_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
]);

export function isFatalSlotError(err) {
  const status = Number(err?.status);
  if (
    status === 401 ||
    status === 402 ||
    status === 404 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  ) {
    return true;
  }
  if (err?.name === "AbortError" || err?.name === "TimeoutError") return true;
  const code = String(err?.code ?? err?.cause?.code ?? "");
  if (code && FATAL_SLOT_NET_CODES.has(code)) return true;
  const msg = String(err instanceof Error ? err.message : err || "").toLowerCase();
  if (!msg) return false;
  return (
    msg.includes("not connected") ||
    msg.includes("unreachable") ||
    msg.includes("out of disposabl credits") ||
    msg.includes("failed to activate") ||
    msg.includes("aborted") ||
    msg.includes("timed out") ||
    msg.includes("did not return a frame") ||
    msg.includes("fetch failed") ||
    msg.includes("/api/load") ||
    msg.includes("failed to load") ||
    msg.includes("econnrefused") ||
    msg.includes("econnreset") ||
    msg.includes("socket hang up")
  );
}

export async function captureSandboxBatch(
  sandboxManager,
  jobs,
  paths,
  appName,
  warnings,
  signal = null,
  extra = {},
) {
  const {
    onFrameCaptured = null,
    withMobileLock = null,
    slotScope = null,
    sessionTokens = null,
    convexUrl = null,
  } = extra || {};
  const results = [];
  const needsSignedIn = jobs.some((j) => j.sessionId === SIGNED_IN_SESSION_ID);
  let resolvedTokens = sessionTokens;
  if (needsSignedIn && !resolvedTokens) {
    const snap = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, { convexUrl });
    resolvedTokens = snap.hasSession
      ? snap.tokens || extractConvexTokensFromSession(snap, convexUrl)
      : null;
  }

  const slotGroups = new Map();
  for (const job of jobs) {
    if (job.sessionId === SIGNED_IN_SESSION_ID && !resolvedTokens) {
      warnings.push(
        `Skipped ${job.variantKey}: missing Convex tokens for Signed-in mobile simulator capture.`,
      );
      continue;
    }
    const spec = TARGET_SPECS[job.target];
    if (!spec?.slotId) continue;
    if (job.target !== "ios-duo" && job.orientation && job.orientation !== "portrait") {
      warnings.push(
        `Skipped ${job.variantKey}: cloud mobile simulator slots capture portrait only (use ios-duo for foldable postures).`,
      );
      continue;
    }
    const slotId = resolveMobileSlotId(job.target, job.orientation);
    if (!slotId) continue;
    if (!slotGroups.has(slotId)) slotGroups.set(slotId, []);
    slotGroups.get(slotId).push(job);
  }

  // Sort each slot group by (posture, sessionId, theme, route) for at most 1 session/theme switch per batch.
  for (const group of slotGroups.values()) {
    group.sort((a, b) => {
      const pr = postureRank(a.orientation) - postureRank(b.orientation);
      if (pr !== 0) return pr;
      const sa = a.sessionId === SIGNED_IN_SESSION_ID ? 1 : 0;
      const sb = b.sessionId === SIGNED_IN_SESSION_ID ? 1 : 0;
      if (sa !== sb) return sa - sb;
      const th = String(a.theme || "").localeCompare(String(b.theme || ""));
      if (th !== 0) return th;
      if (a.route === "/" && b.route !== "/") return -1;
      if (b.route === "/" && a.route !== "/") return 1;
      return a.route.localeCompare(b.route);
    });
  }

  // Order distinct slot groups so primary devices start first (`ios-17-pro`, `and-pixel-10`,
  // `ios-duo-closed`, then `ios-duo-book`).
  const SLOT_PRIORITY = {
    "ios-17-pro": 0,
    "and-pixel-10": 1,
    "ios-duo-closed": 2,
    "ios-duo-book": 3,
  };
  const orderedSlotEntries = [...slotGroups.entries()].sort(
    ([sa], [sb]) => (SLOT_PRIORITY[sa] ?? 10) - (SLOT_PRIORITY[sb] ?? 10) || sa.localeCompare(sb),
  );
  if (orderedSlotEntries.length === 0) return results;

  const health =
    typeof sandboxManager.getHealth === "function"
      ? await sandboxManager.getHealth().catch(() => null)
      : null;
  const maxActive = Math.max(
    1,
    Math.min(
      8,
      Number.isInteger(Number(health?.maxActive)) && Number(health?.maxActive) > 0
        ? Number(health.maxActive)
        : 4,
    ),
  );
  const loadedMap = getLoadedSlotMap(slotScope ?? sandboxManager);
  const currentTargetUrl = String(
    sandboxManager.getTunnelPort?.() ?? sandboxManager.getStatus?.()?.tunnelPort ?? "",
  );

  const knownSlotStates = new Map();
  const reconcileSlotFromHealth = (slotId, h) => {
    if (!Array.isArray(h?.items)) return;
    const match = h.items.find(
      (item) => item?.id === slotId && item.status === "ready" && item.simId && item.appTarget,
    );
    if (match) {
      loadedMap.set(slotId, { targetUrl: String(match.appTarget), at: Date.now() });
      knownSlotStates.set(slotId, { ...match });
    } else {
      loadedMap.delete(slotId);
      knownSlotStates.delete(slotId);
    }
  };
  // Only seed pre-lock health when no per-slot lock can be contended by concurrent live/interact ops.
  if (typeof withMobileLock !== "function" && Array.isArray(health?.items)) {
    for (const slotId of slotGroups.keys()) {
      reconcileSlotFromHealth(slotId, health);
    }
  }

  const runSlotGroup = async ([slotId, slotJobs]) => {
    const execGroup = async () => {
      let groupHealth = health;
      if (typeof withMobileLock === "function" && typeof sandboxManager.getHealth === "function") {
        const lockedHealth = await sandboxManager.getHealth().catch(() => null);
        if (lockedHealth) {
          groupHealth = lockedHealth;
          reconcileSlotFromHealth(slotId, lockedHealth);
        }
      }
      for (const job of slotJobs) {
        if (signal?.aborted) break;
        const posture = job.target === "ios-duo" ? job.orientation : null;
        const cachedSlot = loadedMap.get(slotId);
        const reuseSlot = Boolean(
          cachedSlot &&
          currentTargetUrl &&
          cachedSlot.targetUrl === currentTargetUrl &&
          Date.now() - cachedSlot.at < LOADED_SLOT_TTL_MS,
        );
        const knownSlot = reuseSlot ? knownSlotStates.get(slotId) : null;
        const slotHealth =
          knownSlot && String(knownSlot.appTarget || "") === currentTargetUrl
            ? {
                ...(groupHealth && typeof groupHealth === "object" ? groupHealth : {}),
                items: [knownSlot],
              }
            : null;
        const jobSessionId = job.sessionId || DEFAULT_SESSION_ID;
        const jobTokens = jobSessionId === SIGNED_IN_SESSION_ID ? resolvedTokens : null;
        const jobSessionTag =
          jobSessionId === SIGNED_IN_SESSION_ID
            ? job.sessionFingerprint || SIGNED_IN_SESSION_ID
            : DEFAULT_SESSION_ID;
        try {
          const captureArgs = {
            slotId,
            theme: job.theme,
            posture,
            appName,
            route: job.route,
            sessionId: jobSessionId,
            sessionTag: jobSessionTag,
            tokens: jobTokens,
            preserveSession: reuseSlot,
            navigateRoute: reuseSlot || job.route !== "/",
            ...(slotHealth ? { health: slotHealth } : {}),
            ...(signal ? { signal } : {}),
          };
          const captured =
            typeof sandboxManager.captureRemoteFrameWithDiagnostics === "function"
              ? await sandboxManager.captureRemoteFrameWithDiagnostics(captureArgs)
              : {
                  png: await sandboxManager.captureRemoteFrame(captureArgs),
                  errors: "",
                };
          loadedMap.set(slotId, { targetUrl: currentTargetUrl, at: Date.now() });
          if (captured?.slotState && typeof captured.slotState === "object") {
            knownSlotStates.set(slotId, { ...captured.slotState });
          } else {
            const prevKnown = knownSlotStates.get(slotId);
            const cleanJobRoute = job.route ? normalizeRoutePath(job.route) : "/";
            knownSlotStates.set(slotId, {
              ...(prevKnown || {}),
              id: slotId,
              status: "ready",
              simId: prevKnown?.simId || slotId,
              appTarget: currentTargetUrl,
              currentPosture: posture ?? prevKnown?.currentPosture ?? prevKnown?.posture ?? null,
              currentTheme: job.theme ?? prevKnown?.currentTheme ?? null,
              currentRoute: cleanJobRoute,
              currentSessionId: jobSessionId,
              currentSessionTag: jobSessionTag,
            });
          }
          const png = captured.png;
          if (signal?.aborted) break;
          const runtimeError = normalizeRuntimeError(captured.errors);
          if (runtimeError && isTransientBundleLoadError(runtimeError)) {
            loadedMap.delete(slotId);
            knownSlotStates.delete(slotId);
            warnings.push(
              `Mobile bundle load failed for ${job.route} (${job.variantKey}): ${runtimeError.split("\n")[0]}`,
            );
            continue;
          }
          const vp = job.viewport;
          const dims = computeMobileCardDimensions(png, vp);
          const frameBlob = writeObjectBlob(paths, png, "png");
          const entry = {
            frameHash: frameBlob.hash,
            frameFile: frameBlob.fileName,
            nodesFile: null,
            ...dims,
            scrollable: false,
            hasDeviceFrame: false,
            runtimeError,
          };
          writeCacheEntry(paths, job.inputHash, entry);
          onFrameCaptured?.({ job, entry });
          results.push({ job, entry });
        } catch (err) {
          knownSlotStates.delete(slotId);
          const stillConnected = Boolean(sandboxManager.getStatus?.().connected);
          if (!stillConnected || isFatalSlotError(err)) {
            loadedMap.delete(slotId);
          }
          if (!signal?.aborted) {
            warnings.push(
              `Mobile capture failed for ${job.route} (${job.variantKey}): ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          if (!stillConnected) break;
        }
      }
    };
    if (typeof withMobileLock === "function") {
      await withMobileLock(execGroup, slotId);
    } else {
      await execGroup();
    }
  };

  let slotCursor = 0;
  const workerCount = Math.min(maxActive, orderedSlotEntries.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (slotCursor < orderedSlotEntries.length && !signal?.aborted) {
        const entry = orderedSlotEntries[slotCursor++];
        if (!entry) break;
        await runSlotGroup(entry);
      }
    }),
  );
  return results;
}

export async function runLocalPeachGroups(
  nativeJobs,
  { runSlotGroup, withMobileLock = null, maxConcurrency = 4, signal = null },
) {
  const bySlot = new Map();
  for (const job of nativeJobs) {
    const slotId =
      resolveMobileSlotId(job.target, job.orientation) || `${job.target}|${job.orientation}`;
    if (!bySlot.has(slotId)) bySlot.set(slotId, []);
    bySlot.get(slotId).push(job);
  }
  const sem = createSemaphore(maxConcurrency);
  await Promise.all(
    [...bySlot.entries()].map(async ([slotId, slotJobs]) => {
      if (signal?.aborted) return;
      await sem.acquire();
      try {
        if (signal?.aborted) return;
        const execSlot = () => runSlotGroup(slotId, slotJobs);
        if (typeof withMobileLock === "function") {
          await withMobileLock(execSlot, slotId);
        } else {
          await execSlot();
        }
      } finally {
        sem.release();
      }
    }),
  );
}

// The browser viewport includes Peach chrome. Only use CDP if the device display
// is fully visible and has the expected aspect ratio, otherwise let Peach crop it.
export async function capturePeachDisplay(page, vp) {
  const clip = await page.evaluate(() => {
    const host = document.querySelector(
      '#peach-display-host [data-sootsim-canvas-host="true"], [data-sootsim-canvas-host="true"]',
    );
    if (!host) return null;
    const { x, y, width, height, right, bottom } = host.getBoundingClientRect();
    if (x < 0 || y < 0 || right > innerWidth || bottom > innerHeight) return null;
    return { x: x + scrollX, y: y + scrollY, width, height };
  });
  if (!clip || !(clip.width > 0 && clip.height > 0)) return null;
  const matches = (w, h) => w > 0 && Math.abs((h * vp.width) / w - vp.height) <= 2;
  if (!matches(clip.width, clip.height)) return null;
  const png = await page.screenshot({ type: "png", clip });
  const { width, height } = readPngRawDimensions(png);
  return matches(width, height) ? png : null;
}

export function resolvePeachBin(paths = null) {
  const searchDirs = [];
  if (paths?.worktreeRoot) {
    const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir ?? null);
    if (appDir) searchDirs.push(appDir);
    searchDirs.push(paths.worktreeRoot);
  }
  return resolveExecutable("peach", searchDirs);
}

function sleepWithSignal(ms, signal = null) {
  if (signal?.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function runPeachCli(peachBin, args, { timeoutMs = 15_000, signal = null } = {}) {
  if (signal?.aborted) return null;
  const inv = prepareCommandInvocation(peachBin, args);
  return execFileAsync(inv.command, inv.args, {
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    ...(signal ? { signal } : {}),
    ...inv.extraOpts,
  }).catch(() => null);
}

function parsePeachListJson(stdout) {
  const trimmed = String(stdout || "").trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    const start = trimmed.indexOf("[");
    const end = trimmed.lastIndexOf("]");
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(trimmed.slice(start, end + 1));
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  }
}

function matchPeachSimDevice(sim, expectedDevice) {
  if (!sim || typeof sim !== "object" || !sim.id) return null;
  if (sim.readyState === "closed" || sim.disconnectedAt) return null;
  let parsedUrl = null;
  if (typeof sim.url === "string" && sim.url) {
    try {
      parsedUrl = new URL(sim.url);
    } catch {
      parsedUrl = null;
    }
  }
  const urlDevice = parsedUrl?.searchParams?.get("device") || sim.device || null;
  if (urlDevice !== expectedDevice) return null;
  return { sim, parsedUrl };
}

async function listActiveLocalPeachSims(peachBin, bridgePort, signal = null) {
  const out = await runPeachCli(peachBin, ["list", "--json", "--port", String(bridgePort)], {
    timeoutMs: 5000,
    signal,
  });
  const sims = parsePeachListJson(out?.stdout || "");
  if (sims.length > 0) return sims;
  const allOut = await runPeachCli(
    peachBin,
    ["list", "--json", "--all", "--port", String(bridgePort)],
    { timeoutMs: 5000, signal },
  );
  return parsePeachListJson(allOut?.stdout || "");
}

async function findActiveLocalPeachSim({
  peachBin,
  bridgePort,
  target,
  orientation = null,
  devPort = null,
  waitMs = 0,
  signal = null,
}) {
  const spec = TARGET_SPECS[target];
  if (!spec || spec.engine !== "peach" || !spec.device) return null;
  const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
  while (!signal?.aborted) {
    const sims = await listActiveLocalPeachSims(peachBin, bridgePort, signal);
    const candidates = [];
    for (const sim of sims) {
      const hit = matchPeachSimDevice(sim, spec.device);
      if (!hit) continue;
      const { parsedUrl } = hit;
      if (devPort !== null && devPort !== undefined) {
        if (parsedUrl?.pathname !== `/rn/${devPort}`) continue;
      }
      let score = 0;
      if (devPort && parsedUrl?.pathname === `/rn/${devPort}`) score += 100;
      const bundleParam = parsedUrl?.searchParams?.get("bundle") || "";
      if (/[?&]hot=true(?:&|$)/.test(bundleParam)) score += 50;
      if (!/HeadlessChrome/i.test(String(sim.userAgent || ""))) score += 25;
      if (
        target === "ios-duo" &&
        orientation &&
        parsedUrl?.searchParams?.get("posture") === orientation
      ) {
        score += 15;
      }
      if (sim.active === true) score += 10;
      if (sim.isPrimary === true) score += 5;
      const recency = Number(sim.lastActiveAt || sim.lastSeenAt || sim.connectedAt || 0);
      candidates.push({ id: String(sim.id), score, recency });
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score || b.recency - a.recency);
      return candidates[0].id;
    }
    if (Date.now() >= deadline) break;
    await sleepWithSignal(Math.min(250, Math.max(20, deadline - Date.now())), signal);
  }
  return null;
}

export async function syncLocalPeachLiveIframe({
  target,
  orientation,
  route = "/",
  theme = "light",
  sessionId = DEFAULT_SESSION_ID,
  tokens = null,
  paths = null,
  signal = null,
  devPort = null,
  waitMs = 4000,
} = {}) {
  let simId = null;
  let controlServer = null;
  try {
    if (signal?.aborted) return { ok: false, simId: null, error: "Live sync aborted." };
    const spec = TARGET_SPECS[target];
    if (!spec || spec.engine !== "peach") {
      return { ok: false, simId: null, error: `Unsupported Peach target "${target}".` };
    }
    const cleanRoute = normalizeRoutePath(route || "/");
    const normalizedTheme = theme === "dark" ? "dark" : "light";
    const wantSession =
      sessionId === SIGNED_IN_SESSION_ID ? SIGNED_IN_SESSION_ID : DEFAULT_SESSION_ID;
    const resolvedOrientation = orientation || spec.orientations[0];

    const peachBin = resolvePeachBin(paths);
    if (!peachBin) {
      return { ok: false, simId: null, error: "Local Peach CLI (`peach`) not found." };
    }
    const meta = readPeachBridgeMeta();
    if (!meta || !(await isPeachBridgeAlive(meta))) {
      return { ok: false, simId: null, error: "Local Peach daemon is not reachable." };
    }

    if (wantSession === SIGNED_IN_SESSION_ID && (devPort === null || devPort === undefined)) {
      return {
        ok: false,
        simId: null,
        error:
          "Local devPort is required before sending Signed-in credentials to a Peach simulator.",
      };
    }

    simId = await findActiveLocalPeachSim({
      peachBin,
      bridgePort: meta.bridgePort,
      target,
      orientation: resolvedOrientation,
      devPort,
      waitMs,
      signal,
    });
    if (!simId) {
      return {
        ok: false,
        simId: null,
        error: `No active local Peach simulator found for ${target}.`,
      };
    }
    if (signal?.aborted) return { ok: false, simId, error: "Live sync aborted." };

    const suffix = ["--sim", simId, "--port", String(meta.bridgePort)];
    await runPeachCli(peachBin, [...suffix, "wait", "ready", "--max-ms", "8000"], {
      timeoutMs: 10_000,
      signal,
    });
    await runPeachCli(peachBin, ["settings", "--theme", normalizedTheme, ...suffix], {
      timeoutMs: 6000,
      signal,
    });
    if (target === "ios-duo") {
      await runPeachCli(peachBin, ["device", "posture", resolvedOrientation, ...suffix], {
        timeoutMs: 5000,
        signal,
      });
    }
    if (signal?.aborted) return { ok: false, simId, error: "Live sync aborted." };

    const readJs = async (expr, timeoutMs = 8000) => {
      const out = await runPeachCli(peachBin, ["debug", "js", expr, "--tenant", ...suffix], {
        timeoutMs,
        signal,
      });
      if (!out?.stdout) throw new Error("Native JS eval unavailable.");
      const parsed = parseJsonFromCliOutput(out.stdout);
      if (!parsed?.ok) throw new Error(parsed?.error || "Native JS eval failed.");
      return parsed.value;
    };

    let hasBridge = false;
    for (let attempt = 0; attempt < 15 && !signal?.aborted; attempt++) {
      hasBridge = await readJs("Boolean(globalThis.__disposablCanvasBridge)").catch(() => false);
      if (hasBridge) break;
      if (attempt + 1 < 15) await sleepWithSignal(200, signal);
    }
    if (signal?.aborted) return { ok: false, simId, error: "Live sync aborted." };
    if (!hasBridge) {
      return {
        ok: false,
        simId,
        error:
          "Native app does not expose __disposablCanvasBridge (upgrade @disposabl/kit and ensure dev mode).",
      };
    }

    let resolvedTokens = tokens;
    if (wantSession === SIGNED_IN_SESSION_ID && !resolvedTokens && paths) {
      const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir ?? null);
      const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
      const convexUrl =
        normalizeConvexUrl(devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || "") || null;
      const snap = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, { convexUrl });
      resolvedTokens = snap.hasSession
        ? snap.tokens || extractConvexTokensFromSession(snap, convexUrl)
        : null;
    }
    if (wantSession === SIGNED_IN_SESSION_ID && !resolvedTokens) {
      return {
        ok: false,
        simId,
        error: "Missing Convex tokens for Signed-in live simulator sync.",
      };
    }

    controlServer = await createCanvasControlServer();
    const handoff = controlServer.registerHandoff(
      {
        sessionId: wantSession,
        tokens:
          wantSession === SIGNED_IN_SESSION_ID
            ? {
                accessToken: resolvedTokens.accessToken,
                refreshToken: resolvedTokens.refreshToken,
              }
            : null,
      },
      { ttlMs: 25_000 },
    );
    const handoffUrl = handoff.urlForScheme("peach-canvas");
    await readJs(
      `(void globalThis.__disposablCanvasBridge.applyHandoff(${JSON.stringify(handoffUrl)}).catch(function(){}),true)`,
    );
    const ack = await handoff.waitForAck(12_000, signal);
    if (!ack?.ok) {
      return {
        ok: false,
        simId,
        error: ack?.error || `Local Peach Canvas auth handoff failed for session "${wantSession}".`,
      };
    }

    if (signal?.aborted) return { ok: false, simId, error: "Live sync aborted." };
    const navResult = await navigateViaCanvasBridge({
      route: cleanRoute,
      evalTenantJs: async (expr, timeoutMs = 6000) => {
        try {
          return { ok: true, value: await readJs(expr, timeoutMs) };
        } catch {
          return { ok: false };
        }
      },
    });
    if (!navResult.supported) {
      return {
        ok: false,
        simId,
        error: `Failed navigating live simulator to ${cleanRoute}.`,
      };
    }

    return { ok: true, simId };
  } catch (err) {
    return {
      ok: false,
      simId,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await controlServer?.close().catch(() => {});
  }
}

export async function captureActiveLocalPeachSim({
  target,
  orientation,
  paths,
  signal = null,
  devPort = null,
  waitMs = 1000,
} = {}) {
  try {
    if (signal?.aborted) return { ok: false, error: "Capture aborted." };
    const spec = TARGET_SPECS[target];
    if (!spec || spec.engine !== "peach") {
      return { ok: false, error: `Unsupported Peach target "${target}".` };
    }
    if (!paths?.objectsDir) {
      return { ok: false, error: "Missing Canvas paths for live simulator capture." };
    }
    ensureCanvasDirs(paths);
    const resolvedOrientation = orientation || spec.orientations[0];
    const vp = spec.viewports[resolvedOrientation] || Object.values(spec.viewports)[0];

    const peachBin = resolvePeachBin(paths);
    if (!peachBin) {
      return { ok: false, error: "Local Peach CLI (`peach`) not found." };
    }
    const meta = readPeachBridgeMeta();
    if (!meta || !(await isPeachBridgeAlive(meta))) {
      return { ok: false, error: "Local Peach daemon is not reachable." };
    }

    const simId = await findActiveLocalPeachSim({
      peachBin,
      bridgePort: meta.bridgePort,
      target,
      orientation: resolvedOrientation,
      devPort,
      waitMs,
      signal,
    });
    if (!simId) {
      return { ok: false, error: `No active local Peach simulator found for ${target}.` };
    }
    if (signal?.aborted) return { ok: false, error: "Capture aborted." };

    const tmpDir = paths.appRoot || os.tmpdir();
    mkdirSync(tmpDir, { recursive: true });
    const tmp = join(tmpDir, `.peach-live-${process.pid}-${randomBytes(4).toString("hex")}.png`);
    let png = null;
    try {
      await runPeachCli(
        peachBin,
        ["screenshot", "--output", tmp, "--sim", simId, "--port", String(meta.bridgePort)],
        { timeoutMs: 12_000, signal },
      );
      if (signal?.aborted) return { ok: false, error: "Capture aborted." };
      if (!existsSync(tmp)) {
        return { ok: false, error: `No screenshot returned for ${target} (${simId}).` };
      }
      png = readFileSync(tmp);
    } finally {
      rmSync(tmp, { force: true });
    }
    if (!png || png.byteLength < 1000) {
      return { ok: false, error: `Peach screenshot returned an empty PNG for ${target}.` };
    }
    const frameBlob = writeObjectBlob(paths, png, "png");
    const dims = computeMobileCardDimensions(png, vp);
    return {
      ok: true,
      simId,
      frameHash: frameBlob.hash,
      frameFile: frameBlob.fileName,
      framePath: join(paths.objectsDir, frameBlob.fileName),
      ...dims,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function captureLocalPeachBatch(
  browser,
  peachBin,
  meta,
  dev,
  jobs,
  paths,
  warnings,
  signal = null,
  extra = {},
) {
  const { onFrameCaptured = null, sessionTokens = null, convexUrl = null } = extra || {};
  if (!jobs.length || signal?.aborted || !peachBin || !isLoopbackHttpUrl(dev.url)) return [];
  let resolvedTokens = sessionTokens;
  if (jobs.some((j) => j.sessionId === SIGNED_IN_SESSION_ID) && !resolvedTokens) {
    const snap = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, { convexUrl });
    resolvedTokens = snap.hasSession
      ? snap.tokens || extractConvexTokensFromSession(snap, convexUrl)
      : null;
  }
  const orderedJobs = [...jobs].sort((a, b) => {
    const pr = postureRank(a.orientation) - postureRank(b.orientation);
    if (pr !== 0) return pr;
    const sa = a.sessionId === SIGNED_IN_SESSION_ID ? 1 : 0;
    const sb = b.sessionId === SIGNED_IN_SESSION_ID ? 1 : 0;
    if (sa !== sb) return sa - sb;
    const th = String(a.theme || "").localeCompare(String(b.theme || ""));
    if (th !== 0) return th;
    if (a.route === "/" && b.route !== "/") return -1;
    if (b.route === "/" && a.route !== "/") return 1;
    return a.route.localeCompare(b.route);
  });

  const first = orderedJobs[0];
  const vp = first.viewport;
  const isFoldable = first.target === "ios-duo";
  const posture = isFoldable ? first.orientation : null;
  const orient = isFoldable
    ? posture === "open" || posture === "laptop"
      ? "landscape"
      : "portrait"
    : first.orientation;
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 960 },
    deviceScaleFactor: vp.dpr ?? 2,
    ignoreHTTPSErrors: true,
  });
  const onAbort = () => void ctx.close().catch(() => {});
  signal?.addEventListener("abort", onAbort, { once: true });
  const page = await ctx.newPage();
  const runPeach = async (args, ms = 15_000) =>
    runPeachCli(peachBin, args, { timeoutMs: ms, signal });
  const results = [];
  let peachControlServer = null;
  try {
    const qs = new URLSearchParams({
      device: first.device,
      renderResolution: "medium",
      orientation: orient,
      landscapeSide: "left",
      frameless: "1",
      showFrame: "0",
      showMenuBar: "0",
      showRail: "0",
      transparentStage: "1",
      colorScheme: first.theme === "dark" ? "dark" : "light",
      bundle: `http://127.0.0.1:${dev.port}/native.bundle?host=peach&hot=false&platform=${first.target === "android" ? "android" : "ios"}`,
      ...(posture ? { posture, rest: posture } : {}),
      ...(meta.fetchProxyOrigin ? { fetchProxyOrigin: meta.fetchProxyOrigin } : {}),
    });
    await page.goto(`${meta.runtimeHost}/rn/${dev.port}?${qs}`, {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    });
    let simId = null;
    for (let i = 0; i < 45 && !signal?.aborted; i++) {
      const m = (await page.title().catch(() => "")).match(/\[([0-9a-f-]{8,})\]/i);
      if (m) {
        simId = m[1];
        break;
      }
      await page.waitForTimeout(200);
    }
    if (!simId) {
      warnings.push(`No simulator connected for ${first.variantKey}. Retry with Refresh.`);
      return [];
    }
    const suffix = ["--sim", simId, "--port", String(meta.bridgePort)];
    // Continuously animated apps may keep painting after the first frame.
    // Try the screenshot even if the idle probe timed out.
    await runPeach([...suffix, "wait", "ready", "--max-ms", "15000"], 18_000);
    let appliedPosture = posture;
    if (posture) await runPeach(["device", "posture", posture, ...suffix], 5000);
    let cachedRouterModuleId = null;
    const readJs = async (expr) => {
      const out = await runPeach(["debug", "js", expr, "--tenant", ...suffix], 8000);
      if (!out?.stdout) throw new Error("Native JS eval unavailable.");
      const parsed = parseJsonFromCliOutput(out.stdout);
      if (!parsed?.ok) throw new Error(parsed?.error || "Native JS eval failed.");
      return parsed.value;
    };
    let bridgeMissingError = null;
    const applyLocalPeachSession = async (targetSessionId) => {
      if (bridgeMissingError) throw new Error(bridgeMissingError);
      let hasBridge = false;
      for (let attempt = 0; attempt < 15 && !signal?.aborted; attempt++) {
        hasBridge = await readJs("Boolean(globalThis.__disposablCanvasBridge)").catch(() => false);
        if (hasBridge) break;
        if (attempt + 1 < 15) await page.waitForTimeout(200);
      }
      if (signal?.aborted) return;
      if (!hasBridge) {
        bridgeMissingError =
          "Native app does not expose __disposablCanvasBridge (upgrade @disposabl/kit and ensure dev mode).";
        throw new Error(bridgeMissingError);
      }
      if (targetSessionId === SIGNED_IN_SESSION_ID && !resolvedTokens) {
        throw new Error("Missing Convex tokens for Signed-in mobile capture.");
      }
      // Deliver tokens over single-use loopback control server so ZERO tokens ever appear in argv/ps/logs.
      if (!peachControlServer) {
        peachControlServer = await createCanvasControlServer();
      }
      const handoff = peachControlServer.registerHandoff(
        {
          sessionId: targetSessionId,
          tokens:
            targetSessionId === SIGNED_IN_SESSION_ID
              ? {
                  accessToken: resolvedTokens.accessToken,
                  refreshToken: resolvedTokens.refreshToken,
                }
              : null,
        },
        { ttlMs: 25_000 },
      );
      const handoffUrl = handoff.urlForScheme("peach-canvas");
      await readJs(
        `(void globalThis.__disposablCanvasBridge.applyHandoff(${JSON.stringify(handoffUrl)}).catch(function(){}),true)`,
      );
      const ack = await handoff.waitForAck(12_000, signal);
      if (!ack?.ok) {
        throw new Error(
          ack?.error || `Local Peach Canvas auth handoff failed for session "${targetSessionId}".`,
        );
      }
      // Allow post-auth Convex queries and screen transitions to settle before screenshot.
      await runPeach([...suffix, "wait", "ready", "--max-ms", "4000"], 5000);
      await page.waitForTimeout(300);
    };
    const navigateLocalPeachRoute = async (route) => {
      const result = await navigateViaCanvasBridge({
        route,
        evalTenantJs: async (expr) => {
          try {
            return { ok: true, value: await readJs(expr) };
          } catch {
            return { ok: false };
          }
        },
      });
      if (result.supported) return;
      if (!cachedRouterModuleId) {
        const platform = first.target === "android" ? "android" : "ios";
        const res = await fetch(
          `http://127.0.0.1:${dev.port}/native.bundle?host=peach&hot=false&platform=${platform}`,
          { redirect: "error", signal: AbortSignal.timeout(12_000) },
        );
        if (!res.ok) throw new Error(`Native bundle failed (HTTP ${res.status}).`);
        cachedRouterModuleId =
          (await res.text()).match(/\{id:"([^"\r\n]+\/router\/routeContext\.tsx?)",format:/)?.[1] ??
          null;
        if (!cachedRouterModuleId) throw new Error("Bundle does not expose a One native router.");
      }
      const router = `globalThis.__oneNative.require(${JSON.stringify(cachedRouterModuleId)})`;
      const matchesRoute = (cur) =>
        cur === route || (route === "/" && (cur === "/" || cur === "/index"));
      const href = `${router}.routerStore.routeInfo.unstable_globalHref`;
      if (!matchesRoute(await readJs(href))) {
        await readJs(`(${router}.router.replace(${JSON.stringify(route)}),true)`);
        for (let attempt = 0; attempt < 8 && !signal?.aborted; attempt++) {
          await page.waitForTimeout(300);
          if (matchesRoute(await readJs(href))) {
            await page.waitForTimeout(350);
            return;
          }
        }
        throw new Error(`Native app did not open ${route}.`);
      }
    };
    let navigatedAway = false;
    let appliedSession = DEFAULT_SESSION_ID;
    let appliedTheme = null;
    for (const job of orderedJobs) {
      if (signal?.aborted) break;
      const cleanRoute = job.route ? normalizeRoutePath(job.route) : "/";
      const jobVp = job.viewport || vp;
      if (isFoldable && job.orientation && job.orientation !== appliedPosture) {
        await runPeach(["device", "posture", job.orientation, ...suffix], 5000);
        appliedPosture = job.orientation;
      }
      const wantSession = job.sessionId || DEFAULT_SESSION_ID;
      if (wantSession !== appliedSession) {
        try {
          await applyLocalPeachSession(wantSession);
          appliedSession = wantSession;
          navigatedAway = true;
        } catch (err) {
          warnings.push(
            `Mobile capture failed for ${cleanRoute} (${job.variantKey}): ${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }
      }
      if (cleanRoute !== "/" || navigatedAway) {
        try {
          await navigateLocalPeachRoute(cleanRoute);
          navigatedAway = true;
        } catch (err) {
          if (cleanRoute !== "/" || navigatedAway) {
            warnings.push(
              `Mobile capture failed for ${cleanRoute} (${job.variantKey}): ${err instanceof Error ? err.message : String(err)}`,
            );
            continue;
          }
        }
      }
      if (job.theme !== appliedTheme) {
        await runPeach(["settings", "--theme", job.theme, ...suffix], 6000);
        appliedTheme = job.theme;
        await page.waitForTimeout(150);
      } else {
        await page.waitForTimeout(100);
      }
      let png = await capturePeachDisplay(page, jobVp).catch(() => null);
      if (!png || png.byteLength < 1000) {
        const tmp = join(
          paths.appRoot,
          `.peach-${process.pid}-${randomBytes(4).toString("hex")}.png`,
        );
        try {
          await runPeach(["screenshot", "--output", tmp, ...suffix], 12_000);
          if (!existsSync(tmp)) {
            warnings.push(`No screenshot returned for ${job.variantKey}. Retry with Refresh.`);
            continue;
          }
          png = readFileSync(tmp);
        } finally {
          rmSync(tmp, { force: true });
        }
      }
      if (png.byteLength < 1000) continue;
      const errOut = await runPeach(["get", "errors", "5", ...suffix], 6000);
      const runtimeError = normalizeRuntimeError(errOut?.stdout || "");
      if (runtimeError && isTransientBundleLoadError(runtimeError)) {
        warnings.push(
          `Mobile bundle load failed for ${job.route} (${job.variantKey}): ${runtimeError.split("\n")[0]}`,
        );
        continue;
      }
      const dims = computeMobileCardDimensions(png, jobVp);
      const frameBlob = writeObjectBlob(paths, png, "png");
      const entry = {
        frameHash: frameBlob.hash,
        frameFile: frameBlob.fileName,
        nodesFile: null,
        ...dims,
        scrollable: false,
        hasDeviceFrame: false,
        runtimeError,
      };
      writeCacheEntry(paths, job.inputHash, entry);
      onFrameCaptured?.({ job, entry });
      results.push({ job, entry });
    }
  } finally {
    await peachControlServer?.close().catch(() => {});
    signal?.removeEventListener("abort", onAbort);
    await ctx.close().catch(() => {});
  }
  return results;
}

export async function captureSessionLogin(paths, opts = {}) {
  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  let dev = null;
  let warmRelease = null;
  let browser = null;
  try {
    if (opts.warmRuntime) {
      ({ dev, release: warmRelease } = await opts.warmRuntime.acquire(appDir, paths.worktreeRoot, {
        devPort: opts.devPort,
        devUrl: opts.devUrl,
        needBrowser: false,
        signal: opts.signal,
      }));
    } else {
      dev = await resolveOrStartDevServer(appDir, paths.worktreeRoot, opts);
    }
    browser = await launchChromium([appDir, paths.worktreeRoot, process.cwd()], null, {
      headless: false,
    });
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 800 } });
    const page = await ctx.newPage();
    const loginPath = typeof opts.loginPath === "string" ? opts.loginPath : "/sign-in";
    if (!/^\/(?!\/)/.test(loginPath)) {
      throw new Error("Invalid loginPath; expected a relative path starting with /.");
    }
    await page
      .goto(`${dev.url.replace(/\/+$/, "")}${loginPath}`, {
        waitUntil: "domcontentloaded",
      })
      .catch(() => {});
    let closed = false;
    page.once("close", () => {
      closed = true;
    });
    browser.once("disconnected", () => {
      closed = true;
    });
    let latest = { cookies: [], origins: [] };
    const deadline = Date.now() + 180_000;
    while (!closed && !opts.signal?.aborted && Date.now() < deadline) {
      try {
        latest = await ctx.storageState();
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 600));
    }
    if (!hasAuthState(latest))
      throw new Error("No signed-in session detected before closing the login window.");
    return saveSignedInSession(paths, latest);
  } finally {
    await browser?.close().catch(() => {});
    warmRelease?.();
    if (!opts.warmRuntime) dev?.stop();
  }
}

export function isDevConvexDeployment(deployment) {
  if (typeof deployment !== "string") return false;
  const cleaned = deployment.trim().split(/\s+/)[0] || "";
  return /^(dev|local):[a-zA-Z0-9._-]+$/.test(cleaned);
}

export function buildConvexAuthStorageState(devUrl, convexUrl, tokens) {
  const origin = new URL(devUrl).origin;
  const suffix = String(convexUrl || "").replace(/[^a-zA-Z0-9]/g, "");
  if (!suffix) throw new Error("Missing Convex URL for session storage namespace.");
  if (!tokens?.accessToken || !tokens?.refreshToken) {
    throw new Error("Minted Convex session is missing accessToken or refreshToken.");
  }
  return {
    cookies: [],
    origins: [
      {
        origin,
        localStorage: [
          { name: `__convexAuthJWT_${suffix}`, value: String(tokens.accessToken) },
          { name: `__convexAuthRefreshToken_${suffix}`, value: String(tokens.refreshToken) },
        ],
      },
    ],
  };
}

function parseJsonFromCliOutput(stdout) {
  const trimmed = String(stdout || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.lastIndexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

const inFlightAutoSessions = new Map();
const ACCESS_TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
const REFRESH_TOKEN_MIN_VALID_MS = 60 * 1000;

function normalizeConvexUrl(raw) {
  const trimmed = String(raw || "").trim();
  return trimmed ? trimmed.replace(/\/+$/, "") : "";
}

function isTokenCacheFresh(snap, convexUrl, now = Date.now()) {
  if (!snap?.hasSession) return null;
  const tokens = snap.tokens || extractConvexTokensFromSession(snap, convexUrl);
  if (!tokens?.accessToken || !tokens?.refreshToken) return null;
  const accessExp =
    typeof snap.meta?.accessTokenExpiresAt === "number" &&
    Number.isFinite(snap.meta.accessTokenExpiresAt)
      ? snap.meta.accessTokenExpiresAt
      : decodeJwtExpMs(tokens.accessToken);
  if (typeof accessExp === "number") {
    return accessExp > now + ACCESS_TOKEN_REFRESH_BUFFER_MS ? tokens : null;
  }
  // Opaque/non-JWT tokens (manual browser sessions or unit-test stubs) with valid hasSession
  return tokens;
}

function validateDevConvexEnvLayers(envLayers) {
  for (const layer of envLayers) {
    if (!layer || typeof layer !== "object") continue;
    for (const blockedVar of [
      "CONVEX_DEPLOYMENT_TOKEN",
      "CONVEX_DEPLOY_CONFIG",
      "CONVEX_SELF_HOSTED_URL",
      "CONVEX_SELF_HOSTED_ADMIN_KEY",
    ]) {
      if (String(layer[blockedVar] || "").trim()) {
        return {
          ok: false,
          code: "non-dev",
          reason: `Refusing to auto-create a Canvas user while ${blockedVar} is configured. Clear it and use a local/dev CONVEX_DEPLOYMENT.`,
        };
      }
    }
    const layerDeployKey = String(layer.CONVEX_DEPLOY_KEY || "").trim();
    if (layerDeployKey) {
      const keyTarget = layerDeployKey.split("|")[0].trim();
      if (!isDevConvexDeployment(keyTarget)) {
        return {
          ok: false,
          code: "non-dev",
          reason: `Refusing to auto-create a Canvas user with non-dev CONVEX_DEPLOY_KEY ("${keyTarget.split(":")[0] || "unknown"}"). Only dev:/local: deployments are permitted.`,
        };
      }
    }
    const layerDeployment = String(layer.CONVEX_DEPLOYMENT || "").trim();
    if (layerDeployment && !isDevConvexDeployment(layerDeployment)) {
      return {
        ok: false,
        code: "non-dev",
        reason: `Refusing to auto-create a Canvas user against non-dev Convex deployment "${layerDeployment.split(/\s+/)[0]}". Only dev:/local: deployments are permitted.`,
      };
    }
  }
  return { ok: true };
}

async function tryHttpRefreshCanvasSession({
  convexUrl,
  refreshToken,
  fetchImpl = fetch,
  timeoutMs = 10_000,
}) {
  if (!convexUrl || !refreshToken) return null;
  let parsedUrl;
  try {
    parsedUrl = new URL(convexUrl);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") return null;
  try {
    const res = await fetchImpl(`${convexUrl}/api/mutation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "auth:refreshSession",
        args: { refreshToken },
        format: "json",
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || data.status !== "success") return null;
    const val = data.value;
    if (!val || val.kind !== "rotated") return null;
    const tok = val.tokens || val.session;
    if (
      !tok ||
      typeof tok.accessToken !== "string" ||
      !tok.accessToken ||
      typeof tok.refreshToken !== "string" ||
      !tok.refreshToken
    ) {
      return null;
    }
    return {
      accessToken: tok.accessToken,
      refreshToken: tok.refreshToken,
      refreshTokenExpiresAt:
        typeof tok.refreshTokenExpiresAt === "number"
          ? tok.refreshTokenExpiresAt
          : decodeJwtExpMs(tok.refreshToken),
      accessTokenExpiresAt: decodeJwtExpMs(tok.accessToken),
    };
  } catch {
    return null;
  }
}

/**
 * Zero-race, cross-worktree Canvas dev token broker:
 * 1. Fast path (0ms, zero lock, zero CLI/network): if cached `accessTokenExpiresAt > now + 5m`, return immediately.
 * 2. Near-expiry (`<= 5m`) with valid refresh token: under cross-process file lock, rotate once via
 *    fast HTTP `POST ${convexUrl}/api/mutation` (`auth:refreshSession`) and persist atomically.
 * 3. Only spawns `convex run auth:mintCanvasSession` when no valid session exists or refresh fails.
 */
export async function ensureFreshCanvasTokens(paths, convexUrlArg = null, opts = {}) {
  const appDir = opts.appDir || findAppDir(paths.worktreeRoot, paths.invocationDir);
  const baseEnv = opts.env ?? process.env;
  const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir, baseEnv);
  const convexUrl = normalizeConvexUrl(
    convexUrlArg || devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || "",
  );
  const devUrl = opts.devUrl || "http://127.0.0.1:3000";
  const now = typeof opts.now === "number" ? opts.now : Date.now();

  if (!opts.force) {
    const initial = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, {
      convexUrl: convexUrl || null,
      now,
    });
    const freshTokens = isTokenCacheFresh(initial, convexUrl || null, now);
    if (freshTokens) {
      return {
        ok: true,
        source: "cache",
        provisioned: false,
        refreshed: false,
        session: initial,
        tokens: freshTokens,
        fingerprint: initial.fingerprint,
      };
    }
    // Manual browser-captured non-Convex session (cookies / custom localStorage without Convex tokens)
    if (initial.hasSession && initial.meta?.source !== "convex-mint" && !initial.tokens) {
      return {
        ok: true,
        source: "cache",
        provisioned: false,
        refreshed: false,
        session: initial,
        tokens: null,
        fingerprint: initial.fingerprint,
      };
    }
  }

  const brokerFile = resolveSharedSessionPath(paths, convexUrl || null);
  const lockPath = `${brokerFile}.broker.lock`;

  const runBroker = () =>
    withAsyncFileLock(
      lockPath,
      async () => {
        const nowLocked = typeof opts.now === "number" ? opts.now : Date.now();
        const latest = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, {
          convexUrl: convexUrl || null,
          now: nowLocked,
        });

        // Post-lock re-check: another concurrent lane/worktree may have already refreshed or minted!
        if (!opts.force) {
          const recheckedTokens = isTokenCacheFresh(latest, convexUrl || null, nowLocked);
          if (recheckedTokens) {
            return {
              ok: true,
              source: "cache",
              provisioned: false,
              refreshed: false,
              session: latest,
              tokens: recheckedTokens,
              fingerprint: latest.fingerprint,
            };
          }
          if (latest.hasSession && latest.meta?.source !== "convex-mint" && !latest.tokens) {
            return {
              ok: true,
              source: "cache",
              provisioned: false,
              refreshed: false,
              session: latest,
              tokens: null,
              fingerprint: latest.fingerprint,
            };
          }
        }

        const backendDir = existsSync(join(paths.worktreeRoot, "packages", "backend", "convex"))
          ? join(paths.worktreeRoot, "packages", "backend")
          : existsSync(join(appDir, "convex"))
            ? appDir
            : paths.worktreeRoot;
        const backendDotEnv = parseEnvFile(join(backendDir, ".env"));
        const backendDotEnvLocal = parseEnvFile(join(backendDir, ".env.local"));
        const envLayers = [backendDotEnv, backendDotEnvLocal, devEnv, baseEnv];
        const envCheck = validateDevConvexEnvLayers(envLayers);
        if (!envCheck.ok) return envCheck;

        // Near-expiry fast HTTP rotation under lock (avoids spawning `convex run` and prevents
        // concurrent target refresh-token revocation races).
        const existingTokens =
          latest.tokens || extractConvexTokensFromSession(latest, convexUrl || null);
        const refreshExp =
          typeof latest.meta?.refreshTokenExpiresAt === "number" &&
          Number.isFinite(latest.meta.refreshTokenExpiresAt)
            ? latest.meta.refreshTokenExpiresAt
            : decodeJwtExpMs(existingTokens?.refreshToken ?? null);
        const canRefresh =
          !opts.force &&
          Boolean(convexUrl) &&
          Boolean(existingTokens?.refreshToken) &&
          (!refreshExp || refreshExp > nowLocked + REFRESH_TOKEN_MIN_VALID_MS);
        if (canRefresh) {
          const rotated = await tryHttpRefreshCanvasSession({
            convexUrl,
            refreshToken: existingTokens.refreshToken,
            fetchImpl: opts.fetchImpl ?? fetch,
          });
          if (rotated) {
            const safeOriginUrl =
              latest.storageState?.origins?.[0]?.origin &&
              isLoopbackHttpUrl(latest.storageState.origins[0].origin)
                ? latest.storageState.origins[0].origin
                : isLoopbackHttpUrl(devUrl)
                  ? devUrl
                  : "http://127.0.0.1:3000";
            const storageState = buildConvexAuthStorageState(safeOriginUrl, convexUrl, rotated);
            const saved = saveSignedInSession(paths, storageState, {
              ...(latest.meta || {}),
              source: "convex-mint",
              convexUrl,
              accessTokenExpiresAt: rotated.accessTokenExpiresAt,
              refreshTokenExpiresAt: rotated.refreshTokenExpiresAt,
            });
            return {
              ok: true,
              source: "refresh",
              provisioned: false,
              refreshed: true,
              session: saved,
              tokens: saved.tokens || {
                accessToken: rotated.accessToken,
                refreshToken: rotated.refreshToken,
              },
              fingerprint: saved.fingerprint,
            };
          }
        }

        const deployment = String(devEnv.CONVEX_DEPLOYMENT || "").trim();
        const deployKey = String(devEnv.CONVEX_DEPLOY_KEY || "").trim();
        if (!deployment && !deployKey) {
          return {
            ok: false,
            code: "missing-env",
            reason:
              "No local Convex dev deployment found (missing CONVEX_DEPLOYMENT in packages/backend/.env.local). Run `bun run dev` or `bunx convex dev` in packages/backend first.",
          };
        }
        if (!convexUrl) {
          return {
            ok: false,
            code: "missing-env",
            reason: "Missing CONVEX_URL / VITE_CONVEX_URL for this worktree.",
          };
        }

        const convexBin =
          opts.convexBin || resolveExecutable("convex", [backendDir, paths.worktreeRoot, appDir]);
        if (!convexBin && typeof opts.runCommand !== "function") {
          return {
            ok: false,
            code: "missing-cli",
            reason: "Could not find `convex` CLI binary to auto-create a dev Canvas user.",
          };
        }

        const worktreeTag = sha256String(
          `${paths.gitCommonDir || paths.worktreeRoot}:${paths.appId}:${SIGNED_IN_SESSION_ID}`,
        ).slice(0, 8);
        const sessionKey = `signed-in-${worktreeTag}`;
        const reusableUserId =
          latest.meta?.source === "convex-mint" &&
          normalizeConvexUrl(latest.meta?.convexUrl) === convexUrl &&
          latest.meta?.userId
            ? latest.meta.userId
            : null;
        const fnArgs = {
          sessionKey,
          role: "Default user",
          ...(reusableUserId ? { existingUserId: reusableUserId } : {}),
        };

        const childEnv = {
          ...devEnv,
          CONVEX_DEPLOY_KEY: deployKey || "",
          CONVEX_DEPLOYMENT_TOKEN: "",
          CONVEX_DEPLOY_CONFIG: "",
          VERCEL_OIDC_TOKEN: "",
        };
        delete childEnv.CONVEX_SELF_HOSTED_URL;
        delete childEnv.CONVEX_SELF_HOSTED_ADMIN_KEY;

        const runConvexCli = async (cliArgs) => {
          if (typeof opts.runCommand === "function") {
            const res = await opts.runCommand({
              bin: convexBin || "convex",
              args: cliArgs,
              cwd: backendDir,
              env: childEnv,
            });
            return { stdout: res?.stdout || "", stderr: res?.stderr || "" };
          }
          const inv = prepareCommandInvocation(convexBin, cliArgs);
          return execFileAsync(inv.command, inv.args, {
            cwd: backendDir,
            env: childEnv,
            timeout: 25_000,
            maxBuffer: 4 * 1024 * 1024,
            ...inv.extraOpts,
          });
        };

        const mintArgs = ["run", "auth:mintCanvasSession", JSON.stringify(fnArgs)];
        const runMintWithBootstrap = async () => {
          try {
            return await runConvexCli(mintArgs);
          } catch (err) {
            const msg =
              (err?.stderr && String(err.stderr).trim()) ||
              (err?.stdout && String(err.stdout).trim()) ||
              (err instanceof Error ? err.message : String(err));
            if (/DISPOSABL_ENV is unset/i.test(msg)) {
              await runConvexCli(["env", "set", "DISPOSABL_ENV", "development"]);
              return await runConvexCli(mintArgs);
            }
            throw err;
          }
        };
        try {
          let stdout = "";
          let stderr = "";
          try {
            ({ stdout, stderr } = await runMintWithBootstrap());
          } catch (firstErr) {
            const firstMsg =
              (firstErr?.stderr && String(firstErr.stderr).trim()) ||
              (firstErr?.stdout && String(firstErr.stdout).trim()) ||
              (firstErr instanceof Error ? firstErr.message : String(firstErr));
            if (
              /Could not find function for ['"]?auth:mintCanvasSession['"]?/i.test(firstMsg) &&
              existsSync(join(backendDir, "convex", "auth.ts")) &&
              /\bmintCanvasSession\b/.test(
                readFileSync(join(backendDir, "convex", "auth.ts"), "utf8"),
              )
            ) {
              const delayMs = Number.isFinite(Number(opts.retryDelayMs))
                ? Number(opts.retryDelayMs)
                : 2000;
              if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
              ({ stdout, stderr } = await runMintWithBootstrap());
            } else {
              throw firstErr;
            }
          }
          const minted = parseJsonFromCliOutput(stdout);
          if (!minted?.accessToken || !minted?.refreshToken || !minted?.userId) {
            const detail = (stderr || stdout || "").trim().slice(0, 180);
            return {
              ok: false,
              code: "runtime-error",
              reason: `Convex auth:mintCanvasSession returned an unexpected payload.${detail ? ` ${detail}` : ""}`,
            };
          }

          const safeOriginUrl = isLoopbackHttpUrl(devUrl) ? devUrl : "http://127.0.0.1:3000";
          const storageState = buildConvexAuthStorageState(safeOriginUrl, convexUrl, minted);
          const saved = saveSignedInSession(paths, storageState, {
            source: "convex-mint",
            userId: String(minted.userId),
            email: typeof minted.email === "string" ? minted.email : null,
            convexUrl,
            accessTokenExpiresAt: decodeJwtExpMs(String(minted.accessToken)),
            refreshTokenExpiresAt:
              typeof minted.refreshTokenExpiresAt === "number"
                ? minted.refreshTokenExpiresAt
                : decodeJwtExpMs(String(minted.refreshToken)),
          });
          return {
            ok: true,
            source: "mint",
            provisioned: true,
            refreshed: false,
            session: saved,
            tokens: saved.tokens || {
              accessToken: String(minted.accessToken),
              refreshToken: String(minted.refreshToken),
            },
            fingerprint: saved.fingerprint,
          };
        } catch (err) {
          const rawMsg =
            (err?.stderr && String(err.stderr).trim()) ||
            (err?.stdout && String(err.stdout).trim()) ||
            (err instanceof Error ? err.message : String(err));
          if (/Could not find function for ['"]?auth:mintCanvasSession['"]?/i.test(rawMsg)) {
            return {
              ok: false,
              code: "missing-function",
              reason:
                "Convex function `auth:mintCanvasSession` is not deployed on this dev backend yet. Re-export `mintCanvasSession` from `packages/backend/convex/auth.ts` and let `convex dev` sync.",
            };
          }
          const tail = rawMsg.split("\n").filter(Boolean).at(-1)?.slice(0, 200) || "unknown error";
          return {
            ok: false,
            code: "runtime-error",
            reason: `Failed auto-creating dev Canvas user via Convex (${tail}).`,
          };
        }
      },
      { timeoutMs: 35_000, staleMs: 45_000 },
    );

  if (typeof opts.runCommand === "function" || typeof opts.fetchImpl === "function" || opts.force) {
    return runBroker();
  }
  const key = brokerFile;
  if (inFlightAutoSessions.has(key)) return inFlightAutoSessions.get(key);
  const p = runBroker().finally(() => {
    if (inFlightAutoSessions.get(key) === p) inFlightAutoSessions.delete(key);
  });
  inFlightAutoSessions.set(key, p);
  return p;
}

/**
 * Provider-agnostic, dev-only Canvas user provisioning via `@disposabl/kit/server/auth`'s
 * `internal.auth.mintCanvasSession` mutation. Automatically creates/reuses a synthetic
 * dev Canvas user (`canvas-signed-in-<hash>@canvas.disposabl.local`) with zero browser popups.
 */
export async function ensureAutoSignedInSession(
  paths,
  devUrl = "http://127.0.0.1:3000",
  opts = {},
) {
  return ensureFreshCanvasTokens(paths, opts.convexUrl ?? null, { ...opts, devUrl });
}

export function buildLiveSnapshot(paths, extra = {}) {
  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
  const convexUrl = normalizeConvexUrl(devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || "") || null;
  const sourceKey = extra.sourceKey ?? resolveSourceKey({}, devEnv);
  const signedInSnap = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, { convexUrl });
  const mobileUnlocked = Boolean(extra.mobileUnlocked);

  const sessions = [
    {
      id: DEFAULT_SESSION_ID,
      label: "Signed out",
      hasSession: true,
      email: null,
      fingerprint: DEFAULT_SESSION_ID,
    },
    {
      id: SIGNED_IN_SESSION_ID,
      label: "Signed in",
      hasSession: signedInSnap.hasSession,
      email: signedInSnap.meta?.email ?? null,
      fingerprint: signedInSnap.fingerprint,
    },
  ];

  const extraRoutes = Array.isArray(extra.extraRoutes) ? extra.extraRoutes : [];
  const basePlan = buildSyncPlan(paths.worktreeRoot, {
    invocationDir: paths.invocationDir,
    extraRoutes,
    sourceKey,
    sessionId: DEFAULT_SESSION_ID,
    sessionFingerprint: DEFAULT_SESSION_ID,
    platform: extra.platform,
    arch: extra.arch,
  });
  const signedInPlan = signedInSnap.hasSession
    ? buildSyncPlan(paths.worktreeRoot, {
        invocationDir: paths.invocationDir,
        extraRoutes,
        sourceKey,
        sessionId: SIGNED_IN_SESSION_ID,
        sessionFingerprint: signedInSnap.fingerprint,
        platform: extra.platform,
        arch: extra.arch,
      })
    : null;

  const jobMap = new Map();
  for (const job of [...basePlan.jobs, ...(signedInPlan?.jobs || [])]) {
    const hit = lookupCacheEntry(paths, job.inputHash);
    if (hit) jobMap.set(`${job.route}|${job.variantKey}`, hit);
  }

  const screens = basePlan.screens.map((s) => {
    const variants = {};
    for (const sess of sessions) {
      if (!sess.hasSession) continue;
      for (const target of basePlan.targets) {
        const spec = TARGET_SPECS[target];
        for (const theme of ["light", "dark"]) {
          for (const orientation of spec.orientations) {
            const vk = makeVariantKey(target, theme, orientation, sess.id);
            const hit = jobMap.get(`${s.route}|${vk}`);
            if (hit) {
              variants[vk] = {
                target,
                theme,
                orientation,
                sessionId: sess.id,
                ...hit,
                framePath: join(paths.objectsDir, hit.frameFile),
                nodesPath: hit.nodesFile ? join(paths.objectsDir, hit.nodesFile) : null,
              };
            }
          }
        }
      }
    }
    return { ...s, variants };
  });

  return {
    appId: paths.appId,
    appName: basePlan.appName,
    appFingerprint: basePlan.appFingerprint,
    webFingerprint: basePlan.webFingerprint,
    mobileFingerprint: basePlan.mobileFingerprint,
    macosFingerprint: basePlan.macosFingerprint,
    branch: paths.branch,
    headSha: paths.headSha,
    objectsDir: paths.objectsDir,
    themeCss: basePlan.themeCss,
    targets: basePlan.targets.map((id) => ({
      id,
      label: TARGET_SPECS[id].label,
      shortLabel: TARGET_SPECS[id].shortLabel,
      engine: TARGET_SPECS[id].engine,
      interactive: TARGET_SPECS[id].interactive !== false,
      orientations: TARGET_SPECS[id].orientations,
      locked: TARGET_SPECS[id].engine === "peach" && !mobileUnlocked,
    })),
    sessions,
    screens,
    syncedAt: extra.syncedAt ?? null,
    warnings: extra.warnings ?? [],
  };
}

export async function runCanvasSync(paths, opts = {}) {
  ensureCanvasDirs(paths);
  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
  const convexUrl = normalizeConvexUrl(devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || "") || null;
  const sourceKey = resolveSourceKey(opts, devEnv);
  const extraRoutes = [
    ...new Set([
      ...(Array.isArray(opts.extraRoutes) ? opts.extraRoutes : []),
      ...(Array.isArray(opts.routes) ? opts.routes : []),
    ]),
  ];
  let sandboxManager = opts.sandboxManager ?? null;
  let ephemeralSandbox = false;
  const requestedSessions = (() => {
    if (Array.isArray(opts.sessions) && opts.sessions.length > 0) {
      const out = [];
      for (const s of opts.sessions) {
        const norm =
          s === SIGNED_IN_SESSION_ID
            ? SIGNED_IN_SESSION_ID
            : s === DEFAULT_SESSION_ID
              ? DEFAULT_SESSION_ID
              : null;
        if (norm && !out.includes(norm)) out.push(norm);
      }
      if (out.length > 0) return out;
    }
    return [opts.sessionId === SIGNED_IN_SESSION_ID ? SIGNED_IN_SESSION_ID : DEFAULT_SESSION_ID];
  })();
  const wantsSignedIn = requestedSessions.includes(SIGNED_IN_SESSION_ID);
  const warnings = [];

  // Run local Peach runtime probe and signed-in token broker IN PARALLEL at t = 0 ms
  const devHint =
    opts.devUrl || (opts.devPort ? `http://127.0.0.1:${opts.devPort}` : "http://127.0.0.1:3000");
  const [probedLocal, freshTokenRes] = await Promise.all([
    sandboxManager
      ? Promise.resolve({ available: sandboxManager.isLocalSandbox() })
      : probeLocalPeachRuntime().catch(() => null),
    wantsSignedIn
      ? ensureFreshCanvasTokens(paths, convexUrl, {
          appDir,
          env: devEnv,
          devUrl: devHint,
        })
      : Promise.resolve(null),
  ]);
  const localSandbox = Boolean(probedLocal?.available);
  let remoteConnected = Boolean(
    sandboxManager && !localSandbox && sandboxManager.getStatus().connected,
  );
  let mobileUnlocked = localSandbox || remoteConnected;
  let signedInSnap = wantsSignedIn
    ? readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, { convexUrl })
    : null;
  let sessionTokens = wantsSignedIn ? (signedInSnap?.tokens ?? null) : null;
  let activeSessions = [...requestedSessions];

  if (wantsSignedIn) {
    if (freshTokenRes?.ok) {
      signedInSnap = freshTokenRes.session;
      sessionTokens = freshTokenRes.tokens ?? freshTokenRes.session?.tokens ?? null;
    } else {
      warnings.push(freshTokenRes?.reason || "Could not obtain fresh Canvas dev tokens.");
      activeSessions = activeSessions.filter((s) => s !== SIGNED_IN_SESSION_ID);
      if (activeSessions.length === 0) {
        return buildLiveSnapshot(paths, {
          sourceKey,
          mobileUnlocked,
          warnings,
          extraRoutes,
          platform: opts.platform,
          arch: opts.arch,
        });
      }
    }
  }

  const planSessions = activeSessions.map((id) => ({
    id,
    fingerprint:
      id === SIGNED_IN_SESSION_ID
        ? signedInSnap?.fingerprint || SIGNED_IN_SESSION_ID
        : DEFAULT_SESSION_ID,
  }));
  const plan = buildSyncPlan(paths.worktreeRoot, {
    invocationDir: paths.invocationDir,
    targets: opts.targets ?? null,
    routes: opts.routes ?? null,
    extraRoutes,
    themes: opts.themes ?? null,
    orientations: opts.orientations ?? null,
    sourceKey,
    ...(planSessions.length === 1
      ? { sessionId: planSessions[0].id, sessionFingerprint: planSessions[0].fingerprint }
      : { sessions: planSessions }),
    platform: opts.platform,
    arch: opts.arch,
  });

  const hostPlatform = opts.platform ?? process.platform;
  const hostArch = opts.arch ?? process.arch;
  const macosSupported = isMacosHostSupported(hostPlatform, hostArch);
  if (!macosSupported && plan.jobs.some((j) => j.engine === "macos")) {
    warnings.push(
      `Skipped macOS capture: native macOS screenshots require an Apple Silicon macOS host (current host: ${hostPlatform}/${hostArch}).`,
    );
  }
  const uncached = plan.jobs.filter((job) => {
    if (job.engine === "macos" && !macosSupported) return false;
    if (job.engine === "macos" && Boolean(opts.rebuild || opts.forceRebuild)) return true;
    return opts.fresh || !lookupCacheEntry(paths, job.inputHash);
  });

  if (uncached.length === 0) {
    return buildLiveSnapshot(paths, {
      syncedAt: new Date().toISOString(),
      sourceKey,
      mobileUnlocked,
      extraRoutes,
      warnings: [...new Set(warnings)],
      platform: opts.platform,
      arch: opts.arch,
    });
  }

  let wantRemoteMobileAttach = false;
  const hasUncachedNativeJobs = uncached.some((j) => j.engine === "peach");
  if (
    !localSandbox &&
    !remoteConnected &&
    hasUncachedNativeJobs &&
    (opts.attachSandbox || opts.connectSandbox)
  ) {
    const probe = sandboxManager ?? createSandboxManager({ localSandbox: false });
    if (opts.connectSandbox) {
      if (!sandboxManager) {
        sandboxManager = probe;
        ephemeralSandbox = true;
      }
      wantRemoteMobileAttach = true;
    } else {
      const st = await probe.checkRunning({ localDevPort: null }).catch(() => null);
      if (st?.sandboxRunning) {
        if (!sandboxManager) {
          sandboxManager = probe;
          ephemeralSandbox = true;
        }
        wantRemoteMobileAttach = true;
      }
    }
  }

  const pending = uncached.filter(
    (job) => job.engine !== "peach" || mobileUnlocked || wantRemoteMobileAttach,
  );

  try {
    if (pending.length > 0 && !opts.signal?.aborted) {
      const webJobs = pending.filter((j) => j.engine === "web");
      const nativeJobs = pending.filter((j) => j.engine === "peach");
      const macosJobs = pending.filter((j) => j.engine === "macos");

      const needDevServer = webJobs.length > 0 || nativeJobs.length > 0;
      const onFrameCaptured =
        typeof opts.onFrameCaptured === "function" ? opts.onFrameCaptured : null;
      let webOrMobileCaptured = 0;
      const onWebOrMobileFrame = (ev) => {
        webOrMobileCaptured += 1;
        onFrameCaptured?.(ev);
      };
      let macosCaptured = 0;
      const onMacosFrame = (ev) => {
        macosCaptured += 1;
        onFrameCaptured?.(ev);
      };

      const webAndMobileLane = async () => {
        if (!needDevServer || opts.signal?.aborted) return;
        // Prefer the same platform-specific slot used by /api/interact. A
        // second, temporary simulator can stall waiting for a game to go idle.
        const useLocalService =
          localSandbox && nativeJobs.length && !opts.devUrl && (await localCanvasAvailable());
        const meta =
          localSandbox && nativeJobs.length && !useLocalService ? readPeachBridgeMeta() : null;
        const localPeachReady = meta ? await isPeachBridgeAlive(meta) : false;
        const peachBin = localPeachReady
          ? resolveExecutable("peach", [plan.appDir, paths.worktreeRoot])
          : null;
        const needBrowser = webJobs.length > 0 || (localPeachReady && nativeJobs.length > 0);

        let dev = null;
        let browser = null;
        let warmRelease = null;
        try {
          if (opts.warmRuntime) {
            ({
              dev,
              browser,
              release: warmRelease,
            } = await opts.warmRuntime.acquire(plan.appDir, paths.worktreeRoot, {
              devPort: opts.devPort,
              devUrl: opts.devUrl,
              needBrowser,
              spki: meta?.spki ?? null,
              signal: opts.signal,
            }));
          } else {
            // Launch dev server & headless Chromium IN PARALLEL at t = 0 ms!
            const [devRes, browserRes] = await Promise.allSettled([
              resolveOrStartDevServer(plan.appDir, paths.worktreeRoot, opts),
              needBrowser
                ? launchChromium(
                    [plan.appDir, paths.worktreeRoot, process.cwd()],
                    meta?.spki ?? null,
                    { signal: opts.signal ?? null },
                  )
                : Promise.resolve(null),
            ]);
            if (devRes.status === "fulfilled") dev = devRes.value;
            if (browserRes.status === "fulfilled") browser = browserRes.value;
            if (devRes.status === "rejected" || browserRes.status === "rejected") {
              throw devRes.status === "rejected" ? devRes.reason : browserRes.reason;
            }
          }

          const webGroups = new Map();
          for (const j of webJobs) {
            const k = `${j.target}|${j.theme}|${j.orientation}|${j.sessionId}`;
            if (!webGroups.has(k)) webGroups.set(k, []);
            webGroups.get(k).push(j);
          }
          const workers = computeWorkerCount(opts.workers ?? null);
          const webSemaphore = createSemaphore(workers);
          await Promise.all([
            Promise.all(
              [...webGroups.values()].map((group) =>
                signalAborted(opts.signal)
                  ? Promise.resolve([])
                  : captureWebGroup(
                      browser,
                      dev.url,
                      group,
                      paths,
                      workers,
                      warnings,
                      opts.signal,
                      convexUrl,
                      {
                        onFrameCaptured: onWebOrMobileFrame,
                        semaphore: webSemaphore,
                        warmRuntime: opts.warmRuntime ?? null,
                      },
                    ),
              ),
            ),
            (async () => {
              if (!nativeJobs.length) return;
              if (opts.signal?.aborted) return;
              if (wantRemoteMobileAttach && sandboxManager && dev?.port) {
                if (sandboxManager.getStatus().connected) {
                  remoteConnected = true;
                  mobileUnlocked = true;
                } else {
                  try {
                    const st = opts.connectSandbox
                      ? await sandboxManager.connect({ localDevPort: dev.port, allowLogin: false })
                      : await sandboxManager.checkRunning({ localDevPort: dev.port });
                    remoteConnected = Boolean(st?.connected);
                    mobileUnlocked = localSandbox || remoteConnected;
                  } catch (err) {
                    warnings.push(
                      `Mobile sandbox attach failed: ${err instanceof Error ? err.message : String(err)}`,
                    );
                  }
                }
              }
              if (opts.signal?.aborted) return;
              if (remoteConnected || (useLocalService && dev.port)) {
                const service = remoteConnected
                  ? sandboxManager
                  : {
                      getStatus: () => ({ connected: true }),
                      getTunnelPort: () => String(dev.port),
                      getHealth: () => getLocalCanvasHealth(4000),
                      captureRemoteFrameWithDiagnostics: (args) =>
                        captureLocalFrameWithDiagnostics({ ...args, port: dev.port }),
                    };
                await captureSandboxBatch(
                  service,
                  nativeJobs,
                  paths,
                  plan.appName,
                  warnings,
                  opts.signal,
                  {
                    onFrameCaptured: onWebOrMobileFrame,
                    withMobileLock: opts.withMobileLock,
                    slotScope: remoteConnected ? sandboxManager : LOCAL_SERVICE_SCOPE,
                    sessionTokens,
                    convexUrl,
                  },
                );
              } else if (localPeachReady && peachBin) {
                await runLocalPeachGroups(nativeJobs, {
                  withMobileLock: opts.withMobileLock,
                  maxConcurrency: 4,
                  signal: opts.signal,
                  runSlotGroup: async (_slotId, slotJobs) => {
                    const byTargetOrient = new Map();
                    for (const j of slotJobs) {
                      const k = `${j.target}|${j.orientation}`;
                      if (!byTargetOrient.has(k)) byTargetOrient.set(k, []);
                      byTargetOrient.get(k).push(j);
                    }
                    for (const group of byTargetOrient.values()) {
                      if (opts.signal?.aborted) break;
                      await captureLocalPeachBatch(
                        browser,
                        peachBin,
                        meta,
                        dev,
                        group,
                        paths,
                        warnings,
                        opts.signal,
                        { onFrameCaptured: onWebOrMobileFrame, sessionTokens, convexUrl },
                      );
                    }
                  },
                });
              } else if (localSandbox) {
                warnings.push(
                  peachBin
                    ? "Local Peach daemon is not reachable; start Peach or connect a Disposabl mobile sandbox."
                    : "Local Peach CLI (`peach`) not found on PATH; install Peach or connect a Disposabl mobile sandbox.",
                );
              }
            })(),
          ]);
        } finally {
          warmRelease?.();
          if (!opts.warmRuntime) {
            await browser?.close().catch(() => {});
            dev?.stop();
          }
        }
      };

      const macosLane = async () => {
        if (!macosJobs.length || opts.signal?.aborted) return;
        const runMacos = () =>
          captureMacosBatch(plan, macosJobs, paths, warnings, {
            convexUrl,
            sessionTokens,
            forceRebuild: Boolean(opts.rebuild || opts.forceRebuild),
            onFrameCaptured: onMacosFrame,
            oneBin: opts.oneBin,
            runCommand: opts.runMacosCommand,
            macosDriver: opts.macosDriver,
            platform: hostPlatform,
            arch: hostArch,
            signal: opts.signal ?? null,
          });
        if (typeof opts.withMacosLock === "function") {
          await opts.withMacosLock(runMacos);
        } else {
          await runMacos();
        }
      };

      const [webRes, macRes] = await Promise.allSettled([webAndMobileLane(), macosLane()]);
      if (webRes.status === "rejected" && !opts.signal?.aborted) {
        if (macosCaptured > 0) {
          warnings.push(
            `Web/mobile capture failed: ${webRes.reason instanceof Error ? webRes.reason.message : String(webRes.reason)}`,
          );
        } else {
          throw webRes.reason;
        }
      }
      if (macRes.status === "rejected" && !opts.signal?.aborted) {
        if (webOrMobileCaptured > 0) {
          warnings.push(
            `macOS capture failed: ${macRes.reason instanceof Error ? macRes.reason.message : String(macRes.reason)}`,
          );
        } else {
          throw macRes.reason;
        }
      }
    }

    return buildLiveSnapshot(paths, {
      syncedAt: new Date().toISOString(),
      sourceKey,
      mobileUnlocked,
      extraRoutes,
      warnings: [...new Set(warnings)],
      platform: opts.platform,
      arch: opts.arch,
    });
  } finally {
    if (ephemeralSandbox) sandboxManager?.disconnect();
  }
}

const MAX_INTERACT_STEPS = 30;
const WEB_INTERACT_ACTIONS = new Set([
  "goto",
  "click",
  "fill",
  "press",
  "hover",
  "scroll",
  "wait",
  "assert",
]);

export function validateWebInteractSteps(steps) {
  if (!Array.isArray(steps)) throw new Error("`steps` must be an array.");
  if (steps.length > MAX_INTERACT_STEPS) {
    throw new Error(`Too many interaction steps (max ${MAX_INTERACT_STEPS}).`);
  }
  return steps.map((step, i) => {
    if (!step || typeof step !== "object") {
      throw new Error(`Step ${i} must be an object.`);
    }
    const action = String(step.action || "").trim();
    if (!WEB_INTERACT_ACTIONS.has(action)) {
      throw new Error(
        `Unsupported web interaction action "${action}" at step ${i}. Allowed: ${[...WEB_INTERACT_ACTIONS].join(", ")}.`,
      );
    }
    if (action === "goto") {
      return { ...step, action, route: normalizeRoutePath(step.route) };
    }
    if (action === "wait" && step.ms !== undefined) {
      const ms = Number(step.ms);
      if (!Number.isFinite(ms) || ms < 0 || ms > 10_000) {
        throw new Error(`Step ${i} wait.ms must be between 0 and 10000.`);
      }
    }
    return { ...step, action };
  });
}

function resolveWebLocator(page, step) {
  let loc = null;
  if (typeof step.selector === "string" && step.selector.trim()) {
    loc = page.locator(step.selector);
  } else if (typeof step.role === "string" && step.role.trim()) {
    loc = page.getByRole(step.role, step.name ? { name: String(step.name) } : undefined);
  } else if (typeof step.label === "string" && step.label.trim()) {
    loc = page.getByLabel(step.label);
  } else if (typeof step.placeholder === "string" && step.placeholder.trim()) {
    loc = page.getByPlaceholder(step.placeholder);
  } else if (typeof step.text === "string" && step.text.trim()) {
    loc = page.getByText(step.text);
  }
  if (!loc) {
    throw new Error(`Step "${step.action}" requires selector, role, label, placeholder, or text.`);
  }
  return step.first === false ? loc : loc.first();
}

function signalAborted(signal) {
  return Boolean(signal?.aborted);
}

function composeSignal(timeoutMs, signal) {
  return signal
    ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal])
    : AbortSignal.timeout(timeoutMs);
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw signal.reason ?? Object.assign(new Error("Aborted"), { name: "AbortError" });
  }
}

export async function getLocalCanvasHealth(timeoutMs = 4000, signal = null) {
  if (signal?.aborted) return null;
  return fetch("http://127.0.0.1:7670/health", {
    signal: composeSignal(timeoutMs, signal),
  })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
}

async function localCanvasAvailable() {
  const health = await getLocalCanvasHealth(1500);
  return health?.apiSim === true;
}

async function postLocalCanvas(
  path,
  body,
  timeoutMs = 45_000,
  { allowSoftFailure = false, signal = null } = {},
) {
  throwIfAborted(signal);
  const res = await fetch(`http://127.0.0.1:7670${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: composeSignal(timeoutMs, signal),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || (!allowSoftFailure && data?.ok === false)) {
    const err = new Error(
      data?.error || data?.output || `Local Canvas service ${path} failed (HTTP ${res.status}).`,
    );
    err.status = res.status;
    throw err;
  }
  return data;
}

export const {
  ensureSlotReady: ensureLocalSlotReady,
  dispatchLiveInput: dispatchLocalLiveInput,
  captureFrameWithDiagnostics: captureLocalFrameWithDiagnostics,
  interact: runLocalCanvasServiceInteract,
} = createSimulatorClient({
  post: postLocalCanvas,
  getHealth: (signal) => getLocalCanvasHealth(4000, signal),
  getPort: (port) => port,
  service: "Local Disposabl Canvas simulator service (:7670)",
});

/**
 * Controls and tests a changed screen on Disposabl Canvas (Web or connected Mobile simulator),
 * captures a fresh post-interaction screenshot + DOM/source nodes, and reports runtime errors.
 */
export async function runCanvasInteract(paths, opts = {}) {
  ensureCanvasDirs(paths);
  const target = String(opts.target || "web-desktop");
  const spec = TARGET_SPECS[target];
  if (!spec) {
    throw new Error(
      `Unknown target "${target}". Valid targets: ${Object.keys(TARGET_SPECS).join(", ")}.`,
    );
  }
  const theme =
    opts.theme === "light" ? "light" : opts.theme === "dark" || !opts.theme ? "dark" : null;
  if (!theme) throw new Error(`Invalid theme "${opts.theme}". Expected "light" or "dark".`);
  const orientation = opts.orientation ? String(opts.orientation) : spec.orientations[0];
  if (!spec.orientations.includes(orientation)) {
    throw new Error(
      `Invalid orientation "${orientation}" for ${target}. Valid: ${spec.orientations.join(", ")}.`,
    );
  }
  const sessionId =
    opts.sessionId === SIGNED_IN_SESSION_ID
      ? SIGNED_IN_SESSION_ID
      : !opts.sessionId || opts.sessionId === DEFAULT_SESSION_ID
        ? DEFAULT_SESSION_ID
        : null;
  if (!sessionId) {
    throw new Error(`Invalid session "${opts.sessionId}". Expected "signed-out" or "signed-in".`);
  }
  const route = normalizeRoutePath(opts.route || "/");
  if (opts.steps !== undefined && !Array.isArray(opts.steps)) {
    throw new Error("`steps` must be an array of step objects.");
  }
  const steps = opts.steps ?? [];
  const shouldUpdateCache = opts.updateCache !== false;

  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const plan = buildSyncPlan(paths.worktreeRoot, {
    invocationDir: paths.invocationDir,
    targets: [target],
    themes: [theme],
    orientations: [orientation],
  });

  if (spec.engine === "macos") {
    const hostPlatform = opts.platform ?? process.platform;
    const hostArch = opts.arch ?? process.arch;
    if (!isMacosHostSupported(hostPlatform, hostArch)) {
      throw new Error(
        `Unsupported target "macos" on ${hostPlatform}/${hostArch}: native macOS screenshots require an Apple Silicon macOS host.`,
      );
    }
    if (steps.length > 0) {
      throw new Error(
        "Unsupported interactive steps for macOS target: macOS supports native screenshot capture and comments (use `canvas sync --target macos` or omit `--steps`).",
      );
    }
    const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
    const interactConvexUrl =
      normalizeConvexUrl(devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || "") || null;
    const sourceKey = resolveSourceKey(opts, devEnv);
    let macSessionFingerprint = DEFAULT_SESSION_ID;
    let macSessionTokens = null;
    if (sessionId === SIGNED_IN_SESSION_ID) {
      const fresh = await ensureFreshCanvasTokens(paths, interactConvexUrl, {
        appDir,
        env: devEnv,
      });
      if (!fresh.ok) throw new Error(fresh.reason);
      macSessionFingerprint = fresh.fingerprint;
      macSessionTokens = fresh.tokens ?? fresh.session?.tokens ?? null;
    }
    const macPlan = buildSyncPlan(paths.worktreeRoot, {
      invocationDir: paths.invocationDir,
      routes: [route],
      targets: [target],
      themes: [theme],
      orientations: [orientation],
      sourceKey,
      sessionId,
      sessionFingerprint: macSessionFingerprint,
      platform: hostPlatform,
      arch: hostArch,
    });
    const macWarnings = [];
    const executeMacos = () =>
      captureMacosBatch(macPlan, macPlan.jobs, paths, macWarnings, {
        convexUrl: interactConvexUrl,
        sessionTokens: macSessionTokens,
        forceRebuild: false,
        updateCache: shouldUpdateCache,
        onFrameCaptured: shouldUpdateCache ? opts.onFrameCaptured : null,
        oneBin: opts.oneBin,
        runCommand: opts.runMacosCommand,
        macosDriver: opts.macosDriver,
        platform: hostPlatform,
        arch: hostArch,
        signal: opts.signal ?? null,
      });
    const captured =
      typeof opts.withMacosLock === "function"
        ? await opts.withMacosLock(executeMacos)
        : await executeMacos();
    const hit = captured[0];
    if (!hit) {
      throw new Error(macWarnings[0] || `Failed capturing macOS screenshot for ${route}.`);
    }
    return {
      ok: true,
      route,
      target,
      theme,
      orientation,
      sessionId,
      frameFile: hit.entry.frameFile,
      framePath: join(paths.objectsDir, hit.entry.frameFile),
      viewportWidth: hit.entry.viewportWidth,
      viewportHeight: hit.entry.viewportHeight,
      contentWidth: hit.entry.contentWidth,
      contentHeight: hit.entry.contentHeight,
      pixelWidth: hit.entry.pixelWidth,
      pixelHeight: hit.entry.pixelHeight,
      runtimeError: hit.entry.runtimeError ?? null,
      stepResults: [],
    };
  }

  if (spec.engine === "peach") {
    if (target !== "ios-duo" && orientation !== "portrait") {
      throw new Error(
        `Unsupported orientation "${orientation}" for mobile simulator target "${target}". Simulator slots run in "portrait" (use target "ios-duo" with posture "closed"|"open"|"laptop" for foldable layouts).`,
      );
    }
    if (steps.length > MAX_INTERACT_STEPS) {
      throw new Error(`Too many interaction steps (max ${MAX_INTERACT_STEPS}).`);
    }
    // Validate all mobile steps before acquiring runtime or touching simulator
    for (const s of steps) mapMobileSimStep(s);
    const slotId =
      target === "ios-duo" && orientation === "closed" ? "ios-duo-closed" : spec.slotId;
    const posture = target === "ios-duo" ? orientation : null;
    let sandboxManager = opts.sandboxManager ?? null;
    let ephemeralSandbox = false;
    // Select mobile interact backend by capability: `:7670` local Canvas simulator service
    // is required for local step interaction. A standalone local Peach bridge (`:7668` only)
    // must not block cloud sandbox attach or explicit `--connect`.
    const localCanvasSvcReady = await localCanvasAvailable();
    const explicitLocalOnly = Boolean(
      sandboxManager &&
      sandboxManager.isLocalSandbox() &&
      sandboxManager.getStatus().localMode !== "peach-daemon",
    );
    const useLocalCanvasSvc =
      localCanvasSvcReady && (!sandboxManager || sandboxManager.isLocalSandbox());

    const executeMobile = async () => {
      let dev = null;
      let warmRelease = null;
      let remoteManager = sandboxManager;
      try {
        if (opts.warmRuntime) {
          ({ dev, release: warmRelease } = await opts.warmRuntime.acquire(
            appDir,
            paths.worktreeRoot,
            {
              devPort: opts.devPort,
              devUrl: opts.devUrl,
              needBrowser: false,
              signal: opts.signal,
            },
          ));
        } else {
          dev = await resolveOrStartDevServer(appDir, paths.worktreeRoot, opts);
        }

        const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
        const interactConvexUrl =
          normalizeConvexUrl(devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || "") || null;
        let mobileSessionFingerprint = DEFAULT_SESSION_ID;
        let mobileSessionTokens = null;
        if (sessionId === SIGNED_IN_SESSION_ID) {
          const fresh = await ensureFreshCanvasTokens(paths, interactConvexUrl, {
            appDir,
            env: devEnv,
            devUrl: dev?.url || "http://127.0.0.1:3000",
          });
          if (!fresh.ok) throw new Error(fresh.reason);
          mobileSessionFingerprint = fresh.fingerprint;
          mobileSessionTokens = fresh.tokens ?? fresh.session?.tokens ?? null;
        }

        if (!useLocalCanvasSvc && explicitLocalOnly) {
          throw new Error(
            "Local Disposabl Canvas simulator service (:7670) is not running. Start it or use `disposabl-canvas` directly.",
          );
        }

        if (!useLocalCanvasSvc) {
          const alreadyConnectedRemote = Boolean(
            remoteManager && !remoteManager.isLocalSandbox() && remoteManager.getStatus().connected,
          );
          if (!alreadyConnectedRemote) {
            if (!remoteManager || remoteManager.isLocalSandbox()) {
              remoteManager = createSandboxManager({ localSandbox: false });
              ephemeralSandbox = true;
            }
            const st = opts.connectSandbox
              ? await remoteManager.connect({ localDevPort: dev.port, allowLogin: false })
              : await remoteManager.checkRunning({ localDevPort: dev.port });
            if (!st?.connected) {
              throw new Error(
                "Mobile simulator interaction requires either the local Disposabl Canvas service (:7670) or a connected cloud mobile sandbox (`disposabl canvas start` or `--connect`).",
              );
            }
          }
        }

        let out;
        if (useLocalCanvasSvc) {
          out = await runLocalCanvasServiceInteract({
            port: dev.port,
            slotId,
            theme,
            posture,
            appName: plan.appName,
            route,
            sessionId,
            sessionTag: mobileSessionFingerprint,
            tokens: mobileSessionTokens,
            navigateRoute: Boolean(opts.navigateRoute),
            steps,
            preserveSession: Boolean(opts.preserveSession),
            signal: opts.signal ?? null,
          });
        } else {
          out = await remoteManager.interactRemote({
            slotId,
            theme,
            posture,
            appName: plan.appName,
            route,
            sessionId,
            sessionTag: mobileSessionFingerprint,
            tokens: mobileSessionTokens,
            navigateRoute: Boolean(opts.navigateRoute),
            steps,
            preserveSession: Boolean(opts.preserveSession),
            signal: opts.signal ?? null,
          });
        }

        const frameBlob = writeObjectBlob(paths, out.png, "png");
        const vp = spec.viewports[orientation] || Object.values(spec.viewports)[0];
        const dims = computeMobileCardDimensions(out.png, vp);
        const runtimeError = normalizeRuntimeError(out.errors);
        if (shouldUpdateCache) {
          const sourceKey = resolveSourceKey(opts, devEnv);
          const cachePlan = buildSyncPlan(paths.worktreeRoot, {
            invocationDir: paths.invocationDir,
            routes: [route],
            targets: [target],
            themes: [theme],
            orientations: [orientation],
            sourceKey,
            sessionId,
            sessionFingerprint: mobileSessionFingerprint,
          });
          const cacheJob = cachePlan.jobs.find((j) => j.route === route) ?? cachePlan.jobs[0];
          if (cacheJob) {
            const entry = {
              frameHash: frameBlob.hash,
              frameFile: frameBlob.fileName,
              nodesFile: null,
              ...dims,
              scrollable: false,
              hasDeviceFrame: false,
              runtimeError,
            };
            writeCacheEntry(paths, cacheJob.inputHash, entry);
            opts.onFrameCaptured?.({ job: cacheJob, entry });
          }
        }
        const allStepsOk = out.stepResults.every((r) => r.ok !== false);
        return {
          ok: allStepsOk,
          route,
          target,
          slotId,
          theme,
          orientation,
          sessionId,
          frameFile: frameBlob.fileName,
          framePath: join(paths.objectsDir, frameBlob.fileName),
          ...dims,
          runtimeError,
          stepResults: out.stepResults,
          errors: out.errors,
        };
      } finally {
        warmRelease?.();
        if (!opts.warmRuntime) dev?.stop();
        if (ephemeralSandbox) remoteManager?.disconnect();
      }
    };

    return typeof opts.withMobileLock === "function"
      ? opts.withMobileLock(executeMobile, slotId)
      : executeMobile();
  }

  const validatedSteps = validateWebInteractSteps(steps);
  const vp = spec.viewports[orientation] || Object.values(spec.viewports)[0];
  const dpr = vp.dpr ?? 1;
  const maxCssH = Math.floor(14_000 / Math.max(1, dpr));
  let dev = null;
  let browser = null;
  let warmRelease = null;
  let ctx = null;

  try {
    if (opts.warmRuntime) {
      ({
        dev,
        browser,
        release: warmRelease,
      } = await opts.warmRuntime.acquire(appDir, paths.worktreeRoot, {
        devPort: opts.devPort,
        devUrl: opts.devUrl,
        needBrowser: true,
        signal: opts.signal,
      }));
    } else {
      const [devRes, browserRes] = await Promise.allSettled([
        resolveOrStartDevServer(appDir, paths.worktreeRoot, opts),
        launchChromium([appDir, paths.worktreeRoot, process.cwd()], null, {
          signal: opts.signal ?? null,
        }),
      ]);
      if (devRes.status === "fulfilled") dev = devRes.value;
      if (browserRes.status === "fulfilled") browser = browserRes.value;
      if (devRes.status === "rejected" || browserRes.status === "rejected") {
        throw devRes.status === "rejected" ? devRes.reason : browserRes.reason;
      }
    }

    if (sessionId !== DEFAULT_SESSION_ID && !isLoopbackHttpUrl(dev.url)) {
      throw new Error("Refusing to send local signed-in session to non-loopback dev URL.");
    }
    const interactDevEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
    const interactConvexUrl =
      normalizeConvexUrl(interactDevEnv.VITE_CONVEX_URL || interactDevEnv.CONVEX_URL || "") || null;
    let sessionSnap = readSessionSnapshot(paths, sessionId, { convexUrl: interactConvexUrl });
    if (sessionId !== DEFAULT_SESSION_ID) {
      const fresh = await ensureFreshCanvasTokens(paths, interactConvexUrl, {
        appDir,
        env: interactDevEnv,
        devUrl: dev.url,
      });
      if (fresh.ok) {
        sessionSnap = fresh.session;
      } else {
        throw new Error(fresh.reason);
      }
    }
    const storageState = remapLoopbackStorageState(sessionSnap.storageState, dev.url);

    ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: dpr,
      colorScheme: theme,
      isMobile: target === "web-mobile",
      hasTouch: target === "web-mobile",
      ...(storageState ? { storageState } : {}),
    });
    const page = await ctx.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 500));
    });
    page.on("pageerror", (err) => {
      pageErrors.push(String(err?.message || err).slice(0, 500));
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        failedRequests.push({ status: res.status(), url: res.url().slice(0, 300) });
      }
    });

    const baseUrl = dev.url.replace(/\/+$/, "");
    const wsTracker = sessionId !== DEFAULT_SESSION_ID ? attachConvexWsAuthTracker(page) : null;
    try {
      let navRes = await page
        .goto(`${baseUrl}${route}`, { waitUntil: "load", timeout: 12_000 })
        .catch(() => null);
      if (!navRes) {
        navRes = await page
          .goto(`${baseUrl}${route}`, { waitUntil: "domcontentloaded", timeout: 12_000 })
          .catch(() => null);
      }
      if (!navRes || navRes.status() >= 400) {
        throw new Error(
          `Failed loading ${route}: HTTP ${navRes ? navRes.status() : "unreachable"}.`,
        );
      }
      if (sessionId !== DEFAULT_SESSION_ID) {
        await waitForSignedInPageSettle(page, {
          signal: opts.signal ?? null,
          wsTracker,
          maxWaitMs: opts.signedInSettleMs ?? 2800,
          quietMs: opts.signedInQuietMs ?? 300,
        });
      } else {
        await page
          .evaluate(async () => {
            await document.fonts?.ready;
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          })
          .catch(() => {});
      }
    } finally {
      wsTracker?.detach();
    }

    const stepResults = [];
    let failedStep = false;
    for (let i = 0; i < validatedSteps.length; i++) {
      const step = validatedSteps[i];
      const timeout = Math.max(500, Math.min(15_000, Number(step.timeoutMs ?? 6000) || 6000));
      try {
        if (step.action === "goto") {
          const r = await page.goto(`${baseUrl}${step.route}`, {
            waitUntil: "domcontentloaded",
            timeout: 15_000,
          });
          if (!r || r.status() >= 400) {
            throw new Error(`HTTP ${r ? r.status() : "unreachable"} on ${step.route}`);
          }
        } else if (step.action === "click") {
          await resolveWebLocator(page, step).click({ timeout });
        } else if (step.action === "fill") {
          await resolveWebLocator(page, step).fill(String(step.value ?? ""), { timeout });
        } else if (step.action === "press") {
          if (step.selector || step.role || step.label || step.placeholder || step.text) {
            await resolveWebLocator(page, step).press(String(step.key || "Enter"), { timeout });
          } else {
            await page.keyboard.press(String(step.key || "Enter"));
          }
        } else if (step.action === "hover") {
          await resolveWebLocator(page, step).hover({ timeout });
        } else if (step.action === "scroll") {
          const sx = Number.isFinite(Number(step.x)) ? Number(step.x) : 0;
          const sy = Number.isFinite(Number(step.y)) ? Number(step.y) : 400;
          await page.evaluate(([x, y]) => window.scrollBy(x, y), [sx, sy]);
        } else if (step.action === "wait") {
          if (step.ms !== undefined) {
            await page.waitForTimeout(Number(step.ms));
          } else {
            await resolveWebLocator(page, step).waitFor({ state: "visible", timeout });
          }
        } else if (step.action === "assert") {
          const wantVisible = step.visible !== false;
          await resolveWebLocator(page, step).waitFor({
            state: wantVisible ? "visible" : "hidden",
            timeout,
          });
        }
        stepResults.push({ index: i, action: step.action, ok: true });
      } catch (err) {
        failedStep = true;
        stepResults.push({
          index: i,
          action: step.action,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
        break;
      }
    }

    await page.freezeAnimations?.();
    await page.waitForTimeout(160);
    const meta = await page
      .evaluate(EXTRACT_NODES_SCRIPT)
      .catch(() => ({ docHeight: vp.height, nodes: [] }));
    const overflowX = await page
      .evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
      .catch(() => false);
    const title = await page.title().catch(() => "");
    const finalUrl = page.url();
    const tooTall = (meta.docHeight || 0) > maxCssH;
    const png = tooTall
      ? await page.screenshot({
          type: "png",
          clip: { x: 0, y: 0, width: vp.width, height: maxCssH },
        })
      : await page
          .screenshot({ type: "png", fullPage: true })
          .catch(() => page.screenshot({ type: "png", fullPage: false }));

    const actual = readPngCssDimensions(
      png,
      dpr,
      vp.width,
      Math.min(meta.docHeight || vp.height, maxCssH),
    );
    const enrichedNodes = (meta.nodes || []).map((n) => ({
      ...n,
      xPct: actual.width > 0 ? +((n.rect.x + n.rect.w / 2) / actual.width).toFixed(4) : 0.5,
      yPct: actual.height > 0 ? +((n.rect.y + n.rect.h / 2) / actual.height).toFixed(4) : 0.5,
    }));
    const frameBlob = writeObjectBlob(paths, png, "png");
    const nodesBlob = writeObjectBlob(
      paths,
      Buffer.from(JSON.stringify(enrichedNodes), "utf8"),
      "json",
    );

    return {
      ok: !failedStep && pageErrors.length === 0,
      route,
      finalUrl,
      title,
      target,
      theme,
      orientation,
      sessionId,
      viewport: { width: vp.width, height: vp.height },
      contentSize: { width: actual.width, height: actual.height },
      overflowX,
      frameFile: frameBlob.fileName,
      framePath: join(paths.objectsDir, frameBlob.fileName),
      nodesFile: nodesBlob.fileName,
      nodesPath: join(paths.objectsDir, nodesBlob.fileName),
      nodeCount: enrichedNodes.length,
      consoleErrors,
      pageErrors,
      failedRequests,
      stepResults,
    };
  } finally {
    await ctx?.close().catch(() => {});
    warmRelease?.();
    if (!opts.warmRuntime) {
      await browser?.close().catch(() => {});
      dev?.stop();
    }
  }
}
