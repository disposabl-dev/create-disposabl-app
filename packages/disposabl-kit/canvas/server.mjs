import { execFileSync } from "node:child_process";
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
import { findAppDir, TARGET_SPECS } from "./planner.mjs";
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
  SIGNED_IN_SESSION_ID,
  updateComment,
  writeInstance,
} from "./store.mjs";

const CANVAS_DIR = dirname(fileURLToPath(import.meta.url));
const DIST_HTML = join(CANVAS_DIR, "dist", "index.html");
const UI_ENTRY = join(CANVAS_DIR, "ui", "App.tsx");
const BUILD_SCRIPT = join(CANVAS_DIR, "..", "scripts", "build-canvas-ui.ts");
const SAFE_FILE_RE = /^[a-f0-9]{16,64}\.(png|json)$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function loadBoardHtmlTemplate() {
  const needsBuild =
    !existsSync(DIST_HTML) ||
    (existsSync(UI_ENTRY) &&
      existsSync(BUILD_SCRIPT) &&
      statSync(UI_ENTRY).mtimeMs > statSync(DIST_HTML).mtimeMs);
  if (needsBuild && existsSync(BUILD_SCRIPT)) {
    execFileSync("bun", [BUILD_SCRIPT], { stdio: "pipe" });
  }
  if (!existsSync(DIST_HTML)) {
    throw new Error(`Canvas UI bundle not found at ${DIST_HTML}. Run \`bun run build:canvas\`.`);
  }
  return readFileSync(DIST_HTML, "utf8");
}

function renderHtmlWithTheme(template, { appName, themeCss }) {
  const safeTheme = String(themeCss || "").replaceAll("</style", "<\\/style");
  const title = `${String(appName || "App").replace(/[<>&"]/g, "")} · Disposabl Canvas`;
  return template
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace(
      "</head>",
      `${safeTheme ? `<style id="canvas-app-theme">${safeTheme}</style>\n` : ""}</head>`,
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

function validateRequest(req, isLoopbackBind) {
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
  const sandboxManager = createSandboxManager(opts.env ?? process.env);
  const bindHost = opts.host || (sandboxManager.isRemoteSandboxHost() ? "0.0.0.0" : "127.0.0.1");
  const isLoopbackBind = LOOPBACK_HOSTS.has(bindHost);
  const port =
    opts.port !== undefined
      ? Number(opts.port)
      : await pickAvailablePort(deterministicCanvasPort(paths.worktreeRoot, paths.appId), bindHost);

  const warmRuntime = createWarmCaptureRuntime();
  const shutdownController = new AbortController();
  const htmlTemplate = loadBoardHtmlTemplate();

  let syncing = false;
  let syncError = null;
  let syncPromise = null;
  let queuedSyncOpts = null;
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

  const triggerSync = (syncOpts = {}, { requeueIfRunning = false } = {}) => {
    if (closed) return Promise.resolve(currentSnapshot());
    if (syncPromise) {
      if (requeueIfRunning) queuedSyncOpts = { ...(queuedSyncOpts || {}), ...syncOpts };
      return syncPromise;
    }
    syncing = true;
    syncError = null;
    syncPromise = (async () => {
      try {
        const snap = await runCanvasSync(paths, {
          devPort: opts.devPort,
          devUrl: opts.devUrl,
          warmRuntime,
          sandboxManager,
          signal: shutdownController.signal,
          ...syncOpts,
        });
        lastSnapshot = snap;
        lastSyncedAt = snap.syncedAt || new Date().toISOString();
        return snap;
      } catch (err) {
        syncError = err instanceof Error ? err.message : String(err);
        throw err;
      } finally {
        syncing = false;
        syncPromise = null;
        if (queuedSyncOpts && !closed) {
          const next = queuedSyncOpts;
          queuedSyncOpts = null;
          void triggerSync(next).catch(() => {});
        }
      }
    })();
    return syncPromise;
  };

  const prewarmAllMobile = (theme = activeTheme) => {
    if (closed || !sandboxManager.getStatus().mobileUnlocked) return;
    const snap = currentSnapshot();
    const nativeTargets = snap.targets
      .filter((t) => t.engine === "peach" && !t.locked)
      .map((t) => t.id);
    if (!nativeTargets.length) return;
    void triggerSync(
      {
        targets: nativeTargets,
        themes: [theme],
        sessionId: DEFAULT_SESSION_ID,
      },
      { requeueIfRunning: true },
    ).catch(() => {});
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

  // Watch source directories for automatic live recapture
  const watchers = [];
  let watchTimer = null;
  if (opts.watch !== false) {
    const dirs = [
      join(appDir, "routes"),
      join(appDir, "components"),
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
        void triggerSync(
          { targets, themes: [activeTheme], sessionId: activeSessionId },
          { requeueIfRunning: true },
        ).catch(() => {});
      }, 450);
      watchTimer.unref();
    };
    for (const d of dirs) {
      try {
        const w = watch(d, { recursive: true }, (_ev, file) => {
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
      validateRequest(req, isLoopbackBind);
      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
      const p = url.pathname;
      const method = req.method || "GET";

      if (p === "/" && method === "GET") {
        const snap = currentSnapshot();
        const html = renderHtmlWithTheme(htmlTemplate, {
          appName: snap.appName,
          themeCss: snap.themeCss,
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
        if (body.theme === "light" || body.theme === "dark") activeTheme = body.theme;
        if (body.sessionId === SIGNED_IN_SESSION_ID || body.sessionId === DEFAULT_SESSION_ID) {
          activeSessionId = body.sessionId;
        }
        const snap = await triggerSync({
          fresh: Boolean(body.fresh),
          targets: Array.isArray(body.targets) ? body.targets : undefined,
          themes: Array.isArray(body.themes) ? body.themes : body.theme ? [body.theme] : undefined,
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
          if (sandbox.mobileUnlocked) prewarmAllMobile(activeTheme);
          return sendJson(res, 200, { ok: true, sandbox });
        } catch (err) {
          return sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            sandbox: sandboxManager.getStatus(),
          });
        }
      }

      if (p === "/api/sandbox/disconnect" && method === "POST") {
        sandboxManager.disconnect();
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
        return sendJson(res, 200, {
          ok: true,
          devUrl,
          liveKind: live.kind,
          interactive: live.interactive,
          liveUrl: live.url,
        });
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
  });

  // Startup: passively check if a Disposabl sandbox is ALREADY running (free, never boots) & initial Web capture
  if (!opts.noSync) {
    void (async () => {
      const localDevPort = opts.devPort || null;
      if (localDevPort && !sandboxManager.isLocalSandbox()) {
        const st = await sandboxManager.checkRunning({ localDevPort }).catch(() => null);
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
    await syncPromise?.catch(() => {});
    await warmRuntime.close().catch(() => {});
    clearInstance(paths);
    await new Promise((r) => server.close(() => r()));
  };

  return { server, port: actualPort, url: serverUrl, close };
}
