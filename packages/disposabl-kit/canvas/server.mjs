import { execFileSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync, watch } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildLiveSnapshot,
  captureSessionLogin,
  createWarmCaptureRuntime,
  loadWorktreeDevEnv,
  resolveInteractiveTargetUrl,
  resolveSourceKey,
  runCanvasSync,
} from "./capture.mjs";
import { findAppDir } from "./planner.mjs";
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
  const safeTheme = String(themeCss || "").replaceAll("</style", "<\\/style");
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

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.byteLength,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.byteLength;
      if (size > maxBytes) return reject(new HttpError(413, "Request body too large"));
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, "Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), "utf8");
  const b = Buffer.from(String(expected), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function validateRequest(req, url, { isLoopbackBind, authToken }) {
  const host = String(req.headers.host || "").trim();
  const hostName = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  if (isLoopbackBind) {
    if (!host || !LOOPBACK_HOSTS.has(hostName)) {
      throw new HttpError(403, "Forbidden Host header");
    }
  } else if (authToken) {
    const authHdr = String(req.headers.authorization || "");
    const bearer = authHdr.toLowerCase().startsWith("bearer ") ? authHdr.slice(7).trim() : "";
    const provided = req.headers["x-canvas-token"] || bearer || url.searchParams.get("token") || "";
    if (!tokenMatches(provided, authToken)) {
      throw new HttpError(401, "Missing or invalid Canvas access token");
    }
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
    if (parsed.host !== host && !(isLoopbackBind && LOOPBACK_HOSTS.has(parsed.hostname))) {
      throw new HttpError(403, "Cross-origin requests are blocked");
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
  const releaseSandboxLease = () => {
    const rel = sandboxLeaseRelease;
    sandboxLeaseRelease = null;
    rel?.();
  };
  const holdSandboxLease = () => {
    if (!sandboxLeaseRelease) sandboxLeaseRelease = warmRuntime.holdLease();
  };
  const setLiveLease = (active) => {
    if (active) {
      if (!liveLeaseRelease) liveLeaseRelease = warmRuntime.holdLease();
    } else {
      const rel = liveLeaseRelease;
      liveLeaseRelease = null;
      rel?.();
    }
  };

  const sandboxManager = createSandboxManager(opts.env ?? process.env, {
    onDisconnect: () => releaseSandboxLease(),
  });
  // Always bind loopback by default (even in sandboxes, where authenticated proxies forward to 127.0.0.1).
  // If explicitly bound to a non-loopback host, enforce a per-instance bearer token on every route.
  const bindHost = opts.host || "127.0.0.1";
  const isLoopbackBind = LOOPBACK_HOSTS.has(bindHost);
  const authToken = isLoopbackBind ? null : opts.authToken || randomBytes(24).toString("hex");
  const port =
    opts.port !== undefined
      ? Number(opts.port)
      : await pickAvailablePort(deterministicCanvasPort(paths.worktreeRoot, paths.appId), bindHost);

  const shutdownController = new AbortController();
  const htmlTemplate = loadBoardHtmlTemplate(paths, appDir);

  let syncing = false;
  let syncError = null;
  let activeSyncPromise = null;
  const syncQueue = [];
  let lastSnapshot = null;
  let lastSyncedAt = null;
  let closed = false;
  let activeTheme = "dark";
  let activeSessionId = DEFAULT_SESSION_ID;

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
      warnings: lastSnapshot?.warnings ?? [],
    });
    lastSnapshot = snap;
    return snap;
  };

  const drainSyncQueue = () => {
    if (activeSyncPromise || closed || syncQueue.length === 0) return;
    const item = syncQueue.shift();
    syncing = true;
    syncError = null;
    activeSyncPromise = (async () => {
      try {
        const snap = await runCanvasSync(paths, {
          devPort: opts.devPort,
          devUrl: opts.devUrl,
          warmRuntime,
          sandboxManager,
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
        activeSyncPromise = null;
        if (syncQueue.length === 0 || closed) syncing = false;
        drainSyncQueue();
      }
    })();
  };

  const triggerSync = (syncOpts = {}) => {
    if (closed) return Promise.resolve(currentSnapshot());
    const key = JSON.stringify({
      fresh: Boolean(syncOpts.fresh),
      targets: syncOpts.targets ?? null,
      themes: syncOpts.themes ?? null,
      orientations: syncOpts.orientations ?? null,
      sessionId: syncOpts.sessionId ?? null,
    });
    const existing = syncQueue.find((q) => q.key === key);
    if (existing) return existing.promise;
    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    syncQueue.push({ key, syncOpts, promise, resolve: resolveFn, reject: rejectFn });
    drainSyncQueue();
    return promise;
  };

  const prewarmAllMobile = (theme = activeTheme) => {
    if (closed || !sandboxManager.getStatus().mobileUnlocked) return;
    const snap = currentSnapshot();
    const nativeTargets = snap.targets
      .filter((t) => t.engine === "peach" && !t.locked)
      .map((t) => t.id);
    if (!nativeTargets.length) return;
    void triggerSync({
      targets: nativeTargets,
      themes: [theme],
      sessionId: DEFAULT_SESSION_ID,
    }).catch(() => {});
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
  const watchers = [];
  let watchTimer = null;
  if (opts.watch !== false) {
    const dirs = [
      join(appDir, "routes"),
      join(appDir, "routes.ts"),
      join(appDir, "layout.tsx"),
      join(appDir, "components"),
      join(appDir, "web"),
      join(appDir, "lib"),
      join(appDir, "styles"),
      join(appDir, "app"),
      join(appDir, "src", "app"),
      join(paths.worktreeRoot, "packages", "backend", "convex"),
    ].filter((d) => existsSync(d));
    const scheduleWatchSync = () => {
      if (closed) return;
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        watchTimer = null;
        if (closed) return;
        const targets = ["web-desktop", "web-mobile"];
        if (sandboxManager.getStatus().mobileUnlocked) {
          for (const t of currentSnapshot().targets) {
            if (t.engine === "peach" && !t.locked) targets.push(t.id);
          }
        }
        void triggerSync({ targets, themes: [activeTheme], sessionId: activeSessionId }).catch(
          () => {},
        );
      }, 450);
      watchTimer.unref();
    };
    for (const d of dirs) {
      try {
        const isDir = statSync(d).isDirectory();
        const w = watch(d, isDir ? { recursive: true } : undefined, (_ev, file) => {
          if (file && /(node_modules|_generated|\.disposabl)/.test(String(file))) return;
          scheduleWatchSync();
        });
        w.on("error", () => {});
        watchers.push(w);
      } catch {
        /* ignore unsupported recursive watch */
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
      validateRequest(req, url, { isLoopbackBind, authToken });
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
        });
        return res.end(buf);
      }

      if (p === "/api/health" && method === "GET") {
        return sendJson(res, 200, { ok: true, appId: paths.appId, pid: process.pid });
      }

      if (p === "/api/state" && method === "GET") {
        const snapshot = currentSnapshot();
        return sendJson(res, 200, {
          snapshot,
          comments: readComments(paths),
          sandbox: sandboxManager.getStatus(),
          devUrl: getDevUrl(),
          syncing,
          syncError,
        });
      }

      if (p.startsWith("/api/objects/") && method === "GET") {
        const fileName = decodeURIComponent(p.slice("/api/objects/".length));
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
        });
        return res.end(buf);
      }

      if (p === "/api/sync" && method === "POST") {
        const body = await readJsonBody(req);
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
        const snap = await triggerSync({
          fresh: Boolean(body.fresh),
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

      if (p === "/api/sandbox/status" && method === "GET") {
        if (url.searchParams.get("check") === "1" && !sandboxManager.getStatus().connected) {
          const localDevPort =
            opts.devPort || warmRuntime.getDevPort() || (await ensureDevPort().catch(() => null));
          const st = await sandboxManager.checkRunning({ localDevPort });
          if (st.connected) holdSandboxLease();
          if (st.mobileUnlocked) prewarmAllMobile(activeTheme);
          return sendJson(res, 200, { sandbox: st });
        }
        return sendJson(res, 200, { sandbox: sandboxManager.getStatus() });
      }

      if (p === "/api/sandbox/connect" && method === "POST") {
        const body = await readJsonBody(req);
        if (body.theme === "light" || body.theme === "dark") activeTheme = body.theme;
        try {
          const localDevPort = await ensureDevPort();
          const sandbox = await sandboxManager.connect({
            localDevPort,
            allowLogin: body.allowLogin !== false,
          });
          if (sandbox.connected) holdSandboxLease();
          if (sandbox.mobileUnlocked) prewarmAllMobile(activeTheme);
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
        const localDevPort = await ensureDevPort();
        const devUrl = getDevUrl() || `http://127.0.0.1:${localDevPort}`;
        const live = await resolveInteractiveTargetUrl({
          target: typeof body.target === "string" ? body.target : "web-desktop",
          orientation: typeof body.orientation === "string" ? body.orientation : "portrait",
          devUrl,
          devPort: localDevPort,
          sandboxStatus: sandboxManager.getStatus(),
        });
        if (live.interactive) setLiveLease(true);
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
        setLiveLease(Boolean(body.active));
        return sendJson(res, 200, { ok: true });
      }

      if (p === "/api/session/login" && method === "POST") {
        const body = await readJsonBody(req);
        const snap = await captureSessionLogin(paths, {
          devPort: opts.devPort,
          devUrl: opts.devUrl,
          warmRuntime,
          loginPath: typeof body.loginPath === "string" ? body.loginPath : "/sign-in",
          signal: shutdownController.signal,
        });
        return sendJson(res, 200, { ok: true, session: snap });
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
      return sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, bindHost, resolve);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const serverUrl = `http://${bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost}:${actualPort}`;
  writeInstance(paths, {
    pid: process.pid,
    port: actualPort,
    url: serverUrl,
    appId: paths.appId,
    devPort: opts.devPort ?? null,
    ...(authToken ? { authToken } : {}),
  });

  // Startup: passively check if a Disposabl sandbox is ALREADY running (free, never boots) & initial Web capture
  if (!opts.noSync) {
    void (async () => {
      const localDevPort = opts.devPort || null;
      if (localDevPort && !sandboxManager.isLocalSandbox()) {
        const st = await sandboxManager.checkRunning({ localDevPort }).catch(() => null);
        if (st?.connected) holdSandboxLease();
        if (st?.mobileUnlocked) prewarmAllMobile(activeTheme);
      }
      await triggerSync({ targets: ["web-desktop", "web-mobile"], themes: [activeTheme] }).catch(
        () => {},
      );
    })();
  }

  const close = async () => {
    if (closed) return;
    closed = true;
    shutdownController.abort();
    if (watchTimer) clearTimeout(watchTimer);
    for (const w of watchers) w.close();
    sandboxManager.disconnect();
    releaseSandboxLease();
    setLiveLease(false);
    while (syncQueue.length) syncQueue.shift().resolve(currentSnapshot());
    await activeSyncPromise?.catch(() => {});
    await warmRuntime.close().catch(() => {});
    clearInstance(paths);
    await new Promise((r) => server.close(() => r()));
  };

  return { server, port: actualPort, url: serverUrl, authToken, close };
}
