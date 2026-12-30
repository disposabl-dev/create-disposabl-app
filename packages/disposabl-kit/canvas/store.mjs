import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { dirname, join, resolve } from "node:path";

const RESERVED_WIN_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const APP_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export const DEFAULT_SESSION_ID = "signed-out";
export const DEFAULT_SIGNED_IN_SESSION_ID = "signed-in";

const SESSION_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VALID_ORIENTATIONS = new Set(["portrait", "landscape", "closed", "book", "laptop"]);

export function isValidAppId(appId) {
  if (typeof appId !== "string" || !APP_ID_RE.test(appId)) return false;
  if (appId.endsWith(".") || appId.includes("..")) return false;
  if (RESERVED_WIN_NAMES.test(appId)) return false;
  return true;
}

const runGit = (cwd, args) => {
  try {
    const out = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
};

export function findWorktreeRoot(startDir = process.cwd()) {
  const start = resolve(startDir);
  const gitTop = runGit(start, ["rev-parse", "--show-toplevel"]);
  if (gitTop) return resolve(gitTop);

  let cur = start;
  for (;;) {
    if (
      existsSync(join(cur, "disposabl.json")) ||
      existsSync(join(cur, ".git")) ||
      existsSync(join(cur, "package.json"))
    ) {
      return cur;
    }
    const parent = dirname(cur);
    if (parent === cur) return start;
    cur = parent;
  }
}

export function resolveGitContext(worktreeRoot) {
  const root = resolve(worktreeRoot);
  const realRoot = existsSync(root) ? realpathSync(root) : root;
  const commonRaw = runGit(realRoot, ["rev-parse", "--git-common-dir"]);
  const gitCommonDir = commonRaw ? resolve(realRoot, commonRaw) : null;
  const branch =
    runGit(realRoot, ["rev-parse", "--abbrev-ref", "HEAD"]) ||
    runGit(realRoot, ["rev-parse", "--short", "HEAD"]) ||
    "detached";
  const headSha = runGit(realRoot, ["rev-parse", "--short", "HEAD"]) || null;
  return { worktreeRoot: realRoot, gitCommonDir, branch, headSha };
}

export function deterministicCanvasPort(appId, worktreeRoot = "") {
  const normRoot = worktreeRoot.split("\\").join("/");
  const key = normRoot ? `${appId}:${normRoot}` : appId;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 7700 + ((hash >>> 0) % 1000);
}

export function isPortFree(port, host = "127.0.0.1") {
  return new Promise((resolveFree) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => resolveFree(false));
    srv.once("listening", () => srv.close(() => resolveFree(true)));
    srv.listen(port, host);
  });
}

export async function pickAvailablePort(preferredPort, host = "127.0.0.1", attempts = 40) {
  for (let i = 0; i < attempts; i++) {
    const candidate = preferredPort + i <= 65535 ? preferredPort + i : 7700 + i;
    if (await isPortFree(candidate, host)) return candidate;
  }
  return 0;
}

export function resolveCanvasPaths(appId, worktreeRoot, cwd = null) {
  if (!isValidAppId(appId)) {
    throw new Error(`Invalid appId "${appId}".`);
  }
  const git = resolveGitContext(worktreeRoot);
  const worktreeCacheDir = join(git.worktreeRoot, ".disposabl", "canvas", appId);
  const sharedObjectsDir = git.gitCommonDir
    ? join(git.gitCommonDir, "disposabl-canvas", "objects")
    : join(worktreeCacheDir, "objects");

  return {
    appId,
    repoRoot: git.worktreeRoot,
    worktreeRoot: git.worktreeRoot,
    invocationDir: cwd ? resolve(cwd) : git.worktreeRoot,
    gitCommonDir: git.gitCommonDir,
    branch: git.branch,
    headSha: git.headSha,
    cacheDir: worktreeCacheDir,
    objectsDir: sharedObjectsDir,
    entriesDir: join(sharedObjectsDir, "entries"),
    commentsPath: join(worktreeCacheDir, "comments.json"),
    commentsLockPath: join(worktreeCacheDir, "comments.lock"),
    sessionsPath: join(worktreeCacheDir, "sessions.json"),
    sessionsDir: join(worktreeCacheDir, "sessions"),
    sessionsLockPath: join(worktreeCacheDir, "sessions.lock"),
    discoveredRoutesPath: join(worktreeCacheDir, "discovered-routes.json"),
    discoveredRoutesLockPath: join(worktreeCacheDir, "discovered-routes.lock"),
    flowsPath: join(worktreeCacheDir, "flows.json"),
    flowsLockPath: join(worktreeCacheDir, "flows.lock"),
    syncLockPath: join(worktreeCacheDir, "sync.lock"),
    instancePath: join(worktreeCacheDir, "instance.json"),
    instanceLockPath: join(worktreeCacheDir, "instance.lock"),
  };
}

function ensureGitExclude(gitCommonDir) {
  if (!gitCommonDir) return;
  try {
    const infoDir = join(gitCommonDir, "info");
    const excludeFile = join(infoDir, "exclude");
    mkdirSync(infoDir, { recursive: true });
    const existing = existsSync(excludeFile) ? readFileSync(excludeFile, "utf8") : "";
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    if (!lines.includes(".disposabl/canvas/") && !lines.includes(".disposabl/")) {
      const prefix = existing.length && !existing.endsWith("\n") ? "\n" : "";
      appendFileSync(excludeFile, `${prefix}.disposabl/canvas/\n`, "utf8");
    }
  } catch {
    /* non-fatal if git info dir is read-only */
  }
}

export function ensureCanvasDirs(paths) {
  mkdirSync(paths.cacheDir, { recursive: true });
  mkdirSync(paths.objectsDir, { recursive: true });
  mkdirSync(paths.entriesDir, { recursive: true });
  ensureGitExclude(paths.gitCommonDir);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameAtomicSafe(tmpPath, destPath, { ignoreIfDestExists = false } = {}) {
  const maxAttempts = process.platform === "win32" ? 6 : 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      renameSync(tmpPath, destPath);
      return;
    } catch (err) {
      const code = err?.code;
      if (ignoreIfDestExists && existsSync(destPath)) {
        rmSync(tmpPath, { force: true });
        return;
      }
      if (
        attempt + 1 < maxAttempts &&
        (code === "EPERM" || code === "EBUSY" || code === "EACCES")
      ) {
        sleepSync(20 * (attempt + 1));
        continue;
      }
      rmSync(tmpPath, { force: true });
      throw err;
    }
  }
}

export function writeJsonAtomic(filePath, data, mode = null) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    ...(mode ? { mode } : {}),
  });
  renameAtomicSafe(tmp, filePath);
  if (mode && process.platform !== "win32") {
    try {
      chmodSync(filePath, mode);
    } catch {
      /* ignore */
    }
  }
}

export function readJsonSafe(filePath, fallback) {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function withFileLockSync(lockPath, fn, timeoutMs = 4000) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(lockPath, "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      closeSync(fd);
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      const meta = readJsonSafe(lockPath, null);
      if (meta && (!isProcessAlive(meta.pid) || Date.now() - Number(meta.at || 0) > 60_000)) {
        rmSync(lockPath, { force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for lock ${lockPath}`);
      }
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lockPath, { force: true });
  }
}

export function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function writeObjectBlob(paths, buf, ext) {
  ensureCanvasDirs(paths);
  const hash = sha256Buffer(buf);
  const fileName = `${hash}.${ext}`;
  const fullPath = join(paths.objectsDir, fileName);
  if (!existsSync(fullPath)) {
    const tmp = `${fullPath}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
    writeFileSync(tmp, buf);
    renameAtomicSafe(tmp, fullPath, { ignoreIfDestExists: true });
  }
  return { hash, fileName, fullPath, bytes: buf.length };
}

function cacheEntryPath(paths, inputHash) {
  const safe = String(inputHash).replace(/[^a-f0-9_-]/gi, "");
  return join(paths.entriesDir, safe.slice(0, 2) || "00", `${safe}.json`);
}

export function writeCacheEntry(paths, inputHash, entry) {
  const file = cacheEntryPath(paths, inputHash);
  writeJsonAtomic(file, { ...entry, cachedAt: new Date().toISOString() });
}

export function lookupCacheEntry(paths, inputHash) {
  const entry = readJsonSafe(cacheEntryPath(paths, inputHash), null);
  if (!entry || !entry.frameFile) return null;
  if (!existsSync(join(paths.objectsDir, entry.frameFile))) return null;
  if (entry.nodesFile && !existsSync(join(paths.objectsDir, entry.nodesFile))) return null;
  return entry;
}

export function readComments(paths) {
  const raw = readJsonSafe(paths.commentsPath, { version: 1, comments: [] });
  return Array.isArray(raw?.comments) ? raw.comments : [];
}

export function writeComments(paths, comments) {
  writeJsonAtomic(paths.commentsPath, { version: 1, comments });
}

function sanitizeElement(raw) {
  if (!raw || typeof raw !== "object") return null;
  const str = (v, max = 160) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const r = raw.rect && typeof raw.rect === "object" ? raw.rect : null;
  const rect =
    r &&
    Number.isFinite(Number(r.x)) &&
    Number.isFinite(Number(r.y)) &&
    Number.isFinite(Number(r.w)) &&
    Number.isFinite(Number(r.h))
      ? {
          x: Math.round(Number(r.x)),
          y: Math.round(Number(r.y)),
          w: Math.round(Number(r.w)),
          h: Math.round(Number(r.h)),
        }
      : null;
  return {
    role: str(raw.role, 40),
    testID: str(raw.testID, 120),
    selector: str(raw.selector, 200),
    label: str(raw.label, 120),
    styles: str(raw.styles, 180),
    ...(rect ? { rect } : {}),
  };
}

const finiteOr = (v, fallback, min = -Infinity, max = Infinity) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};

export function isValidSessionId(id) {
  if (typeof id !== "string" || !SESSION_ID_RE.test(id)) return false;
  if (id.endsWith(".") || id.includes("..")) return false;
  if (RESERVED_WIN_NAMES.test(id)) return false;
  return true;
}

export function sanitizeSessionId(raw, fallback = DEFAULT_SIGNED_IN_SESSION_ID) {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 64);
  return isValidSessionId(cleaned) ? cleaned : fallback;
}

export function makeVariantKey(target, theme, orientation, sessionId = DEFAULT_SESSION_ID) {
  const base = `${target}:${theme}:${orientation}`;
  return !sessionId || sessionId === DEFAULT_SESSION_ID ? base : `${base}@${sessionId}`;
}

export function sessionStoragePath(paths, sessionId) {
  if (!isValidSessionId(sessionId) || sessionId === DEFAULT_SESSION_ID) return null;
  return join(paths.sessionsDir, `${sessionId}.storage.json`);
}

export function sessionCredentialsPath(paths, sessionId) {
  if (!isValidSessionId(sessionId) || sessionId === DEFAULT_SESSION_ID) return null;
  return join(paths.sessionsDir, `${sessionId}.creds.json`);
}

export function readSessionCredentials(paths, sessionId) {
  const file = sessionCredentialsPath(paths, sessionId);
  if (!file || !existsSync(file)) return null;
  const raw = readJsonSafe(file, null);
  if (!raw || typeof raw !== "object") return null;
  if (!raw.userId && !(raw.username && raw.password)) return null;
  return {
    userId: raw.userId ? String(raw.userId) : null,
    username: raw.username ? String(raw.username) : null,
    password: raw.password ? String(raw.password) : null,
    email: raw.email ? String(raw.email) : null,
    createdAt: raw.createdAt || null,
  };
}

export function writeSessionCredentials(paths, sessionId, creds) {
  const file = sessionCredentialsPath(paths, sessionId);
  if (!file) throw new Error(`Invalid session id "${sessionId}" for credentials.`);
  mkdirSync(paths.sessionsDir, { recursive: true });
  writeJsonAtomic(
    file,
    {
      ...(creds.userId ? { userId: String(creds.userId) } : {}),
      ...(creds.username ? { username: String(creds.username) } : {}),
      ...(creds.password ? { password: String(creds.password) } : {}),
      ...(creds.email ? { email: String(creds.email) } : {}),
      createdAt: creds.createdAt || new Date().toISOString(),
    },
    0o600,
  );
}

export function hasAuthState(storageState) {
  if (!storageState || typeof storageState !== "object") return false;
  const cookies = Array.isArray(storageState.cookies) ? storageState.cookies : [];
  if (cookies.length > 0) return true;
  const origins = Array.isArray(storageState.origins) ? storageState.origins : [];
  return origins.some((o) => Array.isArray(o?.localStorage) && o.localStorage.length > 0);
}

export function readSessionSnapshot(paths, sessionId = DEFAULT_SESSION_ID) {
  if (!sessionId || sessionId === DEFAULT_SESSION_ID) {
    return {
      sessionId: DEFAULT_SESSION_ID,
      fingerprint: DEFAULT_SESSION_ID,
      storageState: null,
      hasSession: true,
    };
  }
  const file = sessionStoragePath(paths, sessionId);
  if (!file || !existsSync(file)) {
    return {
      sessionId,
      fingerprint: `unauth:${sessionId}`,
      storageState: null,
      hasSession: false,
    };
  }
  try {
    const raw = readFileSync(file);
    const parsed = JSON.parse(raw.toString("utf8"));
    if (!parsed || typeof parsed !== "object") {
      return {
        sessionId,
        fingerprint: `unauth:${sessionId}`,
        storageState: null,
        hasSession: false,
      };
    }
    const storageState = {
      cookies: Array.isArray(parsed.cookies) ? parsed.cookies : [],
      origins: Array.isArray(parsed.origins) ? parsed.origins : [],
    };
    const valid = hasAuthState(storageState);
    return {
      sessionId,
      fingerprint: valid ? sha256Buffer(raw).slice(0, 16) : `unauth:${sessionId}`,
      storageState: valid ? storageState : null,
      hasSession: valid,
    };
  } catch {
    return {
      sessionId,
      fingerprint: `unauth:${sessionId}`,
      storageState: null,
      hasSession: false,
    };
  }
}

export function getSessionFingerprint(paths, sessionId = DEFAULT_SESSION_ID) {
  return readSessionSnapshot(paths, sessionId).fingerprint;
}

export function readSessionStorageState(paths, sessionId = DEFAULT_SESSION_ID) {
  return readSessionSnapshot(paths, sessionId).storageState;
}

function summarizeSession(paths, raw) {
  const id = raw.id;
  const isDefaultSignedIn = id === DEFAULT_SIGNED_IN_SESSION_ID;
  const snap = readSessionSnapshot(paths, id);
  const st = snap.storageState;
  const cookieCount = st?.cookies?.length ?? 0;
  const originCount = st?.origins?.length ?? 0;
  const storageKeysCount = (st?.origins ?? []).reduce(
    (sum, o) => sum + (Array.isArray(o?.localStorage) ? o.localStorage.length : 0),
    0,
  );
  return {
    id,
    label: raw.label || (isDefaultSignedIn ? "Signed in" : id),
    role: raw.role || (isDefaultSignedIn ? "Default user" : null),
    username: raw.username || null,
    email: raw.email || null,
    loginPath: raw.loginPath || null,
    builtin: Boolean(raw.builtin || isDefaultSignedIn),
    autoProvision: Boolean(raw.autoProvision || isDefaultSignedIn),
    hasSession: snap.hasSession,
    cookieCount,
    originCount,
    storageKeysCount,
    fingerprint: snap.fingerprint,
    source: raw.source || (isDefaultSignedIn ? "auto" : "local"),
    updatedAt: raw.updatedAt || raw.createdAt || null,
  };
}

/**
 * Returns all Canvas user/role sessions for this worktree:
 * always starts with built-in `signed-out` and built-in default `signed-in`,
 * followed by any saved custom role profiles or declarative `extraUsers`.
 * Never exposes raw cookies, tokens, or passwords.
 */
export function readSessions(paths, extraUsers = []) {
  const savedRaw = readJsonSafe(paths.sessionsPath, { version: 1, sessions: [] });
  const savedList = Array.isArray(savedRaw?.sessions) ? savedRaw.sessions : [];
  const byId = new Map();

  // Always include the built-in default `signed-in` profile first after `signed-out`.
  const savedDefaultSignedIn = savedList.find((s) => s?.id === DEFAULT_SIGNED_IN_SESSION_ID);
  byId.set(
    DEFAULT_SIGNED_IN_SESSION_ID,
    summarizeSession(paths, {
      id: DEFAULT_SIGNED_IN_SESSION_ID,
      label: savedDefaultSignedIn?.label || "Signed in",
      role: savedDefaultSignedIn?.role || "Default user",
      username: savedDefaultSignedIn?.username || null,
      email: savedDefaultSignedIn?.email || null,
      loginPath: savedDefaultSignedIn?.loginPath || null,
      builtin: true,
      autoProvision: true,
      source: savedDefaultSignedIn?.source || "auto",
      createdAt: savedDefaultSignedIn?.createdAt || null,
      updatedAt: savedDefaultSignedIn?.updatedAt || null,
    }),
  );

  for (const item of savedList) {
    if (
      !item ||
      !isValidSessionId(item.id) ||
      item.id === DEFAULT_SESSION_ID ||
      item.id === DEFAULT_SIGNED_IN_SESSION_ID
    ) {
      continue;
    }
    byId.set(item.id, summarizeSession(paths, item));
  }

  for (const decl of Array.isArray(extraUsers) ? extraUsers : []) {
    if (!decl || typeof decl !== "object") continue;
    const id = sanitizeSessionId(decl.id || decl.role || decl.label || decl.email, "");
    if (!id || id === DEFAULT_SESSION_ID) continue;
    if (byId.has(id)) {
      const existing = byId.get(id);
      if (!existing.role && decl.role) existing.role = String(decl.role).slice(0, 60);
      if (!existing.email && decl.email) existing.email = String(decl.email).slice(0, 120);
      if (!existing.loginPath && (decl.loginPath || decl.loginUrl)) {
        existing.loginPath = String(decl.loginPath || decl.loginUrl).slice(0, 240);
      }
      continue;
    }
    byId.set(
      id,
      summarizeSession(paths, {
        id,
        label: String(decl.label || decl.role || id).slice(0, 80),
        role: decl.role ? String(decl.role).slice(0, 60) : null,
        email: decl.email ? String(decl.email).slice(0, 120) : null,
        loginPath:
          decl.loginPath || decl.loginUrl
            ? String(decl.loginPath || decl.loginUrl).slice(0, 240)
            : null,
        source: "config",
      }),
    );
  }

  return [
    {
      id: DEFAULT_SESSION_ID,
      label: "Signed out",
      role: null,
      username: null,
      email: null,
      loginPath: null,
      builtin: true,
      autoProvision: false,
      hasSession: true,
      cookieCount: 0,
      originCount: 0,
      storageKeysCount: 0,
      fingerprint: DEFAULT_SESSION_ID,
      source: "builtin",
      updatedAt: null,
    },
    ...byId.values(),
  ];
}

export function upsertSession(paths, input) {
  ensureCanvasDirs(paths);
  return withFileLockSync(paths.sessionsLockPath, () => {
    const id = sanitizeSessionId(
      input?.id || input?.label || input?.role,
      DEFAULT_SIGNED_IN_SESSION_ID,
    );
    if (!isValidSessionId(id) || id === DEFAULT_SESSION_ID) {
      throw new Error(`Invalid user session id "${input?.id ?? ""}".`);
    }
    const raw = readJsonSafe(paths.sessionsPath, { version: 1, sessions: [] });
    const list = Array.isArray(raw?.sessions) ? raw.sessions : [];
    const now = new Date().toISOString();
    const existing = list.find((s) => s.id === id);
    const label =
      typeof input?.label === "string" && input.label.trim()
        ? input.label.trim().slice(0, 80)
        : existing?.label || (id === DEFAULT_SIGNED_IN_SESSION_ID ? "Signed in" : id);
    const role =
      typeof input?.role === "string" && input.role.trim()
        ? input.role.trim().slice(0, 60)
        : existing?.role || (id === DEFAULT_SIGNED_IN_SESSION_ID ? "Default user" : null);
    const username =
      typeof input?.username === "string" && input.username.trim()
        ? input.username.trim().slice(0, 80)
        : existing?.username || null;
    const email =
      typeof input?.email === "string" && input.email.trim()
        ? input.email.trim().slice(0, 120)
        : existing?.email || null;
    const loginPath =
      typeof input?.loginPath === "string" && input.loginPath.trim()
        ? input.loginPath.trim().slice(0, 240)
        : existing?.loginPath || null;

    if (input?.storageState && typeof input.storageState === "object") {
      const sanitizedState = {
        cookies: Array.isArray(input.storageState.cookies) ? input.storageState.cookies : [],
        origins: Array.isArray(input.storageState.origins) ? input.storageState.origins : [],
      };
      if (!hasAuthState(sanitizedState)) {
        throw new Error(
          "No authentication session (cookies or localStorage) was captured. Complete sign-in before saving.",
        );
      }
      mkdirSync(paths.sessionsDir, { recursive: true });
      const file = sessionStoragePath(paths, id);
      writeJsonAtomic(file, sanitizedState, 0o600);
    }

    const record = {
      id,
      label,
      role,
      username,
      email,
      loginPath,
      source:
        input?.source ||
        existing?.source ||
        (id === DEFAULT_SIGNED_IN_SESSION_ID ? "auto" : "local"),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    const nextList = existing ? list.map((s) => (s.id === id ? record : s)) : [...list, record];
    writeJsonAtomic(paths.sessionsPath, { version: 1, sessions: nextList });
    return summarizeSession(paths, record);
  });
}

export function deleteSession(paths, id) {
  if (!isValidSessionId(id) || id === DEFAULT_SESSION_ID || id === DEFAULT_SIGNED_IN_SESSION_ID) {
    return false;
  }
  return withFileLockSync(paths.sessionsLockPath, () => {
    const raw = readJsonSafe(paths.sessionsPath, { version: 1, sessions: [] });
    const list = Array.isArray(raw?.sessions) ? raw.sessions : [];
    const nextList = list.filter((s) => s.id !== id);
    const file = sessionStoragePath(paths, id);
    const credsFile = sessionCredentialsPath(paths, id);
    const hadFile = Boolean(file && existsSync(file));
    if (file) rmSync(file, { force: true });
    if (credsFile) rmSync(credsFile, { force: true });
    if (nextList.length === list.length && !hadFile) return false;
    writeJsonAtomic(paths.sessionsPath, { version: 1, sessions: nextList });
    return true;
  });
}

export function clearSessionStorage(paths, id) {
  if (!isValidSessionId(id) || id === DEFAULT_SESSION_ID) return false;
  return withFileLockSync(paths.sessionsLockPath, () => {
    const file = sessionStoragePath(paths, id);
    const hadFile = Boolean(file && existsSync(file));
    if (file) rmSync(file, { force: true });
    return hadFile;
  });
}

export function addComment(paths, input) {
  return withFileLockSync(paths.commentsLockPath, () => {
    const comments = readComments(paths);
    const body = typeof input?.body === "string" ? input.body.trim() : "";
    if (!body) throw new Error("Comment body cannot be empty.");
    const orientation = VALID_ORIENTATIONS.has(input.orientation) ? input.orientation : "portrait";
    const sessionId =
      typeof input.sessionId === "string" && isValidSessionId(input.sessionId)
        ? input.sessionId
        : DEFAULT_SESSION_ID;
    const sessionLabel =
      typeof input.sessionLabel === "string" && input.sessionLabel.trim()
        ? input.sessionLabel.trim().slice(0, 80)
        : sessionId === DEFAULT_SESSION_ID
          ? "Signed out"
          : sessionId === DEFAULT_SIGNED_IN_SESSION_ID
            ? "Signed in"
            : sessionId;
    const next = {
      id: `c_${randomBytes(4).toString("hex")}`,
      screenId: String(input.screenId || "unknown").slice(0, 120),
      stateId: String(input.stateId || "default").slice(0, 80),
      variantKey: String(input.variantKey || "").slice(0, 160),
      target: String(input.target || "web-desktop").slice(0, 40),
      theme: input.theme === "dark" ? "dark" : "light",
      orientation,
      sessionId,
      sessionLabel,
      route: String(input.route || "/").slice(0, 240),
      sourceFile:
        typeof input.sourceFile === "string" && input.sourceFile
          ? input.sourceFile.slice(0, 260)
          : null,
      xPct: finiteOr(input.xPct, 0, 0, 1),
      yPx: finiteOr(input.yPx, 0, 0, 100000),
      contentWidth: finiteOr(input.contentWidth, 0, 0, 100000),
      contentHeight: finiteOr(input.contentHeight, 0, 0, 100000),
      element: sanitizeElement(input.element),
      author: input.author === "agent" ? "agent" : "user",
      body: body.slice(0, 4000),
      status: "open",
      resolutionNote: null,
      createdAt: new Date().toISOString(),
    };
    comments.push(next);
    writeComments(paths, comments);
    return next;
  });
}

export function updateCommentStatus(paths, id, patch) {
  return withFileLockSync(paths.commentsLockPath, () => {
    const comments = readComments(paths);
    const item = comments.find((c) => c.id === id);
    if (!item) return null;
    if (patch.status === "open" || patch.status === "resolved") item.status = patch.status;
    if (typeof patch.body === "string" && patch.body.trim()) {
      item.body = patch.body.trim().slice(0, 4000);
    }
    if (typeof patch.resolutionNote === "string") {
      item.resolutionNote = patch.resolutionNote.trim().slice(0, 1000) || null;
    }
    item.updatedAt = new Date().toISOString();
    writeComments(paths, comments);
    return item;
  });
}

export function deleteComment(paths, id) {
  return withFileLockSync(paths.commentsLockPath, () => {
    const comments = readComments(paths);
    const idx = comments.findIndex((c) => c.id === id);
    if (idx < 0) return false;
    comments.splice(idx, 1);
    writeComments(paths, comments);
    return true;
  });
}

export function readInstance(paths) {
  return readJsonSafe(paths.instancePath, null);
}

export function writeInstance(paths, info) {
  writeJsonAtomic(paths.instancePath, info);
}

export function clearInstance(paths, expectedPid = null) {
  if (expectedPid !== null) {
    const cur = readInstance(paths);
    if (cur && cur.pid !== expectedPid) return;
  }
  rmSync(paths.instancePath, { force: true });
}

export function readDiscoveredRoutes(paths) {
  const raw = readJsonSafe(paths.discoveredRoutesPath, { version: 1, routes: [] });
  return Array.isArray(raw?.routes) ? raw.routes : [];
}

export function recordDiscoveredRoutes(paths, entries, { maxPerPattern = 3 } = {}) {
  if (!Array.isArray(entries) || !entries.length) return readDiscoveredRoutes(paths);
  ensureCanvasDirs(paths);
  return withFileLockSync(paths.discoveredRoutesLockPath, () => {
    const existing = readDiscoveredRoutes(paths);
    const byRoute = new Map();
    for (const item of existing) {
      if (item?.route && item?.pattern) byRoute.set(item.route, item);
    }
    const countByPattern = new Map();
    for (const item of byRoute.values()) {
      countByPattern.set(item.pattern, (countByPattern.get(item.pattern) || 0) + 1);
    }
    const now = new Date().toISOString();
    let changed = false;
    for (const raw of entries) {
      if (!raw?.route || !raw?.pattern) continue;
      const route = raw.route.startsWith("/") ? raw.route : `/${raw.route}`;
      if (byRoute.has(route)) continue;
      const curCount = countByPattern.get(raw.pattern) || 0;
      if (curCount >= maxPerPattern) continue;
      byRoute.set(route, {
        route,
        pattern: String(raw.pattern),
        fromRoute: raw.fromRoute ? String(raw.fromRoute) : null,
        label: raw.label ? String(raw.label).slice(0, 80) : null,
        sessionId: raw.sessionId || DEFAULT_SESSION_ID,
        discoveredAt: now,
      });
      countByPattern.set(raw.pattern, curCount + 1);
      changed = true;
    }
    const next = [...byRoute.values()];
    if (changed) writeJsonAtomic(paths.discoveredRoutesPath, { version: 1, routes: next });
    return next;
  });
}

export function readFlows(paths) {
  const raw = readJsonSafe(paths.flowsPath, { version: 1, flows: [] });
  return Array.isArray(raw?.flows) ? raw.flows : [];
}

export function upsertFlowStep(paths, input) {
  ensureCanvasDirs(paths);
  return withFileLockSync(paths.flowsLockPath, () => {
    const flows = readFlows(paths);
    const rawId = String(input?.flowId || input?.flowName || "e2e-flow").trim();
    const flowId = sanitizeSessionId(rawId, "e2e-flow");
    const flowName = String(input?.flowName || input?.flowId || flowId)
      .trim()
      .slice(0, 120);
    const now = new Date().toISOString();

    let flow = flows.find((f) => f.id === flowId);
    if (!flow || input?.resetFlow) {
      flow = {
        id: flowId,
        name: flowName,
        source: input?.source || "e2e",
        updatedAt: now,
        steps: [],
      };
      const idx = flows.findIndex((f) => f.id === flowId);
      if (idx >= 0) flows[idx] = flow;
      else flows.push(flow);
    } else {
      flow.name = flowName || flow.name;
      flow.updatedAt = now;
    }

    if (input?.step) {
      const s = input.step;
      const stepId =
        typeof s.id === "string" && s.id.trim()
          ? s.id.trim().slice(0, 80)
          : `step_${flow.steps.length + 1}_${randomBytes(3).toString("hex")}`;
      const record = {
        id: stepId,
        label: String(s.label || `Step ${flow.steps.length + 1}`)
          .trim()
          .slice(0, 120),
        stateLabel: s.stateLabel ? String(s.stateLabel).trim().slice(0, 80) : null,
        route: String(s.route || "/").slice(0, 240),
        target: String(s.target || "web-desktop").slice(0, 40),
        theme: s.theme === "dark" ? "dark" : "light",
        orientation: VALID_ORIENTATIONS.has(s.orientation) ? s.orientation : "landscape",
        sessionId:
          typeof s.sessionId === "string" && isValidSessionId(s.sessionId)
            ? s.sessionId
            : DEFAULT_SESSION_ID,
        frameHash: String(s.frameHash || ""),
        frameFile: String(s.frameFile || ""),
        nodesFile: s.nodesFile ? String(s.nodesFile) : null,
        viewportWidth: finiteOr(s.viewportWidth, 1440, 100, 10000),
        viewportHeight: finiteOr(s.viewportHeight, 900, 100, 10000),
        contentWidth: finiteOr(s.contentWidth, 1440, 100, 20000),
        contentHeight: finiteOr(s.contentHeight, 900, 100, 40000),
        scrollable: Boolean(s.scrollable),
        capturedAt: now,
      };
      const existingIdx = flow.steps.findIndex((st) => st.id === stepId);
      if (existingIdx >= 0) flow.steps[existingIdx] = record;
      else flow.steps.push(record);
    }

    writeJsonAtomic(paths.flowsPath, { version: 1, flows });
    return flow;
  });
}

export function deleteFlow(paths, flowId) {
  if (!flowId) return false;
  return withFileLockSync(paths.flowsLockPath, () => {
    const flows = readFlows(paths);
    const next = flows.filter((f) => f.id !== flowId);
    if (next.length === flows.length) return false;
    writeJsonAtomic(paths.flowsPath, { version: 1, flows: next });
    return true;
  });
}

export function formatCommentsPrompt(appId, branch, comments) {
  const open = comments.filter((c) => c.status !== "resolved");
  if (!open.length) return `No open Disposabl Canvas comments for ${appId} (${branch}).`;
  const lines = [
    `# Disposabl Canvas Review Comments — ${appId} (${branch})`,
    `Open comments: ${open.length}`,
    "",
  ];
  for (let i = 0; i < open.length; i++) {
    const c = open[i];
    const el = c.element;
    const elDesc = el
      ? [
          el.role && `[${el.role}]`,
          el.testID && `testID="${el.testID}"`,
          el.selector && `\`${el.selector}\``,
          el.label && `"${el.label}"`,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;
    const userLabel =
      c.sessionId && c.sessionId !== DEFAULT_SESSION_ID
        ? `Signed in (${c.sessionLabel || c.sessionId})`
        : "Signed out";
    const authorTag = c.author === "agent" ? " · by agent" : "";
    lines.push(
      `## ${i + 1}. [${c.id}] ${c.route} · ${c.target} (${c.theme}, ${c.orientation}, ${userLabel}${authorTag})`,
      `- **Screen / State:** \`${c.screenId}\` / \`${c.stateId}\` · **User:** ${userLabel}`,
      ...(c.sourceFile ? [`- **Source:** \`${c.sourceFile}\``] : []),
      `- **Position:** x=${Math.round(c.xPct * 100)}%, y=${Math.round(c.yPx)}px (of ${Math.round(c.contentWidth)}×${Math.round(c.contentHeight)}px)`,
      ...(elDesc ? [`- **Element:** ${elDesc}`] : []),
      ...(el?.styles ? [`- **Styles:** ${el.styles}`] : []),
      `- **Feedback:** ${c.body}`,
      "",
    );
  }
  lines.push(
    `After fixing, re-run \`disposabl-kit canvas --app ${appId} sync\` to refresh affected frames and \`disposabl-kit canvas --app ${appId} comments resolve <id>\` for each resolved item.`,
  );
  return lines.join("\n");
}
