import { execFileSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, watch } from "node:fs";
import http from "node:http";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildLiveSnapshot,
  createWarmCaptureRuntime,
  ensureAutoSignedInSession,
  loadWorktreeDevEnv,
  resolveInteractiveTargetUrl,
  resolveSourceKey,
  runCanvasInteract,
  runCanvasSync,
} from "./capture.mjs";
import {
  findAppDir,
  normalizeRoutePath,
  readDisposablConfig,
  resolveConfiguredRouteDirs,
  TARGET_SPECS,
} from "./planner.mjs";
import { createSandboxManager } from "./sandbox.mjs";
import {
  addComment,
  clearInstance,
  clearSignedInSession,
  DEFAULT_SESSION_ID,
  deleteComment,
  deterministicCanvasPort,
  ensureCanvasDirs,
  formatCommentsPrompt,
  pickAvailablePort,
  readComments,
  readInstance,
  readOrCreateCanvasToken,
  sha256String,
  SIGNED_IN_SESSION_ID,
  updateComment,
  writeInstance,
} from "./store.mjs";

const CANVAS_DIR = dirname(fileURLToPath(import.meta.url));
const KIT_DIR = dirname(CANVAS_DIR);
const BUILD_SCRIPT = join(KIT_DIR, "scripts", "build-canvas-ui.ts");
const SAFE_FILE_RE = /^[a-f0-9]{16,64}\.(png|json)$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function computeUiSourceHash() {
  const files = [
    join(CANVAS_DIR, "ui", "App.tsx"),
    join(CANVAS_DIR, "ui", "canvas.css"),
    join(KIT_DIR, "styles.css"),
    join(KIT_DIR, "client", "ui", "index.ts"),
    BUILD_SCRIPT,
  ];
  const parts = files.map((f) => {
    if (!existsSync(f)) return `${f}:missing`;
    const st = statSync(f);
    return `${f}:${st.size}:${Math.trunc(st.mtimeMs)}`;
  });
  return sha256String(parts.join("\n")).slice(0, 16);
}

function loadBoardHtmlTemplate(paths, appDir) {
  const prebuilt = join(CANVAS_DIR, "dist", "index.html");
  const uiHash = computeUiSourceHash();
  const cached = join(paths.indexDir, `ui-${uiHash}.html`);
  if (existsSync(cached)) return readFileSync(cached, "utf8");
  if (existsSync(BUILD_SCRIPT)) {
    execFileSync("bun", [BUILD_SCRIPT, "--app-dir", appDir, "--out", cached], { stdio: "pipe" });
    if (existsSync(cached)) return readFileSync(cached, "utf8");
  }
  if (existsSync(prebuilt)) return readFileSync(prebuilt, "utf8");
  throw new Error(`Canvas UI bundle could not be compiled. Run \`bun run build:canvas\`.`);
}

function renderHtmlWithTheme(template, { appName, themeCss, authToken }) {
  const safeTheme = String(themeCss || "").replace(/<\/style/gi, "<\\/style");
  const title = `${String(appName || "App").replace(/[<>&"]/g, "")} · Disposabl Canvas`;
  const tokenScript = authToken
    ? `<script>window.__CANVAS_TOKEN__=${JSON.stringify(authToken)};</script>\n`
    : "";
  return template
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace(
      "</head>",
      `${tokenScript}${safeTheme ? `<style id="canvas-app-theme">${safeTheme}</style>\n` : ""}</head>`,
    );
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

function parseCookieValue(header, name) {
  for (const part of String(header || "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return "";
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.byteLength,
    "Cache-Control": "no-store",
    ...SECURITY_HEADERS,
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  const ct = String(req.headers["content-type"] || "").toLowerCase();
  const contentLength = Number(req.headers["content-length"] || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return Promise.reject(new HttpError(413, "Request body too large"));
  }
  if (contentLength > 0 && !ct.includes("application/json")) {
    return Promise.reject(new HttpError(415, "Expected Content-Type: application/json"));
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    let rejected = false;
    const chunks = [];
    req.on("data", (c) => {
      if (rejected) return;
      size += c.byteLength;
      if (size > maxBytes) {
        rejected = true;
        req.pause();
        return reject(new HttpError(413, "Request body too large"));
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (rejected) return;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      if (!ct.includes("application/json")) {
        return reject(new HttpError(415, "Expected Content-Type: application/json"));
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, "Invalid JSON body"));
      }
    });
    req.on("error", (err) => {
      if (!rejected) reject(err);
    });
  });
}

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), "utf8");
  const b = Buffer.from(String(expected), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

const ICON_CONTENT_TYPES = {
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
};

function resolveAppIconFile(worktreeRoot, appDir, theme) {
  const { config, configPath } = readDisposablConfig(worktreeRoot, appDir);
  const candidates =
    theme === "dark" ? [config?.iconDark, config?.icon] : [config?.icon, config?.iconDark];
  const bases = [appDir, ...(configPath ? [dirname(configPath)] : []), worktreeRoot].filter(
    Boolean,
  );
  let realRoot;
  try {
    realRoot = realpathSync(worktreeRoot);
  } catch {
    realRoot = resolve(worktreeRoot);
  }
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw.trim() || /^https?:\/\//i.test(raw)) continue;
    const ext = extname(raw.trim()).toLowerCase();
    const contentType = ICON_CONTENT_TYPES[ext];
    if (!contentType) continue;
    for (const base of bases) {
      const candidate = resolve(base, raw.trim());
      if (!existsSync(candidate)) continue;
      let realCandidate;
      try {
        realCandidate = realpathSync(candidate);
        if (!statSync(realCandidate).isFile()) continue;
      } catch {
        continue;
      }
      const rel = relative(realRoot, realCandidate);
      if (rel && !rel.startsWith("..") && !rel.startsWith("/") && !/^[a-zA-Z]:/.test(rel)) {
        return { filePath: realCandidate, contentType };
      }
    }
  }
  return null;
}

function validateRequest(req, url, { isLoopbackBind, authToken, cookieName }) {
  const host = String(req.headers.host || "").trim();
  const hostName = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  if (isLoopbackBind && (!host || !LOOPBACK_HOSTS.has(hostName))) {
    throw new HttpError(403, "Forbidden Host header");
  }
  const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new HttpError(403, "Cross-site requests are blocked");
  }
  const origin = req.headers.origin;
  if (origin) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new HttpError(403, "Invalid Origin");
    }
    if (parsed.host !== host) {
      throw new HttpError(403, "Cross-origin requests are blocked");
    }
  }
  const p = url.pathname;
  const method = req.method || "GET";
  // Exempt `/api/health` always, and `GET /` ONLY on loopback (on non-loopback binds `GET /`
  // must authenticate so remote clients cannot fetch the token out of the HTML).
  const isExempt = p === "/api/health" || (isLoopbackBind && p === "/" && method === "GET");
  if (authToken && !isExempt) {
    const authHdr = String(req.headers.authorization || "");
    const bearer = authHdr.toLowerCase().startsWith("bearer ") ? authHdr.slice(7).trim() : "";
    const allowCookie =
      method === "GET" &&
      (p.startsWith("/api/objects/") || p === "/api/app-icon" || (!isLoopbackBind && p === "/"));
    const cookieTok = allowCookie ? parseCookieValue(req.headers.cookie, cookieName) : "";
    const queryTok =
      !isLoopbackBind && p === "/" && method === "GET" ? url.searchParams.get("token") || "" : "";
    const provided = req.headers["x-canvas-token"] || bearer || cookieTok || queryTok || "";
    if (!tokenMatches(provided, authToken)) {
      throw new HttpError(401, "Missing or invalid Canvas access token");
    }
  }
}

export async function startCanvasBoardServer(paths, opts = {}) {
  ensureCanvasDirs(paths);
  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
  const sourceKey = resolveSourceKey(opts, devEnv);
  const warmRuntime = createWarmCaptureRuntime();
  let sandboxLeaseRelease = null;
  let liveLeaseRelease = null;
  let liveMobileTarget = null;
  const releaseSandboxLease = () => {
    const rel = sandboxLeaseRelease;
    sandboxLeaseRelease = null;
    rel?.();
  };
  const holdSandboxLease = () => {
    if (!sandboxLeaseRelease) sandboxLeaseRelease = warmRuntime.holdLease();
  };
  let resumeAfterLive = null;
  const setLiveLease = (active, targetId = null) => {
    const prevLiveMobile = liveMobileTarget;
    if (active) {
      if (!liveLeaseRelease) liveLeaseRelease = warmRuntime.holdLease();
      liveMobileTarget =
        typeof targetId === "string" && TARGET_SPECS[targetId]?.engine === "peach" ? targetId : null;
      if (prevLiveMobile && prevLiveMobile !== liveMobileTarget) resumeAfterLive?.();
    } else {
      liveMobileTarget = null;
      const rel = liveLeaseRelease;
      liveLeaseRelease = null;
      rel?.();
      if (prevLiveMobile) resumeAfterLive?.();
    }
  };

  const sandboxManager = createSandboxManager({
    onDisconnect: () => releaseSandboxLease(),
  });
  // Always bind loopback by default and ALWAYS enforce a per-worktree token (even on loopback)
  // so other localhost apps/tabs cannot trigger Canvas actions via cross-port CSRF, while
  // restarting the board in the same worktree preserves open Canvas tabs without 401 token errors.
  const bindHost = opts.host || "127.0.0.1";
  const isLoopbackBind = LOOPBACK_HOSTS.has(bindHost);
  const authToken = opts.authToken || readOrCreateCanvasToken(paths);
  const port =
    opts.port !== undefined
      ? Number(opts.port)
      : await pickAvailablePort(deterministicCanvasPort(paths.worktreeRoot, paths.appId), bindHost);

  const shutdownController = new AbortController();
  const htmlTemplate = loadBoardHtmlTemplate(paths, appDir);

  let syncing = false;
  let syncError = null;
  let activeSyncPromise = null;
  let activeSyncTargets = [];
  const syncQueue = [];
  let lastSnapshot = null;
  let lastSyncedAt = null;
  let closed = false;
  let activeTheme = "dark";
  let activeSessionId = DEFAULT_SESSION_ID;
  const extraRoutes = new Set();
  let mobileQueue = Promise.resolve();
  const withMobileLock = (fn) => {
    const run = mobileQueue.then(() => {
      if (closed || shutdownController.signal.aborted) {
        throw new Error("Canvas board closed.");
      }
      return fn();
    });
    mobileQueue = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  let viewTargetContext = "web-desktop";
  const viewLog = [];
  const viewState = {
    seq: 0,
    target: null,
    theme: null,
    orientation: null,
    sessionId: null,
    tool: null,
    route: null,
    live: null,
  };

  const getDevUrl = () => {
    if (opts.devUrl) return String(opts.devUrl).replace(/\/+$/, "");
    const p = opts.devPort || warmRuntime.getDevPort();
    return p ? `http://127.0.0.1:${p}` : null;
  };

  const currentSnapshot = () => {
    const snap = buildLiveSnapshot(paths, {
      sourceKey,
      mobileUnlocked: sandboxManager.getStatus().mobileUnlocked,
      syncedAt: lastSyncedAt,
      extraRoutes: [...extraRoutes],
      warnings: lastSnapshot?.warnings ?? [],
    });
    lastSnapshot = snap;
    return snap;
  };

  const isDeferredForLive = (item) =>
    Boolean(item.background && liveMobileTarget && item.targets.includes(liveMobileTarget));

  const getSyncingTargets = () => {
    const set = new Set(activeSyncTargets);
    for (const q of syncQueue) {
      if (isDeferredForLive(q)) continue;
      for (const t of q.targets) set.add(t);
    }
    return [...set];
  };

  const drainSyncQueue = () => {
    if (activeSyncPromise || closed || syncQueue.length === 0) return;
    const nextIdx = syncQueue.findIndex((q) => !isDeferredForLive(q));
    if (nextIdx < 0) return;
    const [item] = syncQueue.splice(nextIdx, 1);
    syncing = true;
    syncError = null;
    activeSyncTargets = item.targets;
    activeSyncPromise = (async () => {
      try {
        const snap = await runCanvasSync(paths, {
          devPort: opts.devPort,
          devUrl: opts.devUrl,
          warmRuntime,
          sandboxManager,
          attachSandbox: true,
          withMobileLock,
          extraRoutes: [...extraRoutes],
          signal: shutdownController.signal,
          ...item.syncOpts,
        });
        lastSnapshot = snap;
        lastSyncedAt = snap.syncedAt || new Date().toISOString();
        item.resolve(snap);
      } catch (err) {
        syncError = err instanceof Error ? err.message : String(err);
        item.reject(err);
      } finally {
        if (!closed && sandboxManager.getStatus().connected) holdSandboxLease();
        activeSyncPromise = null;
        activeSyncTargets = [];
        if (syncQueue.length === 0 || closed || syncQueue.every((q) => isDeferredForLive(q))) {
          syncing = false;
        }
        drainSyncQueue();
      }
    })();
  };
  resumeAfterLive = () => drainSyncQueue();

  const triggerSync = (syncOpts = {}) => {
    if (closed) return Promise.resolve(currentSnapshot());
    const background = Boolean(syncOpts.background);
    const { background: _bg, ...cleanOpts } = syncOpts;
    const targets =
      Array.isArray(cleanOpts.targets) && cleanOpts.targets.length
        ? cleanOpts.targets
        : currentSnapshot().targets.map((t) => t.id);
    const key = JSON.stringify({
      fresh: Boolean(cleanOpts.fresh),
      routes: cleanOpts.routes ?? null,
      targets: cleanOpts.targets ?? null,
      themes: cleanOpts.themes ?? null,
      orientations: cleanOpts.orientations ?? null,
      sessionId: cleanOpts.sessionId ?? null,
    });
    const existingIdx = syncQueue.findIndex((q) => q.key === key);
    if (existingIdx >= 0) {
      const existing = syncQueue[existingIdx];
      // Promote a background item ahead of other background items when requested directly
      if (!background && existing.background) {
        existing.background = false;
        syncQueue.splice(existingIdx, 1);
        const firstBg = syncQueue.findIndex((q) => q.background);
        if (firstBg >= 0) syncQueue.splice(firstBg, 0, existing);
        else syncQueue.push(existing);
        drainSyncQueue();
      }
      return existing.promise;
    }
    const foregroundCount = syncQueue.filter((q) => !q.background).length;
    if (!background && foregroundCount >= 8) {
      return Promise.reject(new HttpError(429, "Sync queue is full; try again shortly."));
    }
    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const entry = { key, syncOpts: cleanOpts, targets, background, promise, resolve: resolveFn, reject: rejectFn };
    if (background) {
      syncQueue.push(entry);
    } else {
      const firstBg = syncQueue.findIndex((q) => q.background);
      if (firstBg >= 0) syncQueue.splice(firstBg, 0, entry);
      else syncQueue.push(entry);
    }
    drainSyncQueue();
    return promise;
  };

  const prewarmAllMobile = (
    theme = activeTheme,
    preferredTarget = null,
    preferredOrientation = null,
    { fresh = false } = {},
  ) => {
    if (closed || !sandboxManager.getStatus().mobileUnlocked) return;
    const mobileTargets = currentSnapshot()
      .targets.filter((t) => t.engine === "peach" && !t.locked)
      .map((t) => t.id);
    if (mobileTargets.length === 0) return;

    // Order primary single-posture devices (and any preferred target) first so
    // iPhone & Android appear immediately, then foldable primary & extra postures.
    const preferred =
      preferredTarget && mobileTargets.includes(preferredTarget) ? preferredTarget : null;
    const primaryOrder = [
      ...(preferred ? [preferred] : []),
      ...mobileTargets.filter((id) => id !== preferred && id !== "ios-duo"),
      ...mobileTargets.filter((id) => id !== preferred && id === "ios-duo"),
    ];
    for (const id of primaryOrder) {
      const spec = TARGET_SPECS[id];
      if (!spec) continue;
      const firstOrient =
        id === preferred && preferredOrientation && spec.orientations.includes(preferredOrientation)
          ? preferredOrientation
          : spec.orientations[0];
      void triggerSync({
        background: true,
        fresh,
        targets: [id],
        themes: [theme],
        orientations: [firstOrient],
        sessionId: DEFAULT_SESSION_ID,
      }).catch(() => {});
    }
    for (const id of primaryOrder) {
      const spec = TARGET_SPECS[id];
      if (!spec || spec.orientations.length <= 1) continue;
      const firstOrient =
        id === preferred && preferredOrientation && spec.orientations.includes(preferredOrientation)
          ? preferredOrientation
          : spec.orientations[0];
      for (const orient of spec.orientations) {
        if (orient === firstOrient) continue;
        void triggerSync({
          background: true,
          fresh,
          targets: [id],
          themes: [theme],
          orientations: [orient],
          sessionId: DEFAULT_SESSION_ID,
        }).catch(() => {});
      }
    }
  };

  const ensureDevPort = async () => {
    if (opts.devPort) return opts.devPort;
    const existing = warmRuntime.getDevPort();
    if (existing) return existing;
    const acquired = await warmRuntime.acquire(appDir, paths.worktreeRoot, {
      devPort: opts.devPort,
      devUrl: opts.devUrl,
      needBrowser: false,
      signal: shutdownController.signal,
    });
    try {
      return acquired.dev.port;
    } finally {
      acquired.release?.();
    }
  };

  // Watch app & backend source directories for automatic live recapture
  const watcherMap = new Map();
  let watchTimer = null;
  if (opts.watch !== false) {
    const routesTsPath = join(appDir, "routes.ts");
    const resolveWatchTargets = () => {
      const extraDirs = resolveConfiguredRouteDirs(paths.worktreeRoot, appDir).map((d) => d.dir);
      return [
        ...new Set([
          join(appDir, "routes"),
          ...extraDirs,
          routesTsPath,
          join(appDir, "layout.tsx"),
          join(appDir, "components"),
          join(appDir, "web"),
          join(appDir, "lib"),
          join(appDir, "styles"),
          join(appDir, "app"),
          join(appDir, "src", "app"),
          join(paths.worktreeRoot, "packages", "backend", "convex"),
        ]),
      ].filter((d) => existsSync(d));
    };
    const scheduleWatchSync = () => {
      if (closed) return;
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        watchTimer = null;
        if (closed) return;
        syncWatchers();
        const targets = ["web-desktop", "web-mobile"];
        void triggerSync({ targets, themes: [activeTheme], sessionId: activeSessionId }).catch(
          () => {},
        );
        if (sandboxManager.getStatus().mobileUnlocked) {
          prewarmAllMobile(activeTheme, viewTargetContext);
        }
      }, 450);
      watchTimer.unref();
    };
    const syncWatchers = () => {
      if (closed) return;
      const desired = new Set(resolveWatchTargets());
      for (const [d, w] of watcherMap.entries()) {
        if (!desired.has(d)) {
          try {
            w.close();
          } catch {
            /* ignore */
          }
          watcherMap.delete(d);
        }
      }
      for (const d of desired) {
        if (watcherMap.has(d)) continue;
        try {
          const isDir = statSync(d).isDirectory();
          const w = watch(d, isDir ? { recursive: true } : undefined, (_ev, file) => {
            if (file && /(node_modules|_generated|\.disposabl)/.test(String(file))) return;
            scheduleWatchSync();
          });
          w.on("error", () => {
            watcherMap.delete(d);
          });
          watcherMap.set(d, w);
        } catch {
          /* ignore unsupported recursive watch */
        }
      }
    };
    syncWatchers();
  }

  let cookieName = "canvas_token";
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
      validateRequest(req, url, { isLoopbackBind, authToken, cookieName });
      const p = url.pathname;
      const method = req.method || "GET";

      if (p === "/" && method === "GET") {
        const snap = currentSnapshot();
        const html = renderHtmlWithTheme(htmlTemplate, {
          appName: snap.appName,
          themeCss: snap.themeCss,
          authToken,
        });
        const buf = Buffer.from(html, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": buf.byteLength,
          "Cache-Control": "no-store",
          "Set-Cookie": `${cookieName}=${authToken}; HttpOnly; SameSite=Strict; Path=/`,
          ...SECURITY_HEADERS,
        });
        return res.end(buf);
      }

      if (p === "/api/health" && method === "GET") {
        return sendJson(res, 200, { ok: true, appId: paths.appId, pid: process.pid });
      }

      if (p === "/api/state" && method === "GET") {
        const snapshot = currentSnapshot();
        const sandbox = sandboxManager.getStatus();
        if (!sandbox.localSandbox && sandbox.signedIn) {
          // Non-blocking periodic balance refresh (rate-limited by sandboxManager's 15s cache)
          void sandboxManager.checkBalance().catch(() => {});
        }
        return sendJson(res, 200, {
          snapshot,
          comments: readComments(paths),
          sandbox,
          view: viewState,
          viewEvents: viewLog,
          devUrl: getDevUrl(),
          syncing,
          syncingTargets: getSyncingTargets(),
          syncError,
        });
      }

      if (p === "/api/app-icon" && method === "GET") {
        const iconTheme = url.searchParams.get("theme") === "light" ? "light" : "dark";
        const found = resolveAppIconFile(paths.worktreeRoot, appDir, iconTheme);
        if (!found) return sendJson(res, 404, { error: "App icon not configured" });
        const buf = readFileSync(found.filePath);
        res.writeHead(200, {
          "Content-Type": found.contentType,
          "Content-Length": buf.byteLength,
          "Cache-Control": "private, max-age=300",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          ...SECURITY_HEADERS,
        });
        return res.end(buf);
      }

      if (p.startsWith("/api/objects/") && method === "GET") {
        let fileName;
        try {
          fileName = decodeURIComponent(p.slice("/api/objects/".length));
        } catch {
          return sendJson(res, 400, { error: "Invalid object path" });
        }
        if (!SAFE_FILE_RE.test(fileName))
          return sendJson(res, 400, { error: "Invalid object path" });
        const full = join(paths.objectsDir, fileName);
        if (!existsSync(full)) return sendJson(res, 404, { error: "Object not found" });
        const buf = readFileSync(full);
        res.writeHead(200, {
          "Content-Type": fileName.endsWith(".png")
            ? "image/png"
            : "application/json; charset=utf-8",
          "Content-Length": buf.byteLength,
          "Cache-Control": "public, max-age=31536000, immutable",
          ...SECURITY_HEADERS,
        });
        return res.end(buf);
      }

      if (p === "/api/sync" && method === "POST") {
        const body = await readJsonBody(req);
        let routes;
        if (Array.isArray(body.routes) && body.routes.length > 0) {
          try {
            routes = body.routes.map((r) => normalizeRoutePath(r));
          } catch (err) {
            return sendJson(res, 400, {
              error: err instanceof Error ? err.message : "Invalid route in routes array.",
            });
          }
          for (const r of routes) extraRoutes.add(r);
        }
        const requestedTheme =
          body.theme === "light" || body.theme === "dark"
            ? body.theme
            : Array.isArray(body.themes) &&
                (body.themes[0] === "light" || body.themes[0] === "dark")
              ? body.themes[0]
              : null;
        if (requestedTheme) activeTheme = requestedTheme;
        if (body.sessionId === SIGNED_IN_SESSION_ID || body.sessionId === DEFAULT_SESSION_ID) {
          activeSessionId = body.sessionId;
        }
        const snap = body.all
          ? await (async () => {
              const webSnap = await triggerSync({
                fresh: Boolean(body.fresh),
                routes,
                targets: ["web-desktop", "web-mobile"],
                themes: Array.isArray(body.themes)
                  ? body.themes
                  : requestedTheme
                    ? [requestedTheme]
                    : [activeTheme],
                sessionId: activeSessionId,
              });
              if (sandboxManager.getStatus().mobileUnlocked) {
                prewarmAllMobile(requestedTheme || activeTheme, viewTargetContext, null, {
                  fresh: Boolean(body.fresh),
                });
              }
              return webSnap;
            })()
          : await triggerSync({
              fresh: Boolean(body.fresh),
              routes,
              targets: Array.isArray(body.targets) ? body.targets : undefined,
              themes: Array.isArray(body.themes)
                ? body.themes
                : requestedTheme
                  ? [requestedTheme]
                  : undefined,
              orientations: Array.isArray(body.orientations) ? body.orientations : undefined,
              sessionId: activeSessionId,
            });
        return sendJson(res, 200, {
          ok: true,
          snapshot: snap,
          sandbox: sandboxManager.getStatus(),
        });
      }

      if (p === "/api/view" && method === "POST") {
        const body = await readJsonBody(req);
        let nextTarget = null;
        let effectiveTarget = viewTargetContext;
        if (body.target !== undefined) {
          if (body.target !== "all" && !TARGET_SPECS[body.target]) {
            return sendJson(res, 400, { error: `Unknown target "${body.target}".` });
          }
          nextTarget = body.target;
          effectiveTarget = body.target;
        }
        let nextTheme = null;
        if (body.theme !== undefined) {
          if (body.theme !== "light" && body.theme !== "dark") {
            return sendJson(res, 400, { error: `Invalid theme "${body.theme}".` });
          }
          nextTheme = body.theme;
        }
        let nextOrientation = null;
        if (body.orientation !== undefined) {
          const allowed = TARGET_SPECS[effectiveTarget]?.orientations ?? [];
          if (!allowed.includes(body.orientation)) {
            return sendJson(res, 400, {
              error: `Invalid orientation "${body.orientation}" for ${effectiveTarget}.`,
            });
          }
          nextOrientation = body.orientation;
        } else if (nextTarget && nextTarget !== "all" && nextTarget !== viewTargetContext) {
          nextOrientation = TARGET_SPECS[nextTarget].orientations[0];
        }
        let nextSessionId = null;
        if (body.sessionId !== undefined) {
          if (body.sessionId !== DEFAULT_SESSION_ID && body.sessionId !== SIGNED_IN_SESSION_ID) {
            return sendJson(res, 400, { error: `Invalid sessionId "${body.sessionId}".` });
          }
          nextSessionId = body.sessionId;
        }
        let nextTool = null;
        if (body.tool !== undefined) {
          if (body.tool !== "browse" && body.tool !== "comment") {
            return sendJson(res, 400, { error: `Invalid tool "${body.tool}".` });
          }
          nextTool = body.tool;
        }
        let nextRoute = null;
        if (body.route !== undefined && body.route !== null && body.route !== "") {
          try {
            nextRoute = normalizeRoutePath(body.route);
          } catch (err) {
            return sendJson(res, 400, {
              error: err instanceof Error ? err.message : "Invalid route.",
            });
          }
        }
        let nextLive = null;
        if (body.live !== undefined) {
          if (body.live !== null && typeof body.live !== "boolean") {
            return sendJson(res, 400, { error: "Invalid `live` flag; expected boolean or null." });
          }
          nextLive = body.live;
        }
        // Commit all validated changes atomically after every field passes validation
        viewTargetContext = effectiveTarget;
        if (nextTheme) activeTheme = nextTheme;
        if (nextSessionId) activeSessionId = nextSessionId;
        if (nextRoute) extraRoutes.add(nextRoute);
        viewState.seq += 1;
        viewState.target = nextTarget;
        viewState.theme = nextTheme;
        viewState.orientation = nextOrientation;
        viewState.sessionId = nextSessionId;
        viewState.tool = nextTool;
        viewState.route = nextRoute;
        viewState.live = nextLive;
        viewLog.push({ ...viewState });
        if (viewLog.length > 32) viewLog.shift();
        return sendJson(res, 200, { ok: true, view: viewState });
      }

      if (p === "/api/interact" && method === "POST") {
        const body = await readJsonBody(req);
        try {
          const result = await runCanvasInteract(paths, {
            route: body.route,
            navigateRoute: Boolean(body.navigateRoute),
            target: body.target,
            theme: body.theme,
            orientation: body.orientation,
            sessionId: body.sessionId,
            steps: body.steps,
            preserveSession: Boolean(body.preserveSession),
            connectSandbox: Boolean(body.connectSandbox),
            devPort: opts.devPort,
            devUrl: opts.devUrl,
            warmRuntime,
            sandboxManager,
            withMobileLock,
            signal: shutdownController.signal,
          });
          return sendJson(res, 200, result);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isClientErr =
            /^(Unknown|Invalid|Unsupported|Too many|Step |`steps`|Refusing|Signed-in session)/.test(
              msg,
            );
          return sendJson(res, isClientErr ? 400 : 500, { ok: false, error: msg });
        } finally {
          if (!closed && sandboxManager.getStatus().connected) holdSandboxLease();
        }
      }

      if (p === "/api/sandbox/status" && method === "GET") {
        const wantRefresh = url.searchParams.get("refresh") === "1";
        const wantCheck = url.searchParams.get("check") === "1";
        const preferredTarget = url.searchParams.get("target") || null;
        const preferredOrientation = url.searchParams.get("orientation") || null;
        const reqTheme = url.searchParams.get("theme");
        if (reqTheme === "light" || reqTheme === "dark") activeTheme = reqTheme;
        if (wantCheck && !sandboxManager.getStatus().connected) {
          const localDevPort =
            opts.devPort || warmRuntime.getDevPort() || (await ensureDevPort().catch(() => null));
          const st = await sandboxManager.checkRunning({ localDevPort });
          if (wantRefresh) await sandboxManager.checkBalance({ force: true });
          if (st.connected) holdSandboxLease();
          if (st.mobileUnlocked) {
            prewarmAllMobile(activeTheme, preferredTarget, preferredOrientation);
          }
          return sendJson(res, 200, { sandbox: sandboxManager.getStatus() });
        }
        if (
          wantRefresh ||
          (!sandboxManager.isLocalSandbox() && sandboxManager.getStatus().signedIn)
        ) {
          await sandboxManager.checkBalance({ force: wantRefresh });
        }
        return sendJson(res, 200, { sandbox: sandboxManager.getStatus() });
      }

      if (p === "/api/sandbox/connect" && method === "POST") {
        const body = await readJsonBody(req);
        if (body.theme === "light" || body.theme === "dark") activeTheme = body.theme;
        const preferredTarget = typeof body.target === "string" ? body.target : null;
        const preferredOrientation = typeof body.orientation === "string" ? body.orientation : null;
        try {
          const localDevPort = await ensureDevPort();
          const sandbox = await sandboxManager.connect({
            localDevPort,
            allowLogin: body.allowLogin !== false,
          });
          if (sandbox.connected) holdSandboxLease();
          if (sandbox.mobileUnlocked) {
            prewarmAllMobile(activeTheme, preferredTarget, preferredOrientation);
          }
          return sendJson(res, 200, { ok: true, sandbox });
        } catch (err) {
          releaseSandboxLease();
          return sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            sandbox: sandboxManager.getStatus(),
          });
        }
      }

      if (p === "/api/sandbox/disconnect" && method === "POST") {
        sandboxManager.disconnect();
        releaseSandboxLease();
        return sendJson(res, 200, { ok: true, sandbox: sandboxManager.getStatus() });
      }

      if (p === "/api/dev-server/ensure" && method === "POST") {
        const body = await readJsonBody(req);
        const targetId = typeof body.target === "string" ? body.target : "web-desktop";
        const localDevPort = await ensureDevPort();
        const devUrl = getDevUrl() || `http://127.0.0.1:${localDevPort}`;
        const live = await resolveInteractiveTargetUrl({
          target: targetId,
          orientation: typeof body.orientation === "string" ? body.orientation : "portrait",
          devUrl,
          devPort: localDevPort,
          sandboxStatus: sandboxManager.getStatus(),
          sandboxBrowserUrl: sandboxManager.getBrowserUrl(),
        });
        if (live.interactive || live.kind === "remote-sandbox") setLiveLease(true, targetId);
        return sendJson(res, 200, {
          ok: true,
          devUrl,
          liveKind: live.kind,
          interactive: live.interactive,
          liveUrl: live.url,
        });
      }

      if (p === "/api/live" && method === "POST") {
        const body = await readJsonBody(req);
        setLiveLease(Boolean(body.active), typeof body.target === "string" ? body.target : null);
        return sendJson(res, 200, { ok: true });
      }

      if (p === "/api/session/login" && method === "POST") {
        const body = await readJsonBody(req);
        if (
          body.loginPath !== undefined &&
          (typeof body.loginPath !== "string" || !/^\/(?!\/)/.test(body.loginPath))
        ) {
          return sendJson(res, 400, {
            error: "Invalid loginPath; expected a relative path starting with /.",
          });
        }
        const auto = await ensureAutoSignedInSession(
          paths,
          getDevUrl() || "http://127.0.0.1:3000",
          { force: Boolean(body.force), appDir },
        );
        if (!auto.ok) {
          const status = auto.code === "non-dev" || auto.code === "missing-env" ? 400 : 422;
          return sendJson(res, status, {
            ok: false,
            error: auto.reason,
            code: auto.code,
          });
        }
        return sendJson(res, 200, {
          ok: true,
          method: "auto",
          provisioned: auto.provisioned,
          session: {
            id: SIGNED_IN_SESSION_ID,
            hasSession: auto.session.hasSession,
            email: auto.session.meta?.email ?? null,
            fingerprint: auto.session.fingerprint,
          },
        });
      }

      if (p === "/api/session" && method === "DELETE") {
        clearSignedInSession(paths);
        return sendJson(res, 200, { ok: true });
      }

      if (p === "/api/comments" && method === "GET") {
        const openOnly = url.searchParams.get("open") === "1";
        const all = readComments(paths);
        return sendJson(res, 200, {
          comments: openOnly ? all.filter((c) => c.status !== "resolved") : all,
        });
      }

      if (p === "/api/comments/prompt" && method === "GET") {
        const openOnly = url.searchParams.get("all") !== "1";
        const snap = currentSnapshot();
        return sendJson(res, 200, {
          prompt: formatCommentsPrompt(readComments(paths), { appName: snap.appName, openOnly }),
        });
      }

      if (p === "/api/comments" && method === "POST") {
        const body = await readJsonBody(req);
        const comment = addComment(paths, body);
        return sendJson(res, 201, { comment, comments: readComments(paths) });
      }

      const cm = /^\/api\/comments\/([a-zA-Z0-9_-]+)$/.exec(p);
      if (cm && method === "PATCH") {
        const updated = updateComment(paths, cm[1], await readJsonBody(req));
        if (!updated) return sendJson(res, 404, { error: "Comment not found" });
        return sendJson(res, 200, { comment: updated, comments: readComments(paths) });
      }
      if (cm && method === "DELETE") {
        if (!deleteComment(paths, cm[1])) return sendJson(res, 404, { error: "Comment not found" });
        return sendJson(res, 200, { ok: true, comments: readComments(paths) });
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const extraHeaders = status === 413 ? { Connection: "close" } : {};
      return sendJson(
        res,
        status,
        { error: err instanceof Error ? err.message : String(err) },
        extraHeaders,
      );
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, bindHost, resolve);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  cookieName = `canvas_token_${actualPort}`;
  const serverUrl = `http://${bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost}:${actualPort}`;
  writeInstance(paths, {
    pid: process.pid,
    port: actualPort,
    url: serverUrl,
    appId: paths.appId,
    devPort: opts.devPort ?? null,
    devUrl: opts.devUrl ?? null,
    ...(authToken ? { authToken } : {}),
  });

  // Startup: passively check if a Disposabl sandbox is ALREADY running (free, never boots),
  // capture Web immediately, and automatically prewarm ALL unlocked mobile devices in the background.
  if (!opts.noSync) {
    void (async () => {
      const localDevPort = opts.devPort || null;
      if (!sandboxManager.isLocalSandbox()) {
        const st = await sandboxManager.checkRunning({ localDevPort }).catch(() => null);
        if (closed) return;
        if (st?.connected) holdSandboxLease();
      }
      if (closed) return;
      await triggerSync({
        background: true,
        targets: ["web-desktop", "web-mobile"],
        themes: [activeTheme],
      }).catch(() => {});
      if (closed) return;
      if (sandboxManager.getStatus().mobileUnlocked) {
        prewarmAllMobile(activeTheme);
      }
    })();
  }

  let closePromise = null;
  const close = () => {
    if (closePromise) return closePromise;
    closed = true;
    closePromise = (async () => {
      shutdownController.abort();
      if (watchTimer) clearTimeout(watchTimer);
      for (const w of watcherMap.values()) w.close();
      watcherMap.clear();
      sandboxManager.disconnect();
      releaseSandboxLease();
      setLiveLease(false);
      while (syncQueue.length) syncQueue.shift().resolve(currentSnapshot());
      await activeSyncPromise?.catch(() => {});
      await mobileQueue.catch(() => {});
      await warmRuntime.close().catch(() => {});
      if (readInstance(paths)?.pid === process.pid) clearInstance(paths);
      server.closeAllConnections?.();
      await new Promise((r) => server.close(() => r()));
    })();
    return closePromise;
  };

  return { server, port: actualPort, url: serverUrl, authToken, close };
}
