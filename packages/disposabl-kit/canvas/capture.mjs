import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  buildSyncPlan,
  findAppDir,
  matchDynamicRoute,
  readDeclaredCanvasUsers,
  readDisposablConfig,
  TARGET_SPECS,
  VARIANT_GROUPS,
} from "./planner.mjs";
import { isSandboxEnvironment } from "./sandbox.mjs";
import {
  DEFAULT_SESSION_ID,
  DEFAULT_SIGNED_IN_SESSION_ID,
  ensureCanvasDirs,
  getSessionFingerprint,
  hasAuthState,
  lookupCacheEntry,
  makeVariantKey,
  pickAvailablePort,
  readDiscoveredRoutes,
  readFlows,
  readSessionCredentials,
  readSessions,
  readSessionSnapshot,
  readSessionStorageState,
  recordDiscoveredRoutes,
  sanitizeSessionId,
  sha256Buffer,
  upsertSession,
  writeCacheEntry,
  writeObjectBlob,
  writeSessionCredentials,
} from "./store.mjs";

const execFileAsync = promisify(execFile);
const HOME = os.homedir();
const PEACH_HOME = process.env.PEACH_HOME || join(HOME, ".peach");
const IS_WIN = process.platform === "win32";

export function computeWorkerCount(
  requested = null,
  { totalMem = os.totalmem(), cpus = os.cpus().length } = {},
) {
  if (typeof requested === "number" && Number.isInteger(requested) && requested >= 1) {
    return Math.min(8, requested);
  }
  const memGb = totalMem / 1024 ** 3;
  const byMem = Math.max(1, Math.floor((memGb - 2.5) / 1.1));
  const byCpu = Math.max(1, Math.floor(cpus * 0.75));
  return Math.max(1, Math.min(6, byMem, byCpu));
}

function parseEnvFile(filePath) {
  if (!existsSync(filePath)) return {};
  try {
    const out = {};
    for (const rawLine of readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
      const eq = cleaned.indexOf("=");
      if (eq <= 0) continue;
      const key = cleaned.slice(0, eq).trim();
      let val = cleaned.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      } else {
        const hashIdx = val.indexOf(" #");
        if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
      }
      if (key) out[key] = val;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Load worktree .env / .env.local / packages/backend/.env.local so `one dev`
 * automatically receives VITE_CONVEX_URL & CONVEX_SITE_URL in every Disposabl repo.
 */
export function loadWorktreeDevEnv(worktreeRoot, appDir, baseEnv = process.env) {
  const backendEnv = parseEnvFile(join(worktreeRoot, "packages", "backend", ".env.local"));
  const rootEnv = {
    ...parseEnvFile(join(worktreeRoot, ".env")),
    ...parseEnvFile(join(worktreeRoot, ".env.local")),
  };
  const appEnv =
    appDir && appDir !== worktreeRoot
      ? {
          ...parseEnvFile(join(appDir, ".env")),
          ...parseEnvFile(join(appDir, ".env.local")),
        }
      : {};
  const merged = {
    ...backendEnv,
    ...rootEnv,
    ...appEnv,
    ...baseEnv,
  };
  if (!merged.VITE_CONVEX_URL && merged.CONVEX_URL) {
    merged.VITE_CONVEX_URL = merged.CONVEX_URL;
  }
  return merged;
}

function resolveExecutable(name, searchDirs = []) {
  const exts = IS_WIN ? [".exe", ".cmd", ".bat", ""] : [""];
  const binDirs = [
    ...searchDirs.filter(Boolean).map((d) => join(d, "node_modules", ".bin")),
    join(HOME, ".local", "bin"),
    join(HOME, ".bun", "bin"),
    ...(IS_WIN ? [] : ["/opt/homebrew/bin", "/usr/local/bin"]),
    ...(process.env.PATH || "").split(IS_WIN ? ";" : ":").filter(Boolean),
  ];
  for (const dir of binDirs) {
    for (const ext of exts) {
      const full = join(dir, `${name}${ext}`);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

function readPkgVersion(pkgJsonPath) {
  try {
    const raw = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
    return typeof raw?.version === "string" ? raw.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function listPlaywrightCandidates(searchDirs = []) {
  const reqSelf = createRequire(import.meta.url);
  const seen = new Set();
  const candidates = [];
  const addCandidate = (loader, modOrPath, pkgJsonPath) => {
    const key = pkgJsonPath || String(modOrPath);
    if (seen.has(key)) return;
    seen.add(key);
    const version = pkgJsonPath && existsSync(pkgJsonPath) ? readPkgVersion(pkgJsonPath) : "0.0.0";
    candidates.push({ version, key, load: () => loader(modOrPath) });
  };

  for (const dir of searchDirs) {
    if (!dir) continue;
    const anchor = join(dir, "package.json");
    if (!existsSync(anchor)) continue;
    try {
      const reqDir = createRequire(anchor);
      for (const mod of ["playwright-core", "playwright"]) {
        try {
          const pkgJson = reqDir.resolve(`${mod}/package.json`);
          addCandidate(reqDir, mod, pkgJson);
        } catch {
          /* try next */
        }
      }
    } catch {
      /* try next */
    }
  }

  for (const mod of ["playwright-core", "playwright"]) {
    try {
      const pkgJson = reqSelf.resolve(`${mod}/package.json`);
      addCandidate(reqSelf, mod, pkgJson);
    } catch {
      /* try next */
    }
  }

  const pwBase = join(PEACH_HOME, "playwright-core");
  if (existsSync(pwBase)) {
    const versions = readdirSync(pwBase)
      .filter((d) => existsSync(join(pwBase, d, "node_modules", "playwright-core", "package.json")))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const ver of [...versions].reverse()) {
      const modDir = join(pwBase, ver, "node_modules", "playwright-core");
      addCandidate(reqSelf, modDir, join(modDir, "package.json"));
    }
  }

  candidates.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  return candidates;
}

export function resolveSourceKey(opts = {}, env = null) {
  let base = "local";
  if (opts.devUrl) {
    try {
      base = `url:${new URL(opts.devUrl).toString().replace(/\/+$/, "")}`;
    } catch {
      base = `url:${String(opts.devUrl)}`;
    }
  } else if (opts.devPort) {
    base = `port:${Number(opts.devPort)}`;
  }
  const convexUrl = env?.VITE_CONVEX_URL || env?.CONVEX_URL || "";
  if (convexUrl) {
    const tag = createHash("sha256").update(convexUrl).digest("hex").slice(0, 8);
    return `${base}|cx:${tag}`;
  }
  return base;
}

function deterministicDevPort(appDir, worktreeRoot) {
  const key = `${appDir}|${worktreeRoot}`.split("\\").join("/");
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 4320 + ((hash >>> 0) % 450);
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function isLoopbackHttpUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export function remapLoopbackStorageState(storageState, targetUrl) {
  if (!storageState || typeof storageState !== "object") return storageState;
  let targetOrigin = null;
  try {
    const u = new URL(targetUrl);
    if (u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname)) targetOrigin = u.origin;
  } catch {
    return storageState;
  }
  if (!targetOrigin) return storageState;
  const origList = Array.isArray(storageState.origins) ? storageState.origins : [];
  const hasTarget = origList.some((o) => o?.origin === targetOrigin);
  if (hasTarget) return storageState;
  const loopbackSource = origList.find((o) => {
    try {
      const u = new URL(o?.origin || "");
      return (
        u.protocol === "http:" &&
        LOOPBACK_HOSTS.has(u.hostname) &&
        Array.isArray(o.localStorage) &&
        o.localStorage.length > 0
      );
    } catch {
      return false;
    }
  });
  if (!loopbackSource) return storageState;
  return {
    cookies: Array.isArray(storageState.cookies) ? storageState.cookies : [],
    origins: [...origList, { origin: targetOrigin, localStorage: loopbackSource.localStorage }],
  };
}

export function findChromeExecutable(platform = process.platform, env = process.env) {
  for (const envKey of ["CHROME_PATH", "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH"]) {
    const p = env[envKey]?.trim();
    if (p && existsSync(p)) return p;
  }
  const candidates =
    platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : platform === "win32"
        ? [
            env.PROGRAMFILES && join(env.PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
            env["PROGRAMFILES(X86)"] &&
              join(env["PROGRAMFILES(X86)"], "Google/Chrome/Application/chrome.exe"),
            env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
            env.PROGRAMFILES && join(env.PROGRAMFILES, "Microsoft/Edge/Application/msedge.exe"),
            env["PROGRAMFILES(X86)"] &&
              join(env["PROGRAMFILES(X86)"], "Microsoft/Edge/Application/msedge.exe"),
          ].filter(Boolean)
        : [
            "/usr/bin/google-chrome-stable",
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/snap/bin/chromium",
          ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

export function buildBrowserArgs(platform = process.platform, spki = null) {
  const base = [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--font-render-hinting=none",
    "--disable-lcd-text",
  ];
  const gpu =
    platform === "darwin"
      ? [
          "--use-gl=angle",
          "--use-angle=metal",
          "--enable-gpu",
          "--enable-gpu-rasterization",
          "--ignore-gpu-blocklist",
          "--enable-unsafe-webgpu",
        ]
      : platform === "linux"
        ? [
            "--js-flags=--no-concurrent-marking",
            "--enable-unsafe-webgpu",
            "--enable-unsafe-swiftshader",
            "--use-gl=angle",
            "--use-angle=swiftshader",
            "--enable-features=CDPScreenshotNewSurface,Vulkan",
            "--use-vulkan=swiftshader",
            "--use-webgpu-adapter=swiftshader",
            "--disable-vulkan-surface",
            "--ignore-gpu-blocklist",
          ]
        : ["--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"];
  return [...base, ...gpu, ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : [])];
}

function readPngCssDimensions(pngBuf, dpr = 1, fallbackW = 0, fallbackH = 0) {
  if (
    Buffer.isBuffer(pngBuf) &&
    pngBuf.length >= 24 &&
    pngBuf[0] === 0x89 &&
    pngBuf[1] === 0x50 &&
    pngBuf[2] === 0x4e &&
    pngBuf[3] === 0x47
  ) {
    const pxW = pngBuf.readUInt32BE(16);
    const pxH = pngBuf.readUInt32BE(20);
    const scale = dpr > 0 ? dpr : 1;
    if (pxW > 0 && pxH > 0) {
      return { width: Math.round(pxW / scale), height: Math.round(pxH / scale) };
    }
  }
  return { width: fallbackW, height: fallbackH };
}

function readPeachBridgeMeta() {
  const readJson = (files) => {
    for (const f of files) {
      if (!existsSync(f)) continue;
      try {
        return JSON.parse(readFileSync(f, "utf8"));
      } catch {
        /* ignore */
      }
    }
    return null;
  };
  const daemon = readJson(["/run/peachd/daemon.json", join(PEACH_HOME, "daemon.json")]);
  if (!daemon) return null;
  const bridgePort = Number(daemon.bridgePort ?? daemon.port ?? 7668);
  let activeRuntime = typeof daemon.activeRuntime === "string" ? daemon.activeRuntime.trim() : "";
  if (!activeRuntime && existsSync(join(PEACH_HOME, "runtimes"))) {
    activeRuntime =
      readdirSync(join(PEACH_HOME, "runtimes"))
        .filter((d) => !d.startsWith("."))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .at(-1) ?? "";
  }
  const transport = readJson([
    `/run/peachd/fetch-transport-${bridgePort}.json`,
    join(PEACH_HOME, "fetch-transport", `${bridgePort}.json`),
  ]);
  const transportPort = Number(transport?.port || 0);
  const runtimeHost = activeRuntime
    ? `http://${Buffer.from(activeRuntime, "utf8").toString("hex")}.runtime.localhost:${bridgePort}`
    : `http://127.0.0.1:${bridgePort}`;
  return {
    bridgePort,
    activeRuntime,
    runtimeHost,
    fetchProxyOrigin: transportPort ? `https://127.0.0.1:${transportPort}` : null,
    spki: transport?.spki ? String(transport.spki) : null,
  };
}

async function isPeachBridgeAlive(meta) {
  if (!meta) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${meta.bridgePort}/`, {
      signal: AbortSignal.timeout(1200),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

export async function resolveInteractiveTargetUrl({ target, orientation, devUrl, devPort }) {
  const spec = TARGET_SPECS[target];
  if (spec?.engine === "peach" && devPort) {
    const meta = readPeachBridgeMeta();
    if (meta && (await isPeachBridgeAlive(meta))) {
      const isFoldable = target === "ios-duo";
      const posture = isFoldable ? orientation || "closed" : null;
      const peachOrientation = isFoldable
        ? posture === "book" || posture === "laptop"
          ? "landscape"
          : "portrait"
        : orientation || "portrait";
      const qs = new URLSearchParams({
        device: spec.device,
        renderResolution: "medium",
        orientation: peachOrientation,
        landscapeSide: "left",
        bundle: `http://127.0.0.1:${devPort}/native.bundle?host=peach&hot=true`,
        ...(posture ? { posture, rest: posture } : {}),
        ...(meta.fetchProxyOrigin ? { fetchProxyOrigin: meta.fetchProxyOrigin } : {}),
      });
      return {
        kind: "peach",
        url: `${meta.runtimeHost}/rn/${devPort}?${qs.toString()}`,
      };
    }
  }
  return { kind: "web", url: devUrl };
}

export function prepareCommandInvocation(bin, args = [], platform = process.platform) {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    const quoteCmd = (arg) => {
      const s = String(arg);
      if (!s) return '""';
      const escaped = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
      return /[\s&()<>^|"%!]/.test(s) ? `"${escaped}"` : s;
    };
    const cmdLine = [quoteCmd(bin), ...args.map(quoteCmd)].join(" ");
    return {
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", `"${cmdLine}"`],
      extraOpts: { windowsVerbatimArguments: true },
    };
  }
  return { command: bin, args, extraOpts: {} };
}

async function runPeachCli(peachBin, args, timeoutMs = 15000) {
  if (!peachBin) return { ok: false, stdout: "", stderr: "peach binary not found" };
  try {
    const inv = prepareCommandInvocation(peachBin, args);
    const { stdout, stderr } = await execFileAsync(inv.command, inv.args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      ...inv.extraOpts,
    });
    return { ok: true, stdout, stderr };
  } catch (err) {
    return {
      ok: false,
      stdout: err?.stdout ? String(err.stdout) : "",
      stderr: err?.stderr ? String(err.stderr) : String(err?.message || err),
    };
  }
}

async function waitForHttp(url, timeoutMs = 45000, getAbortReason = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const abort = getAbortReason?.();
    if (abort) return { ok: false, reason: abort };
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (res.status < 500) return { ok: true, reason: null };
    } catch {
      /* keep waiting */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { ok: false, reason: "timeout" };
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
  const t = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }
  }, 2500);
  t.unref();
}

async function resolveOrStartDevServer(appDir, worktreeRoot, opts = {}) {
  const signal = opts.signal ?? null;
  if (signal?.aborted) throw new Error("Capture aborted.");
  if (opts.devUrl) {
    let parsedUrl;
    try {
      parsedUrl = new URL(opts.devUrl);
    } catch {
      throw new Error(`Invalid --dev-url "${opts.devUrl}".`);
    }
    const url = parsedUrl.toString().replace(/\/+$/, "");
    const check = await waitForHttp(url, 8000, () => (signal?.aborted ? "aborted" : null));
    if (!check.ok) throw new Error(`Dev server at ${url} is not reachable (${check.reason}).`);
    const port = Number(parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80));
    return {
      url,
      port,
      isLoopback: isLoopbackHttpUrl(url),
      owned: false,
      alive: () => true,
      stop: () => {},
    };
  }
  if (opts.devPort) {
    const url = `http://127.0.0.1:${opts.devPort}`;
    const check = await waitForHttp(url, 20000, () => (signal?.aborted ? "aborted" : null));
    if (!check.ok) {
      throw new Error(`Dev server on port ${opts.devPort} is not reachable (${check.reason}).`);
    }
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
      `Could not find \`one\` CLI to auto-start a dev server for ${appDir}. Start your app's dev server and pass \`--dev-port <port>\` or \`--dev-url <url>\`.`,
    );
  }

  const devEnv = loadWorktreeDevEnv(worktreeRoot, appDir);
  const basePort = deterministicDevPort(appDir, worktreeRoot);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) throw new Error("Capture aborted.");
    const port = await pickAvailablePort(basePort + attempt * 17);
    const url = `http://127.0.0.1:${port}`;
    const inv = prepareCommandInvocation(oneBin, ["dev", "--port", String(port)]);
    const child = spawn(inv.command, inv.args, {
      cwd: appDir,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !IS_WIN,
      ...inv.extraOpts,
      env: { ...devEnv, CI: "1", BROWSER: "none", DISPOSABL_CANVAS: "0" },
    });

    const killOnCancel = () => killProcessTree(child);
    process.once("SIGINT", killOnCancel);
    process.once("SIGTERM", killOnCancel);
    if (IS_WIN) process.once("SIGBREAK", killOnCancel);
    signal?.addEventListener("abort", killOnCancel, { once: true });

    let logs = "";
    let spawnErr = null;
    let exitedCode = null;
    child.on("error", (err) => {
      spawnErr = err;
    });
    child.on("exit", (code) => {
      exitedCode = code ?? 1;
    });
    child.stdout?.on("data", (d) => {
      logs = (logs + String(d)).slice(-2000);
    });
    child.stderr?.on("data", (d) => {
      logs = (logs + String(d)).slice(-2000);
    });

    try {
      const check = await waitForHttp(url, 45000, () => {
        if (signal?.aborted) return "aborted";
        if (spawnErr) return `spawn error: ${spawnErr.message}`;
        if (exitedCode !== null) return `exited with code ${exitedCode}`;
        return null;
      });

      if (check.ok && exitedCode === null && !spawnErr && !signal?.aborted) {
        return {
          url,
          port,
          isLoopback: true,
          owned: true,
          alive: () => exitedCode === null && !child.killed,
          stop: () => killProcessTree(child),
        };
      }
      killProcessTree(child);
      if (signal?.aborted) throw new Error("Capture aborted.");
      if (attempt < 2 && /EADDRINUSE|address already in use/i.test(logs)) continue;
      throw new Error(
        `Failed starting \`one dev --port ${port}\` in ${appDir} (${check.reason}).\n${logs.trim()}`,
      );
    } finally {
      process.off("SIGINT", killOnCancel);
      process.off("SIGTERM", killOnCancel);
      if (IS_WIN) process.off("SIGBREAK", killOnCancel);
      signal?.removeEventListener("abort", killOnCancel);
    }
  }
  throw new Error(`Could not bind an available port for \`one dev\` in ${appDir}.`);
}

async function launchChromium(searchDirs, spki = null, { headless = true } = {}) {
  const candidates = listPlaywrightCandidates(searchDirs);
  if (!candidates.length) {
    throw new Error(
      `Could not find playwright-core (checked project node_modules, ${join(PEACH_HOME, "playwright-core")}, and CLI paths). Install playwright-core to capture Canvas frames.`,
    );
  }
  const launchArgs = headless
    ? buildBrowserArgs(process.platform, spki)
    : ["--no-sandbox", ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : [])];
  const loaded = [];
  let lastErr = null;
  for (const c of candidates) {
    let pw;
    try {
      pw = c.load();
      loaded.push(pw);
    } catch (err) {
      lastErr = err;
      continue;
    }
    try {
      return await pw.chromium.launch({ headless, args: launchArgs });
    } catch (err) {
      lastErr = err;
    }
  }
  const chromePath = findChromeExecutable();
  if (chromePath && loaded.length) {
    for (const pw of loaded) {
      try {
        return await pw.chromium.launch({
          headless,
          executablePath: chromePath,
          args: launchArgs,
        });
      } catch (err) {
        lastErr = err;
      }
    }
  }
  throw lastErr || new Error("Failed launching Chromium via playwright-core.");
}

export function createWarmCaptureRuntime({ idleMs = 5 * 60 * 1000 } = {}) {
  let dev = null;
  let browser = null;
  let browserSpki = null;
  let idleTimer = null;
  let closed = false;
  let pending = Promise.resolve();

  const releaseResources = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    const finish = pending.then(async () => {
      if (browser) {
        const b = browser;
        browser = null;
        browserSpki = null;
        await b.close().catch(() => {});
      }
      if (dev) {
        const d = dev;
        dev = null;
        d.stop();
      }
    });
    pending = finish.then(
      () => {},
      () => {},
    );
    return finish;
  };

  const touch = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (closed) return;
    idleTimer = setTimeout(() => void releaseResources(), idleMs);
    idleTimer.unref();
  };

  const acquire = (appDir, worktreeRoot, opts = {}) => {
    const run = pending.then(async () => {
      if (closed || opts.signal?.aborted) throw new Error("Capture runtime closed.");
      touch();
      if (!dev || !dev.alive()) {
        const started = await resolveOrStartDevServer(appDir, worktreeRoot, opts);
        if (closed || opts.signal?.aborted) {
          started.stop();
          throw new Error("Capture runtime closed.");
        }
        dev = started;
      }
      if (opts.needBrowser !== false) {
        const wantSpki = opts.spki ?? null;
        if (!browser || !browser.isConnected?.() || (wantSpki && browserSpki !== wantSpki)) {
          if (browser) await browser.close().catch(() => {});
          const launched = await launchChromium([appDir, worktreeRoot, process.cwd()], wantSpki);
          if (closed || opts.signal?.aborted) {
            await launched.close().catch(() => {});
            throw new Error("Capture runtime closed.");
          }
          browser = launched;
          browserSpki = wantSpki;
        }
      }
      return { dev, browser };
    });
    pending = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  const getDevPort = () => dev?.port ?? null;

  const close = () => {
    closed = true;
    return releaseResources();
  };

  return { acquire, getDevPort, close };
}

const FREEZE_MOTION_CSS = `
  *, *::before, *::after {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    scroll-behavior: auto !important;
  }
`;

const EXTRACT_DOM_NODES_SCRIPT = `(() => {
  const out = [];
  const origin = window.location.origin;
  const cssSel = (el) => {
    if (el.id) return '#' + el.id;
    const tid = el.getAttribute('data-testid') || el.getAttribute('data-test-id');
    if (tid) return '[data-testid="' + tid + '"]';
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter((c) => c && !c.includes(':') && c.length < 36).slice(0, 2)
      : [];
    return cls.length ? tag + '.' + cls.join('.') : tag;
  };
  const sameOriginRoute = (el) => {
    const a = el.tagName === 'A' ? el : el.closest('a[href]');
    if (!a) return null;
    const raw = a.getAttribute('href');
    if (!raw || raw.startsWith('#') || raw.startsWith('mailto:') || raw.startsWith('tel:') || raw.startsWith('javascript:')) return null;
    try {
      const u = new URL(raw, window.location.href);
      if (u.origin !== origin) return null;
      const p = u.pathname.replace(/\\/+$/, '') || '/';
      return p;
    } catch { return null; }
  };
  const docH = Math.max(
    document.documentElement.scrollHeight || 0,
    document.body ? document.body.scrollHeight : 0,
    window.innerHeight
  );
  let innerScrollH = 0;
  for (const el of document.querySelectorAll('main, [role="main"], body > div, body > div > div')) {
    const st = getComputedStyle(el);
    if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 40) {
      innerScrollH = Math.max(innerScrollH, el.scrollHeight);
    }
  }
  const seen = new Set();
  const q = 'button,a,input,textarea,select,[role="button"],[role="tab"],[role="dialog"],[data-testid],h1,h2,h3,h4,p,label,nav,header,footer,main,section,article,form,ul,li,img,svg,div';
  const maxCardW = window.innerWidth * 0.96;
  for (const el of document.querySelectorAll(q)) {
    if (out.length >= 650) break;
    const tag = el.tagName.toLowerCase();
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) continue;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
    if (tag === 'div') {
      const hasVisualBox =
        (st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent') ||
        (parseFloat(st.borderTopWidth) > 0 && st.borderTopStyle !== 'none') ||
        (st.boxShadow && st.boxShadow !== 'none') ||
        el.getAttribute('role') ||
        el.getAttribute('data-testid');
      const isDirectTextContainer =
        !hasVisualBox &&
        el.children.length === 0 &&
        (el.textContent || '').trim().length > 0 &&
        r.width < maxCardW;
      if (!hasVisualBox && !isDirectTextContainer) continue;
      if (r.width >= maxCardW && r.height >= window.innerHeight * 0.85) continue;
    }
    const x = Math.round(r.left + window.scrollX);
    const y = Math.round(r.top + window.scrollY);
    const w = Math.round(r.width);
    const h = Math.round(r.height);
    const key = x + ':' + y + ':' + w + ':' + h;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
    const targetRoute = sameOriginRoute(el);
    out.push({
      tag,
      role: el.getAttribute('role') || tag,
      testID: el.getAttribute('data-testid') || el.getAttribute('data-test-id') || null,
      selector: cssSel(el),
      label: label || null,
      targetRoute,
      styles: [st.fontSize && 'font:' + st.fontSize, st.color && 'color:' + st.color, st.borderRadius && st.borderRadius !== '0px' && 'radius:' + st.borderRadius].filter(Boolean).join(', '),
      rect: { x, y, w, h }
    });
  }
  return { docHeight: docH, innerScrollHeight: innerScrollH, nodes: out };
})()`;

export function loadVerifiedSessionState(paths, job, warnings) {
  const sessionId = job.sessionId || DEFAULT_SESSION_ID;
  const expectedFingerprint =
    job.sessionFingerprint ||
    (sessionId === DEFAULT_SESSION_ID ? DEFAULT_SESSION_ID : `unauth:${sessionId}`);
  const snapshot = readSessionSnapshot(paths, sessionId);
  if (snapshot.fingerprint !== expectedFingerprint) {
    warnings?.push(
      `Skipped caching ${job.route} (${job.variantKey}): saved login changed before capture (expected ${expectedFingerprint}, found ${snapshot.fingerprint}); re-sync to capture the updated session.`,
    );
    return { ok: false, snapshot };
  }
  return { ok: true, snapshot };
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

/**
 * Provider-agnostic, secure-by-default session provisioning via `@disposabl/kit/server/auth`'s
 * dev-only `internal.auth.mintCanvasSession` mutation. Works identically for Google-only,
 * Apple-only, Email+Password, and Username+Password apps with zero UI form automation.
 */
export async function ensureAutoSignedInSession(paths, devUrl, _browser = null, opts = {}) {
  const sessionId = opts.sessionId || DEFAULT_SIGNED_IN_SESSION_ID;
  const label =
    opts.label || (sessionId === DEFAULT_SIGNED_IN_SESSION_ID ? "Signed in" : sessionId);
  const role = opts.role || (sessionId === DEFAULT_SIGNED_IN_SESSION_ID ? "Default user" : null);
  const existing = readSessionSnapshot(paths, sessionId);
  if (existing.hasSession && !opts.force) {
    return { ok: true, provisioned: false, fingerprint: existing.fingerprint };
  }

  const appDir = opts.appDir || findAppDir(paths.worktreeRoot, paths.invocationDir);
  const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir, opts.env ?? process.env);
  const deployment = String(devEnv.CONVEX_DEPLOYMENT || "").trim();
  const convexUrl = String(devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || "").trim();

  if (!deployment) {
    return {
      ok: false,
      reason:
        "No local Convex dev deployment found (missing CONVEX_DEPLOYMENT in packages/backend/.env.local). Run `bunx convex dev` in packages/backend first.",
    };
  }
  if (!isDevConvexDeployment(deployment)) {
    return {
      ok: false,
      reason: `Refusing to mint Canvas session against non-dev Convex deployment "${deployment.split(/\s+/)[0]}". Only dev:/local: deployments are permitted.`,
    };
  }
  if (!convexUrl) {
    return {
      ok: false,
      reason: "Missing CONVEX_URL / VITE_CONVEX_URL for this worktree.",
    };
  }

  const backendDir = existsSync(join(paths.worktreeRoot, "packages", "backend", "convex"))
    ? join(paths.worktreeRoot, "packages", "backend")
    : existsSync(join(appDir, "convex"))
      ? appDir
      : paths.worktreeRoot;

  const convexBin = resolveExecutable("convex", [backendDir, paths.worktreeRoot, appDir]);
  if (!convexBin) {
    return {
      ok: false,
      reason: "Could not find `convex` CLI binary to mint a dev Canvas session.",
    };
  }

  const worktreeTag = createHash("sha256")
    .update(`${paths.worktreeRoot}:${paths.appId}:${sessionId}`)
    .digest("hex")
    .slice(0, 8);
  const safeId = sanitizeSessionId(sessionId, DEFAULT_SIGNED_IN_SESSION_ID).slice(0, 36);
  const sessionKey = `${safeId}-${worktreeTag}`;
  const prevCreds = readSessionCredentials(paths, sessionId);
  const fnArgs = {
    sessionKey,
    ...(role ? { role } : {}),
    ...(prevCreds?.userId ? { existingUserId: prevCreds.userId } : {}),
  };

  const inv = prepareCommandInvocation(convexBin, [
    "run",
    "auth:mintCanvasSession",
    JSON.stringify(fnArgs),
  ]);
  try {
    const { stdout, stderr } = await execFileAsync(inv.command, inv.args, {
      cwd: backendDir,
      env: devEnv,
      timeout: 25_000,
      maxBuffer: 4 * 1024 * 1024,
      ...inv.extraOpts,
    });
    const minted = parseJsonFromCliOutput(stdout);
    if (!minted?.accessToken || !minted?.refreshToken || !minted?.userId) {
      const detail = (stderr || stdout || "").trim().slice(0, 180);
      return {
        ok: false,
        reason: `Convex auth:mintCanvasSession returned an unexpected payload.${detail ? ` ${detail}` : ""}`,
      };
    }

    const storageState = buildConvexAuthStorageState(
      devUrl || "http://127.0.0.1:4320",
      convexUrl,
      minted,
    );
    writeSessionCredentials(paths, sessionId, {
      userId: minted.userId,
      email: minted.email,
    });
    const saved = upsertSession(paths, {
      id: sessionId,
      label,
      role,
      email: minted.email,
      source: "convex-mint",
      storageState,
    });
    return { ok: true, provisioned: true, session: saved, fingerprint: saved.fingerprint };
  } catch (err) {
    const msg =
      (err?.stderr && String(err.stderr).trim()) ||
      (err?.stdout && String(err.stdout).trim()) ||
      (err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      reason: `Failed minting dev Canvas session via Convex (${msg.split("\n").at(-1)?.slice(0, 180) || "unknown error"}).`,
    };
  }
}

const DESTRUCTIVE_LABEL_RE =
  /\b(delete|remove|destroy|sign\s*out|log\s*out|logout|revoke|cancel\s+subscription|unsubscribe|pay|checkout|purchase|submit|send|post|create\s+account|reset|clear\s+all|wipe|purge|deactivate|archive)\b/i;

export function isDestructiveTrigger(trigger) {
  if (!trigger || typeof trigger !== "object") return true;
  if (trigger.destructive || trigger.disabled || trigger.isLink) return true;
  if (String(trigger.type || "").toLowerCase() === "submit") return true;
  const label = String(trigger.label || "").trim();
  if (label && DESTRUCTIVE_LABEL_RE.test(label)) return true;
  return false;
}

const PROBE_TRIGGER_SELECTOR =
  '[data-canvas-trigger], [role="tab"]:not([aria-selected="true"]), button[aria-haspopup="dialog"], button[aria-haspopup="menu"], button[aria-haspopup="listbox"], button[aria-expanded="false"]';

const DISCOVER_PROBED_TRIGGERS_SCRIPT = `((selectorQuery) => {
  const out = [];
  const cssSel = (el) => {
    if (el.id) return '#' + el.id;
    const tid = el.getAttribute('data-testid') || el.getAttribute('data-test-id');
    if (tid) return '[data-testid="' + tid + '"]';
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter((c) => c && !c.includes(':') && c.length < 36).slice(0, 2)
      : [];
    return cls.length ? tag + '.' + cls.join('.') : tag;
  };
  const nodes = [...document.querySelectorAll(selectorQuery)];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (el.closest('[data-canvas-ignore]') || el.closest('[role="dialog"]')) continue;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-pressed') === 'true' || el.hasAttribute('data-pressed')) continue;
    const explicitKind = el.getAttribute('data-canvas-trigger');
    const role = el.getAttribute('role') || '';
    const popup = el.getAttribute('aria-haspopup') || '';
    const kind = explicitKind || (role === 'tab' ? 'tab' : popup === 'dialog' ? 'dialog' : (popup === 'menu' || popup === 'listbox') ? 'menu' : 'collapsible');
    const label = (el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
    const destructive = el.getAttribute('data-variant') === 'destructive' || el.hasAttribute('data-destructive') || el.getAttribute('data-destructive') === 'true';
    const disabled = Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled');
    const isLink = el.tagName === 'A' && Boolean(el.getAttribute('href'));
    out.push({
      domIndex: i,
      kind,
      label,
      selector: cssSel(el),
      type: el.getAttribute('type') || '',
      destructive,
      disabled,
      isLink,
      rect: {
        x: Math.round(r.left + window.scrollX),
        y: Math.round(r.top + window.scrollY),
        w: Math.round(r.width),
        h: Math.round(r.height),
      },
    });
  }
  return out;
})`;

function makeProbedStateId(kind, label, index) {
  const safeKind =
    String(kind || "state")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "state";
  const slug = String(label || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return slug ? `${safeKind}-${slug}` : `${safeKind}-${index + 1}`;
}

function formatProbedStateLabel(kind, label) {
  const prefixMap = {
    dialog: "Dialog",
    sheet: "Sheet",
    tab: "Tab",
    menu: "Menu",
    collapsible: "Expanded",
  };
  const prefix = prefixMap[kind] || "State";
  return label ? `${prefix}: ${label}` : prefix;
}

async function waitForPageSettled(page, sessionId) {
  await page.addStyleTag({ content: FREEZE_MOTION_CSS }).catch(() => {});
  await page
    .evaluate(() => (document.fonts ? document.fonts.ready : Promise.resolve()))
    .catch(() => {});
  if (sessionId !== DEFAULT_SESSION_ID) {
    await page
      .waitForFunction(
        () => {
          const hasConvexAuth = Object.keys(window.localStorage || {}).some((k) =>
            k.startsWith("__convexAuth"),
          );
          if (!hasConvexAuth) return true;
          const txt = document.body ? document.body.innerText : "";
          if (document.querySelector('input[type="password"]')) return false;
          if (/your account|change password|sign out|log out/i.test(txt)) return true;
          const hasAccountCta = [...document.querySelectorAll("a, button")].some(
            (el) => (el.textContent || "").trim() === "Account",
          );
          if (hasAccountCta) return true;
          if (!/sign in|get started|create account/i.test(txt)) return true;
          return false;
        },
        undefined,
        { timeout: 3500 },
      )
      .catch(() => {});
    await page.waitForTimeout(300);
  } else {
    await page.waitForTimeout(160);
  }
}

async function probePageStates(
  browser,
  url,
  job,
  vp,
  dpr,
  storageState,
  triggers,
  defaultFrameHash,
  paths,
  signal,
) {
  if (!triggers.length || signal?.aborted) return [];
  const MAX_FULL_CSS_HEIGHT = Math.floor(14000 / Math.max(1, dpr));
  const expectedPath = new URL(url).pathname.replace(/\/+$/, "") || "/";
  const probeCtx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: dpr,
    colorScheme: job.theme,
    isMobile: job.target === "web-mobile",
    hasTouch: job.target === "web-mobile",
    ...(storageState ? { storageState } : {}),
  });

  const states = [];
  const usedIds = new Set();
  try {
    await probeCtx.route("**/*", (route) => {
      const req = route.request();
      const method = req.method().toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        return route.abort("blockedbyclient");
      }
      if (/\/api\/(mutation|action)\b/i.test(req.url())) {
        return route.abort("blockedbyclient");
      }
      return route.continue();
    });
    await probeCtx.addInitScript(() => {
      try {
        navigator.sendBeacon = () => false;
      } catch {
        /* ignore */
      }
    });

    for (let idx = 0; idx < triggers.length; idx++) {
      if (signal?.aborted) break;
      const trigger = triggers[idx];
      const probePage = await probeCtx.newPage();
      try {
        let navResp = null;
        try {
          navResp = await probePage.goto(url, { waitUntil: "networkidle", timeout: 14000 });
        } catch {
          navResp = await probePage
            .goto(url, { waitUntil: "domcontentloaded", timeout: 12000 })
            .catch(() => null);
        }
        if (!navResp || navResp.status() >= 400) continue;
        await waitForPageSettled(probePage, job.sessionId);

        const clicked = await probePage
          .evaluate(
            ({ selectorQuery, targetLabel, targetKind, targetIndex }) => {
              const all = [...document.querySelectorAll(selectorQuery)];
              const norm = (el) =>
                (el.getAttribute("aria-label") || el.innerText || el.textContent || "")
                  .trim()
                  .replace(/\s+/g, " ")
                  .slice(0, 80);
              const isUsable = (el) => {
                if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return false;
                const st = getComputedStyle(el);
                if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") {
                  return false;
                }
                const r = el.getBoundingClientRect();
                return r.width >= 4 && r.height >= 4;
              };
              let match =
                all.find(
                  (el) =>
                    isUsable(el) &&
                    targetLabel &&
                    norm(el) === targetLabel &&
                    (!targetKind ||
                      !el.getAttribute("data-canvas-trigger") ||
                      el.getAttribute("data-canvas-trigger") === targetKind),
                ) || (isUsable(all[targetIndex]) ? all[targetIndex] : null);
              if (!match) return false;
              match.click();
              return true;
            },
            {
              selectorQuery: PROBE_TRIGGER_SELECTOR,
              targetLabel: trigger.label,
              targetKind: trigger.kind,
              targetIndex: trigger.domIndex,
            },
          )
          .catch(() => false);
        if (!clicked) continue;

        await probePage.waitForTimeout(340);

        const afterPath = (() => {
          try {
            return new URL(probePage.url()).pathname.replace(/\/+$/, "") || "/";
          } catch {
            return expectedPath;
          }
        })();
        if (afterPath !== expectedPath) continue;

        const meta = await probePage.evaluate(EXTRACT_DOM_NODES_SCRIPT).catch(() => ({
          docHeight: vp.height,
          innerScrollHeight: 0,
          nodes: [],
        }));

        const isOverlay =
          trigger.kind === "dialog" || trigger.kind === "sheet" || trigger.kind === "menu";
        const tooTall = !isOverlay && (meta.docHeight || 0) > MAX_FULL_CSS_HEIGHT;
        let pngBuf;
        try {
          if (isOverlay) {
            pngBuf = await probePage.screenshot({
              type: "png",
              fullPage: false,
              animations: "disabled",
            });
          } else if (tooTall) {
            pngBuf = await probePage.screenshot({
              type: "png",
              clip: { x: 0, y: 0, width: vp.width, height: MAX_FULL_CSS_HEIGHT },
              animations: "disabled",
            });
          } else {
            pngBuf = await probePage.screenshot({
              type: "png",
              fullPage: true,
              animations: "disabled",
            });
          }
        } catch {
          pngBuf = await probePage.screenshot({
            type: "png",
            fullPage: false,
            animations: "disabled",
          });
        }

        const hash = sha256Buffer(pngBuf);
        if (hash === defaultFrameHash) continue;

        const actual = readPngCssDimensions(
          pngBuf,
          dpr,
          vp.width,
          isOverlay ? vp.height : Math.min(meta.docHeight || vp.height, MAX_FULL_CSS_HEIGHT),
        );
        const nodes = (meta.nodes ?? []).filter(
          (n) => n?.rect && n.rect.y < actual.height + 40 && n.rect.x < actual.width + 40,
        );
        const frameBlob = writeObjectBlob(paths, pngBuf, "png");
        const nodesBlob = writeObjectBlob(
          paths,
          Buffer.from(JSON.stringify(nodes), "utf8"),
          "json",
        );

        let stateId = makeProbedStateId(trigger.kind, trigger.label, idx);
        if (usedIds.has(stateId)) stateId = `${stateId}-${idx + 1}`;
        usedIds.add(stateId);

        states.push({
          id: stateId,
          label: formatProbedStateLabel(trigger.kind, trigger.label),
          kind: trigger.kind,
          triggerLabel: trigger.label || null,
          triggerSelector: trigger.selector || null,
          triggerRect: trigger.rect || null,
          frameHash: frameBlob.hash,
          frameFile: frameBlob.fileName,
          nodesFile: nodesBlob.fileName,
          viewportWidth: vp.width,
          viewportHeight: vp.height,
          contentWidth: actual.width,
          contentHeight: actual.height,
          scrollable: actual.height > vp.height + 24,
          bytes: frameBlob.bytes,
        });
      } catch {
        /* ignore individual probe failures so default capture always succeeds */
      } finally {
        await probePage.close().catch(() => {});
      }
    }
  } finally {
    await probeCtx.close().catch(() => {});
  }
  return states;
}

export async function captureWebGroup(
  browser,
  devUrl,
  jobs,
  paths,
  concurrency,
  warnings,
  onProgress,
  extraOpts = {},
) {
  const first = jobs[0];
  const vp = first.viewport;
  const dpr = vp.dpr ?? 1;
  const verified = loadVerifiedSessionState(paths, first, warnings);
  if (!verified.ok) return [];
  const storageState = remapLoopbackStorageState(verified.snapshot.storageState, devUrl);
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: dpr,
    colorScheme: first.theme,
    isMobile: first.target === "web-mobile",
    hasTouch: first.target === "web-mobile",
    ...(storageState ? { storageState } : {}),
  });

  const results = [];
  let cursor = 0;
  const pageCount = Math.max(1, Math.min(concurrency, jobs.length));
  const MAX_FULL_CSS_HEIGHT = Math.floor(14000 / Math.max(1, dpr));

  try {
    await Promise.all(
      Array.from({ length: pageCount }, async () => {
        const page = await context.newPage();
        try {
          while (cursor < jobs.length) {
            const job = jobs[cursor++];
            const jobExpectedFp =
              job.sessionFingerprint ||
              (!job.sessionId || job.sessionId === DEFAULT_SESSION_ID
                ? DEFAULT_SESSION_ID
                : `unauth:${job.sessionId}`);
            if (verified.snapshot.fingerprint !== jobExpectedFp) {
              warnings?.push(
                `Skipped caching ${job.route} (${job.variantKey}): session fingerprint mismatch.`,
              );
              continue;
            }
            const url = `${devUrl.replace(/\/+$/, "")}${job.route}`;
            try {
              await page.setViewportSize({ width: vp.width, height: vp.height });
              let navResponse = null;
              try {
                navResponse = await page.goto(url, { waitUntil: "networkidle", timeout: 18000 });
              } catch {
                try {
                  navResponse = await page.goto(url, {
                    waitUntil: "domcontentloaded",
                    timeout: 15000,
                  });
                } catch (navErr) {
                  await page.goto("about:blank").catch(() => {});
                  warnings?.push(
                    `Skipped caching ${job.route} (${job.variantKey}): navigation failed (${navErr instanceof Error ? navErr.message : String(navErr)}).`,
                  );
                  continue;
                }
              }
              if (!navResponse || navResponse.status() >= 400) {
                const status = navResponse ? navResponse.status() : "no response";
                await page.goto("about:blank").catch(() => {});
                warnings?.push(`Skipped caching ${job.route} (${job.variantKey}): HTTP ${status}.`);
                continue;
              }
              await waitForPageSettled(page, job.sessionId);

              let meta = await page.evaluate(EXTRACT_DOM_NODES_SCRIPT).catch(() => ({
                docHeight: vp.height,
                innerScrollHeight: 0,
                nodes: [],
              }));

              const expandH =
                meta.innerScrollHeight > vp.height + 40 && meta.docHeight <= vp.height + 16
                  ? Math.min(4800, meta.innerScrollHeight + 80)
                  : null;
              if (expandH) {
                await page.setViewportSize({ width: vp.width, height: expandH });
                await page.waitForTimeout(100);
                meta = await page.evaluate(EXTRACT_DOM_NODES_SCRIPT).catch(() => meta);
              }

              const tooTall = !expandH && (meta.docHeight || 0) > MAX_FULL_CSS_HEIGHT;
              let pngBuf;
              try {
                if (tooTall) {
                  pngBuf = await page.screenshot({
                    type: "png",
                    clip: { x: 0, y: 0, width: vp.width, height: MAX_FULL_CSS_HEIGHT },
                    animations: "disabled",
                  });
                } else {
                  pngBuf = await page.screenshot({
                    type: "png",
                    fullPage: !expandH,
                    animations: "disabled",
                  });
                }
              } catch {
                pngBuf = await page.screenshot({
                  type: "png",
                  fullPage: false,
                  animations: "disabled",
                });
              }
              const actual = readPngCssDimensions(
                pngBuf,
                dpr,
                vp.width,
                expandH || Math.min(meta.docHeight || vp.height, MAX_FULL_CSS_HEIGHT),
              );
              const nodes = (meta.nodes ?? []).filter(
                (n) => n?.rect && n.rect.y < actual.height + 40 && n.rect.x < actual.width + 40,
              );

              const frameBlob = writeObjectBlob(paths, pngBuf, "png");
              const nodesBlob = writeObjectBlob(
                paths,
                Buffer.from(JSON.stringify(nodes), "utf8"),
                "json",
              );

              let probedStates = [];
              if (extraOpts.probeStates !== false && !extraOpts.signal?.aborted) {
                const rawTriggers = await page
                  .evaluate(
                    `(${DISCOVER_PROBED_TRIGGERS_SCRIPT})(${JSON.stringify(PROBE_TRIGGER_SELECTOR)})`,
                  )
                  .catch(() => []);
                const seenTrigger = new Set();
                const safeTriggers = [];
                for (const t of Array.isArray(rawTriggers) ? rawTriggers : []) {
                  if (isDestructiveTrigger(t)) continue;
                  const tk = `${t.kind}|${t.label}|${t.selector}`;
                  if (seenTrigger.has(tk)) continue;
                  seenTrigger.add(tk);
                  safeTriggers.push(t);
                  if (safeTriggers.length >= 6) break;
                }
                if (safeTriggers.length > 0) {
                  probedStates = await probePageStates(
                    browser,
                    url,
                    job,
                    vp,
                    dpr,
                    storageState,
                    safeTriggers,
                    frameBlob.hash,
                    paths,
                    extraOpts.signal,
                  );
                }
              }

              const entry = {
                frameHash: frameBlob.hash,
                frameFile: frameBlob.fileName,
                nodesFile: nodesBlob.fileName,
                viewportWidth: vp.width,
                viewportHeight: vp.height,
                contentWidth: actual.width,
                contentHeight: actual.height,
                scrollable: actual.height > vp.height + 24,
                bytes: frameBlob.bytes,
                ...(probedStates.length ? { probedStates } : {}),
              };
              writeCacheEntry(paths, job.inputHash, entry);
              results.push({ job, entry, cached: false });
              onProgress?.({ job, cached: false });
            } catch (routeErr) {
              warnings?.push(
                `Capture failed for ${job.route} (${job.variantKey}): ${routeErr instanceof Error ? routeErr.message : String(routeErr)}`,
              );
            }
          }
        } finally {
          await page.close().catch(() => {});
        }
      }),
    );
  } finally {
    await context.close().catch(() => {});
  }
  return results;
}

function normalizePeachDescribeNodes(rawJson) {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== "object" || out.length >= 500) return;
    const frame = node.frame || node.rect || node.bounds;
    if (frame && Number(frame.width ?? frame.w) > 2 && Number(frame.height ?? frame.h) > 2) {
      out.push({
        role: node.role || node.type || "view",
        testID: node.testID || node.id || null,
        selector: node.testID ? `[testID="${node.testID}"]` : node.type || null,
        label: (node.label || node.text || node.title || "").toString().slice(0, 80) || null,
        styles: null,
        rect: {
          x: Math.round(Number(frame.x ?? 0)),
          y: Math.round(Number(frame.y ?? 0)),
          w: Math.round(Number(frame.width ?? frame.w ?? 0)),
          h: Math.round(Number(frame.height ?? frame.h ?? 0)),
        },
      });
    }
    const kids = node.children || node.nodes || node.elements;
    if (Array.isArray(kids)) for (const c of kids) walk(c);
  };
  if (Array.isArray(rawJson)) rawJson.forEach(walk);
  else walk(rawJson);
  return out;
}

export async function capturePeachDeviceBatch(
  browser,
  peachBin,
  bridgeMeta,
  devOrPort,
  jobs,
  paths,
  warnings,
  onProgress,
) {
  const first = jobs[0];
  const vp = first.viewport;
  const dpr = vp.dpr ?? 2;
  if (!peachBin) {
    warnings.push(
      `Native capture skipped for ${first.variantKey}: \`peach\` CLI binary not found.`,
    );
    return [];
  }
  const devObj =
    typeof devOrPort === "object" && devOrPort !== null
      ? devOrPort
      : { url: `http://127.0.0.1:${Number(devOrPort)}`, port: Number(devOrPort), isLoopback: true };
  if (devObj.isLoopback === false || !isLoopbackHttpUrl(devObj.url)) {
    warnings.push(
      `Native Peach capture does not support remote preview URL "${devObj.url}"; use a local dev server for iOS/Android targets.`,
    );
    return [];
  }
  const devPort = devObj.port;
  const isFoldable = first.target === "ios-duo";
  const posture = isFoldable ? first.orientation : null;
  const peachOrientation = isFoldable
    ? posture === "open"
      ? "landscape"
      : "portrait"
    : first.orientation;
  const ctxViewport = { width: 1280, height: 960 };
  const verified = loadVerifiedSessionState(paths, first, warnings);
  if (!verified.ok) return [];
  const storageState = remapLoopbackStorageState(verified.snapshot.storageState, devObj.url);
  const context = await browser.newContext({
    viewport: ctxViewport,
    deviceScaleFactor: dpr,
    colorScheme: first.theme,
    ignoreHTTPSErrors: true,
    ...(storageState ? { storageState } : {}),
  });
  const page = await context.newPage();
  const results = [];
  try {
    const qs = new URLSearchParams({
      device: first.device,
      renderResolution: "medium",
      orientation: peachOrientation,
      landscapeSide: "left",
      bundle: `http://127.0.0.1:${devPort}/native.bundle?host=peach&hot=false`,
      ...(posture ? { posture, rest: posture } : {}),
      ...(bridgeMeta.fetchProxyOrigin ? { fetchProxyOrigin: bridgeMeta.fetchProxyOrigin } : {}),
    });
    await page.bringToFront().catch(() => {});
    await page.goto(`${bridgeMeta.runtimeHost}/rn/${devPort}?${qs}`, {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });

    let simId = null;
    for (let i = 0; i < 45; i++) {
      const title = await page.title().catch(() => "");
      const m = title.match(/\[([0-9a-f-]{8,})\]/i) || title.match(/\(([a-z0-9_-]+)\)\s*$/i);
      if (m) {
        simId = m[1];
        break;
      }
      await page.waitForTimeout(200);
    }

    if (!simId) {
      warnings.push(
        `Native capture failed for ${first.variantKey}: simulator session did not register in time.`,
      );
      return [];
    }

    const simSuffix = ["--sim", simId, "--port", String(bridgeMeta.bridgePort)];
    const wr = await runPeachCli(
      peachBin,
      [...simSuffix, "wait", "ready", "--max-ms", "15000"],
      18000,
    );
    if (!wr.ok) {
      const line = (wr.stdout || wr.stderr)
        .split("\n")
        .find((l) => /still showing|error|timed out/i.test(l));
      const detail = line ? line.trim().slice(0, 140) : "simulator did not become ready in time";
      warnings.push(`Native capture skipped for ${first.variantKey}: ${detail}`);
      return [];
    }
    await runPeachCli(peachBin, ["mode", "motion", "off", ...simSuffix], 5000);
    if (posture) {
      await runPeachCli(peachBin, ["device", "posture", posture, ...simSuffix], 5000);
    }

    let currentTheme = null;
    for (const job of jobs) {
      const jobExpectedFp =
        job.sessionFingerprint ||
        (!job.sessionId || job.sessionId === DEFAULT_SESSION_ID
          ? DEFAULT_SESSION_ID
          : `unauth:${job.sessionId}`);
      if (verified.snapshot.fingerprint !== jobExpectedFp) {
        warnings.push(`Skipped caching ${job.variantKey}: session fingerprint mismatch.`);
        continue;
      }
      if (currentTheme !== job.theme) {
        const themeRes = await runPeachCli(
          peachBin,
          ["settings", "--theme", job.theme, ...simSuffix],
          6000,
        );
        if (!themeRes.ok) {
          warnings.push(
            `Native capture skipped for ${job.variantKey}: failed applying ${job.theme} theme.`,
          );
          continue;
        }
        await runPeachCli(peachBin, ["do", "settle", "1", ...simSuffix], 4000);
        currentTheme = job.theme;
      }
      await page.waitForTimeout(150);

      let pngBuf = null;
      let shotErr = "";
      const tmpShot = join(
        os.tmpdir(),
        `disposabl-canvas-${process.pid}-${randomBytes(4).toString("hex")}.png`,
      );
      try {
        const shot = await runPeachCli(
          peachBin,
          ["screenshot", "--output", tmpShot, ...simSuffix],
          12000,
        );
        if (shot.ok && existsSync(tmpShot)) {
          const raw = readFileSync(tmpShot);
          if (raw.byteLength > 1000) pngBuf = raw;
        } else {
          shotErr =
            (shot.stderr || shot.stdout || "").trim().split("\n").at(-1)?.slice(0, 140) || "";
        }
      } finally {
        rmSync(tmpShot, { force: true });
      }
      if (!pngBuf) {
        const detail = shotErr || "simulator did not produce a screenshot in time";
        warnings.push(`Native capture failed for ${job.variantKey}: ${detail}`);
        continue;
      }
      const actual = readPngCssDimensions(pngBuf, dpr, vp.width, vp.height);

      let nodes = [];
      const desc = await runPeachCli(peachBin, ["describe", "--json", ...simSuffix], 8000);
      if (desc.ok && desc.stdout.trim()) {
        try {
          nodes = normalizePeachDescribeNodes(JSON.parse(desc.stdout));
        } catch {
          nodes = [];
        }
      }
      const frameBlob = writeObjectBlob(paths, pngBuf, "png");
      const nodesBlob = writeObjectBlob(paths, Buffer.from(JSON.stringify(nodes), "utf8"), "json");
      const entry = {
        frameHash: frameBlob.hash,
        frameFile: frameBlob.fileName,
        nodesFile: nodesBlob.fileName,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
        contentWidth: actual.width,
        contentHeight: actual.height,
        scrollable: actual.height > vp.height + 24,
        bytes: frameBlob.bytes,
      };
      writeCacheEntry(paths, job.inputHash, entry);
      results.push({ job, entry, cached: false });
      onProgress?.({ job, cached: false });
    }
  } finally {
    await context.close().catch(() => {});
  }
  return results;
}

async function captureRemoteSandboxBatch(
  sandboxManager,
  dev,
  jobs,
  paths,
  appName,
  warnings,
  onProgress,
) {
  const results = [];
  for (const job of jobs) {
    const verified = loadVerifiedSessionState(paths, job, warnings);
    if (!verified.ok) continue;
    const spec = TARGET_SPECS[job.target];
    if (!spec?.slotId) continue;
    const slotId =
      job.target === "ios-duo" && job.orientation === "closed" ? "ios-duo-closed" : spec.slotId;
    const posture = job.target === "ios-duo" ? job.orientation : null;
    try {
      const pngBuf = await sandboxManager.captureRemoteFrame({
        slotId,
        theme: job.theme,
        posture,
        orientation: posture ? null : job.orientation,
        appName,
        localDevPort: dev.port,
      });
      const vp = job.viewport;
      const actual = readPngCssDimensions(pngBuf, vp.dpr ?? 2, vp.width, vp.height);
      const frameBlob = writeObjectBlob(paths, pngBuf, "png");
      const nodesBlob = writeObjectBlob(paths, Buffer.from("[]", "utf8"), "json");
      const entry = {
        frameHash: frameBlob.hash,
        frameFile: frameBlob.fileName,
        nodesFile: nodesBlob.fileName,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
        contentWidth: actual.width,
        contentHeight: actual.height,
        scrollable: actual.height > vp.height + 24,
        hasDeviceFrame: true,
        bytes: frameBlob.bytes,
      };
      writeCacheEntry(paths, job.inputHash, entry);
      results.push({ job, entry, cached: false });
      onProgress?.({ job, cached: false });
    } catch (err) {
      warnings.push(
        `Sandbox capture failed for ${job.variantKey}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return results;
}

async function runPool(items, concurrency, fn) {
  const out = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      out.push(await fn(item));
    }
  });
  await Promise.all(workers);
  return out;
}

export function listCanvasSessions(paths) {
  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const { config } = readDisposablConfig(paths.worktreeRoot, appDir);
  const declared = readDeclaredCanvasUsers(config);
  return readSessions(paths, declared);
}

/**
 * Derive the current Canvas snapshot directly from source code (`buildSyncPlan`) +
 * content-addressed shared cache (`lookupCacheEntry`) with zero `manifest.json` on disk.
 */
export function buildLiveSnapshot(paths, extra = {}) {
  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
  const sessions = listCanvasSessions(paths);
  const discoveredRoutes = readDiscoveredRoutes(paths);
  const sourceKey = extra.sourceKey ?? resolveSourceKey({}, devEnv);
  const fullPlan = buildSyncPlan(paths.worktreeRoot, {
    appId: paths.appId,
    invocationDir: paths.invocationDir,
    targets: extra.targets ?? null,
    routes: extra.routes ?? null,
    sourceKey,
    sessions,
    discoveredRoutes,
  });

  const jobByKey = new Map();
  for (const job of fullPlan.jobs) {
    const hit = lookupCacheEntry(paths, job.inputHash);
    if (hit) jobByKey.set(`${job.route}|${job.variantKey}`, { job, entry: hit });
  }

  const fallbackVariants = extra.fallbackVariants instanceof Map ? extra.fallbackVariants : null;

  const screens = fullPlan.screens.map((s) => {
    const variants = {};
    const probedById = new Map();
    for (const session of sessions) {
      for (const target of fullPlan.targets) {
        const spec = TARGET_SPECS[target];
        if (!spec) continue;
        for (const theme of ["light", "dark"]) {
          for (const orientation of spec.orientations) {
            const vk = makeVariantKey(target, theme, orientation, session.id);
            const mapKey = `${s.route}|${vk}`;
            const fallbackKey = `${mapKey}|${session.fingerprint || ""}`;
            const found = jobByKey.get(mapKey);
            const resolvedVariant = found
              ? (() => {
                  const vObj = {
                    target,
                    theme,
                    orientation,
                    sessionId: session.id,
                    groupId: `${theme}:${orientation}`,
                    stale: false,
                    ...found.entry,
                  };
                  fallbackVariants?.set(fallbackKey, vObj);
                  return vObj;
                })()
              : fallbackVariants?.has(fallbackKey)
                ? { ...fallbackVariants.get(fallbackKey), stale: true }
                : null;
            if (!resolvedVariant) continue;
            variants[vk] = resolvedVariant;
            if (Array.isArray(resolvedVariant.probedStates)) {
              for (const ps of resolvedVariant.probedStates) {
                if (!ps?.id || !ps.frameFile) continue;
                if (!existsSync(join(paths.objectsDir, ps.frameFile))) continue;
                let st = probedById.get(ps.id);
                if (!st) {
                  st = {
                    id: ps.id,
                    label: ps.label || ps.id,
                    kind: ps.kind || "state",
                    triggerLabel: ps.triggerLabel || null,
                    triggerSelector: ps.triggerSelector || null,
                    triggerRect: ps.triggerRect || null,
                    variants: {},
                  };
                  probedById.set(ps.id, st);
                }
                st.variants[vk] = {
                  target,
                  theme,
                  orientation,
                  sessionId: session.id,
                  groupId: `${theme}:${orientation}`,
                  stale: Boolean(resolvedVariant.stale),
                  frameHash: ps.frameHash,
                  frameFile: ps.frameFile,
                  nodesFile: ps.nodesFile || null,
                  viewportWidth: ps.viewportWidth,
                  viewportHeight: ps.viewportHeight,
                  contentWidth: ps.contentWidth,
                  contentHeight: ps.contentHeight,
                  scrollable: Boolean(ps.scrollable),
                  bytes: ps.bytes || 0,
                  triggerRect: ps.triggerRect || null,
                };
              }
            }
          }
        }
      }
    }
    return {
      id: s.id,
      label: s.label,
      route: s.route,
      sourceFile: s.sourceFile,
      baseHash: s.baseHash,
      ...(s.dynamicPattern ? { dynamicPattern: s.dynamicPattern } : {}),
      ...(s.discoveredFrom ? { discoveredFrom: s.discoveredFrom } : {}),
      states: [{ id: "default", label: "Default", variants }, ...probedById.values()],
    };
  });

  const mobileUnlocked = Boolean(extra.mobileUnlocked);
  const targets = fullPlan.targets
    .filter((id) => TARGET_SPECS[id])
    .map((id) => {
      const spec = TARGET_SPECS[id];
      const isNative = spec.engine === "peach";
      return {
        id,
        label: spec.label,
        engine: spec.engine,
        orientations: spec.orientations,
        locked: isNative && !mobileUnlocked,
      };
    });

  return {
    version: 3,
    appId: paths.appId,
    appName: fullPlan.appName,
    branch: paths.branch,
    headSha: paths.headSha,
    worktreeRoot: paths.worktreeRoot,
    objectsDir: paths.objectsDir,
    designTokens: fullPlan.designTokens,
    targets,
    sessions,
    hasLoginRoute: fullPlan.hasLoginRoute,
    defaultLoginPath: fullPlan.defaultLoginPath,
    defaultSignupPath: fullPlan.defaultSignupPath,
    dynamicPatterns: (fullPlan.dynamicPatterns || []).map((dp) => ({
      pattern: dp.pattern,
      sourceFile: dp.sourceFile,
    })),
    groups: VARIANT_GROUPS,
    screens,
    flows: readFlows(paths),
    syncedAt: extra.syncedAt ?? null,
    ...(extra.stats ? { stats: extra.stats } : {}),
    warnings: extra.warnings ?? [],
  };
}

/**
 * Capture an authenticated browser storageState (cookies + localStorage) for a named user/role.
 * When `autoCreate` is true, tries auto-creating a fresh username/password account headlessly first.
 */
export async function captureSessionLogin(paths, opts = {}) {
  ensureCanvasDirs(paths);
  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const id = sanitizeSessionId(opts.id || opts.label || opts.role, DEFAULT_SIGNED_IN_SESSION_ID);
  if (id === DEFAULT_SESSION_ID) {
    throw new Error(
      'Cannot sign in as "signed-out". Choose a name such as "signed-in", "admin", or "member".',
    );
  }
  const label =
    typeof opts.label === "string" && opts.label.trim()
      ? opts.label.trim().slice(0, 80)
      : id === DEFAULT_SIGNED_IN_SESSION_ID
        ? "Signed in"
        : id;
  const role =
    typeof opts.role === "string" && opts.role.trim()
      ? opts.role.trim().slice(0, 60)
      : id === DEFAULT_SIGNED_IN_SESSION_ID
        ? "Default user"
        : null;
  const email =
    typeof opts.email === "string" && opts.email.trim() ? opts.email.trim().slice(0, 120) : null;
  const snapshot = buildLiveSnapshot(paths);
  const rawLoginPath =
    typeof opts.loginPath === "string" && opts.loginPath.trim()
      ? opts.loginPath.trim()
      : snapshot.defaultLoginPath || "/sign-in";
  const loginPath = rawLoginPath.startsWith("/") ? rawLoginPath : `/${rawLoginPath}`;

  let dev = null;
  let ownsDev = false;
  let browser = null;
  const headless = Boolean(opts.headless);
  const timeoutMs =
    Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : headless ? 20_000 : 180_000;
  const existingState = readSessionStorageState(paths, id);

  try {
    if (opts.warmRuntime) {
      ({ dev } = await opts.warmRuntime.acquire(appDir, paths.worktreeRoot, {
        devPort: opts.devPort,
        devUrl: opts.devUrl,
        needBrowser: false,
        signal: opts.signal,
      }));
    } else {
      dev = await resolveOrStartDevServer(appDir, paths.worktreeRoot, {
        devPort: opts.devPort,
        devUrl: opts.devUrl,
        signal: opts.signal,
      });
      ownsDev = true;
    }

    if (opts.autoCreate) {
      const autoRes = await ensureAutoSignedInSession(paths, dev.url, null, {
        sessionId: id,
        label,
        role,
        loginPath,
        appDir,
        force: true,
      });
      if (autoRes.ok && autoRes.session) return autoRes.session;
      throw new Error(autoRes.reason || "Could not mint dev Canvas session.");
    }

    browser = await launchChromium([appDir, paths.worktreeRoot, process.cwd()], null, { headless });
    const mappedExisting = remapLoopbackStorageState(existingState, dev.url);
    const context = await browser.newContext({
      viewport: { width: 1200, height: 820 },
      ...(mappedExisting ? { storageState: mappedExisting } : {}),
    });
    const page = await context.newPage();
    const targetUrl = `${dev.url.replace(/\/+$/, "")}${loginPath}`;
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 25_000 }).catch(() => {});

    let latestState = await context.storageState().catch(() => ({ cookies: [], origins: [] }));

    if (headless) {
      await page
        .waitForLoadState("networkidle", { timeout: Math.min(timeoutMs, 10_000) })
        .catch(() => {});
      await page.waitForTimeout(400);
      latestState = await context.storageState().catch(() => latestState);
    } else {
      let closed = false;
      const onAbort = () => {
        closed = true;
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      page.once("close", () => {
        closed = true;
      });
      browser.once("disconnected", () => {
        closed = true;
      });
      try {
        const deadline = Date.now() + timeoutMs;
        while (!closed && Date.now() < deadline) {
          try {
            latestState = await context.storageState();
          } catch {
            break;
          }
          await new Promise((r) => setTimeout(r, 700));
        }
      } finally {
        opts.signal?.removeEventListener("abort", onAbort);
      }
      if (opts.signal?.aborted) throw new Error("Login aborted.");
    }

    if (!hasAuthState(latestState)) {
      throw new Error(
        "No signed-in session was detected before the window closed. Complete sign-in and try again.",
      );
    }

    const session = upsertSession(paths, {
      id,
      label,
      role,
      email,
      loginPath,
      storageState: latestState,
    });
    return session;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (ownsDev) dev?.stop();
  }
}

export async function runCanvasSync(paths, opts = {}) {
  const startedAt = Date.now();
  ensureCanvasDirs(paths);

  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
  const sourceKey = resolveSourceKey(opts, devEnv);
  const sandboxManager = opts.sandboxManager ?? null;
  const localSandbox = sandboxManager ? sandboxManager.isLocalSandbox() : isSandboxEnvironment();
  const remoteSandboxConnected = Boolean(
    sandboxManager && !localSandbox && sandboxManager.getStatus().connected,
  );
  const mobileUnlocked = localSandbox || remoteSandboxConnected;
  const warnings = [];

  // Resolve requested sessions, auto-provisioning `signed-in` when needed!
  let allSessions = listCanvasSessions(paths);
  let bySessionId = new Map(allSessions.map((s) => [s.id, s]));

  const resolveSelected = () => {
    if (
      opts.sessions === "all" ||
      (Array.isArray(opts.sessions) && opts.sessions.includes("all"))
    ) {
      return allSessions.filter(
        (s) => s.id === DEFAULT_SESSION_ID || s.hasSession || s.autoProvision,
      );
    }
    if (Array.isArray(opts.sessions) && opts.sessions.length) {
      return opts.sessions.map((raw) => {
        const sid = typeof raw === "string" ? raw : raw?.id || DEFAULT_SESSION_ID;
        return (
          bySessionId.get(sid) || {
            id: sid,
            autoProvision: sid === DEFAULT_SIGNED_IN_SESSION_ID,
            hasSession: readSessionSnapshot(paths, sid).hasSession,
            fingerprint: getSessionFingerprint(paths, sid),
          }
        );
      });
    }
    const sid = opts.sessionId || DEFAULT_SESSION_ID;
    return [
      bySessionId.get(sid) || {
        id: sid,
        autoProvision: sid === DEFAULT_SIGNED_IN_SESSION_ID,
        hasSession: readSessionSnapshot(paths, sid).hasSession,
        fingerprint: getSessionFingerprint(paths, sid),
      },
    ];
  };

  let selectedSessions = resolveSelected();
  const needAutoProvision = selectedSessions.filter(
    (s) => s.id !== DEFAULT_SESSION_ID && !s.hasSession && s.autoProvision,
  );

  // If an auto-provisionable session (`signed-in`) doesn't have a valid storageState yet,
  // acquire dev+browser and silently provision the worktree test user before planning hashes!
  let preAcquired = null;
  const useWarm = Boolean(opts.warmRuntime);

  const releasePreAcquired = async () => {
    if (!preAcquired || useWarm) return;
    if (preAcquired.browser) await preAcquired.browser.close().catch(() => {});
    preAcquired.dev?.stop();
    preAcquired = null;
  };

  try {
    if (needAutoProvision.length > 0) {
      const targetDevUrl =
        opts.devUrl ||
        (opts.devPort
          ? `http://127.0.0.1:${opts.devPort}`
          : `http://127.0.0.1:${deterministicDevPort(appDir, paths.worktreeRoot)}`);
      for (const s of needAutoProvision) {
        const prov = await ensureAutoSignedInSession(paths, targetDevUrl, null, {
          sessionId: s.id,
          label: s.label,
          role: s.role,
          loginPath: s.loginPath,
          appDir,
        });
        if (!prov.ok && prov.reason) {
          warnings.push(prov.reason);
        }
      }
      allSessions = listCanvasSessions(paths);
      bySessionId = new Map(allSessions.map((s) => [s.id, s]));
      selectedSessions = resolveSelected();
    }

    // Never capture signed-out frames under a signed-in session that still has no auth state
    const validSelectedSessions = selectedSessions.filter((s) => {
      if (s.id === DEFAULT_SESSION_ID) return true;
      if (s.hasSession) return true;
      if (!warnings.length) {
        warnings.push(
          `Session "${s.label || s.id}" is not signed in yet. Sign in from the user menu to capture authenticated screens.`,
        );
      }
      return false;
    });

    const initialDiscovered = readDiscoveredRoutes(paths);
    const plan = buildSyncPlan(paths.worktreeRoot, {
      appId: paths.appId,
      invocationDir: paths.invocationDir,
      targets: opts.targets ?? null,
      routes: opts.routes ?? null,
      themes: opts.themes ?? null,
      orientations: opts.orientations ?? null,
      sourceKey,
      sessions: validSelectedSessions,
      discoveredRoutes: initialDiscovered,
    });

    const cachedResults = [];
    const pendingJobs = [];
    for (const job of plan.jobs) {
      if (job.engine === "peach" && !mobileUnlocked) {
        // Mobile targets are locked on localhost until connected to a Disposabl sandbox.
        continue;
      }
      if (!opts.fresh) {
        const hit = lookupCacheEntry(paths, job.inputHash);
        if (hit) {
          cachedResults.push({ job, entry: hit, cached: true });
          opts.onProgress?.({ job, cached: true });
          continue;
        }
      }
      pendingJobs.push(job);
    }

    const capturedResults = [];
    const collectDynamicMatches = (items) => {
      if (!plan.dynamicPatterns?.length) return [];
      const staticRoutes = new Set(
        plan.screens.filter((s) => !s.dynamicPattern).map((s) => s.route),
      );
      const found = [];
      for (const item of items) {
        if (item.job.engine !== "web" || !item.entry?.nodesFile) continue;
        const nodesPath = join(paths.objectsDir, item.entry.nodesFile);
        if (!existsSync(nodesPath)) continue;
        let nodes;
        try {
          nodes = JSON.parse(readFileSync(nodesPath, "utf8"));
        } catch {
          continue;
        }
        if (!Array.isArray(nodes)) continue;
        for (const n of nodes) {
          if (!n?.targetRoute) continue;
          const clean = String(n.targetRoute).split(/[?#]/)[0].replace(/\/+$/, "") || "/";
          if (staticRoutes.has(clean)) continue;
          const dp = matchDynamicRoute(clean, plan.dynamicPatterns);
          if (!dp) continue;
          found.push({
            route: clean,
            pattern: dp.pattern,
            fromRoute: item.job.route,
            label: n.label || null,
            sessionId: item.job.sessionId || DEFAULT_SESSION_ID,
          });
        }
      }
      return found;
    };

    const runCaptureWithRuntime = async (jobsToRun, { allowNative = true } = {}) => {
      if (!jobsToRun.length) return [];
      const webJobs = jobsToRun.filter((j) => j.engine === "web");
      const peachJobs = allowNative ? jobsToRun.filter((j) => j.engine === "peach") : [];

      const bridgeMeta = localSandbox && peachJobs.length ? readPeachBridgeMeta() : null;
      const localPeachReady = bridgeMeta ? await isPeachBridgeAlive(bridgeMeta) : false;
      const peachBin = localPeachReady
        ? resolveExecutable("peach", [plan.appDir, paths.worktreeRoot])
        : null;
      const canRunNative =
        peachJobs.length > 0 && (remoteSandboxConnected || (localSandbox && localPeachReady));
      if (peachJobs.length && localSandbox && !localPeachReady) {
        warnings.push(
          "Peach simulator bridge is not running in this sandbox (start `peach serve` to capture native iOS/Android frames).",
        );
      }

      const activeJobs = canRunNative ? jobsToRun : webJobs;
      if (!activeJobs.length) return [];

      let dev = preAcquired?.dev ?? null;
      let browser = preAcquired?.browser ?? null;
      const ownsLocal = !useWarm && !preAcquired;
      const cleanup = () => {
        if (ownsLocal) {
          if (browser) browser.close().catch(() => {});
          dev?.stop();
        }
      };
      const onSig = () => {
        cleanup();
        process.exit(130);
      };
      if (ownsLocal) {
        process.once("SIGINT", onSig);
        process.once("SIGTERM", onSig);
        if (IS_WIN) process.once("SIGBREAK", onSig);
      }

      const batchCaptured = [];
      try {
        if (!dev || (webJobs.length > 0 && !browser) || (localPeachReady && !browser)) {
          if (useWarm) {
            ({ dev, browser } = await opts.warmRuntime.acquire(plan.appDir, paths.worktreeRoot, {
              devPort: opts.devPort,
              devUrl: opts.devUrl,
              spki: bridgeMeta?.spki ?? null,
              signal: opts.signal,
            }));
          } else {
            if (!dev) {
              dev = await resolveOrStartDevServer(plan.appDir, paths.worktreeRoot, {
                devPort: opts.devPort,
                devUrl: opts.devUrl,
                signal: opts.signal,
              });
            }
            if (!browser) {
              browser = await launchChromium(
                [plan.appDir, paths.worktreeRoot, process.cwd()],
                bridgeMeta?.spki ?? null,
              );
            }
          }
        }

        const webGroups = new Map();
        const peachGroups = new Map();
        for (const job of activeJobs) {
          if (job.engine === "web") {
            const key = `${job.sessionId}|${job.target}|${job.theme}|${job.orientation}`;
            if (!webGroups.has(key)) webGroups.set(key, []);
            webGroups.get(key).push(job);
          } else {
            const key = `${job.sessionId}|${job.target}|${job.orientation}`;
            if (!peachGroups.has(key)) peachGroups.set(key, []);
            peachGroups.get(key).push(job);
          }
        }

        const totalWorkers = computeWorkerCount(opts.workers ?? null);
        const hasWeb = webGroups.size > 0;
        const hasNative = canRunNative && peachGroups.size > 0;
        const runConcurrently = hasWeb && hasNative && totalWorkers >= 2;
        const webBudget = runConcurrently ? Math.max(1, totalWorkers - 1) : totalWorkers;
        const webGroupCount = Math.max(1, webGroups.size);
        const groupConcurrency = Math.min(webBudget, webGroupCount);
        const pagesPerGroup = Math.max(1, Math.floor(webBudget / groupConcurrency));

        const runWeb = () =>
          hasWeb
            ? runPool([...webGroups.values()], groupConcurrency, async (group) => {
                if (opts.signal?.aborted) return [];
                try {
                  return await captureWebGroup(
                    browser,
                    dev.url,
                    group,
                    paths,
                    pagesPerGroup,
                    warnings,
                    opts.onProgress,
                    { probeStates: opts.probeStates !== false, signal: opts.signal },
                  );
                } catch (err) {
                  warnings.push(
                    `Capture failed for ${group[0].variantKey}: ${err instanceof Error ? err.message : String(err)}`,
                  );
                  return [];
                }
              })
            : Promise.resolve([]);

        const runNative = () =>
          hasNative
            ? runPool([...peachGroups.values()], 1, async (group) => {
                if (opts.signal?.aborted) return [];
                try {
                  if (remoteSandboxConnected) {
                    return await captureRemoteSandboxBatch(
                      sandboxManager,
                      dev,
                      group,
                      paths,
                      plan.appName,
                      warnings,
                      opts.onProgress,
                    );
                  }
                  return await capturePeachDeviceBatch(
                    browser,
                    peachBin,
                    bridgeMeta,
                    dev,
                    group,
                    paths,
                    warnings,
                    opts.onProgress,
                  );
                } catch (err) {
                  warnings.push(
                    `Capture failed for ${group[0].target}/${group[0].orientation}: ${err instanceof Error ? err.message : String(err)}`,
                  );
                  return [];
                }
              })
            : Promise.resolve([]);

        let webOutputs = [];
        let nativeOutputs = [];
        if (runConcurrently) {
          [webOutputs, nativeOutputs] = await Promise.all([runWeb(), runNative()]);
        } else {
          webOutputs = await runWeb();
          nativeOutputs = await runNative();
        }
        for (const batch of [...webOutputs, ...nativeOutputs]) batchCaptured.push(...batch);

        // Layer 2: Crawl links extracted in nodesFile to discover & capture concrete [id] routes in the same session!
        if (allowNative && plan.dynamicPatterns?.length > 0 && !opts.signal?.aborted) {
          const initialRoutes = new Set(plan.screens.map((s) => s.route));
          const dynamicMatches = collectDynamicMatches([...cachedResults, ...batchCaptured]);
          if (dynamicMatches.length > 0) {
            const updatedDiscovered = recordDiscoveredRoutes(paths, dynamicMatches);
            const followUpPlan = buildSyncPlan(paths.worktreeRoot, {
              appId: paths.appId,
              invocationDir: paths.invocationDir,
              targets: opts.targets ?? null,
              routes: opts.routes ?? null,
              themes: opts.themes ?? null,
              orientations: opts.orientations ?? null,
              sourceKey,
              sessions: validSelectedSessions,
              discoveredRoutes: updatedDiscovered,
            });
            const followUpWebJobs = [];
            for (const job of followUpPlan.jobs) {
              if (job.engine !== "web" || initialRoutes.has(job.route)) continue;
              if (!opts.fresh && lookupCacheEntry(paths, job.inputHash)) continue;
              followUpWebJobs.push(job);
            }
            if (followUpWebJobs.length > 0 && browser && dev) {
              const dynGroups = new Map();
              for (const job of followUpWebJobs) {
                const key = `${job.sessionId}|${job.target}|${job.theme}|${job.orientation}`;
                if (!dynGroups.has(key)) dynGroups.set(key, []);
                dynGroups.get(key).push(job);
              }
              const dynOutputs = await runPool(
                [...dynGroups.values()],
                groupConcurrency,
                async (group) => {
                  if (opts.signal?.aborted) return [];
                  try {
                    return await captureWebGroup(
                      browser,
                      dev.url,
                      group,
                      paths,
                      pagesPerGroup,
                      warnings,
                      opts.onProgress,
                      { probeStates: opts.probeStates !== false, signal: opts.signal },
                    );
                  } catch (err) {
                    warnings.push(
                      `Dynamic route capture failed for ${group[0].route}: ${err instanceof Error ? err.message : String(err)}`,
                    );
                    return [];
                  }
                },
              );
              for (const batch of dynOutputs) batchCaptured.push(...batch);
            }
          }
        }
      } finally {
        if (ownsLocal) {
          process.off("SIGINT", onSig);
          process.off("SIGTERM", onSig);
          if (IS_WIN) process.off("SIGBREAK", onSig);
          if (browser) await browser.close().catch(() => {});
          dev?.stop();
        }
      }
      return batchCaptured;
    };

    if (pendingJobs.length > 0) {
      capturedResults.push(...(await runCaptureWithRuntime(pendingJobs, { allowNative: true })));
    } else if (
      plan.dynamicPatterns?.length > 0 &&
      cachedResults.length > 0 &&
      !opts.signal?.aborted
    ) {
      // Even when static routes are cached, check if their nodes link to uncaptured dynamic [id] routes
      const initialRoutes = new Set(plan.screens.map((s) => s.route));
      const dynamicMatches = collectDynamicMatches(cachedResults);
      if (dynamicMatches.length > 0) {
        const updatedDiscovered = recordDiscoveredRoutes(paths, dynamicMatches);
        const followUpPlan = buildSyncPlan(paths.worktreeRoot, {
          appId: paths.appId,
          invocationDir: paths.invocationDir,
          targets: opts.targets ?? null,
          routes: opts.routes ?? null,
          themes: opts.themes ?? null,
          orientations: opts.orientations ?? null,
          sourceKey,
          sessions: validSelectedSessions,
          discoveredRoutes: updatedDiscovered,
        });
        const followUpJobs = followUpPlan.jobs.filter(
          (j) =>
            j.engine === "web" &&
            !initialRoutes.has(j.route) &&
            (opts.fresh || !lookupCacheEntry(paths, j.inputHash)),
        );
        if (followUpJobs.length > 0) {
          capturedResults.push(
            ...(await runCaptureWithRuntime(followUpJobs, { allowNative: false })),
          );
        }
      }
    }

    return buildLiveSnapshot(paths, {
      syncedAt: new Date().toISOString(),
      routes: opts.routes ?? null,
      targets: opts.targets ?? null,
      sourceKey,
      mobileUnlocked,
      stats: {
        totalPlanned: plan.jobs.length,
        cached: cachedResults.length,
        captured: capturedResults.length,
        durationMs: Date.now() - startedAt,
      },
      warnings: [...new Set(warnings)],
    });
  } finally {
    await releasePreAcquired();
  }
}
