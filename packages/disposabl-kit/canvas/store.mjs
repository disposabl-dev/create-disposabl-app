import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { basename, join, resolve } from "node:path";

export const DEFAULT_SESSION_ID = "signed-out";
export const SIGNED_IN_SESSION_ID = "signed-in";

const APP_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const FILE_RE = /^[a-f0-9]{16,64}\.(png|json)$/;

export function normalizeRoutePath(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "/";
  if (!/^\/(?!\/)/.test(trimmed) || /[\x00-\x1f\x7f\\]/.test(trimmed)) {
    throw new Error(`Invalid route "${trimmed}"; expected a relative path starting with "/".`);
  }
  const hashIdx = trimmed.indexOf("#");
  const withoutHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const qIdx = withoutHash.indexOf("?");
  const pathPart = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  const query = qIdx >= 0 ? withoutHash.slice(qIdx) : "";
  const cleanPath = pathPart.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  const normalized = `${cleanPath}${query}`;
  let parsed;
  try {
    parsed = new URL(normalized, "http://127.0.0.1");
  } catch {
    throw new Error(`Invalid route "${trimmed}".`);
  }
  if (parsed.origin !== "http://127.0.0.1") {
    throw new Error(`Invalid route "${trimmed}"; authority override is not allowed.`);
  }
  return normalized;
}

export function routeToScreenId(route) {
  const raw = String(route || "/").trim();
  const hashIdx = raw.indexOf("#");
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const qIdx = withoutHash.indexOf("?");
  const pathOnly = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  const query = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : "";
  const clean = pathOnly.replace(/^\/+|\/+$/g, "");
  const base = clean ? clean.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase() : "home";
  return query ? `${base}--${sha256String(query).slice(0, 8)}` : base;
}

export const isValidAppId = (id) => typeof id === "string" && APP_ID_RE.test(id);
export const sha256Buffer = (buf) => createHash("sha256").update(buf).digest("hex");
export const sha256String = (str) => createHash("sha256").update(String(str), "utf8").digest("hex");

function readJsonSafe(filePath, fallback) {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data, mode) {
  const dir = resolve(filePath, "..");
  mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", mode ? { mode } : undefined);
  renameSync(tmp, filePath);
}

function runGit(cwd, args) {
  try {
    return (
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

export function findWorktreeRoot(startDir = process.cwd()) {
  const start = resolve(startDir);
  const top = runGit(start, ["rev-parse", "--show-toplevel"]);
  if (top) return resolve(top);
  let cur = start;
  for (;;) {
    if (
      existsSync(join(cur, "disposabl.json")) ||
      existsSync(join(cur, ".git")) ||
      existsSync(join(cur, "package.json"))
    ) {
      return cur;
    }
    const parent = resolve(cur, "..");
    if (parent === cur) return start;
    cur = parent;
  }
}

export function inferDefaultAppId(worktreeRoot, invocationDir = null) {
  const sanitize = (raw) => {
    const cleaned = String(raw || "")
      .trim()
      .replace(/^@[^/]+\//, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^[._-]+|[._-]+$/g, "")
      .slice(0, 128);
    return isValidAppId(cleaned) ? cleaned : "app";
  };
  const cfgFiles = [
    ...(invocationDir ? [join(invocationDir, "disposabl.json")] : []),
    join(worktreeRoot, "disposabl.json"),
    join(worktreeRoot, "apps", "app", "disposabl.json"),
  ];
  for (const f of cfgFiles) {
    const cfg = readJsonSafe(f, null);
    if (cfg && typeof cfg === "object") {
      const id = cfg.appId || cfg.slug || cfg.name;
      if (typeof id === "string" && id.trim()) return sanitize(id);
    }
  }
  for (const f of [
    ...(invocationDir ? [join(invocationDir, "package.json")] : []),
    join(worktreeRoot, "package.json"),
  ]) {
    const pkg = readJsonSafe(f, null);
    if (typeof pkg?.name === "string" && pkg.name.trim()) return sanitize(pkg.name);
  }
  return sanitize(basename(worktreeRoot));
}

export function resolveCanvasPaths(appId, cwd = process.cwd()) {
  const invocationDir = resolve(cwd);
  const worktreeRoot = findWorktreeRoot(invocationDir);
  const resolvedAppId = appId
    ? String(appId).trim()
    : inferDefaultAppId(worktreeRoot, invocationDir);
  if (!isValidAppId(resolvedAppId)) {
    throw new Error(`Invalid appId "${resolvedAppId}". Expected [a-zA-Z0-9._-].`);
  }
  const commonGitRaw = runGit(worktreeRoot, ["rev-parse", "--git-common-dir"]);
  const gitCommonDir = commonGitRaw ? resolve(worktreeRoot, commonGitRaw) : null;
  const branch = runGit(worktreeRoot, ["rev-parse", "--abbrev-ref", "HEAD"]) || "main";
  const headSha = runGit(worktreeRoot, ["rev-parse", "--short=10", "HEAD"]) || "local";

  const appRoot = join(worktreeRoot, ".disposabl", "canvas", resolvedAppId);
  const sharedRoot = gitCommonDir
    ? join(gitCommonDir, "disposabl-canvas")
    : join(worktreeRoot, ".disposabl", "canvas", "_shared");

  return {
    appId: resolvedAppId,
    invocationDir,
    worktreeRoot,
    gitCommonDir,
    sharedRoot,
    branch,
    headSha,
    appRoot,
    objectsDir: join(sharedRoot, "objects"),
    indexDir: join(sharedRoot, "index"),
    sessionsDir: join(sharedRoot, "sessions"),
    buildsDir: join(sharedRoot, "builds"),
    macosBuildsDir: join(sharedRoot, "builds", "macos"),
    commentsPath: join(appRoot, "comments.json"),
    sessionPath: join(appRoot, "session.json"),
    instancePath: join(appRoot, "instance.json"),
    tokenPath: join(appRoot, "token"),
  };
}

const CANVAS_TOKEN_RE = /^[a-f0-9]{48,128}$/;

export function readOrCreateCanvasToken(paths) {
  ensureCanvasDirs(paths);
  return withFileLock(`${paths.tokenPath}.lock`, () => {
    if (existsSync(paths.tokenPath)) {
      try {
        const existing = readFileSync(paths.tokenPath, "utf8").trim();
        if (CANVAS_TOKEN_RE.test(existing)) return existing;
      } catch {
        /* regenerate below */
      }
    }
    const fresh = randomBytes(24).toString("hex");
    const tmp = `${paths.tokenPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, `${fresh}\n`, { mode: 0o600 });
    renameSync(tmp, paths.tokenPath);
    return fresh;
  });
}

export function ensureCanvasDirs(paths) {
  mkdirSync(paths.appRoot, { recursive: true, mode: 0o700 });
  mkdirSync(paths.objectsDir, { recursive: true });
  mkdirSync(paths.indexDir, { recursive: true });
  if (paths.sessionsDir) mkdirSync(paths.sessionsDir, { recursive: true, mode: 0o700 });
  if (paths.macosBuildsDir) mkdirSync(paths.macosBuildsDir, { recursive: true });
  const gi = join(paths.worktreeRoot, ".disposabl", ".gitignore");
  if (!existsSync(gi)) {
    mkdirSync(join(paths.worktreeRoot, ".disposabl"), { recursive: true });
    writeFileSync(gi, "*\n", "utf8");
  }
}

export function deterministicCanvasPort(worktreeRoot, appId) {
  const key = `${resolve(worktreeRoot).replaceAll("\\", "/")}|${appId}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return 8300 + ((h >>> 0) % 900);
}

export async function pickAvailablePort(preferred, host = "127.0.0.1") {
  const tryPort = (port) =>
    new Promise((res) => {
      const srv = net.createServer();
      srv.unref();
      srv.once("error", () => res(null));
      srv.listen(port, host, () => {
        const addr = srv.address();
        const chosen = typeof addr === "object" && addr ? addr.port : port;
        srv.close(() => res(chosen));
      });
    });
  for (let i = 0; i < 20; i++) {
    const p = await tryPort(preferred + i);
    if (p) return p;
  }
  const fallback = await tryPort(0);
  if (!fallback) throw new Error("Unable to bind an available local TCP port.");
  return fallback;
}

export function makeVariantKey(target, theme, orientation, sessionId = DEFAULT_SESSION_ID) {
  const base = `${target}:${theme}:${orientation}`;
  return sessionId && sessionId !== DEFAULT_SESSION_ID ? `${base}@${sessionId}` : base;
}

export function writeObjectBlob(paths, buf, ext) {
  ensureCanvasDirs(paths);
  const hash = sha256Buffer(buf);
  const fileName = `${hash.slice(0, 24)}.${ext}`;
  const full = join(paths.objectsDir, fileName);
  if (!existsSync(full)) {
    const tmp = `${full}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
    writeFileSync(tmp, buf);
    try {
      renameSync(tmp, full);
    } catch {
      rmSync(tmp, { force: true });
    }
  }
  return { hash, fileName, bytes: buf.byteLength };
}

export function lookupCacheEntry(paths, inputHash) {
  const f = join(paths.indexDir, `${inputHash}.json`);
  const entry = readJsonSafe(f, null);
  if (!entry?.frameFile || !FILE_RE.test(entry.frameFile)) return null;
  if (!existsSync(join(paths.objectsDir, entry.frameFile))) return null;
  if (
    entry.nodesFile &&
    (!FILE_RE.test(entry.nodesFile) || !existsSync(join(paths.objectsDir, entry.nodesFile)))
  ) {
    entry.nodesFile = null;
  }
  return entry;
}

export function writeCacheEntry(paths, inputHash, entry) {
  ensureCanvasDirs(paths);
  writeJsonAtomic(join(paths.indexDir, `${inputHash}.json`), {
    ...entry,
    cachedAt: new Date().toISOString(),
  });
}

// ── Optional local Signed-in browser storageState (zero prod backend changes) ──

const SESSION_EXPIRY_BUFFER_MS = 10 * 60 * 1000;

function normalizeSessionConvexUrl(raw) {
  const trimmed = String(raw || "").trim();
  return trimmed ? trimmed.replace(/\/+$/, "") : "";
}

export function decodeJwtExpMs(token) {
  if (typeof token !== "string" || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replaceAll("-", "+").replaceAll("_", "/");
    const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
    const payload = JSON.parse(Buffer.from(b64 + pad, "base64").toString("utf8"));
    return typeof payload?.exp === "number" && Number.isFinite(payload.exp)
      ? Math.trunc(payload.exp * 1000)
      : null;
  } catch {
    return null;
  }
}

export function resolveSharedSessionPath(paths, convexUrl = null) {
  const normalized = normalizeSessionConvexUrl(convexUrl);
  if (normalized && paths?.gitCommonDir && paths?.sessionsDir) {
    return join(paths.sessionsDir, `${sha256String(normalized).slice(0, 16)}.json`);
  }
  return paths.sessionPath;
}

export function extractConvexTokensFromSession(sessionOrStorageState, convexUrl = null) {
  const st =
    sessionOrStorageState && typeof sessionOrStorageState === "object"
      ? sessionOrStorageState.storageState && typeof sessionOrStorageState.storageState === "object"
        ? sessionOrStorageState.storageState
        : sessionOrStorageState
      : null;
  if (!st || !Array.isArray(st.origins)) return null;
  const metaConvexUrl =
    sessionOrStorageState &&
    typeof sessionOrStorageState === "object" &&
    typeof sessionOrStorageState.meta?.convexUrl === "string"
      ? sessionOrStorageState.meta.convexUrl
      : null;
  const effectiveUrl = normalizeSessionConvexUrl(convexUrl || metaConvexUrl || "");
  const preferredSuffix = effectiveUrl ? effectiveUrl.replace(/[^a-zA-Z0-9]/g, "") : null;

  const bySuffix = new Map();
  for (const originEntry of st.origins) {
    if (!Array.isArray(originEntry?.localStorage)) continue;
    for (const item of originEntry.localStorage) {
      if (!item || typeof item.name !== "string" || typeof item.value !== "string" || !item.value) {
        continue;
      }
      if (item.name.startsWith("__convexAuthJWT_")) {
        const suffix = item.name.slice("__convexAuthJWT_".length);
        const rec = bySuffix.get(suffix) || { suffix, accessToken: null, refreshToken: null };
        rec.accessToken = item.value;
        bySuffix.set(suffix, rec);
      } else if (item.name.startsWith("__convexAuthRefreshToken_")) {
        const suffix = item.name.slice("__convexAuthRefreshToken_".length);
        const rec = bySuffix.get(suffix) || { suffix, accessToken: null, refreshToken: null };
        rec.refreshToken = item.value;
        bySuffix.set(suffix, rec);
      }
    }
  }
  if (preferredSuffix) {
    const exact = bySuffix.get(preferredSuffix);
    if (exact?.accessToken && exact?.refreshToken) {
      return {
        accessToken: exact.accessToken,
        refreshToken: exact.refreshToken,
        suffix: exact.suffix,
      };
    }
  }
  for (const rec of bySuffix.values()) {
    if (rec.accessToken && rec.refreshToken) {
      return {
        accessToken: rec.accessToken,
        refreshToken: rec.refreshToken,
        suffix: rec.suffix,
      };
    }
  }
  return null;
}

export function hasAuthState(st) {
  if (!st || typeof st !== "object") return false;
  if (Array.isArray(st.cookies) && st.cookies.length > 0) return true;
  if (Array.isArray(st.origins)) {
    return st.origins.some((o) => Array.isArray(o?.localStorage) && o.localStorage.length > 0);
  }
  return false;
}

function isConvexMintStale(meta, convexUrl = null, now = Date.now()) {
  if (!meta || meta.source !== "convex-mint") return false;
  const want = normalizeSessionConvexUrl(convexUrl);
  const have = normalizeSessionConvexUrl(meta.convexUrl);
  if (want && have && have !== want) return true;
  if (
    typeof meta.refreshTokenExpiresAt === "number" &&
    Number.isFinite(meta.refreshTokenExpiresAt) &&
    meta.refreshTokenExpiresAt <= now + SESSION_EXPIRY_BUFFER_MS
  ) {
    return true;
  }
  return false;
}

function parseSessionFile(filePath, opts = {}) {
  if (!filePath || !existsSync(filePath)) return null;
  const raw = readFileSync(filePath);
  const parsed = JSON.parse(raw.toString("utf8"));
  const st = {
    cookies: Array.isArray(parsed?.cookies) ? parsed.cookies : [],
    origins: Array.isArray(parsed?.origins) ? parsed.origins : [],
  };
  const tokens = extractConvexTokensFromSession(st, opts.convexUrl ?? parsed?.meta?.convexUrl ?? null);
  const rawMeta = parsed?.meta && typeof parsed.meta === "object" ? parsed.meta : null;
  const accessExp =
    typeof rawMeta?.accessTokenExpiresAt === "number" && Number.isFinite(rawMeta.accessTokenExpiresAt)
      ? rawMeta.accessTokenExpiresAt
      : decodeJwtExpMs(tokens?.accessToken ?? null);
  const refreshExp =
    typeof rawMeta?.refreshTokenExpiresAt === "number" &&
    Number.isFinite(rawMeta.refreshTokenExpiresAt)
      ? rawMeta.refreshTokenExpiresAt
      : decodeJwtExpMs(tokens?.refreshToken ?? null);
  const meta = rawMeta
    ? {
        source: typeof rawMeta.source === "string" ? rawMeta.source : null,
        userId: typeof rawMeta.userId === "string" ? rawMeta.userId : null,
        email: typeof rawMeta.email === "string" ? rawMeta.email : null,
        convexUrl: typeof rawMeta.convexUrl === "string" ? rawMeta.convexUrl : null,
        accessTokenExpiresAt: accessExp,
        refreshTokenExpiresAt: refreshExp,
      }
    : accessExp !== null || refreshExp !== null
      ? {
          source: null,
          userId: null,
          email: null,
          convexUrl: null,
          accessTokenExpiresAt: accessExp,
          refreshTokenExpiresAt: refreshExp,
        }
      : null;
  const stale = isConvexMintStale(meta, opts.convexUrl ?? null, opts.now ?? Date.now());
  const valid = hasAuthState(st) && !stale;
  return {
    sessionId: SIGNED_IN_SESSION_ID,
    hasSession: valid,
    fingerprint: valid ? sha256Buffer(raw).slice(0, 16) : "unauth:signed-in",
    storageState: valid ? st : null,
    tokens: valid ? tokens : null,
    sessionFile: filePath,
    meta,
  };
}

function resolveSessionCandidatePaths(paths, convexUrl = null) {
  const shared = resolveSharedSessionPath(paths, convexUrl);
  return shared !== paths.sessionPath ? [shared, paths.sessionPath] : [paths.sessionPath];
}

export function readSessionSnapshot(paths, sessionId = DEFAULT_SESSION_ID, opts = {}) {
  if (!sessionId || sessionId === DEFAULT_SESSION_ID) {
    return {
      sessionId: DEFAULT_SESSION_ID,
      hasSession: true,
      fingerprint: DEFAULT_SESSION_ID,
      storageState: null,
      tokens: null,
      sessionFile: null,
      meta: null,
    };
  }
  const candidates = resolveSessionCandidatePaths(paths, opts.convexUrl ?? null);
  let fallbackInvalid = null;
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const parsed = parseSessionFile(filePath, opts);
      if (parsed?.hasSession) return parsed;
      if (parsed && !fallbackInvalid) fallbackInvalid = parsed;
    } catch {
      /* try next candidate */
    }
  }
  return (
    fallbackInvalid ?? {
      sessionId: SIGNED_IN_SESSION_ID,
      hasSession: false,
      fingerprint: "unauth:signed-in",
      storageState: null,
      tokens: null,
      sessionFile: candidates[0] ?? paths.sessionPath,
      meta: null,
    }
  );
}

export function saveSignedInSession(paths, storageState, meta = null) {
  if (!hasAuthState(storageState)) {
    throw new Error("No signed-in browser session detected. Complete sign-in and try again.");
  }
  ensureCanvasDirs(paths);
  const normalizedConvexUrl = normalizeSessionConvexUrl(meta?.convexUrl ?? null);
  const tokens = extractConvexTokensFromSession(storageState, normalizedConvexUrl || null);
  const accessTokenExpiresAt =
    typeof meta?.accessTokenExpiresAt === "number" && Number.isFinite(meta.accessTokenExpiresAt)
      ? meta.accessTokenExpiresAt
      : decodeJwtExpMs(tokens?.accessToken ?? null);
  const refreshTokenExpiresAt =
    typeof meta?.refreshTokenExpiresAt === "number" && Number.isFinite(meta.refreshTokenExpiresAt)
      ? meta.refreshTokenExpiresAt
      : decodeJwtExpMs(tokens?.refreshToken ?? null);
  const enrichedMeta =
    meta && typeof meta === "object"
      ? {
          ...meta,
          ...(normalizedConvexUrl ? { convexUrl: normalizedConvexUrl } : {}),
          ...(accessTokenExpiresAt !== null ? { accessTokenExpiresAt } : {}),
          ...(refreshTokenExpiresAt !== null ? { refreshTokenExpiresAt } : {}),
        }
      : accessTokenExpiresAt !== null || refreshTokenExpiresAt !== null
        ? {
            ...(accessTokenExpiresAt !== null ? { accessTokenExpiresAt } : {}),
            ...(refreshTokenExpiresAt !== null ? { refreshTokenExpiresAt } : {}),
          }
        : null;
  const targetPath =
    meta?.source === "convex-mint" && normalizedConvexUrl
      ? resolveSharedSessionPath(paths, normalizedConvexUrl)
      : paths.sessionPath;

  return withFileLock(`${targetPath}.lock`, () => {
    writeJsonAtomic(
      targetPath,
      {
        cookies: Array.isArray(storageState.cookies) ? storageState.cookies : [],
        origins: Array.isArray(storageState.origins) ? storageState.origins : [],
        ...(enrichedMeta ? { meta: enrichedMeta } : {}),
        updatedAt: new Date().toISOString(),
      },
      0o600,
    );
    return readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, {
      convexUrl: normalizedConvexUrl || null,
    });
  });
}

export function clearSignedInSession(paths, opts = {}) {
  const expectedFingerprint =
    typeof opts?.expectedFingerprint === "string" && opts.expectedFingerprint
      ? opts.expectedFingerprint
      : null;
  const candidates = resolveSessionCandidatePaths(paths, opts?.convexUrl ?? null);
  let removedAny = false;
  for (const filePath of candidates) {
    if (!existsSync(resolve(filePath, ".."))) continue;
    const removed = withFileLock(`${filePath}.lock`, () => {
      if (!existsSync(filePath)) return false;
      if (expectedFingerprint) {
        const raw = readFileSync(filePath);
        const currentFingerprint = sha256Buffer(raw).slice(0, 16);
        if (currentFingerprint !== expectedFingerprint) return false;
      }
      rmSync(filePath, { force: true });
      return true;
    });
    if (removed) removedAny = true;
  }
  return removedAny;
}

// ── Per-worktree Comments (full User + Agent CRUD, locked against concurrent CLI/server writes) ──

export function withFileLock(lockPath, fn) {
  mkdirSync(resolve(lockPath, ".."), { recursive: true });
  const deadline = Date.now() + 3000;
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(lockPath, "wx", 0o600);
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 10_000) rmSync(lockPath, { force: true });
      } catch {
        /* ignore */
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock ${lockPath}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
  try {
    return fn();
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
    rmSync(lockPath, { force: true });
  }
}

export async function withAsyncFileLock(
  lockPath,
  fn,
  { timeoutMs = 20_000, staleMs = 30_000, pollMs = 20 } = {},
) {
  mkdirSync(resolve(lockPath, ".."), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(lockPath, "wx", 0o600);
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > staleMs) rmSync(lockPath, { force: true });
      } catch {
        /* ignore */
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock ${lockPath}`);
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
    rmSync(lockPath, { force: true });
  }
}

export function readComments(paths) {
  const data = readJsonSafe(paths.commentsPath, { version: 1, comments: [] });
  return Array.isArray(data?.comments) ? data.comments : [];
}

function defaultOrientationForTarget(target) {
  if (target === "web-desktop" || target === "macos") return "landscape";
  if (target === "ios-duo") return "closed";
  return "portrait";
}

export function addComment(paths, input) {
  const body = String(input?.body || "").trim();
  if (!body) throw new Error("Comment body is required.");
  ensureCanvasDirs(paths);
  const route = String(input.route || "/").slice(0, 240);
  const target = String(input.target || "web-desktop").slice(0, 40);
  const orientation = String(input.orientation || defaultOrientationForTarget(target)).slice(0, 24);
  return withFileLock(`${paths.commentsPath}.lock`, () => {
    const list = readComments(paths);
    const comment = {
      id: `c_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`,
      screenId: String(input.screenId || routeToScreenId(route)).slice(0, 120),
      route,
      sourceFile: input.sourceFile ? String(input.sourceFile).slice(0, 260) : null,
      sourceLocation: input.sourceLocation ? String(input.sourceLocation).slice(0, 260) : null,
      target,
      theme: input.theme === "dark" ? "dark" : "light",
      orientation,
      sessionId:
        input.sessionId === SIGNED_IN_SESSION_ID ? SIGNED_IN_SESSION_ID : DEFAULT_SESSION_ID,
      xPct: Number.isFinite(Number(input.xPct))
        ? Math.max(0, Math.min(1, Number(input.xPct)))
        : 0.5,
      yPct: Number.isFinite(Number(input.yPct))
        ? Math.max(0, Math.min(1, Number(input.yPct)))
        : 0.5,
      selector: input.selector ? String(input.selector).slice(0, 240) : null,
      label: input.label ? String(input.label).slice(0, 140) : null,
      interactionState: input.interactionState
        ? String(input.interactionState).trim().slice(0, 160)
        : null,
      body: body.slice(0, 4000),
      author: input.author === "agent" ? "agent" : "user",
      status: "open",
      resolutionNote: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    list.push(comment);
    writeJsonAtomic(paths.commentsPath, { version: 1, comments: list });
    return comment;
  });
}

export function updateComment(paths, id, patch) {
  return withFileLock(`${paths.commentsPath}.lock`, () => {
    const list = readComments(paths);
    const idx = list.findIndex((c) => c.id === id);
    if (idx < 0) return null;
    const cur = { ...list[idx] };
    if (typeof patch.body === "string") {
      const trimmed = patch.body.trim();
      if (!trimmed) throw new Error("Comment body cannot be empty.");
      cur.body = trimmed.slice(0, 4000);
    }
    if (patch.status === "open" || patch.status === "resolved") {
      cur.status = patch.status;
    }
    if (patch.resolutionNote !== undefined) {
      cur.resolutionNote = patch.resolutionNote
        ? String(patch.resolutionNote).trim().slice(0, 1000)
        : null;
    }
    cur.updatedAt = new Date().toISOString();
    list[idx] = cur;
    writeJsonAtomic(paths.commentsPath, { version: 1, comments: list });
    return cur;
  });
}

export function deleteComment(paths, id) {
  return withFileLock(`${paths.commentsPath}.lock`, () => {
    const list = readComments(paths);
    const next = list.filter((c) => c.id !== id);
    if (next.length === list.length) return false;
    writeJsonAtomic(paths.commentsPath, { version: 1, comments: next });
    return true;
  });
}

export function formatCommentsPrompt(comments, { appName = "App", openOnly = true } = {}) {
  const items = openOnly ? comments.filter((c) => c.status !== "resolved") : comments;
  if (!items.length) return `No ${openOnly ? "open " : ""}Canvas comments for ${appName}.`;
  const lines = [
    `Fix these ${items.length} Disposabl Canvas comment${items.length === 1 ? "" : "s"} in ${appName}:`,
    "",
  ];
  items.forEach((c, i) => {
    const loc = c.sourceLocation || c.sourceFile || c.route;
    const elem = [c.label ? `"${c.label}"` : null, c.selector].filter(Boolean).join(" · ");
    const includePos = !c.selector || !c.sourceLocation;
    const xPct = Number.isFinite(Number(c.xPct))
      ? Math.round(Math.max(0, Math.min(1, Number(c.xPct))) * 100)
      : 50;
    const yPct = Number.isFinite(Number(c.yPct))
      ? Math.round(Math.max(0, Math.min(1, Number(c.yPct))) * 100)
      : 50;
    const posPart = includePos ? ` | Position: (${xPct}%, ${yPct}%)` : "";
    const ctx = [
      c.target,
      c.theme,
      c.orientation,
      c.sessionId === SIGNED_IN_SESSION_ID ? "signed-in" : null,
    ]
      .filter(Boolean)
      .join(" / ");
    lines.push(
      `${i + 1}. [${c.id}] ${c.route} (${ctx}${c.author === "agent" ? ", by agent" : ""})`,
    );
    lines.push(
      `   Source: ${loc}${elem ? ` | Element: ${elem}` : ""}${posPart}${c.interactionState ? ` | State: ${c.interactionState}` : ""}`,
    );
    lines.push(`   Feedback: ${c.body}`);
    if (c.resolutionNote) lines.push(`   Note: ${c.resolutionNote}`);
  });
  lines.push("");
  lines.push(
    'Resolve each fixed comment via: bunx disposabl-kit canvas comments resolve <id> --note "..."',
  );
  return lines.join("\n");
}

export const readInstance = (paths) => readJsonSafe(paths.instancePath, null);
export const writeInstance = (paths, info) => {
  ensureCanvasDirs(paths);
  writeJsonAtomic(paths.instancePath, { ...info, updatedAt: new Date().toISOString() }, 0o600);
};
export const clearInstance = (paths) => rmSync(paths.instancePath, { force: true });
