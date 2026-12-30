import { existsSync, readFileSync, statSync, watch } from "node:fs";
import http from "node:http";
import { extname, join, resolve } from "node:path";
import { renderBoardHtml } from "./board-html.mjs";
import {
  buildLiveSnapshot,
  captureSessionLogin,
  createWarmCaptureRuntime,
  listCanvasSessions,
  loadWorktreeDevEnv,
  resolveInteractiveTargetUrl,
  resolveSourceKey,
  runCanvasSync,
} from "./capture.mjs";
import {
  extractAppDesignTokens,
  findAppDir,
  readDisposablConfig,
  resolveAppIconPath,
  TARGET_SPECS,
} from "./planner.mjs";
import { createSandboxManager } from "./sandbox.mjs";
import {
  addComment,
  clearInstance,
  DEFAULT_SESSION_ID,
  DEFAULT_SIGNED_IN_SESSION_ID,
  deleteComment,
  deleteFlow,
  deleteSession,
  ensureCanvasDirs,
  formatCommentsPrompt,
  isValidSessionId,
  makeVariantKey,
  readComments,
  readFlows,
  sanitizeSessionId,
  updateCommentStatus,
  upsertFlowStep,
  upsertSession,
  writeInstance,
  writeObjectBlob,
} from "./store.mjs";

const OBJECT_NAME_RE = /^[a-f0-9]{64}\.(png|webp|json)$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        rejectBody(new HttpError(413, "Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolveBody({});
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        rejectBody(new HttpError(400, "Invalid JSON body"));
      }
    });
    req.on("error", rejectBody);
  });
}

function readPngDims(pngBuf, dpr = 1, fallbackW = 1440, fallbackH = 900) {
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

const WATCH_IGNORE_RE =
  /(^|[/\\])(\.git|node_modules|\.disposabl|\.one|dist|\.turbo|_generated)([/\\]|$)|(\.tmp|\.swp|~)$/i;
const ROOT_WATCH_FILES = new Set([
  "disposabl.json",
  "routes.ts",
  "one.config.ts",
  "package.json",
  "CHANGELOG.md",
]);

function startWorkspaceWatcher(paths, appDir, { debounceMs = 450, onChange }) {
  const watchers = [];
  const watchedDirs = new Set();
  let timer = null;
  let lastChangeAt = null;
  let changeCount = 0;

  const schedule = (relPath) => {
    if (relPath && WATCH_IGNORE_RE.test(relPath)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      lastChangeAt = new Date().toISOString();
      changeCount++;
      onChange?.({ file: relPath || null, changedAt: lastChangeAt, changeCount });
    }, debounceMs);
    timer.unref?.();
  };

  const watchDir = (dir, { recursive = true, onlyFiles = null } = {}) => {
    const full = resolve(dir);
    if (watchedDirs.has(full) || !existsSync(full)) return;
    try {
      if (!statSync(full).isDirectory()) return;
    } catch {
      return;
    }
    const handler = (_event, filename) => {
      const name = filename ? String(filename) : "";
      if (onlyFiles) {
        if (!name || !onlyFiles.has(name)) return;
      }
      schedule(name);
    };
    try {
      const w = watch(full, { recursive, persistent: false }, handler);
      w.on("error", () => {});
      watchers.push(w);
      watchedDirs.add(full);
    } catch {
      if (recursive) {
        try {
          const w = watch(full, { recursive: false, persistent: false }, handler);
          w.on("error", () => {});
          watchers.push(w);
          watchedDirs.add(full);
        } catch {
          /* ignore unsupported watch target */
        }
      }
    }
  };

  for (const rel of [
    "routes",
    join("src", "routes"),
    "pages",
    join("src", "pages"),
    "web",
    "components",
    join("src", "components"),
    "styles",
    join("src", "styles"),
  ]) {
    watchDir(join(appDir, rel), { recursive: true });
  }
  watchDir(join(paths.worktreeRoot, "packages", "backend", "convex"), { recursive: true });
  watchDir(appDir, { recursive: false, onlyFiles: ROOT_WATCH_FILES });
  if (resolve(paths.worktreeRoot) !== resolve(appDir)) {
    watchDir(paths.worktreeRoot, { recursive: false, onlyFiles: ROOT_WATCH_FILES });
  }

  return {
    getStatus: () => ({
      active: watchers.length > 0,
      paths: watchers.length,
      lastChangeAt,
      changeCount,
    }),
    close: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          /* ignore */
        }
      }
      watchers.length = 0;
    },
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function validateRequest(req, actualPort, bindHost, isMutation, requiresJsonContentType) {
  const isLoopbackBind = bindHost === "127.0.0.1" || bindHost === "localhost";
  const hostHeader = String(req.headers.host || "").toLowerCase();
  if (isLoopbackBind) {
    const allowedHosts = new Set([`127.0.0.1:${actualPort}`, `localhost:${actualPort}`]);
    if (!allowedHosts.has(hostHeader)) {
      throw new HttpError(403, "Forbidden Host header");
    }
  }
  if (!isMutation) return;

  const origin = req.headers.origin ? String(req.headers.origin).toLowerCase() : "";
  if (origin && isLoopbackBind) {
    const allowedOrigins = new Set([
      `http://127.0.0.1:${actualPort}`,
      `http://localhost:${actualPort}`,
    ]);
    if (!allowedOrigins.has(origin)) {
      throw new HttpError(403, "Cross-origin mutation blocked");
    }
  }
  const fetchSite = req.headers["sec-fetch-site"]
    ? String(req.headers["sec-fetch-site"]).toLowerCase()
    : "";
  if (isLoopbackBind && fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new HttpError(403, "Cross-site mutation blocked");
  }
  if (requiresJsonContentType) {
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    if (!ct.startsWith("application/json")) {
      throw new HttpError(415, "Content-Type must be application/json");
    }
  }
}

async function listenWithRetry(server, host, preferredPort, strictPort) {
  const candidates = strictPort
    ? [preferredPort]
    : [
        ...Array.from({ length: 40 }, (_, i) =>
          preferredPort + i <= 65535 ? preferredPort + i : 7700 + i,
        ),
        0,
      ];
  let lastErr = null;
  for (const candidate of candidates) {
    try {
      await new Promise((resolveListen, rejectListen) => {
        const onErr = (err) => {
          server.off("listening", onOk);
          rejectListen(err);
        };
        const onOk = () => {
          server.off("error", onErr);
          resolveListen();
        };
        server.once("error", onErr);
        server.once("listening", onOk);
        server.listen(candidate, host);
      });
      return server.address()?.port ?? candidate;
    } catch (err) {
      lastErr = err;
      if (err?.code !== "EADDRINUSE" || strictPort) throw err;
    }
  }
  throw lastErr || new Error("Failed to bind Canvas board server port.");
}

export async function startCanvasBoardServer(paths, opts = {}) {
  ensureCanvasDirs(paths);
  const sandboxManager = opts.sandboxManager ?? createSandboxManager();
  const host = opts.host || (sandboxManager.isLocalSandbox() ? "0.0.0.0" : "127.0.0.1");
  const preferredPort = Number.isInteger(opts.port) ? opts.port : 0;

  let actualPort = preferredPort;
  let currentSync = null;
  const syncQueue = [];
  let lastSyncError = null;
  let lastSyncWarnings = [];
  const warningsBySlice = new Map();
  const fallbackVariants = new Map();
  let lastSyncedAt = null;
  let closed = false;
  const shutdownController = new AbortController();
  const warmRuntime = createWarmCaptureRuntime();
  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
  const sourceKey = resolveSourceKey(opts, devEnv);
  const autoSync = !opts.noSync;

  const currentSnapshot = (extra = {}) =>
    buildLiveSnapshot(paths, {
      syncedAt: lastSyncedAt,
      warnings: lastSyncWarnings,
      routes: opts.routes ?? null,
      targets: opts.targets ?? null,
      sourceKey,
      fallbackVariants,
      mobileUnlocked: sandboxManager.getStatus().mobileUnlocked,
      ...extra,
    });

  const allowedTargetIds = () => new Set(currentSnapshot().targets.map((t) => t.id));

  const sliceKeyOf = (o) => {
    const t = o.targets?.length === 1 ? o.targets[0] : "*";
    const th = o.themes?.length === 1 ? o.themes[0] : "*";
    const or =
      o.orientations?.length === 1 ? o.orientations[0] : t === "web-desktop" ? "landscape" : "*";
    const sid = o.sessionId || DEFAULT_SESSION_ID;
    return makeVariantKey(t, th, or, sid);
  };

  let activeLoginPromise = null;

  const drainQueue = () => {
    if (closed || currentSync || syncQueue.length === 0) return;
    const job = syncQueue.shift();
    currentSync = job;
    lastSyncError = null;
    runCanvasSync(paths, {
      fresh: Boolean(job.opts.fresh),
      devPort: job.opts.devPort ?? opts.devPort,
      devUrl: job.opts.devUrl ?? opts.devUrl,
      targets: job.opts.targets ?? opts.targets,
      themes: job.opts.themes ?? null,
      orientations: job.opts.orientations ?? null,
      sessionId: job.opts.sessionId ?? DEFAULT_SESSION_ID,
      routes: job.opts.routes ?? opts.routes,
      workers: job.opts.workers ?? opts.workers,
      warmRuntime,
      sandboxManager,
      signal: shutdownController.signal,
    }).then(
      (snapshot) => {
        currentSync = null;
        if (!closed) {
          lastSyncedAt = snapshot.syncedAt;
          lastSyncWarnings = snapshot.warnings ?? [];
          if (snapshot.warnings?.length) warningsBySlice.set(job.key, snapshot.warnings);
          else warningsBySlice.delete(job.key);
        }
        job.resolve(snapshot);
        if (!closed) drainQueue();
      },
      (err) => {
        if (!closed) lastSyncError = err instanceof Error ? err.message : String(err);
        currentSync = null;
        job.reject(err);
        if (!closed) drainQueue();
      },
    );
  };

  const triggerSync = (syncOpts = {}, { priority = "high" } = {}) => {
    if (closed) return Promise.reject(new Error("Canvas board server is shutting down."));
    const key = sliceKeyOf(syncOpts);
    if (!syncOpts.fresh) {
      if (currentSync && currentSync.key === key) return currentSync.promise;
      const queued = syncQueue.find((j) => j.key === key);
      if (queued) {
        if (priority === "high") {
          const idx = syncQueue.indexOf(queued);
          if (idx > 0) {
            syncQueue.splice(idx, 1);
            syncQueue.unshift(queued);
          }
        }
        return queued.promise;
      }
    }
    let resolveFn;
    let rejectFn;
    const promise = new Promise((res, rej) => {
      resolveFn = res;
      rejectFn = rej;
    });
    const entry = { key, opts: syncOpts, promise, resolve: resolveFn, reject: rejectFn };
    if (priority === "high") syncQueue.unshift(entry);
    else syncQueue.push(entry);
    drainQueue();
    return promise;
  };

  const activeSyncKeys = () => [
    ...(currentSync ? [currentSync.key] : []),
    ...syncQueue.map((j) => j.key),
  ];

  // Track actively controlled live screens/devices so background agent updates
  // never yank an interactive session, while catching up cleanly on exit/refresh.
  const activeInteractive = new Map();
  const deferredTargets = new Set();

  const getActiveDevUrl = () => {
    if (opts.devUrl) return String(opts.devUrl).replace(/\/+$/, "");
    if (opts.devPort) return `http://127.0.0.1:${opts.devPort}`;
    const warmPort = warmRuntime.getDevPort();
    return warmPort ? `http://127.0.0.1:${warmPort}` : null;
  };

  const getInteractiveStatus = () => ({
    activeCards: [...activeInteractive.values()],
    deferredTargets: [...deferredTargets],
  });

  // Track recently viewed/synced slices so server-side fs.watch can recapture incrementally
  // even when no browser tab is open or the tab is backgrounded.
  const watchedSlices = new Map();
  const rememberSlice = (syncOpts) => {
    if (!syncOpts?.targets?.length || !syncOpts?.themes?.length) return;
    const t = syncOpts.targets[0];
    const th = syncOpts.themes[0];
    const ori =
      syncOpts.orientations?.[0] ||
      (t === "web-desktop" ? "landscape" : TARGET_SPECS[t]?.orientations?.[0] || "portrait");
    const sid = syncOpts.sessionId || DEFAULT_SESSION_ID;
    const key = makeVariantKey(t, th, ori, sid);
    watchedSlices.set(key, {
      targets: [t],
      themes: [th],
      orientations: [ori],
      sessionId: sid,
    });
  };

  const flushDeferredTargets = (targetsToFlush = null) => {
    if (closed || !autoSync) return;
    const snap = currentSnapshot();
    const unlocked = new Set(snap.targets.filter((t) => !t.locked).map((t) => t.id));
    const flushSet = targetsToFlush ? new Set(targetsToFlush) : new Set(deferredTargets);
    for (const targetId of flushSet) {
      deferredTargets.delete(targetId);
      if (!unlocked.has(targetId)) continue;
      const matchingSlices = [...watchedSlices.values()].filter((s) => s.targets[0] === targetId);
      const slices =
        matchingSlices.length > 0
          ? matchingSlices
          : [
              {
                targets: [targetId],
                themes: ["dark"],
                orientations: [TARGET_SPECS[targetId]?.orientations?.[0] || "portrait"],
                sessionId: DEFAULT_SESSION_ID,
              },
            ];
      for (const slice of slices) {
        void triggerSync({ ...slice, fresh: false }, { priority: "low" }).catch(() => {});
      }
    }
  };

  const workspaceWatcher =
    opts.watch === false
      ? {
          getStatus: () => ({ active: false, paths: 0, lastChangeAt: null, changeCount: 0 }),
          close: () => {},
        }
      : startWorkspaceWatcher(paths, appDir, {
          debounceMs: Number(opts.watchDebounceMs) > 0 ? Number(opts.watchDebounceMs) : 450,
          onChange: (ev) => {
            if (closed) return;
            opts.onWatchChange?.(ev);
            // Refresh fallback/stale state immediately so /api/state reflects new/changed files
            const snap = currentSnapshot();
            if (!autoSync) return;
            const unlocked = new Set(snap.targets.filter((t) => !t.locked).map((t) => t.id));
            const activeControlledTargets = new Set(
              [...activeInteractive.values()].map((c) => c.target).filter(Boolean),
            );
            const slicesToSync =
              watchedSlices.size > 0
                ? [...watchedSlices.values()]
                : [
                    {
                      targets: ["web-desktop"],
                      themes: ["dark"],
                      orientations: ["landscape"],
                      sessionId: DEFAULT_SESSION_ID,
                    },
                  ];
            for (const slice of slicesToSync) {
              const targetId = slice.targets[0];
              if (!unlocked.has(targetId)) continue;
              // For native simulators actively controlled by the user, defer recapture
              // so we never steal simulator focus/posture while they interact.
              const isNative = TARGET_SPECS[targetId]?.engine === "peach";
              if (isNative && activeControlledTargets.has(targetId)) {
                deferredTargets.add(targetId);
                continue;
              }
              void triggerSync({ ...slice, fresh: false }, { priority: "low" }).catch(() => {});
            }
          },
        });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(
        req.url || "/",
        `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${actualPort}`,
      );
      const p = url.pathname;
      const method = (req.method || "GET").toUpperCase();
      const isMutation = method === "POST" || method === "PATCH" || method === "DELETE";
      const needsJsonCt =
        (p === "/api/comments" && method === "POST") ||
        (/^\/api\/comments\/[a-zA-Z0-9_-]+$/.test(p) && method === "PATCH") ||
        (p === "/api/sync" && method === "POST") ||
        (p === "/api/flows/step" && method === "POST") ||
        (p === "/api/dev-server/ensure" && method === "POST") ||
        (p === "/api/interactive" && method === "POST") ||
        (p === "/api/sessions" && method === "POST") ||
        (p === "/api/sessions/login" && method === "POST") ||
        (p === "/api/sandbox/auth/start" && method === "POST") ||
        (p === "/api/sandbox/connect" && method === "POST") ||
        (p === "/api/sandbox/disconnect" && method === "POST");

      validateRequest(req, actualPort, host, isMutation, needsJsonCt);

      if (p === "/health" && method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          appId: paths.appId,
          branch: paths.branch,
          worktreeRoot: paths.worktreeRoot,
          port: actualPort,
          sandbox: sandboxManager.getStatus(),
          syncing: Boolean(currentSync || syncQueue.length),
          syncingKeys: activeSyncKeys(),
        });
      }

      if (p === "/api/app-icon" && method === "GET") {
        const { config } = readDisposablConfig(paths.worktreeRoot, appDir);
        const preferDark = url.searchParams.get("theme") === "dark";
        const iconPath = resolveAppIconPath(paths.worktreeRoot, appDir, config, preferDark);
        if (!iconPath || !existsSync(iconPath)) {
          res.writeHead(404);
          return res.end();
        }
        const ext = extname(iconPath).toLowerCase();
        const ct =
          ext === ".svg"
            ? "image/svg+xml"
            : ext === ".webp"
              ? "image/webp"
              : ext === ".jpg" || ext === ".jpeg"
                ? "image/jpeg"
                : "image/png";
        res.writeHead(200, {
          "Content-Type": ct,
          "Cache-Control": "public, max-age=300",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(readFileSync(iconPath));
      }

      if (p === "/api/state" && method === "GET") {
        const snapshot = currentSnapshot();
        return sendJson(res, 200, {
          appId: paths.appId,
          branch: paths.branch,
          headSha: paths.headSha,
          worktreeRoot: paths.worktreeRoot,
          cacheDir: paths.cacheDir,
          objectsDir: paths.objectsDir,
          autoSync,
          devUrl: getActiveDevUrl(),
          watcher: workspaceWatcher.getStatus(),
          interactive: getInteractiveStatus(),
          sandbox: sandboxManager.getStatus(),
          syncing: Boolean(currentSync || syncQueue.length),
          syncingKey: currentSync?.key ?? null,
          syncingKeys: activeSyncKeys(),
          lastSyncError,
          warningsBySlice: Object.fromEntries(warningsBySlice),
          availableTargets: snapshot.targets,
          sessions: snapshot.sessions,
          loginInProgress: Boolean(activeLoginPromise),
          manifest: snapshot,
          flows: snapshot.flows || readFlows(paths),
          comments: readComments(paths),
        });
      }

      if (p === "/api/dev-server/ensure" && method === "POST") {
        const body = await readJsonBody(req);
        try {
          let devUrl = getActiveDevUrl();
          let devPort = opts.devPort || warmRuntime.getDevPort() || null;
          if (!devUrl) {
            const { dev } = await warmRuntime.acquire(appDir, paths.worktreeRoot, {
              devPort: opts.devPort,
              devUrl: opts.devUrl,
              needBrowser: false,
              signal: shutdownController.signal,
            });
            devUrl = dev.url;
            devPort = dev.port;
          }
          const target = typeof body.target === "string" ? body.target : "web-desktop";
          const orientation = typeof body.orientation === "string" ? body.orientation : "portrait";
          const liveTarget = await resolveInteractiveTargetUrl({
            target,
            orientation,
            devUrl,
            devPort,
          });
          return sendJson(res, 200, {
            ok: true,
            devUrl,
            port: devPort,
            liveKind: liveTarget.kind,
            liveUrl: liveTarget.url,
          });
        } catch (err) {
          return sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (p === "/api/interactive" && method === "POST") {
        const body = await readJsonBody(req);
        const action = String(body.action || "").toLowerCase();
        if (action === "enter" && typeof body.cardKey === "string" && body.cardKey.trim()) {
          const cardKey = body.cardKey.trim().slice(0, 200);
          activeInteractive.set(cardKey, {
            cardKey,
            screenId: typeof body.screenId === "string" ? body.screenId.slice(0, 120) : null,
            route: typeof body.route === "string" ? body.route.slice(0, 240) : "/",
            target: typeof body.target === "string" ? body.target.slice(0, 40) : "web-desktop",
            startedAt: new Date().toISOString(),
          });
        } else if (action === "exit" && typeof body.cardKey === "string" && body.cardKey.trim()) {
          const existing = activeInteractive.get(body.cardKey.trim());
          activeInteractive.delete(body.cardKey.trim());
          if (existing?.target && deferredTargets.has(existing.target)) {
            const stillUsingTarget = [...activeInteractive.values()].some(
              (c) => c.target === existing.target,
            );
            if (!stillUsingTarget) flushDeferredTargets([existing.target]);
          }
        } else if (action === "clear") {
          activeInteractive.clear();
          flushDeferredTargets();
        } else {
          throw new HttpError(400, 'Expected action "enter", "exit", or "clear".');
        }
        return sendJson(res, 200, { ok: true, interactive: getInteractiveStatus() });
      }

      if (p === "/api/flows" && method === "GET") {
        return sendJson(res, 200, { flows: readFlows(paths) });
      }

      if (p === "/api/flows/step" && method === "POST") {
        const body = await readJsonBody(req, 16 * 1024 * 1024);
        const rawB64 =
          typeof body.screenshotBase64 === "string" ? body.screenshotBase64.trim() : "";
        let frameFile = typeof body.frameFile === "string" ? body.frameFile : "";
        let frameHash = typeof body.frameHash === "string" ? body.frameHash : "";
        let inferredDims = null;
        if (rawB64) {
          const cleanB64 = rawB64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
          const pngBuf = Buffer.from(cleanB64, "base64");
          if (!pngBuf.length) {
            throw new HttpError(400, "screenshotBase64 decoded to empty buffer");
          }
          const blob = writeObjectBlob(paths, pngBuf, "png");
          frameFile = blob.fileName;
          frameHash = blob.hash;
          inferredDims = readPngDims(
            pngBuf,
            Number(body.dpr) > 0 ? Number(body.dpr) : 1,
            Number(body.viewportWidth) || 1440,
            Number(body.viewportHeight) || 900,
          );
        }
        if (!frameFile) {
          throw new HttpError(400, "screenshotBase64 or frameFile is required");
        }
        let nodesFile = typeof body.nodesFile === "string" ? body.nodesFile : null;
        if (Array.isArray(body.nodes)) {
          const nodesBlob = writeObjectBlob(
            paths,
            Buffer.from(JSON.stringify(body.nodes), "utf8"),
            "json",
          );
          nodesFile = nodesBlob.fileName;
        }
        const vpW = Number(body.viewportWidth) || inferredDims?.width || 1440;
        const vpH = Number(body.viewportHeight) || inferredDims?.height || 900;
        const contentW = Number(body.contentWidth) || inferredDims?.width || vpW;
        const contentH = Number(body.contentHeight) || inferredDims?.height || vpH;
        const flow = upsertFlowStep(paths, {
          flowId: body.flowId,
          flowName: body.flowName,
          source: body.source || "e2e",
          resetFlow: Boolean(body.resetFlow),
          step: {
            id: body.stepId,
            label: body.label,
            stateLabel: body.stateLabel,
            route: body.route || "/",
            target: body.target || "web-desktop",
            theme: body.theme || "light",
            orientation:
              body.orientation || (body.target === "web-desktop" ? "landscape" : "portrait"),
            sessionId: body.sessionId || DEFAULT_SESSION_ID,
            frameHash,
            frameFile,
            nodesFile,
            viewportWidth: vpW,
            viewportHeight: vpH,
            contentWidth: contentW,
            contentHeight: contentH,
            scrollable:
              typeof body.scrollable === "boolean" ? body.scrollable : contentH > vpH + 24,
          },
        });
        return sendJson(res, 201, { ok: true, flow, flows: readFlows(paths) });
      }

      const flowMatch = /^\/api\/flows\/([a-zA-Z0-9._-]+)$/.exec(p);
      if (flowMatch && method === "DELETE") {
        const removed = deleteFlow(paths, flowMatch[1]);
        if (!removed) return sendJson(res, 404, { error: "Flow not found" });
        return sendJson(res, 200, { ok: true, flows: readFlows(paths) });
      }

      if (p === "/api/sandbox/status" && method === "GET") {
        const refresh = url.searchParams.get("refresh") === "1";
        if (
          refresh ||
          (sandboxManager.getStatus().signedIn && !sandboxManager.getStatus().balanceChecked)
        ) {
          await sandboxManager.checkBalance({ force: refresh }).catch(() => {});
        }
        return sendJson(res, 200, { sandbox: sandboxManager.getStatus() });
      }

      if (p === "/api/sandbox/auth/start" && method === "POST") {
        try {
          const auth = await sandboxManager.startAuth();
          return sendJson(res, 200, { ok: true, ...auth, sandbox: sandboxManager.getStatus() });
        } catch (err) {
          return sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (p === "/api/sandbox/connect" && method === "POST") {
        const body = await readJsonBody(req);
        try {
          let localDevPort = opts.devPort || warmRuntime.getDevPort();
          if (!localDevPort) {
            const { dev } = await warmRuntime.acquire(appDir, paths.worktreeRoot, {
              devPort: opts.devPort,
              devUrl: opts.devUrl,
              needBrowser: false,
              signal: shutdownController.signal,
            });
            localDevPort = dev.port;
          }
          const sandbox = await sandboxManager.connect({ localDevPort });

          // Immediately pre-warm all unlocked mobile platforms in the background so switching
          // to iPhone, iPhone Duo, or Android loads instantaneously.
          if (!closed && autoSync && sandbox.mobileUnlocked) {
            const theme = body.theme === "light" || body.theme === "dark" ? body.theme : "dark";
            const sessionId =
              typeof body.sessionId === "string" && isValidSessionId(body.sessionId)
                ? body.sessionId
                : DEFAULT_SESSION_ID;
            const fullSnap = currentSnapshot();
            const nativeTargets = (fullSnap?.targets ?? []).filter(
              (t) => t.engine === "peach" && !t.locked,
            );
            for (const nt of nativeTargets) {
              const defaultOrient = TARGET_SPECS[nt.id]?.orientations?.[0] || "portrait";
              void triggerSync(
                {
                  fresh: false,
                  targets: [nt.id],
                  themes: [theme],
                  orientations: [defaultOrient],
                  sessionId,
                },
                { priority: "low" },
              ).catch(() => {});
            }
          }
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

      if (p === "/api/sessions" && method === "GET") {
        const snapshot = currentSnapshot();
        return sendJson(res, 200, {
          sessions: snapshot.sessions,
          defaultLoginPath: snapshot.defaultLoginPath,
          loginInProgress: Boolean(activeLoginPromise),
        });
      }

      if (p === "/api/sessions" && method === "POST") {
        const body = await readJsonBody(req);
        try {
          const session = upsertSession(paths, {
            id: body.id,
            label: body.label,
            role: body.role,
            username: body.username,
            email: body.email,
            loginPath: body.loginPath,
            storageState: body.storageState,
          });
          return sendJson(res, 201, { ok: true, session, sessions: listCanvasSessions(paths) });
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : String(err));
        }
      }

      if (p === "/api/sessions/login" && method === "POST") {
        if (activeLoginPromise) {
          return sendJson(res, 409, {
            error: "A user sign-in is already in progress. Complete or close it first.",
          });
        }
        const body = await readJsonBody(req);
        const id = sanitizeSessionId(
          body.id || body.label || body.role,
          DEFAULT_SIGNED_IN_SESSION_ID,
        );
        if (id === DEFAULT_SESSION_ID) {
          throw new HttpError(400, 'Cannot sign in as "signed-out".');
        }
        activeLoginPromise = captureSessionLogin(paths, {
          id,
          label:
            body.label || body.role || (id === DEFAULT_SIGNED_IN_SESSION_ID ? "Signed in" : id),
          role: body.role,
          email: body.email,
          loginPath: body.loginPath,
          headless: Boolean(body.headless),
          autoCreate: body.autoCreate !== false,
          devPort: opts.devPort,
          devUrl: opts.devUrl,
          warmRuntime,
          signal: shutdownController.signal,
        });
        try {
          const session = await activeLoginPromise;
          return sendJson(res, 200, { ok: true, session, sessions: listCanvasSessions(paths) });
        } catch (err) {
          return sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          activeLoginPromise = null;
        }
      }

      const sessionMatch = /^\/api\/sessions\/([a-zA-Z0-9._-]+)$/.exec(p);
      if (sessionMatch && method === "DELETE") {
        const targetId = sessionMatch[1];
        if (
          !isValidSessionId(targetId) ||
          targetId === DEFAULT_SESSION_ID ||
          targetId === DEFAULT_SIGNED_IN_SESSION_ID
        ) {
          return sendJson(res, 400, {
            error: "Cannot delete built-in signed-out or signed-in sessions.",
          });
        }
        const removed = deleteSession(paths, targetId);
        if (!removed) return sendJson(res, 404, { error: "Session not found" });
        return sendJson(res, 200, { ok: true, sessions: listCanvasSessions(paths) });
      }

      if (p.startsWith("/api/objects/") && method === "GET") {
        const name = p.slice("/api/objects/".length);
        if (!OBJECT_NAME_RE.test(name)) return sendJson(res, 400, { error: "Invalid object name" });
        const full = join(paths.objectsDir, name);
        if (!existsSync(full)) return sendJson(res, 404, { error: "Not found" });
        const contentType = name.endsWith(".png")
          ? "image/png"
          : name.endsWith(".webp")
            ? "image/webp"
            : "application/json; charset=utf-8";
        res.writeHead(200, {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(readFileSync(full));
      }

      if (p === "/api/sync" && method === "POST") {
        const body = await readJsonBody(req);
        try {
          const VALID_ORIENTATIONS = new Set(["portrait", "landscape", "closed", "book", "laptop"]);
          const allowed = allowedTargetIds();
          const rawTargets = Array.isArray(body.targets)
            ? body.targets.filter((t) => typeof t === "string")
            : typeof body.target === "string"
              ? [body.target]
              : undefined;
          let targets = rawTargets;
          if (rawTargets) {
            const filtered = rawTargets.filter((t) => allowed.has(t));
            if (!filtered.length) {
              return sendJson(res, 400, {
                ok: false,
                error: `Requested target(s) [${rawTargets.join(", ")}] are excluded by this board's target filter.`,
              });
            }
            targets = filtered;
          }
          const themes = Array.isArray(body.themes)
            ? body.themes.filter((t) => t === "light" || t === "dark")
            : body.theme === "light" || body.theme === "dark"
              ? [body.theme]
              : undefined;
          const orientations = Array.isArray(body.orientations)
            ? body.orientations.filter((o) => VALID_ORIENTATIONS.has(o))
            : VALID_ORIENTATIONS.has(body.orientation)
              ? [body.orientation]
              : undefined;
          const sessionId =
            typeof body.sessionId === "string" && isValidSessionId(body.sessionId)
              ? body.sessionId
              : DEFAULT_SESSION_ID;
          const syncReq = {
            fresh: Boolean(body.fresh),
            targets,
            themes,
            orientations,
            sessionId,
          };
          for (const t of targets || []) deferredTargets.delete(t);
          rememberSlice(syncReq);
          const manifest = await triggerSync(syncReq, { priority: "high" });

          // Progressive background warm:
          // 1) Web (Mobile) for signed-out
          // 2) Auto-provision & warm default `signed-in` Web Desktop when auth is enabled
          // 3) Unlocked native targets ONLY when mobileUnlocked (inside sandbox or connected)
          if (
            !closed &&
            body.prewarm &&
            targets?.length === 1 &&
            targets[0] === "web-desktop" &&
            themes?.length === 1 &&
            sessionId === DEFAULT_SESSION_ID
          ) {
            const fullSnap = currentSnapshot();
            const unlockedBg = (fullSnap?.targets ?? [])
              .filter((t) => t.id !== "web-desktop" && !t.locked && allowed.has(t.id))
              .map((t) => t.id);
            for (const bgTarget of unlockedBg) {
              const defaultOrient = TARGET_SPECS[bgTarget]?.orientations?.[0] || "portrait";
              void triggerSync(
                {
                  fresh: false,
                  targets: [bgTarget],
                  themes,
                  orientations: [defaultOrient],
                  sessionId: DEFAULT_SESSION_ID,
                },
                { priority: "low" },
              ).catch(() => {});
            }
            if (fullSnap?.hasLoginRoute) {
              void triggerSync(
                {
                  fresh: false,
                  targets: ["web-desktop"],
                  themes,
                  orientations: ["landscape"],
                  sessionId: DEFAULT_SIGNED_IN_SESSION_ID,
                },
                { priority: "low" },
              ).catch(() => {});
            }
          }
          return sendJson(res, 200, { ok: true, manifest });
        } catch (err) {
          return sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (p === "/api/comments" && method === "GET") {
        return sendJson(res, 200, { comments: readComments(paths) });
      }

      if (p === "/api/comments/prompt" && method === "GET") {
        const prompt = formatCommentsPrompt(paths.appId, paths.branch, readComments(paths));
        return sendJson(res, 200, { prompt });
      }

      if (p === "/api/comments" && method === "POST") {
        const body = await readJsonBody(req);
        try {
          const created = addComment(paths, body);
          return sendJson(res, 201, { comment: created, comments: readComments(paths) });
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : String(err));
        }
      }

      const commentMatch = /^\/api\/comments\/([a-zA-Z0-9_-]+)$/.exec(p);
      if (commentMatch && method === "PATCH") {
        const body = await readJsonBody(req);
        const updated = updateCommentStatus(paths, commentMatch[1], body);
        if (!updated) return sendJson(res, 404, { error: "Comment not found" });
        return sendJson(res, 200, { comment: updated, comments: readComments(paths) });
      }
      if (commentMatch && method === "DELETE") {
        const removed = deleteComment(paths, commentMatch[1]);
        if (!removed) return sendJson(res, 404, { error: "Comment not found" });
        return sendJson(res, 200, { ok: true, comments: readComments(paths) });
      }

      if (p === "/api/stop" && method === "POST") {
        await stopResources();
        sendJson(res, 200, { ok: true });
        setTimeout(() => {
          server.close();
          server.closeAllConnections?.();
        }, 25);
        return;
      }

      if (p.startsWith("/api/")) {
        return sendJson(res, 404, { error: "Unknown API route" });
      }

      const { config } = readDisposablConfig(paths.worktreeRoot, appDir);
      const designTokens = extractAppDesignTokens(paths.worktreeRoot, appDir);
      const hasAppIcon = Boolean(resolveAppIconPath(paths.worktreeRoot, appDir, config, false));

      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(
        renderBoardHtml({
          appId: paths.appId,
          appName: config?.name || paths.appId,
          branch: paths.branch,
          hasAppIcon,
          designTokens,
        }),
      );
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  let stopPromise = null;
  const stopResources = () => {
    if (stopPromise) return stopPromise;
    closed = true;
    workspaceWatcher.close();
    shutdownController.abort();
    sandboxManager.disconnect();
    const pendingJobs = syncQueue.splice(0, syncQueue.length);
    for (const j of pendingJobs) j.reject(new Error("Canvas board stopped."));
    clearInstance(paths, process.pid);
    const waitInFlight = currentSync ? currentSync.promise.catch(() => {}) : Promise.resolve();
    const waitLogin = activeLoginPromise ? activeLoginPromise.catch(() => {}) : Promise.resolve();
    stopPromise = Promise.all([waitInFlight, waitLogin]).then(() => warmRuntime.close());
    return stopPromise;
  };

  actualPort = await listenWithRetry(server, host, preferredPort, Boolean(opts.strictPort));
  const publicHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  const url = `http://${publicHost}:${actualPort}`;
  try {
    writeInstance(paths, {
      appId: paths.appId,
      branch: paths.branch,
      worktreeRoot: paths.worktreeRoot,
      pid: process.pid,
      port: actualPort,
      host,
      url,
      startedAt: new Date().toISOString(),
    });
  } catch (err) {
    server.close();
    server.closeAllConnections?.();
    throw err;
  }

  const close = () => {
    const p = stopResources();
    server.close();
    server.closeAllConnections?.();
    return p;
  };

  return { server, port: actualPort, host, url, close, triggerSync, sandboxManager };
}
