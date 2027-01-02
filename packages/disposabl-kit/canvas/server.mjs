import { LOOPBACK_HOSTS } from "./loopback.mjs";
import { execFileSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, watch } from "node:fs";
import http from "node:http";
import net from "node:net";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as captureMod from "./capture.mjs";
import {
  buildLiveSnapshot,
  createWarmCaptureRuntime,
  dispatchLocalLiveInput,
  ensureAutoSignedInSession,
  ensureFreshCanvasTokens,
  ensureLocalSlotReady,
  getLocalCanvasHealth,
  isLoopbackHttpUrl,
  loadWorktreeDevEnv,
  resolveInteractiveTargetUrl,
  resolveMobileSlotId,
  resolveSourceKey,
  runCanvasInteract,
  runCanvasSync,
} from "./capture.mjs";
import {
  classifySurfaceForPath,
  findAppDir,
  isMacosHostSupported,
  normalizeRoutePath,
  readDisposablConfig,
  resolveConfiguredRouteDirs,
  TARGET_SPECS,
} from "./planner.mjs";
import { createSandboxManager, mapMobileSimStep } from "./sandbox.mjs";
import {
  addComment,
  addSavedState,
  clearInstance,
  clearSignedInSession,
  DEFAULT_SESSION_ID,
  deleteComment,
  deleteSavedState,
  deterministicCanvasPort,
  ensureCanvasDirs,
  formatCommentsPrompt,
  makeVariantKey,
  pickAvailablePort,
  readBoardStateConfig,
  readComments,
  readInstance,
  readOrCreateCanvasToken,
  readSavedStates,
  readSessionSnapshot,
  sha256String,
  SIGNED_IN_SESSION_ID,
  updateBoardStateConfig,
  updateComment,
  updateSavedState,
  writeInstance,
  writeObjectBlob,
} from "./store.mjs";

const CANVAS_DIR = dirname(fileURLToPath(import.meta.url));
const KIT_DIR = dirname(CANVAS_DIR);
const BUILD_SCRIPT = join(KIT_DIR, "scripts", "build-canvas-ui.ts");
const SAFE_FILE_RE = /^[a-f0-9]{16,64}\.(png|json)$/;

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

function renderHtmlWithTheme(template, { appName, themeCss, authToken, initialTheme }) {
  const safeTheme = String(themeCss || "").replace(/<\/style/gi, "<\\/style");
  const title = `${String(appName || "App").replace(/[<>&"]/g, "")} · Disposabl Canvas`;
  const bootParts = [];
  if (authToken) bootParts.push(`window.__CANVAS_TOKEN__=${JSON.stringify(authToken)};`);
  if (initialTheme === "light" || initialTheme === "dark") {
    bootParts.push(`window.__CANVAS_INITIAL_THEME__=${JSON.stringify(initialTheme)};`);
  }
  const bootScript = bootParts.length ? `<script>${bootParts.join("")}</script>\n` : "";
  return template
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace(
      "</head>",
      `${bootScript}${safeTheme ? `<style id="canvas-app-theme">${safeTheme}</style>\n` : ""}</head>`,
    );
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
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
      (p.startsWith("/api/objects/") ||
        p === "/api/app-icon" ||
        p === "/api/events" ||
        p === "/api/live/stream" ||
        (!isLoopbackBind && p === "/"));
    const cookieTok = allowCookie ? parseCookieValue(req.headers.cookie, cookieName) : "";
    const queryTok =
      !isLoopbackBind && p === "/" && method === "GET" ? url.searchParams.get("token") || "" : "";
    const provided = req.headers["x-canvas-token"] || bearer || cookieTok || queryTok || "";
    if (!tokenMatches(provided, authToken)) {
      throw new HttpError(401, "Missing or invalid Canvas access token");
    }
  }
}

export function detectSystemTheme({
  platform = process.platform,
  execFileSyncImpl = execFileSync,
} = {}) {
  if (platform !== "darwin") return "dark";
  try {
    const out = String(
      execFileSyncImpl("defaults", ["read", "-g", "AppleInterfaceStyle"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 500,
      }),
    ).trim();
    return out.toLowerCase() === "dark" ? "dark" : "light";
  } catch {
    // macOS omits `AppleInterfaceStyle` when System Appearance is Light.
    return "light";
  }
}

export function createMobileConcurrencyGate({
  getMaxActive,
  defaultLimit = 4,
  ttlMs = 10_000,
} = {}) {
  let active = 0;
  let limit = Math.max(1, defaultLimit);
  let resolvedAt = 0;
  let epoch = 0;
  let inFlightRefresh = null;
  const waiters = [];

  const wake = () => {
    while (active < limit && waiters.length > 0) {
      const next = waiters.shift();
      active += 1;
      next();
    }
  };

  const refresh = async ({ force = false } = {}) => {
    if (!force && resolvedAt && Date.now() - resolvedAt < ttlMs) return limit;
    if (inFlightRefresh) return inFlightRefresh;
    if (typeof getMaxActive !== "function") {
      resolvedAt = Date.now();
      return limit;
    }
    const myEpoch = epoch;
    const p = (async () => {
      try {
        const res = await getMaxActive();
        if (myEpoch !== epoch) return limit;
        const raw = res && typeof res === "object" ? Number(res.value) : Number(res);
        const cacheable = res && typeof res === "object" ? res.cacheable !== false : res != null;
        if (Number.isInteger(raw) && raw > 0) {
          limit = Math.max(1, Math.min(8, raw));
        }
        if (cacheable) resolvedAt = Date.now();
      } catch {
        // Keep conservative current limit if health check fails.
      } finally {
        if (inFlightRefresh === p) inFlightRefresh = null;
        if (myEpoch === epoch) wake();
      }
      return limit;
    })();
    inFlightRefresh = p;
    return p;
  };

  const acquire = async (signal = null) => {
    if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
    if (!resolvedAt || Date.now() - resolvedAt >= ttlMs) {
      const startEpoch = epoch;
      if (inFlightRefresh) {
        await inFlightRefresh;
      } else {
        await refresh();
      }
      if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
      if (epoch !== startEpoch && (!resolvedAt || Date.now() - resolvedAt >= ttlMs)) {
        await (inFlightRefresh || refresh());
        if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
      }
    }
    if (active < limit && waiters.length === 0) {
      active += 1;
      return;
    }
    await new Promise((resolve, reject) => {
      const entry = () => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(signal.reason ?? new Error("Aborted"));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      waiters.push(entry);
    });
  };

  const release = () => {
    active = Math.max(0, active - 1);
    wake();
  };

  const reset = () => {
    epoch += 1;
    limit = Math.max(1, defaultLimit);
    resolvedAt = 0;
    inFlightRefresh = null;
  };

  const run = async (fn, signal = null) => {
    await acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  };

  return {
    acquire,
    release,
    run,
    refresh,
    reset,
    getLimit: () => limit,
    getActive: () => active,
  };
}

function safeInlineScriptJson(value) {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function extractBootstrapLocalStorage(storageState, targetOrigin) {
  const origins = Array.isArray(storageState?.origins) ? storageState.origins : [];
  const exact = origins.find(
    (o) => o?.origin === targetOrigin && Array.isArray(o.localStorage) && o.localStorage.length > 0,
  );
  const src =
    exact ||
    origins.find(
      (o) =>
        isLoopbackHttpUrl(o?.origin) && Array.isArray(o.localStorage) && o.localStorage.length > 0,
    ) ||
    origins.find((o) => Array.isArray(o?.localStorage) && o.localStorage.length > 0);
  if (!src) return [];
  return src.localStorage
    .filter((entry) => entry && typeof entry.name === "string" && typeof entry.value === "string")
    .map((entry) => [entry.name, entry.value]);
}

function extractBootstrapCookies(storageState) {
  const cookies = Array.isArray(storageState?.cookies) ? storageState.cookies : [];
  const out = [];
  for (const c of cookies) {
    if (!c || typeof c.name !== "string" || !c.name.trim()) continue;
    if (/[\r\n;=]/.test(c.name)) continue;
    if (typeof c.domain === "string" && c.domain.trim()) {
      const dom = c.domain.trim().replace(/^\./, "").toLowerCase();
      if (!LOOPBACK_HOSTS.has(dom)) continue;
    }
    const val = String(c.value ?? "");
    if (/[\r\n;]/.test(val)) continue;
    const cookiePath =
      typeof c.path === "string" && c.path.startsWith("/") && !/[\r\n;]/.test(c.path)
        ? c.path
        : "/";
    out.push({ name: c.name.trim(), value: val, path: cookiePath });
  }
  return out;
}

function cookiePathMatches(reqPath, cookiePath) {
  const p = String(reqPath || "/").split("?")[0] || "/";
  const cp = cookiePath === "/" ? "/" : String(cookiePath || "/").replace(/\/+$/, "");
  if (cp === "/") return true;
  return p === cp || p.startsWith(`${cp}/`);
}

function applySetCookieHeadersToJar(jar, rawSetCookies) {
  const list = Array.isArray(rawSetCookies)
    ? rawSetCookies
    : typeof rawSetCookies === "string"
      ? [rawSetCookies]
      : [];
  for (const header of list) {
    const parts = String(header || "").split(";");
    const pair = parts.shift() || "";
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name || /[\r\n;=]/.test(name) || /[\r\n;]/.test(value)) continue;
    let cookiePath = "/";
    let expired = false;
    for (const attr of parts) {
      const aEq = attr.indexOf("=");
      const k = (aEq >= 0 ? attr.slice(0, aEq) : attr).trim().toLowerCase();
      const v = aEq >= 0 ? attr.slice(aEq + 1).trim() : "";
      if (k === "path" && v.startsWith("/") && !/[\r\n;]/.test(v)) {
        cookiePath = v;
      } else if (k === "max-age") {
        const secs = Number(v);
        if (Number.isFinite(secs) && secs <= 0) expired = true;
      } else if (k === "expires") {
        const ts = Date.parse(v);
        if (Number.isFinite(ts) && ts <= Date.now()) expired = true;
      }
    }
    const key = `${name}\0${cookiePath}`;
    if (expired) jar.delete(key);
    else jar.set(key, { name, value, path: cookiePath });
  }
}

function serializeJarCookieHeader(jar, reqPath) {
  const pairs = [];
  for (const entry of jar.values()) {
    if (cookiePathMatches(reqPath, entry.path)) {
      pairs.push(`${entry.name}=${entry.value}`);
    }
  }
  return pairs.join("; ");
}

/**
 * Dedicated loopback-only HTTP + WebSocket proxy for signed-in Live web iframes.
 * Keeps Canvas's own origin & X-Canvas-Token isolated from app JS, keeps saved
 * session cookies server-side in a proxy-scoped jar (never writing host-wide
 * cookies onto 127.0.0.1), and hydrates minted localStorage via a single-use token.
 */
export function createLiveWebAuthProxy() {
  let proxyServer = null;
  let proxyPort = null;
  let upstreamOrigin = null;
  let upstreamConnectHost = "127.0.0.1";
  let upstreamHostHeader = null;
  let upstreamPort = null;
  let activeCoepPolicy = "credentialless";
  let bootstrapAuthLoaded = false;
  let startPromise = null;
  let generation = 0;
  let closed = false;
  const pendingBootstraps = new Map();
  const activeSockets = new Set();
  const cookieJar = new Map();

  const normalizeCoepPolicy = (raw, fallback = "credentialless") =>
    raw === "require-corp" || raw === "credentialless" ? raw : fallback;

  const configureUpstream = (devUrl, nonLoopbackError, protocolError) => {
    if (!isLoopbackHttpUrl(devUrl)) {
      throw new Error(nonLoopbackError);
    }
    const parsed = new URL(devUrl);
    if (parsed.protocol !== "http:") {
      throw new Error(protocolError);
    }
    upstreamOrigin = parsed.origin;
    upstreamConnectHost =
      parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname.replace(/^\[|\]$/g, "");
    upstreamHostHeader = parsed.host;
    upstreamPort = Number(parsed.port || 80);
  };

  const pruneExpired = () => {
    const now = Date.now();
    for (const [k, entry] of pendingBootstraps.entries()) {
      if (entry.expiresAt <= now) pendingBootstraps.delete(k);
    }
  };

  const consumeBootstrap = (provided) => {
    if (!provided || typeof provided !== "string") return null;
    pruneExpired();
    for (const [tok, entry] of pendingBootstraps.entries()) {
      if (tokenMatches(provided, tok)) {
        pendingBootstraps.delete(tok);
        return entry;
      }
    }
    return null;
  };

  const loadCookiesIntoJar = (storageState) => {
    cookieJar.clear();
    for (const c of extractBootstrapCookies(storageState)) {
      cookieJar.set(`${c.name}\0${c.path}`, c);
    }
  };

  const teardownServer = async () => {
    generation += 1;
    pendingBootstraps.clear();
    cookieJar.clear();
    activeCoepPolicy = "credentialless";
    bootstrapAuthLoaded = false;
    for (const s of activeSockets) {
      try {
        s.destroy();
      } catch {
        /* ignore */
      }
    }
    activeSockets.clear();
    const srv = proxyServer;
    proxyServer = null;
    proxyPort = null;
    if (srv) {
      srv.closeAllConnections?.();
      await new Promise((r) => srv.close(() => r()));
    }
  };

  const ensureStarted = async () => {
    if (closed) throw new Error("Live auth proxy closed.");
    if (proxyServer && proxyPort) return proxyPort;
    if (startPromise) return startPromise;
    const myGen = generation;
    startPromise = (async () => {
      const srv = http.createServer((req, res) => {
        const host = String(req.headers.host || "").trim();
        const hostName = host.startsWith("[")
          ? host.slice(0, host.indexOf("]") + 1)
          : host.split(":")[0];
        if (!host || !LOOPBACK_HOSTS.has(hostName)) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Forbidden Host");
          return;
        }

        const parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${proxyPort || 80}`);
        if (parsedUrl.pathname === "/__canvas_auth_bootstrap" && (req.method || "GET") === "GET") {
          const entry = consumeBootstrap(parsedUrl.searchParams.get("token") || "");
          if (!entry) {
            res.writeHead(401, {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store",
              "Cross-Origin-Resource-Policy": "cross-origin",
              "Cross-Origin-Embedder-Policy": activeCoepPolicy,
            });
            res.end("Invalid or expired Canvas auth bootstrap token.");
            return;
          }
          activeCoepPolicy = normalizeCoepPolicy(entry.coepPolicy, activeCoepPolicy);
          bootstrapAuthLoaded = true;
          loadCookiesIntoJar(entry.storageState);
          const items = extractBootstrapLocalStorage(entry.storageState, upstreamOrigin || "");
          const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"></head>
<body><script>
(() => {
  try {
    const entries = ${safeInlineScriptJson(items)};
    window.localStorage.clear();
    for (const [k, v] of entries) window.localStorage.setItem(k, v);
  } catch {}
  window.location.replace(${safeInlineScriptJson(entry.nextRoute)});
})();
</script></body></html>`;
          const buf = Buffer.from(html, "utf8");
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": buf.byteLength,
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "Cross-Origin-Embedder-Policy": activeCoepPolicy,
          });
          res.end(buf);
          return;
        }

        if (!upstreamOrigin || !upstreamPort || !upstreamHostHeader) {
          res.writeHead(502, {
            "Content-Type": "text/plain; charset=utf-8",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "Cross-Origin-Embedder-Policy": activeCoepPolicy,
          });
          res.end("Upstream dev server unavailable.");
          return;
        }

        const proxyOrigin = `http://127.0.0.1:${proxyPort}`;
        const fwdHeaders = { ...req.headers, host: upstreamHostHeader };
        // Keep browser cookies on 127.0.0.1 (including Canvas's own auth cookie) isolated
        // from upstream; inject only the proxy's dedicated signed-in cookie jar.
        const jarCookie = serializeJarCookieHeader(cookieJar, req.url || "/");
        if (jarCookie) fwdHeaders.cookie = jarCookie;
        else delete fwdHeaders.cookie;
        if (typeof fwdHeaders.origin === "string" && fwdHeaders.origin === proxyOrigin) {
          fwdHeaders.origin = upstreamOrigin;
        }
        if (typeof fwdHeaders.referer === "string" && fwdHeaders.referer.startsWith(proxyOrigin)) {
          fwdHeaders.referer = upstreamOrigin + fwdHeaders.referer.slice(proxyOrigin.length);
        }

        const upReq = http.request(
          {
            hostname: upstreamConnectHost,
            port: upstreamPort,
            method: req.method || "GET",
            path: req.url || "/",
            headers: fwdHeaders,
          },
          (upRes) => {
            const outHeaders = { ...upRes.headers };
            if (outHeaders["set-cookie"]) {
              applySetCookieHeadersToJar(cookieJar, outHeaders["set-cookie"]);
              delete outHeaders["set-cookie"];
            }
            delete outHeaders["x-frame-options"];
            delete outHeaders["cross-origin-resource-policy"];
            delete outHeaders["cross-origin-embedder-policy"];
            outHeaders["Cross-Origin-Resource-Policy"] = "cross-origin";
            outHeaders["Cross-Origin-Embedder-Policy"] = activeCoepPolicy;
            if (
              typeof outHeaders.location === "string" &&
              outHeaders.location.startsWith(upstreamOrigin)
            ) {
              outHeaders.location = proxyOrigin + outHeaders.location.slice(upstreamOrigin.length);
            }
            res.writeHead(upRes.statusCode || 200, outHeaders);
            upRes.pipe(res);
          },
        );
        upReq.on("error", (err) => {
          if (!res.headersSent) {
            res.writeHead(502, {
              "Content-Type": "text/plain; charset=utf-8",
              "Cross-Origin-Resource-Policy": "cross-origin",
              "Cross-Origin-Embedder-Policy": activeCoepPolicy,
            });
          }
          res.end(`Live auth proxy error: ${err.message}`);
        });
        req.pipe(upReq);
      });

      srv.on("upgrade", (req, socket, head) => {
        const host = String(req.headers.host || "").trim();
        const hostName = host.startsWith("[")
          ? host.slice(0, host.indexOf("]") + 1)
          : host.split(":")[0];
        if (
          !host ||
          !LOOPBACK_HOSTS.has(hostName) ||
          !upstreamPort ||
          !upstreamHostHeader ||
          closed
        ) {
          socket.destroy();
          return;
        }
        activeSockets.add(socket);
        const upstream = net.connect(upstreamPort, upstreamConnectHost, () => {
          const proxyOrigin = `http://127.0.0.1:${proxyPort}`;
          const jarCookie = serializeJarCookieHeader(cookieJar, req.url || "/");
          const lines = [`${req.method || "GET"} ${req.url || "/"} HTTP/1.1`];
          for (let i = 0; i < req.rawHeaders.length; i += 2) {
            const k = req.rawHeaders[i];
            let v = req.rawHeaders[i + 1];
            const lower = k.toLowerCase();
            if (lower === "cookie") continue;
            if (lower === "host") v = upstreamHostHeader;
            else if (lower === "origin" && v === proxyOrigin) v = upstreamOrigin;
            lines.push(`${k}: ${v}`);
          }
          if (jarCookie) lines.push(`Cookie: ${jarCookie}`);
          upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
          if (head && head.byteLength > 0) upstream.write(head);
          upstream.pipe(socket);
          socket.pipe(upstream);
        });
        activeSockets.add(upstream);
        const teardown = () => {
          activeSockets.delete(socket);
          activeSockets.delete(upstream);
          socket.destroy();
          upstream.destroy();
        };
        socket.on("error", teardown);
        upstream.on("error", teardown);
        socket.on("close", () => {
          activeSockets.delete(socket);
          upstream.destroy();
        });
        upstream.on("close", () => {
          activeSockets.delete(upstream);
          socket.destroy();
        });
      });

      await new Promise((resolveListen, rejectListen) => {
        srv.once("error", rejectListen);
        srv.listen(0, "127.0.0.1", resolveListen);
      });
      if (closed || myGen !== generation) {
        srv.closeAllConnections?.();
        await new Promise((r) => srv.close(() => r()));
        throw new Error("Live auth proxy reset during startup.");
      }
      const addr = srv.address();
      proxyServer = srv;
      proxyPort = typeof addr === "object" && addr ? addr.port : null;
      return proxyPort;
    })();
    try {
      return await startPromise;
    } finally {
      startPromise = null;
    }
  };

  return {
    async createBootstrapUrl({ devUrl, route = "/", storageState, coepPolicy = "credentialless" }) {
      configureUpstream(
        devUrl,
        "Refusing to send local signed-in session to non-loopback dev URL.",
        "Live signed-in bootstrap proxy requires an HTTP loopback dev server.",
      );
      const nextRoute = normalizeRoutePath(route || "/");
      const resolvedCoep = normalizeCoepPolicy(coepPolicy, "credentialless");
      activeCoepPolicy = resolvedCoep;
      const port = await ensureStarted();
      pruneExpired();
      while (pendingBootstraps.size >= 32) {
        const oldestKey = pendingBootstraps.keys().next().value;
        if (oldestKey === undefined) break;
        pendingBootstraps.delete(oldestKey);
      }
      const token = randomBytes(24).toString("hex");
      pendingBootstraps.set(token, {
        storageState,
        nextRoute,
        coepPolicy: resolvedCoep,
        expiresAt: Date.now() + 30_000,
      });
      return `http://127.0.0.1:${port}/__canvas_auth_bootstrap?token=${token}`;
    },
    async createLiveProxyUrl({ devUrl, coepPolicy = "require-corp" }) {
      configureUpstream(
        devUrl,
        "Refusing to proxy non-loopback dev URL.",
        "Live web COEP proxy requires an HTTP loopback dev server.",
      );
      if (bootstrapAuthLoaded) {
        pendingBootstraps.clear();
        cookieJar.clear();
        bootstrapAuthLoaded = false;
      }
      activeCoepPolicy = normalizeCoepPolicy(coepPolicy, "require-corp");
      const port = await ensureStarted();
      return `http://127.0.0.1:${port}`;
    },
    clearPending() {
      pendingBootstraps.clear();
    },
    async reset() {
      await teardownServer();
    },
    async close() {
      closed = true;
      await teardownServer();
    },
  };
}

const TARGET_IDS_BY_LENGTH = Object.keys(TARGET_SPECS).sort((a, b) => b.length - a.length);
const TARGET_WARNING_MATCHERS = TARGET_IDS_BY_LENGTH.map((id) => ({
  id,
  re: new RegExp(
    `(?:^|[^a-z0-9-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?::|[^a-z0-9-]|$)`,
    "i",
  ),
}));

function extractTargetWarnings(warnings, laneTargets) {
  const map = new Map();
  if (!Array.isArray(warnings) || warnings.length === 0) return map;
  const laneSet = new Set(laneTargets);
  for (const raw of warnings) {
    const msg = String(raw || "").trim();
    if (!msg) continue;
    const matched = [];
    for (const { id, re } of TARGET_WARNING_MATCHERS) {
      if (re.test(msg)) matched.push(id);
    }
    if (matched.length > 0) {
      const inLane = matched.filter((id) => laneSet.has(id));
      for (const id of inLane.length > 0 ? inLane : matched) {
        if (!map.has(id)) map.set(id, msg);
      }
      continue;
    }
    if (/\bmacos\b/i.test(msg) && laneSet.has("macos")) {
      if (!map.has("macos")) map.set("macos", msg);
      continue;
    }
    if (/\b(mobile|peach|simulator|sandbox)\b/i.test(msg)) {
      const peachTargets = laneTargets.filter((id) => TARGET_SPECS[id]?.engine === "peach");
      if (peachTargets.length > 0) {
        for (const id of peachTargets) {
          if (!map.has(id)) map.set(id, msg);
        }
        continue;
      }
    }
    for (const id of laneTargets) {
      if (!map.has(id)) map.set(id, msg);
    }
  }
  return map;
}

function positiveFinite(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function startCanvasBoardServer(paths, opts = {}) {
  ensureCanvasDirs(paths);
  const appDir = findAppDir(paths.worktreeRoot, paths.invocationDir);
  const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
  const sourceKey = resolveSourceKey(opts, devEnv);
  const warmRuntime = createWarmCaptureRuntime();
  const liveWebAuthProxy = createLiveWebAuthProxy();
  const liveWebSignedOutProxy = createLiveWebAuthProxy();
  let sandboxLeaseRelease = null;
  let liveLeaseRelease = null;
  let liveMobileTarget = null;
  let liveMobileSlotId = null;
  const releaseSandboxLease = () => {
    const rel = sandboxLeaseRelease;
    sandboxLeaseRelease = null;
    rel?.();
  };
  const holdSandboxLease = () => {
    if (!sandboxLeaseRelease) sandboxLeaseRelease = warmRuntime.holdLease();
  };
  let resumeAfterLive = null;
  const setLiveLease = (active, targetId = null, orientation = null) => {
    const prevLiveMobile = liveMobileTarget;
    const prevLiveSlot = liveMobileSlotId;
    if (active) {
      if (!liveLeaseRelease) liveLeaseRelease = warmRuntime.holdLease();
      liveMobileTarget =
        typeof targetId === "string" && TARGET_SPECS[targetId]?.engine === "peach"
          ? targetId
          : null;
      liveMobileSlotId = liveMobileTarget
        ? resolveMobileSlotId(liveMobileTarget, orientation)
        : null;
      if (
        (prevLiveMobile && prevLiveMobile !== liveMobileTarget) ||
        (prevLiveSlot && prevLiveSlot !== liveMobileSlotId)
      ) {
        resumeAfterLive?.();
      }
    } else {
      liveMobileTarget = null;
      liveMobileSlotId = null;
      const rel = liveLeaseRelease;
      liveLeaseRelease = null;
      rel?.();
      if (prevLiveMobile) resumeAfterLive?.();
    }
  };

  let mobileConcurrencyGate = null;
  let notifySandboxSse = null;
  const sandboxManager =
    opts.sandboxManager ??
    createSandboxManager({
      onStateChange: () => notifySandboxSse?.(),
      onDisconnect: () => {
        mobileConcurrencyGate?.reset();
        releaseSandboxLease();
        notifySandboxSse?.();
      },
    });
  mobileConcurrencyGate = createMobileConcurrencyGate({
    defaultLimit: 4,
    ttlMs: 10_000,
    getMaxActive: async () => {
      const localMode = sandboxManager.isLocalSandbox();
      if (!localMode && !sandboxManager.getStatus().connected) {
        return { value: null, cacheable: false };
      }
      const health = localMode
        ? await getLocalCanvasHealth(3000)
        : await sandboxManager.getHealth().catch(() => null);
      if (!health) return { value: 1, cacheable: false };
      const raw = Number(health?.maxActive);
      return {
        value: Number.isInteger(raw) && raw > 0 ? Math.max(1, Math.min(8, raw)) : 4,
        cacheable: true,
      };
    },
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

  let syncError = null;
  const targetErrors = {};
  let lastSnapshot = null;
  let lastSyncedAt = null;
  let closed = false;
  let sandboxUserDisconnectSeq = 0;
  const initialBoardConfig = readBoardStateConfig(paths);
  const startupConvexUrl =
    String(devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || "")
      .trim()
      .replace(/\/+$/, "") || null;
  const startupHasSignedInSession = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, {
    convexUrl: startupConvexUrl,
  }).hasSession;
  let activeTheme =
    opts.initialTheme === "light" || opts.initialTheme === "dark"
      ? opts.initialTheme
      : initialBoardConfig.themes.length > 0
        ? initialBoardConfig.themes[0]
        : detectSystemTheme({ platform: opts.platform ?? process.platform });
  let activeSessionId =
    initialBoardConfig.sessions.length === 1 &&
    initialBoardConfig.sessions[0] === SIGNED_IN_SESSION_ID &&
    startupHasSignedInSession
      ? SIGNED_IN_SESSION_ID
      : initialBoardConfig.sessions.includes(DEFAULT_SESSION_ID)
        ? DEFAULT_SESSION_ID
        : startupHasSignedInSession
          ? SIGNED_IN_SESSION_ID
          : DEFAULT_SESSION_ID;
  let macosTargetEnabled = false;
  let watchTimer = null;
  let macosWatchTimer = null;
  const extraRoutes = new Set();

  // Independent web queue, macOS queue, + per-slot mobile locks/queues so web, macOS, and distinct
  // mobile simulators (`ios-17-pro`, `and-pixel-10`, `ios-duo-closed`, `ios-duo-book`) run concurrently.
  const webQueueState = { queue: [], active: null, activeTargets: [] };
  const macosQueueState = { queue: [], active: null, activeTargets: [] };
  const mobileQueueStates = new Map();
  const mobileLocks = new Map();
  let macosLock = Promise.resolve();
  const withMacosLock = (fn) => {
    const run = macosLock.then(() => {
      if (closed || shutdownController.signal.aborted) {
        throw new Error("Canvas board closed.");
      }
      return fn();
    });
    macosLock = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  const getMobileQueueState = (slotId) => {
    let st = mobileQueueStates.get(slotId);
    if (!st) {
      st = { queue: [], active: null, activeTargets: [] };
      mobileQueueStates.set(slotId, st);
    }
    return st;
  };
  const withMobileLock = (fn, slotId = "__default__") => {
    const key = String(slotId || "__default__");
    const prev = mobileLocks.get(key) || Promise.resolve();
    const run = prev.then(() => {
      if (closed || shutdownController.signal.aborted) {
        throw new Error("Canvas board closed.");
      }
      return fn();
    });
    const tail = run.then(
      () => {},
      () => {},
    );
    mobileLocks.set(key, tail);
    tail.finally(() => {
      if (mobileLocks.get(key) === tail) mobileLocks.delete(key);
    });
    return run;
  };

  // Real-time SSE broadcast & active MJPEG live stream tracking
  const sseClients = new Set();
  const activeStreamAborts = new Set();
  let sseTimer = null;
  const ssePendingReasons = new Set();
  const ssePendingTargets = new Set();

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
      platform: opts.platform,
      arch: opts.arch,
    });
    lastSnapshot = snap;
    macosTargetEnabled = snap.targets.some((t) => t.id === "macos");
    return snap;
  };

  const isDeferredForLive = (item) => {
    if (!item.background || !liveMobileTarget) return false;
    if (item.slotId && liveMobileSlotId) {
      return item.slotId === liveMobileSlotId;
    }
    return item.targets.includes(liveMobileTarget);
  };

  const isAnySyncing = () =>
    Boolean(webQueueState.active) ||
    Boolean(macosQueueState.active) ||
    Boolean(macosWatchTimer && macosTargetEnabled) ||
    [...mobileQueueStates.values()].some((st) => Boolean(st.active));

  const getSyncingTargets = () => {
    const set = new Set([...webQueueState.activeTargets, ...macosQueueState.activeTargets]);
    if (macosWatchTimer && macosTargetEnabled) set.add("macos");
    for (const q of webQueueState.queue) {
      for (const t of q.targets) set.add(t);
    }
    for (const q of macosQueueState.queue) {
      for (const t of q.targets) set.add(t);
    }
    for (const st of mobileQueueStates.values()) {
      for (const t of st.activeTargets) set.add(t);
      for (const q of st.queue) {
        if (isDeferredForLive(q)) continue;
        for (const t of q.targets) set.add(t);
      }
    }
    return [...set];
  };

  const flushSse = () => {
    sseTimer = null;
    if (closed || sseClients.size === 0) {
      ssePendingReasons.clear();
      ssePendingTargets.clear();
      return;
    }
    const payload = JSON.stringify({
      type: "update",
      reasons: [...ssePendingReasons],
      targets: [...ssePendingTargets],
      syncing: isAnySyncing(),
      syncingTargets: getSyncingTargets(),
      at: Date.now(),
    });
    ssePendingReasons.clear();
    ssePendingTargets.clear();
    const chunk = `event: update\ndata: ${payload}\n\n`;
    for (const client of sseClients) {
      try {
        client.res.write(chunk);
      } catch {
        clearInterval(client.keepalive);
        sseClients.delete(client);
      }
    }
  };

  const emitSseUpdate = (reason = "state", targetId = null, { immediate = false } = {}) => {
    if (closed || sseClients.size === 0) return;
    ssePendingReasons.add(reason);
    if (targetId) ssePendingTargets.add(targetId);
    if (immediate) {
      if (sseTimer) {
        clearTimeout(sseTimer);
        sseTimer = null;
      }
      flushSse();
      return;
    }
    if (!sseTimer) {
      sseTimer = setTimeout(flushSse, 60);
      sseTimer.unref?.();
    }
  };
  notifySandboxSse = () => emitSseUpdate("sandbox", null, { immediate: true });

  const drainLane = (laneState) => {
    if (laneState.active || closed || laneState.queue.length === 0) return;
    const nextIdx = laneState.queue.findIndex((q) => !isDeferredForLive(q));
    if (nextIdx < 0) return;
    const [item] = laneState.queue.splice(nextIdx, 1);
    syncError = null;
    laneState.activeTargets = item.targets;
    emitSseUpdate("sync", item.targets[0] ?? null);
    const isMobileLane = laneState !== webQueueState && laneState !== macosQueueState;
    laneState.active = (async () => {
      let releaseMobilePermit = false;
      let deferred = false;
      const laneCapturedTargets = new Set();
      try {
        if (isMobileLane) {
          await mobileConcurrencyGate.acquire(shutdownController.signal);
          releaseMobilePermit = true;
          if (closed || shutdownController.signal.aborted) {
            throw new Error("Canvas board closed.");
          }
          // Recheck live deferral after acquiring a permit: the user may have
          // opened this device in live mode while this background capture was
          // queued behind another lane.
          if (isDeferredForLive(item)) {
            deferred = true;
            const existing = laneState.queue.find((q) => q.key === item.key);
            if (existing) {
              existing.promise.then(item.resolve, item.reject);
            } else {
              const firstBg = laneState.queue.findIndex((q) => q.background);
              if (firstBg >= 0) laneState.queue.splice(firstBg, 0, item);
              else laneState.queue.push(item);
            }
            return;
          }
        }
        const snap = await runCanvasSync(paths, {
          devPort: opts.devPort,
          devUrl: opts.devUrl,
          warmRuntime,
          sandboxManager,
          attachSandbox: true,
          withMobileLock,
          withMacosLock,
          platform: opts.platform,
          arch: opts.arch,
          runMacosCommand: opts.runMacosCommand,
          extraRoutes: [...extraRoutes],
          signal: shutdownController.signal,
          onFrameCaptured: ({ job }) => {
            if (job?.target) {
              laneCapturedTargets.add(job.target);
              delete targetErrors[job.target];
            }
            emitSseUpdate("frame", job?.target ?? null, { immediate: true });
          },
          ...item.syncOpts,
        });
        const perTargetWarnings = extractTargetWarnings(snap?.warnings ?? [], item.targets);
        for (const tid of item.targets) {
          if (perTargetWarnings.has(tid)) {
            targetErrors[tid] = perTargetWarnings.get(tid);
          } else {
            delete targetErrors[tid];
          }
        }
        lastSnapshot = snap;
        lastSyncedAt = snap.syncedAt || new Date().toISOString();
        item.resolve(snap);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        syncError = errMsg;
        if (!closed && !shutdownController.signal.aborted) {
          for (const tid of item.targets) {
            if (!laneCapturedTargets.has(tid)) {
              targetErrors[tid] = errMsg;
            }
          }
        }
        item.reject(err);
      } finally {
        if (releaseMobilePermit) mobileConcurrencyGate.release();
        if (!deferred && !closed && sandboxManager.getStatus().connected) holdSandboxLease();
        laneState.active = null;
        laneState.activeTargets = [];
        emitSseUpdate("sync", item.targets[0] ?? null);
        drainLane(laneState);
      }
    })();
  };

  const drainAllLanes = () => {
    drainLane(webQueueState);
    drainLane(macosQueueState);
    for (const st of mobileQueueStates.values()) {
      drainLane(st);
    }
  };
  resumeAfterLive = () => drainAllLanes();

  const enqueueOnLane = (
    laneState,
    { key, syncOpts: cleanOpts, targets, slotId = null, background = false },
  ) => {
    const existingIdx = laneState.queue.findIndex((q) => q.key === key);
    if (existingIdx >= 0) {
      const existing = laneState.queue[existingIdx];
      if (!background && existing.background) {
        existing.background = false;
        laneState.queue.splice(existingIdx, 1);
        const firstBg = laneState.queue.findIndex((q) => q.background);
        if (firstBg >= 0) laneState.queue.splice(firstBg, 0, existing);
        else laneState.queue.push(existing);
        drainLane(laneState);
      }
      return existing.promise;
    }
    const foregroundCount = laneState.queue.filter((q) => !q.background).length;
    if (!background && foregroundCount >= 8) {
      return Promise.reject(new HttpError(429, "Sync queue is full; try again shortly."));
    }
    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const entry = {
      key,
      syncOpts: cleanOpts,
      targets,
      slotId,
      background,
      promise,
      resolve: resolveFn,
      reject: rejectFn,
    };
    if (background) {
      laneState.queue.push(entry);
    } else {
      const firstBg = laneState.queue.findIndex((q) => q.background);
      if (firstBg >= 0) laneState.queue.splice(firstBg, 0, entry);
      else laneState.queue.push(entry);
    }
    drainLane(laneState);
    return promise;
  };

  const triggerSync = (syncOpts = {}) => {
    if (closed) return Promise.resolve(currentSnapshot());
    const background = Boolean(syncOpts.background);
    const { background: _bg, ...cleanOpts } = syncOpts;
    const allTargets = currentSnapshot().targets.map((t) => t.id);
    const requestedTargets =
      Array.isArray(cleanOpts.targets) && cleanOpts.targets.length ? cleanOpts.targets : allTargets;
    const webTargets = requestedTargets.filter((id) => TARGET_SPECS[id]?.engine === "web");
    const macosTargets = requestedTargets.filter((id) => TARGET_SPECS[id]?.engine === "macos");
    const mobileTargets = requestedTargets.filter((id) => TARGET_SPECS[id]?.engine === "peach");
    const promises = [];

    if (webTargets.length > 0) {
      const webSessionId = cleanOpts.sessionId ?? activeSessionId;
      const webOpts = { ...cleanOpts, targets: webTargets, sessionId: webSessionId };
      const key = JSON.stringify({
        lane: "web",
        fresh: Boolean(webOpts.fresh),
        routes: webOpts.routes ?? null,
        targets: webTargets,
        themes: webOpts.themes ?? null,
        orientations: webOpts.orientations ?? null,
        sessionId: webSessionId,
      });
      promises.push(
        enqueueOnLane(webQueueState, {
          key,
          syncOpts: webOpts,
          targets: webTargets,
          background,
        }),
      );
    }

    if (macosTargets.length > 0) {
      const macosSessionId = cleanOpts.sessionId ?? activeSessionId;
      const macosOpts = { ...cleanOpts, targets: macosTargets, sessionId: macosSessionId };
      const key = JSON.stringify({
        lane: "macos",
        fresh: Boolean(macosOpts.fresh),
        rebuild: Boolean(macosOpts.rebuild),
        routes: macosOpts.routes ?? null,
        targets: macosTargets,
        themes: macosOpts.themes ?? null,
        orientations: macosOpts.orientations ?? null,
        sessionId: macosSessionId,
      });
      promises.push(
        enqueueOnLane(macosQueueState, {
          key,
          syncOpts: macosOpts,
          targets: macosTargets,
          background,
        }),
      );
    }

    if (mobileTargets.length > 0) {
      // Split mobile requests by slotId so distinct devices (`ios-17-pro`, `and-pixel-10`,
      // `ios-duo-closed`, `ios-duo-book`) execute concurrently!
      const bySlot = new Map();
      for (const tid of mobileTargets) {
        const spec = TARGET_SPECS[tid];
        if (!spec) continue;
        const orients =
          Array.isArray(cleanOpts.orientations) && cleanOpts.orientations.length
            ? cleanOpts.orientations.filter((o) => spec.orientations.includes(o))
            : spec.orientations;
        for (const o of orients.length ? orients : [spec.orientations[0]]) {
          const sid = resolveMobileSlotId(tid, o) || tid;
          if (!bySlot.has(sid)) bySlot.set(sid, { targets: new Set(), orientations: new Set() });
          const bucket = bySlot.get(sid);
          bucket.targets.add(tid);
          bucket.orientations.add(o);
        }
      }
      for (const [slotId, bucket] of bySlot.entries()) {
        const slotTargets = [...bucket.targets];
        const slotOrients = [...bucket.orientations];
        const mobileSessionId = cleanOpts.sessionId ?? activeSessionId;
        const slotOpts = {
          ...cleanOpts,
          targets: slotTargets,
          orientations: slotOrients,
          sessionId: mobileSessionId,
        };
        const key = JSON.stringify({
          lane: `mobile:${slotId}`,
          fresh: Boolean(slotOpts.fresh),
          routes: slotOpts.routes ?? null,
          targets: slotTargets,
          themes: slotOpts.themes ?? null,
          orientations: slotOrients,
          sessionId: mobileSessionId,
        });
        promises.push(
          enqueueOnLane(getMobileQueueState(slotId), {
            key,
            syncOpts: slotOpts,
            targets: slotTargets,
            slotId,
            background,
          }),
        );
      }
    }

    if (promises.length === 0) return Promise.resolve(currentSnapshot());
    if (promises.length === 1) return promises[0];
    return Promise.all(promises).then((snaps) => {
      const mergedWarnings = [
        ...new Set(snaps.flatMap((s) => (Array.isArray(s?.warnings) ? s.warnings : []))),
      ];
      const base = currentSnapshot();
      return mergedWarnings.length ? { ...base, warnings: mergedWarnings } : base;
    });
  };

  const getActiveBoardThemes = (cfg = readBoardStateConfig(paths)) => {
    if (Array.isArray(cfg?.themes) && cfg.themes.length > 0) {
      return [...new Set(cfg.themes.filter((t) => t === "light" || t === "dark"))];
    }
    return [activeTheme];
  };

  const getActiveBoardSessions = ({
    requireSavedSignedIn = false,
    cfg = readBoardStateConfig(paths),
  } = {}) => {
    const base =
      Array.isArray(cfg?.sessions) && cfg.sessions.length > 1
        ? [...cfg.sessions]
        : [activeSessionId];
    if (!base.includes(activeSessionId)) base.unshift(activeSessionId);
    const deduped = [
      ...new Set(base.filter((s) => s === DEFAULT_SESSION_ID || s === SIGNED_IN_SESSION_ID)),
    ];
    if (!requireSavedSignedIn) return deduped.length ? deduped : [DEFAULT_SESSION_ID];
    const latestEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
    const convexUrl =
      String(latestEnv.VITE_CONVEX_URL || latestEnv.CONVEX_URL || "")
        .trim()
        .replace(/\/+$/, "") || null;
    const hasSignedIn = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, { convexUrl }).hasSession;
    const filtered = deduped.filter((s) => s === DEFAULT_SESSION_ID || hasSignedIn);
    return filtered.length ? filtered : [DEFAULT_SESSION_ID];
  };

  const areAllScreensCached = (snap, { target, theme, orientation, sessionId }) => {
    if (!snap || !Array.isArray(snap.screens) || snap.screens.length === 0) return false;
    const spec = TARGET_SPECS[target];
    const filteredScreens =
      spec?.engine === "macos"
        ? snap.screens.filter((s) => s.macos !== false)
        : spec?.engine === "peach"
          ? snap.screens.filter((s) => s.native !== false)
          : snap.screens.filter((s) => s.web !== false);
    const screenList = filteredScreens.length > 0 ? filteredScreens : snap.screens.slice(0, 1);
    const vk = makeVariantKey(target, theme, orientation, sessionId);
    return screenList.every((s) => Boolean(s?.variants?.[vk]?.frameFile));
  };

  const hasUncachedForTarget = (snap, { target, themes, orientations = null, sessionId }) => {
    const spec = TARGET_SPECS[target];
    if (!spec) return true;
    const orients =
      Array.isArray(orientations) && orientations.length > 0 ? orientations : spec.orientations;
    for (const theme of themes) {
      for (const orientation of orients) {
        if (!areAllScreensCached(snap, { target, theme, orientation, sessionId })) {
          return true;
        }
      }
    }
    return false;
  };

  const macosPrewarmThemes = (primary = activeTheme) => [
    primary === "light" ? "light" : "dark",
    primary === "light" ? "dark" : "light",
  ];

  const prewarmMacos = (
    themesInput = macosPrewarmThemes(activeTheme),
    {
      fresh = false,
      rebuild = false,
      routes = undefined,
      sessionId = activeSessionId,
      sessions = null,
    } = {},
  ) => {
    if (closed) return;
    const snap = currentSnapshot();
    if (!snap.targets.some((t) => t.id === "macos")) return;
    const rawThemes = Array.isArray(themesInput) ? themesInput : [themesInput];
    const themes = [...new Set(rawThemes.filter((t) => t === "light" || t === "dark"))];
    if (!themes.length) return;
    const rawSessions =
      Array.isArray(sessions) && sessions.length ? sessions : [sessionId || activeSessionId];
    const finalSessions = [
      ...new Set(rawSessions.filter((s) => s === DEFAULT_SESSION_ID || s === SIGNED_IN_SESSION_ID)),
    ];
    for (const sess of finalSessions.length ? finalSessions : [activeSessionId]) {
      const themesToSync =
        fresh || rebuild || (Array.isArray(routes) && routes.length > 0)
          ? themes
          : themes.filter(
              (t) =>
                !areAllScreensCached(snap, {
                  target: "macos",
                  theme: t,
                  orientation: "landscape",
                  sessionId: sess,
                }),
            );
      if (themesToSync.length === 0) continue;
      void triggerSync({
        background: true,
        fresh,
        ...(rebuild ? { rebuild: true } : {}),
        ...(routes ? { routes } : {}),
        targets: ["macos"],
        themes: themesToSync,
        sessionId: sess,
      }).catch(() => {});
    }
  };

  const prewarmAllMobile = (
    theme = activeTheme,
    preferredTarget = null,
    preferredOrientation = null,
    { fresh = false, sessionId = activeSessionId, themes = null, sessions = null } = {},
  ) => {
    if (closed || !sandboxManager.getStatus().mobileUnlocked) return;
    const snap = currentSnapshot();
    const mobileTargets = snap.targets
      .filter((t) => t.engine === "peach" && !t.locked)
      .map((t) => t.id);
    if (mobileTargets.length === 0) return;

    const rawThemes =
      Array.isArray(themes) && themes.length
        ? themes
        : Array.isArray(theme) && theme.length
          ? theme
          : [theme || activeTheme];
    const finalThemes = [...new Set(rawThemes.filter((t) => t === "light" || t === "dark"))];
    if (finalThemes.length === 0) finalThemes.push(activeTheme);

    const rawSessions =
      Array.isArray(sessions) && sessions.length ? sessions : [sessionId || activeSessionId];
    const finalSessions = [
      ...new Set(rawSessions.filter((s) => s === DEFAULT_SESSION_ID || s === SIGNED_IN_SESSION_ID)),
    ];
    if (finalSessions.length === 0) finalSessions.push(activeSessionId);
    finalSessions.sort((a, b) => (a === activeSessionId ? -1 : b === activeSessionId ? 1 : 0));

    // Launch active-theme primary slots (`ios`, `android`, and `ios-duo` `closed`) IN PARALLEL first.
    const primaryJobs = [];
    for (const id of ["ios", "android", "ios-duo"]) {
      if (!mobileTargets.includes(id)) continue;
      const spec = TARGET_SPECS[id];
      if (!spec) continue;
      const firstOrient = id === "ios-duo" ? "closed" : spec.orientations[0];
      primaryJobs.push({ id, orient: firstOrient });
    }
    // Any custom peach targets not in the standard trio
    for (const id of mobileTargets) {
      if (id === "ios" || id === "android" || id === "ios-duo") continue;
      const spec = TARGET_SPECS[id];
      if (!spec) continue;
      primaryJobs.push({ id, orient: spec.orientations[0] });
    }
    // If user explicitly clicked a secondary ios-duo posture (open/laptop), include it immediately
    if (
      preferredTarget === "ios-duo" &&
      preferredOrientation &&
      preferredOrientation !== "closed" &&
      TARGET_SPECS["ios-duo"]?.orientations.includes(preferredOrientation)
    ) {
      primaryJobs.push({ id: "ios-duo", orient: preferredOrientation });
    }
    // Prioritize preferredTarget (and exact preferredOrientation) first when kicking off promises
    const jobPriority = (j) => {
      if (preferredTarget && j.id === preferredTarget) {
        return preferredOrientation && j.orient === preferredOrientation ? 0 : 1;
      }
      return 2;
    };
    primaryJobs.sort((a, b) => jobPriority(a) - jobPriority(b));

    const primaryPromises = [];
    for (const sess of finalSessions) {
      for (const { id, orient } of primaryJobs) {
        const themesToSync = fresh
          ? finalThemes
          : finalThemes.filter(
              (t) =>
                !areAllScreensCached(snap, {
                  target: id,
                  theme: t,
                  orientation: orient,
                  sessionId: sess,
                }),
            );
        if (themesToSync.length === 0) continue;
        primaryPromises.push(
          triggerSync({
            background: true,
            fresh,
            targets: [id],
            themes: themesToSync,
            orientations: [orient],
            sessionId: sess,
          }).catch(() => {}),
        );
      }
    }

    // Queue `ios-duo` secondary postures (`open` -> `laptop`) after primary active-theme
    // screens are dispatched & settled so primary devices never contend for resources.
    if (mobileTargets.includes("ios-duo")) {
      const duoSpec = TARGET_SPECS["ios-duo"];
      const secondaryOrients = ["open", "laptop"].filter(
        (o) =>
          duoSpec?.orientations.includes(o) &&
          !(preferredTarget === "ios-duo" && preferredOrientation === o),
      );
      if (secondaryOrients.length > 0) {
        void Promise.allSettled(primaryPromises).then(() => {
          if (closed || !sandboxManager.getStatus().mobileUnlocked) return;
          const latestSnap = fresh ? null : currentSnapshot();
          for (const sess of finalSessions) {
            for (const orient of secondaryOrients) {
              const themesToSync = fresh
                ? finalThemes
                : finalThemes.filter(
                    (t) =>
                      !areAllScreensCached(latestSnap, {
                        target: "ios-duo",
                        theme: t,
                        orientation: orient,
                        sessionId: sess,
                      }),
                  );
              if (themesToSync.length === 0) continue;
              void triggerSync({
                background: true,
                fresh,
                targets: ["ios-duo"],
                themes: themesToSync,
                orientations: [orient],
                sessionId: sess,
              }).catch(() => {});
            }
          }
        });
      }
    }
  };

  const ensureDevPort = async () => {
    if (opts.devPort) return opts.devPort;
    const existing = warmRuntime.getDevPort();
    if (existing) return existing;
    const inFlight = await warmRuntime.waitForDevPort?.();
    if (inFlight) return inFlight;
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

  // Watch app & backend source directories for automatic surface-scoped live recapture
  const watcherMap = new Map();
  const watchedFileNamesByDir = new Map();
  const dirtyWatchSurfaces = { web: false, mobile: false, macos: false };
  if (opts.watch !== false) {
    const routesTsPath = join(appDir, "routes.ts");
    const resolveWatchTargets = () => {
      const extraDirs = resolveConfiguredRouteDirs(paths.worktreeRoot, appDir).map((d) => d.dir);
      const dirs = [
        ...new Set([
          join(appDir, "routes"),
          ...extraDirs,
          join(appDir, "components"),
          join(appDir, "web"),
          join(appDir, "macos"),
          join(appDir, "lib"),
          join(appDir, "styles"),
          join(appDir, "app"),
          join(appDir, "src", "app"),
          join(paths.worktreeRoot, "packages", "backend", "convex"),
        ]),
      ].filter((d) => {
        try {
          return existsSync(d) && statSync(d).isDirectory();
        } catch {
          return false;
        }
      });
      const filesByDir = new Map();
      for (const filePath of [
        routesTsPath,
        join(appDir, "_desktop.ts"),
        join(appDir, "_desktop.tsx"),
        join(appDir, "_commands.ts"),
        join(appDir, "_commands.tsx"),
        join(appDir, "layout.tsx"),
        join(appDir, "one.config.ts"),
        join(appDir, "disposabl.json"),
        join(paths.worktreeRoot, "disposabl.json"),
      ]) {
        const parent = dirname(filePath);
        if (!existsSync(parent)) continue;
        let names = filesByDir.get(parent);
        if (!names) {
          names = new Set();
          filesByDir.set(parent, names);
        }
        names.add(basename(filePath));
      }
      return { dirs, filesByDir };
    };
    const scheduleWatchSync = (changedAbsPath = null) => {
      if (closed) return;
      const surfaces = changedAbsPath
        ? classifySurfaceForPath(relative(paths.worktreeRoot, changedAbsPath))
        : { web: true, mobile: true, macos: true };
      if (!surfaces.web && !surfaces.mobile && !surfaces.macos) return;
      if (surfaces.web) dirtyWatchSurfaces.web = true;
      if (surfaces.mobile) dirtyWatchSurfaces.mobile = true;
      if (surfaces.macos) dirtyWatchSurfaces.macos = true;

      if (dirtyWatchSurfaces.web || dirtyWatchSurfaces.mobile) {
        if (watchTimer) clearTimeout(watchTimer);
        watchTimer = setTimeout(() => {
          watchTimer = null;
          if (closed) return;
          const runWeb = dirtyWatchSurfaces.web;
          const runMobile = dirtyWatchSurfaces.mobile;
          dirtyWatchSurfaces.web = false;
          dirtyWatchSurfaces.mobile = false;
          syncWatchers();
          emitSseUpdate("state");
          if (runWeb) {
            const watchThemes = getActiveBoardThemes();
            const watchSessions = getActiveBoardSessions({ requireSavedSignedIn: true });
            for (const sess of watchSessions) {
              void triggerSync({
                targets: ["web-desktop", "web-mobile"],
                themes: watchThemes,
                sessionId: sess,
              }).catch(() => {});
            }
          }
          if (runMobile && sandboxManager.getStatus().mobileUnlocked) {
            const watchThemes = getActiveBoardThemes();
            const watchSessions = getActiveBoardSessions({ requireSavedSignedIn: true });
            prewarmAllMobile(watchThemes[0], viewTargetContext, null, {
              themes: watchThemes,
              sessions: watchSessions,
            });
          }
        }, 450);
        watchTimer.unref();
      }
      if (dirtyWatchSurfaces.macos && isMacosHostSupported(opts.platform, opts.arch)) {
        if (macosWatchTimer) clearTimeout(macosWatchTimer);
        macosWatchTimer = setTimeout(() => {
          macosWatchTimer = null;
          if (closed) return;
          dirtyWatchSurfaces.macos = false;
          syncWatchers();
          const watchSessions = getActiveBoardSessions({ requireSavedSignedIn: true });
          prewarmMacos(macosPrewarmThemes(activeTheme), { sessions: watchSessions });
          emitSseUpdate("sync", "macos");
        }, 1200);
        macosWatchTimer.unref();
      }
    };
    const syncWatchers = () => {
      if (closed) return;
      const { dirs, filesByDir } = resolveWatchTargets();
      const desiredKeys = new Set([
        ...dirs.map((d) => `dir:${d}`),
        ...[...filesByDir.keys()].map((parent) => `files:${parent}`),
      ]);
      for (const [k, w] of watcherMap.entries()) {
        if (!desiredKeys.has(k)) {
          try {
            w.close();
          } catch {
            /* ignore */
          }
          watcherMap.delete(k);
        }
      }
      for (const d of dirs) {
        const key = `dir:${d}`;
        if (watcherMap.has(key)) continue;
        try {
          const w = watch(d, { recursive: true }, (_ev, file) => {
            if (
              file &&
              /(node_modules|_generated|\.disposabl|routes\.d\.ts|\.d\.(?:swift|kt)\.ts$)/.test(
                String(file),
              )
            )
              return;
            scheduleWatchSync(file ? join(d, String(file)) : d);
          });
          w.on("error", () => {
            watcherMap.delete(key);
          });
          watcherMap.set(key, w);
        } catch {
          /* ignore unsupported recursive watch */
        }
      }
      for (const [parent, names] of filesByDir.entries()) {
        watchedFileNamesByDir.set(parent, names);
        const key = `files:${parent}`;
        if (watcherMap.has(key)) continue;
        try {
          // Watch parent directory non-recursively so atomic-rename saves never orphan on deleted inodes
          const w = watch(parent, { recursive: false }, (_ev, file) => {
            const allowed = watchedFileNamesByDir.get(parent);
            if (!allowed) return;
            if (file && !allowed.has(basename(String(file)))) return;
            scheduleWatchSync(file ? join(parent, String(file)) : null);
          });
          w.on("error", () => {
            watcherMap.delete(key);
          });
          watcherMap.set(key, w);
        } catch {
          /* ignore unsupported watch */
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
          initialTheme: activeTheme,
        });
        const buf = Buffer.from(html, "utf8");
        const crossOriginIsolatedBoard = sandboxManager.getStatus().localMode === "peach-daemon";
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": buf.byteLength,
          "Cache-Control": "no-store",
          "Set-Cookie": `${cookieName}=${authToken}; HttpOnly; SameSite=Strict; Path=/`,
          ...SECURITY_HEADERS,
          ...(crossOriginIsolatedBoard
            ? {
                "Cross-Origin-Opener-Policy": "same-origin",
                "Cross-Origin-Embedder-Policy": "require-corp",
              }
            : {}),
        });
        return res.end(buf);
      }

      if (p === "/api/health" && method === "GET") {
        return sendJson(res, 200, { ok: true, appId: paths.appId, pid: process.pid });
      }

      if (p === "/api/events" && method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
          ...SECURITY_HEADERS,
        });
        res.flushHeaders?.();
        res.write(
          `event: update\ndata: ${JSON.stringify({
            type: "connected",
            syncing: isAnySyncing(),
            syncingTargets: getSyncingTargets(),
            at: Date.now(),
          })}\n\n`,
        );
        const keepalive = setInterval(() => {
          try {
            res.write(": keepalive\n\n");
          } catch {
            cleanup();
          }
        }, 20_000);
        keepalive.unref?.();
        const client = { res, keepalive };
        const cleanup = () => {
          clearInterval(keepalive);
          sseClients.delete(client);
        };
        sseClients.add(client);
        req.on("close", cleanup);
        res.on("close", cleanup);
        return;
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
          boardConfig: readBoardStateConfig(paths),
          savedStates: readSavedStates(paths),
          targetErrors: { ...targetErrors },
          crossOriginIsolatedBoard: sandbox.localMode === "peach-daemon",
          sandbox,
          view: viewState,
          viewEvents: viewLog,
          activeTheme,
          devUrl: getDevUrl(),
          syncing: isAnySyncing(),
          syncingTargets: getSyncingTargets(),
          syncError,
        });
      }

      if (p === "/api/board-config" && method === "PATCH") {
        const body = await readJsonBody(req);
        const prevConfig = readBoardStateConfig(paths);
        const prevEffectiveThemes =
          prevConfig.themes.length > 0 ? prevConfig.themes : [activeTheme];
        let boardConfig;
        try {
          boardConfig = updateBoardStateConfig(paths, body);
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        if (body.themes !== undefined && boardConfig.themes.length > 0) {
          if (boardConfig.themes.length === 1 || !boardConfig.themes.includes(activeTheme)) {
            activeTheme = boardConfig.themes[0];
          }
        }
        if (body.sessions !== undefined && boardConfig.sessions.length > 0) {
          if (boardConfig.sessions.length === 1) {
            activeSessionId = boardConfig.sessions[0];
          } else if (
            boardConfig.sessions.includes(SIGNED_IN_SESSION_ID) &&
            !prevConfig.sessions.includes(SIGNED_IN_SESSION_ID)
          ) {
            activeSessionId = SIGNED_IN_SESSION_ID;
          } else if (!boardConfig.sessions.includes(activeSessionId)) {
            activeSessionId = boardConfig.sessions[0];
          }
        }
        const nextEffectiveThemes =
          boardConfig.themes.length > 0 ? boardConfig.themes : [activeTheme];
        const addedThemes = nextEffectiveThemes.filter((t) => !prevEffectiveThemes.includes(t));
        const sessionsChanged =
          body.sessions !== undefined &&
          (boardConfig.sessions.length !== prevConfig.sessions.length ||
            boardConfig.sessions.some((s, i) => s !== prevConfig.sessions[i]));
        const shouldSync =
          body.sync !== false &&
          ((sessionsChanged &&
            (boardConfig.sessions.includes(SIGNED_IN_SESSION_ID) ||
              boardConfig.sessions.some((s) => !prevConfig.sessions.includes(s)))) ||
            (body.themes !== undefined && addedThemes.length > 0));
        if (shouldSync) {
          const syncThemes = nextEffectiveThemes;
          const syncSessions = boardConfig.sessions;
          for (const sess of syncSessions) {
            void triggerSync({
              background: true,
              targets: ["web-desktop", "web-mobile"],
              themes: syncThemes,
              sessionId: sess,
            }).catch(() => {});
          }
          prewarmMacos([...new Set([...syncThemes, ...macosPrewarmThemes(activeTheme)])], {
            sessions: syncSessions,
          });
          if (sandboxManager.getStatus().mobileUnlocked) {
            prewarmAllMobile(syncThemes[0], viewTargetContext, null, {
              themes: syncThemes,
              sessions: syncSessions,
            });
          }
        }
        emitSseUpdate("state");
        return sendJson(res, 200, { ok: true, boardConfig });
      }

      if (p === "/api/states" && method === "GET") {
        return sendJson(res, 200, {
          boardConfig: readBoardStateConfig(paths),
          states: readSavedStates(paths),
        });
      }

      if (p === "/api/states" && method === "POST") {
        const body = await readJsonBody(req);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name) {
          return sendJson(res, 400, { ok: false, error: "State name is required." });
        }
        const target = typeof body.target === "string" ? body.target.trim() : "";
        const spec = TARGET_SPECS[target];
        if (!spec) {
          return sendJson(res, 400, { ok: false, error: `Unknown target "${target}".` });
        }
        if (typeof body.route !== "string" || !body.route.trim()) {
          return sendJson(res, 400, { ok: false, error: "State route is required." });
        }
        let route;
        try {
          route = normalizeRoutePath(body.route);
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : "Invalid route.",
          });
        }
        const theme = body.theme === "light" ? "light" : body.theme === "dark" ? "dark" : null;
        if (!theme) {
          return sendJson(res, 400, {
            ok: false,
            error: `Invalid theme "${String(body.theme)}"; expected "light" or "dark".`,
          });
        }
        const orientation = typeof body.orientation === "string" ? body.orientation.trim() : "";
        if (!orientation || !spec.orientations.includes(orientation)) {
          return sendJson(res, 400, {
            ok: false,
            error: `Invalid orientation "${orientation}" for ${target}.`,
          });
        }
        const sessionId =
          body.sessionId === SIGNED_IN_SESSION_ID
            ? SIGNED_IN_SESSION_ID
            : body.sessionId === DEFAULT_SESSION_ID
              ? DEFAULT_SESSION_ID
              : null;
        if (!sessionId) {
          return sendJson(res, 400, {
            ok: false,
            error: `Invalid sessionId "${String(body.sessionId)}"; expected "signed-out" or "signed-in".`,
          });
        }
        if (body.steps !== undefined && !Array.isArray(body.steps)) {
          return sendJson(res, 400, { ok: false, error: "`steps` must be an array." });
        }
        if (body.group !== undefined && body.group !== null && typeof body.group !== "string") {
          return sendJson(res, 400, { ok: false, error: "`group` must be a string or null." });
        }
        const vp = spec.viewports[orientation] || Object.values(spec.viewports)[0];
        const rawFrameFile =
          body.frameFile !== undefined && body.frameFile !== null
            ? String(body.frameFile).trim()
            : "";
        let frameMeta;
        if (rawFrameFile) {
          if (
            !SAFE_FILE_RE.test(rawFrameFile) ||
            !rawFrameFile.endsWith(".png") ||
            !existsSync(join(paths.objectsDir, rawFrameFile))
          ) {
            return sendJson(res, 400, {
              ok: false,
              error: "Invalid or missing frameFile in Canvas object store.",
            });
          }
          let nodesFile = null;
          if (body.nodesFile !== undefined && body.nodesFile !== null && body.nodesFile !== "") {
            const rawNodesFile = String(body.nodesFile).trim();
            if (
              !SAFE_FILE_RE.test(rawNodesFile) ||
              !rawNodesFile.endsWith(".json") ||
              !existsSync(join(paths.objectsDir, rawNodesFile))
            ) {
              return sendJson(res, 400, {
                ok: false,
                error: "Invalid or missing nodesFile in Canvas object store.",
              });
            }
            nodesFile = rawNodesFile;
          }
          const viewportWidth = positiveFinite(body.viewportWidth) ?? vp.width;
          const viewportHeight = positiveFinite(body.viewportHeight) ?? vp.height;
          const contentWidth = positiveFinite(body.contentWidth) ?? viewportWidth;
          const contentHeight = positiveFinite(body.contentHeight) ?? viewportHeight;
          const scrollable =
            typeof body.scrollable === "boolean"
              ? body.scrollable
              : contentHeight > viewportHeight + 4;
          frameMeta = {
            frameFile: rawFrameFile,
            nodesFile,
            viewportWidth,
            viewportHeight,
            contentWidth,
            contentHeight,
            scrollable,
          };
        } else {
          const captureLive = Boolean(body.captureLive);
          const steps = Array.isArray(body.steps) ? body.steps : [];
          if (captureLive && spec.engine === "web" && steps.length === 0) {
            return sendJson(res, 422, {
              ok: false,
              error:
                "Live web iframe state cannot be captured directly without interaction steps. Use a connected mobile simulator or pass interaction steps.",
            });
          }
          const localMode = sandboxManager.getStatus().localMode;
          let captured = null;
          try {
            if (
              captureLive &&
              spec.engine === "peach" &&
              localMode === "peach-daemon" &&
              typeof captureMod.captureActiveLocalPeachSim === "function"
            ) {
              const slotId = resolveMobileSlotId(target, orientation);
              const localDevPort = opts.devPort || warmRuntime.getDevPort() || null;
              captured = await withMobileLock(
                () =>
                  captureMod.captureActiveLocalPeachSim({
                    target,
                    orientation,
                    paths,
                    devPort: localDevPort,
                    signal: shutdownController.signal,
                  }),
                slotId,
              );
              if (captured?.ok === false) {
                throw new Error(captured.error || "Failed to capture live Peach simulator frame.");
              }
            } else {
              captured = await runCanvasInteract(paths, {
                route,
                target,
                theme,
                orientation,
                sessionId,
                steps: Array.isArray(body.steps) ? body.steps : [],
                preserveSession: captureLive,
                updateCache: false,
                devPort: opts.devPort,
                devUrl: opts.devUrl,
                warmRuntime,
                sandboxManager,
                withMobileLock,
                withMacosLock,
                platform: opts.platform,
                arch: opts.arch,
                runMacosCommand: opts.runMacosCommand,
                onFrameCaptured: ({ job }) => {
                  if (job?.target) delete targetErrors[job.target];
                  emitSseUpdate("frame", job?.target ?? null, { immediate: true });
                },
                signal: shutdownController.signal,
              });
              const failedStep = Array.isArray(captured?.stepResults)
                ? captured.stepResults.find((r) => r && r.ok === false)
                : null;
              if (failedStep) {
                return sendJson(res, 422, {
                  ok: false,
                  error:
                    failedStep.error ||
                    `Interaction step ${failedStep.index ?? 0} (${failedStep.action}) failed.`,
                  stepResults: captured.stepResults,
                });
              }
            }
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

          let capturedFrameFile =
            typeof captured?.frameFile === "string" ? captured.frameFile.trim() : "";
          if (!capturedFrameFile && Buffer.isBuffer(captured?.png)) {
            capturedFrameFile = writeObjectBlob(paths, captured.png, "png").fileName;
          }
          if (!capturedFrameFile || !SAFE_FILE_RE.test(capturedFrameFile)) {
            return sendJson(res, 502, {
              ok: false,
              error: "Capture did not produce a valid frame image.",
            });
          }
          const capturedNodesFile =
            typeof captured?.nodesFile === "string" &&
            SAFE_FILE_RE.test(captured.nodesFile) &&
            captured.nodesFile.endsWith(".json")
              ? captured.nodesFile
              : null;
          const viewportWidth =
            positiveFinite(captured?.viewportWidth) ??
            positiveFinite(captured?.viewport?.width) ??
            positiveFinite(body.viewportWidth) ??
            vp.width;
          const viewportHeight =
            positiveFinite(captured?.viewportHeight) ??
            positiveFinite(captured?.viewport?.height) ??
            positiveFinite(body.viewportHeight) ??
            vp.height;
          const contentWidth =
            positiveFinite(captured?.contentWidth) ??
            positiveFinite(captured?.contentSize?.width) ??
            positiveFinite(body.contentWidth) ??
            viewportWidth;
          const contentHeight =
            positiveFinite(captured?.contentHeight) ??
            positiveFinite(captured?.contentSize?.height) ??
            positiveFinite(body.contentHeight) ??
            viewportHeight;
          const scrollable =
            typeof captured?.scrollable === "boolean"
              ? captured.scrollable
              : typeof body.scrollable === "boolean"
                ? body.scrollable
                : contentHeight > viewportHeight + 4;
          frameMeta = {
            frameFile: capturedFrameFile,
            nodesFile: capturedNodesFile,
            viewportWidth,
            viewportHeight,
            contentWidth,
            contentHeight,
            scrollable,
          };
        }

        let state;
        try {
          state = addSavedState(paths, {
            name,
            group: body.group ?? null,
            screenId: body.screenId,
            route,
            target,
            theme,
            orientation,
            sessionId,
            ...frameMeta,
            ...(Array.isArray(body.steps) ? { steps: body.steps } : {}),
          });
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        emitSseUpdate("states", target);
        return sendJson(res, 201, { ok: true, state, states: readSavedStates(paths) });
      }

      const sm = /^\/api\/states\/([a-zA-Z0-9_-]+)$/.exec(p);
      if (sm && method === "PATCH") {
        const body = await readJsonBody(req);
        let updated;
        try {
          updated = updateSavedState(paths, sm[1], body);
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        if (!updated) return sendJson(res, 404, { ok: false, error: "Saved state not found" });
        emitSseUpdate("states");
        return sendJson(res, 200, { ok: true, state: updated, states: readSavedStates(paths) });
      }
      if (sm && method === "DELETE") {
        if (!deleteSavedState(paths, sm[1])) {
          return sendJson(res, 404, { ok: false, error: "Saved state not found" });
        }
        emitSseUpdate("states");
        return sendJson(res, 200, { ok: true, states: readSavedStates(paths) });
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
        const explicitSessionId =
          body.sessionId === SIGNED_IN_SESSION_ID || body.sessionId === DEFAULT_SESSION_ID
            ? body.sessionId
            : undefined;
        const validBodySessions = Array.isArray(body.sessions)
          ? [
              ...new Set(
                body.sessions.filter((s) => s === DEFAULT_SESSION_ID || s === SIGNED_IN_SESSION_ID),
              ),
            ]
          : [];
        const bodyTargets =
          Array.isArray(body.targets) && body.targets.length > 0 ? body.targets : undefined;
        const validBodyThemes = Array.isArray(body.themes)
          ? [...new Set(body.themes.filter((t) => t === "light" || t === "dark"))]
          : [];
        const bodyThemes = validBodyThemes.length > 0 ? validBodyThemes : undefined;
        const bodyRebuild = Boolean(body.rebuild);
        if (explicitSessionId) {
          activeSessionId = explicitSessionId;
        } else if (validBodySessions.length === 1) {
          activeSessionId = validBodySessions[0];
        } else if (validBodySessions.length > 0 && !validBodySessions.includes(activeSessionId)) {
          activeSessionId = validBodySessions[0];
        }
        const cfgForSync = readBoardStateConfig(paths);
        const effectiveSyncSessions =
          validBodySessions.length > 0
            ? validBodySessions
            : explicitSessionId
              ? [explicitSessionId]
              : body.all && cfgForSync.sessions.length > 1
                ? getActiveBoardSessions({ cfg: cfgForSync })
                : [activeSessionId];
        const targetTheme = requestedTheme || activeTheme;
        const effectiveAllThemes =
          bodyThemes ??
          (requestedTheme
            ? [requestedTheme]
            : body.all && cfgForSync.themes.length > 1
              ? getActiveBoardThemes(cfgForSync)
              : [targetTheme]);
        if (body.background === true) {
          if (body.all || !bodyTargets) {
            for (const sess of effectiveSyncSessions) {
              void triggerSync({
                background: true,
                fresh: Boolean(body.fresh),
                ...(bodyRebuild ? { rebuild: true } : {}),
                routes,
                targets: ["web-desktop", "web-mobile"],
                themes: effectiveAllThemes,
                sessionId: sess,
              }).catch(() => {});
            }
            if (sandboxManager.getStatus().mobileUnlocked) {
              prewarmAllMobile(effectiveAllThemes[0], viewTargetContext, null, {
                fresh: Boolean(body.fresh),
                themes: effectiveAllThemes,
                sessions: effectiveSyncSessions,
              });
            }
            prewarmMacos(
              bodyThemes ?? [
                ...new Set([...effectiveAllThemes, ...macosPrewarmThemes(targetTheme)]),
              ],
              {
                fresh: Boolean(body.fresh),
                rebuild: bodyRebuild,
                routes,
                sessions: effectiveSyncSessions,
              },
            );
          } else {
            const targetSessions =
              validBodySessions.length > 0 ? validBodySessions : [explicitSessionId];
            for (const sess of targetSessions) {
              void triggerSync({
                background: true,
                fresh: Boolean(body.fresh),
                ...(bodyRebuild ? { rebuild: true } : {}),
                routes,
                targets: bodyTargets,
                themes: bodyThemes ?? (requestedTheme ? [requestedTheme] : undefined),
                orientations: Array.isArray(body.orientations) ? body.orientations : undefined,
                sessionId: sess,
              }).catch(() => {});
            }
          }
          return sendJson(res, 202, { ok: true, queued: true });
        }
        const snap = body.all
          ? await (async () => {
              const webPromises = effectiveSyncSessions.map((sess) =>
                triggerSync({
                  fresh: Boolean(body.fresh),
                  ...(bodyRebuild ? { rebuild: true } : {}),
                  routes,
                  targets: ["web-desktop", "web-mobile"],
                  themes: effectiveAllThemes,
                  sessionId: sess,
                }),
              );
              if (sandboxManager.getStatus().mobileUnlocked) {
                prewarmAllMobile(effectiveAllThemes[0], viewTargetContext, null, {
                  fresh: Boolean(body.fresh),
                  themes: effectiveAllThemes,
                  sessions: effectiveSyncSessions,
                });
              }
              prewarmMacos(
                bodyThemes ?? [
                  ...new Set([...effectiveAllThemes, ...macosPrewarmThemes(targetTheme)]),
                ],
                {
                  fresh: Boolean(body.fresh),
                  rebuild: bodyRebuild,
                  routes,
                  sessions: effectiveSyncSessions,
                },
              );
              const snaps = await Promise.all(webPromises);
              if (snaps.length === 1) return snaps[0];
              const mergedWarnings = [
                ...new Set(snaps.flatMap((s) => (Array.isArray(s?.warnings) ? s.warnings : []))),
              ];
              const base = currentSnapshot();
              return mergedWarnings.length ? { ...base, warnings: mergedWarnings } : base;
            })()
          : validBodySessions.length > 1
            ? await (async () => {
                const snaps = await Promise.all(
                  validBodySessions.map((sess) =>
                    triggerSync({
                      fresh: Boolean(body.fresh),
                      ...(bodyRebuild ? { rebuild: true } : {}),
                      routes,
                      targets: bodyTargets,
                      themes: bodyThemes ?? (requestedTheme ? [requestedTheme] : undefined),
                      orientations: Array.isArray(body.orientations)
                        ? body.orientations
                        : undefined,
                      sessionId: sess,
                    }),
                  ),
                );
                const mergedWarnings = [
                  ...new Set(snaps.flatMap((s) => (Array.isArray(s?.warnings) ? s.warnings : []))),
                ];
                const base = currentSnapshot();
                return mergedWarnings.length ? { ...base, warnings: mergedWarnings } : base;
              })()
            : await triggerSync({
                fresh: Boolean(body.fresh),
                ...(bodyRebuild ? { rebuild: true } : {}),
                routes,
                targets: bodyTargets,
                themes: bodyThemes ?? (requestedTheme ? [requestedTheme] : undefined),
                orientations: Array.isArray(body.orientations) ? body.orientations : undefined,
                sessionId: explicitSessionId ?? validBodySessions[0],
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
          if (body.live === true && TARGET_SPECS[effectiveTarget]?.interactive === false) {
            return sendJson(res, 400, {
              error: `Live mode is not supported for target "${effectiveTarget}".`,
            });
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
        emitSseUpdate("view", nextTarget ?? viewTargetContext);
        return sendJson(res, 200, { ok: true, view: viewState });
      }

      if (p === "/api/live/stream" && method === "GET") {
        const targetId = url.searchParams.get("target") || "";
        const spec = TARGET_SPECS[targetId];
        if (!spec || spec.engine !== "peach") {
          return sendJson(res, 400, { ok: false, error: `Invalid mobile target "${targetId}".` });
        }
        const orientParam = url.searchParams.get("orientation") || spec.orientations[0];
        if (!spec.orientations.includes(orientParam)) {
          return sendJson(res, 400, {
            ok: false,
            error: `Invalid orientation "${orientParam}" for ${targetId}.`,
          });
        }
        let routeParam = "/";
        const rawRoute = url.searchParams.get("route");
        if (rawRoute) {
          try {
            routeParam = normalizeRoutePath(rawRoute);
          } catch (err) {
            return sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : "Invalid route.",
            });
          }
        }
        const reqTheme = url.searchParams.get("theme") || activeTheme;
        if (reqTheme !== "light" && reqTheme !== "dark") {
          return sendJson(res, 400, { ok: false, error: `Invalid theme "${reqTheme}".` });
        }
        const rawStreamSession = url.searchParams.get("sessionId") || activeSessionId;
        if (rawStreamSession !== DEFAULT_SESSION_ID && rawStreamSession !== SIGNED_IN_SESSION_ID) {
          return sendJson(res, 400, {
            ok: false,
            error: `Invalid sessionId "${rawStreamSession}".`,
          });
        }
        const streamSessionId = rawStreamSession;
        let streamSessionTag = DEFAULT_SESSION_ID;
        let streamTokens = null;
        if (streamSessionId === SIGNED_IN_SESSION_ID) {
          const latestEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
          const convexUrl =
            String(latestEnv.VITE_CONVEX_URL || latestEnv.CONVEX_URL || "")
              .trim()
              .replace(/\/+$/, "") || null;
          const fresh = await ensureFreshCanvasTokens(paths, convexUrl, {
            appDir,
            env: latestEnv,
            devUrl: getDevUrl() || "http://127.0.0.1:3000",
          });
          if (!fresh.ok) {
            const status = fresh.code === "non-dev" || fresh.code === "missing-env" ? 400 : 422;
            return sendJson(res, status, { ok: false, error: fresh.reason, code: fresh.code });
          }
          streamSessionTag = fresh.fingerprint;
          streamTokens = fresh.tokens ?? fresh.session?.tokens ?? null;
        }
        const slotId = resolveMobileSlotId(targetId, orientParam);
        const posture = targetId === "ios-duo" ? orientParam : null;
        const localMode = sandboxManager.isLocalSandbox();
        if (!localMode && !sandboxManager.getStatus().connected) {
          return sendJson(res, 404, { ok: false, error: "Mobile sandbox is not connected." });
        }

        const health = localMode
          ? await getLocalCanvasHealth(4000)
          : await sandboxManager.getHealth().catch(() => null);
        if (!health?.capabilities?.stream) {
          return sendJson(res, 404, {
            ok: false,
            error: "Daemon does not advertise stream capability.",
          });
        }

        const streamAbort = new AbortController();
        activeStreamAborts.add(streamAbort);
        const onClientClose = () => streamAbort.abort();
        const onShutdown = () => streamAbort.abort();
        req.on("close", onClientClose);
        res.on("close", onClientClose);
        shutdownController.signal.addEventListener("abort", onShutdown, { once: true });

        let reader = null;
        try {
          setLiveLease(true, targetId, orientParam);
          const snap = currentSnapshot();
          const localDevPort =
            opts.devPort || warmRuntime.getDevPort() || (await ensureDevPort().catch(() => null));
          await withMobileLock(async () => {
            if (streamAbort.signal.aborted) return;
            if (localMode) {
              if (!localDevPort) throw new Error("Local dev server port unavailable.");
              await ensureLocalSlotReady({
                port: localDevPort,
                slotId,
                theme: reqTheme,
                posture,
                appName: snap.appName,
                route: routeParam,
                sessionId: streamSessionId,
                sessionTag: streamSessionTag,
                tokens: streamTokens,
                navigateRoute: true,
                preserveSession: true,
                signal: streamAbort.signal,
              });
            } else {
              await sandboxManager.ensureRemoteSlotReady({
                slotId,
                theme: reqTheme,
                posture,
                appName: snap.appName,
                route: routeParam,
                sessionId: streamSessionId,
                sessionTag: streamSessionTag,
                tokens: streamTokens,
                navigateRoute: true,
                preserveSession: true,
                signal: streamAbort.signal,
              });
            }
          }, slotId);
          if (streamAbort.signal.aborted) {
            if (!res.headersSent) res.end();
            return;
          }

          const localStreamParams = new URLSearchParams({
            slot: slotId,
            sessionId: streamSessionId,
            sessionTag: streamSessionTag,
          });
          const upRes = localMode
            ? await fetch(`http://127.0.0.1:7670/api/stream?${localStreamParams.toString()}`, {
                method: "GET",
                signal: streamAbort.signal,
              })
            : await sandboxManager.openRemoteStream(slotId, streamAbort.signal, {
                sessionId: streamSessionId,
                sessionTag: streamSessionTag,
              });

          if (!upRes || !upRes.ok || !upRes.body) {
            return sendJson(res, upRes?.status === 404 ? 404 : 502, {
              ok: false,
              error: `Live stream upstream failed (HTTP ${upRes?.status ?? 0}).`,
            });
          }
          res.writeHead(200, {
            "Content-Type":
              upRes.headers.get("content-type") ||
              "multipart/x-mixed-replace; boundary=canvasframe",
            "Cache-Control": "no-store, no-cache, must-revalidate",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
            ...SECURITY_HEADERS,
          });
          res.flushHeaders?.();
          reader = upRes.body.getReader();
          while (!streamAbort.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              const canContinue = res.write(Buffer.from(value));
              if (!canContinue && !streamAbort.signal.aborted) {
                await new Promise((resolve) => {
                  const doneDrain = () => resolve();
                  res.once("drain", doneDrain);
                  streamAbort.signal.addEventListener("abort", doneDrain, { once: true });
                });
              }
            }
          }
          res.end();
        } catch (err) {
          if (!streamAbort.signal.aborted && !res.headersSent) {
            return sendJson(res, 502, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          try {
            res.end();
          } catch {
            /* ignore */
          }
        } finally {
          await reader?.cancel().catch(() => {});
          activeStreamAborts.delete(streamAbort);
          req.removeListener("close", onClientClose);
          res.removeListener("close", onClientClose);
          shutdownController.signal.removeEventListener("abort", onShutdown);
        }
        return;
      }

      if (p === "/api/live/input" && method === "POST") {
        const body = await readJsonBody(req);
        const targetId = typeof body.target === "string" ? body.target : "";
        const spec = TARGET_SPECS[targetId];
        if (!spec || spec.engine !== "peach") {
          return sendJson(res, 400, { ok: false, error: `Invalid mobile target "${targetId}".` });
        }
        const orientParam =
          typeof body.orientation === "string" && body.orientation
            ? body.orientation
            : spec.orientations[0];
        if (!spec.orientations.includes(orientParam)) {
          return sendJson(res, 400, {
            ok: false,
            error: `Invalid orientation "${orientParam}" for ${targetId}.`,
          });
        }
        if (!Array.isArray(body.steps)) {
          return sendJson(res, 400, { ok: false, error: "`steps` must be an array." });
        }
        if (body.steps.length > 30) {
          return sendJson(res, 400, { ok: false, error: "Too many interaction steps (max 30)." });
        }
        try {
          for (const s of body.steps) mapMobileSimStep(s);
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        const slotId = resolveMobileSlotId(targetId, orientParam);
        const localMode = sandboxManager.isLocalSandbox();
        if (!localMode && !sandboxManager.getStatus().connected) {
          return sendJson(res, 404, { ok: false, error: "Mobile sandbox is not connected." });
        }
        if (localMode && sandboxManager.getStatus().localMode !== "canvas-service") {
          const health = await getLocalCanvasHealth(1000);
          if (!health?.apiSim) {
            return sendJson(res, 404, {
              ok: false,
              error: "Local Disposabl Canvas live input service (:7670) is not running.",
            });
          }
        }
        if (shutdownController.signal.aborted) {
          return sendJson(res, 503, { ok: false, error: "Canvas server is shutting down." });
        }
        try {
          const result = await withMobileLock(async () => {
            if (shutdownController.signal.aborted) {
              throw Object.assign(new Error("Canvas server is shutting down."), {
                name: "AbortError",
                status: 503,
              });
            }
            const isLocal = sandboxManager.isLocalSandbox();
            if (!isLocal && !sandboxManager.getStatus().connected) {
              throw Object.assign(new Error("Mobile sandbox is not connected."), { status: 404 });
            }
            return isLocal
              ? dispatchLocalLiveInput({
                  slotId,
                  steps: body.steps,
                  signal: shutdownController.signal,
                })
              : sandboxManager.dispatchRemoteLiveInput({
                  slotId,
                  steps: body.steps,
                  signal: shutdownController.signal,
                });
          }, slotId);
          return sendJson(res, 200, { ...result, slotId });
        } catch (err) {
          const status = err?.status === 404 ? 404 : shutdownController.signal.aborted ? 503 : 502;
          return sendJson(res, status, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (p === "/api/live/peach-sync" && method === "POST") {
        const body = await readJsonBody(req);
        const target = typeof body.target === "string" ? body.target.trim() : "";
        const spec = TARGET_SPECS[target];
        if (!spec || spec.engine !== "peach") {
          return sendJson(res, 400, { ok: false, error: `Invalid mobile target "${target}".` });
        }
        const orientation =
          typeof body.orientation === "string" && body.orientation.trim()
            ? body.orientation.trim()
            : spec.orientations[0];
        if (!spec.orientations.includes(orientation)) {
          return sendJson(res, 400, {
            ok: false,
            error: `Invalid orientation "${orientation}" for ${target}.`,
          });
        }
        let route = "/";
        if (body.route !== undefined && body.route !== null && body.route !== "") {
          try {
            route = normalizeRoutePath(body.route);
          } catch (err) {
            return sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : "Invalid route.",
            });
          }
        }
        const theme =
          body.theme === undefined || body.theme === null || body.theme === ""
            ? activeTheme
            : body.theme === "light" || body.theme === "dark"
              ? body.theme
              : null;
        if (!theme) {
          return sendJson(res, 400, { ok: false, error: `Invalid theme "${String(body.theme)}".` });
        }
        const sessionId =
          body.sessionId === undefined || body.sessionId === null || body.sessionId === ""
            ? activeSessionId
            : body.sessionId === DEFAULT_SESSION_ID || body.sessionId === SIGNED_IN_SESSION_ID
              ? body.sessionId
              : null;
        if (!sessionId) {
          return sendJson(res, 400, {
            ok: false,
            error: `Invalid sessionId "${String(body.sessionId)}".`,
          });
        }
        if (typeof captureMod.syncLocalPeachLiveIframe !== "function") {
          return sendJson(res, 200, { ok: false, skipped: true });
        }
        let tokens = null;
        if (sessionId === SIGNED_IN_SESSION_ID) {
          const latestEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
          const convexUrl =
            String(latestEnv.VITE_CONVEX_URL || latestEnv.CONVEX_URL || "")
              .trim()
              .replace(/\/+$/, "") || null;
          const fresh = await ensureFreshCanvasTokens(paths, convexUrl, {
            appDir,
            env: latestEnv,
            devUrl: getDevUrl() || "http://127.0.0.1:3000",
          });
          if (!fresh.ok) {
            const status = fresh.code === "non-dev" || fresh.code === "missing-env" ? 400 : 422;
            return sendJson(res, status, { ok: false, error: fresh.reason, code: fresh.code });
          }
          tokens = fresh.tokens ?? fresh.session?.tokens ?? null;
        }
        if (shutdownController.signal.aborted) {
          return sendJson(res, 503, { ok: false, error: "Canvas server is shutting down." });
        }
        const slotId = resolveMobileSlotId(target, orientation);
        const localDevPort = opts.devPort || warmRuntime.getDevPort() || null;
        try {
          const result = await withMobileLock(
            () =>
              captureMod.syncLocalPeachLiveIframe({
                target,
                orientation,
                route,
                theme,
                sessionId,
                tokens,
                paths,
                devPort: localDevPort,
                signal: shutdownController.signal,
              }),
            slotId,
          );
          if (!result || result.skipped) {
            return sendJson(res, 200, {
              ok: false,
              skipped: true,
              ...(result && typeof result === "object" ? result : {}),
            });
          }
          if (result.ok === false) {
            return sendJson(res, 200, { ...result, ok: false });
          }
          return sendJson(res, 200, {
            ok: true,
            ...(typeof result === "object" ? result : {}),
          });
        } catch (err) {
          const status = shutdownController.signal.aborted ? 503 : 502;
          return sendJson(res, status, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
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
            withMacosLock,
            platform: opts.platform,
            arch: opts.arch,
            runMacosCommand: opts.runMacosCommand,
            onFrameCaptured: ({ job }) => {
              if (job?.target) delete targetErrors[job.target];
              emitSseUpdate("frame", job?.target ?? null, { immediate: true });
            },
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
          const localDevPort = opts.devPort || warmRuntime.getDevPort() || null;
          const st = await sandboxManager.checkRunning({
            localDevPort,
            getDevPort: ensureDevPort,
          });
          if (wantRefresh) await sandboxManager.checkBalance({ force: true });
          if (st.connected) holdSandboxLease();
          if (st.mobileUnlocked) {
            emitSseUpdate("sandbox", null, { immediate: true });
            const unlockThemes = getActiveBoardThemes();
            const unlockSessions = getActiveBoardSessions({ requireSavedSignedIn: true });
            prewarmAllMobile(unlockThemes[0], preferredTarget, preferredOrientation, {
              themes: unlockThemes,
              sessions: unlockSessions,
            });
          }
          return sendJson(res, 200, { sandbox: sandboxManager.getStatus() });
        }
        if (
          wantRefresh ||
          (!sandboxManager.isLocalSandbox() && sandboxManager.getStatus().signedIn)
        ) {
          await sandboxManager.checkBalance({ force: wantRefresh });
          if (wantRefresh) emitSseUpdate("sandbox", null, { immediate: true });
        }
        return sendJson(res, 200, { sandbox: sandboxManager.getStatus() });
      }

      if (p === "/api/sandbox/login" && method === "POST") {
        const body = await readJsonBody(req);
        if (typeof sandboxManager.login !== "function") {
          const status = sandboxManager.getStatus();
          return sendJson(res, 501, {
            ok: false,
            error: "Disposabl CLI sign-in is not supported by this sandbox manager.",
            status,
            sandbox: status,
          });
        }
        try {
          const status = await sandboxManager.login({
            openBrowser: body.openBrowser !== false,
          });
          emitSseUpdate("sandbox", null, { immediate: true });
          return sendJson(res, 200, { ok: true, status, sandbox: status });
        } catch (err) {
          const status = sandboxManager.getStatus();
          emitSseUpdate("sandbox", null, { immediate: true });
          if (err?.code === "CANCELLED") {
            return sendJson(res, 200, {
              ok: false,
              cancelled: true,
              status,
              sandbox: status,
            });
          }
          return sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            status,
            sandbox: status,
          });
        }
      }

      if (p === "/api/sandbox/login/cancel" && method === "POST") {
        const status =
          typeof sandboxManager.cancelLogin === "function"
            ? sandboxManager.cancelLogin()
            : sandboxManager.getStatus();
        emitSseUpdate("sandbox", null, { immediate: true });
        return sendJson(res, 200, { ok: true, status, sandbox: status });
      }

      if (p === "/api/sandbox/connect" && method === "POST") {
        const body = await readJsonBody(req);
        if (body.theme === "light" || body.theme === "dark") activeTheme = body.theme;
        const rawTarget =
          typeof body.target === "string" && body.target !== "all" ? body.target : null;
        const preferredTarget =
          rawTarget && TARGET_SPECS[rawTarget]?.engine === "peach"
            ? rawTarget
            : TARGET_SPECS[viewTargetContext]?.engine === "peach"
              ? viewTargetContext
              : rawTarget;
        const preferredOrientation = typeof body.orientation === "string" ? body.orientation : null;
        const sendOutOfCredits = (errMsg = null) => {
          const fallbackMsg =
            errMsg || "Out of Disposabl credits. Top up billing to resume mobile simulators.";
          const cur = sandboxManager.getStatus();
          if (!cur.connected && cur.disconnectedReason !== "credits") {
            sandboxManager.markDisconnected?.("credits", fallbackMsg);
          }
          const latest = sandboxManager.getStatus();
          const billingUrl = latest.billingUrl || "https://www.disposabl.dev/pricing";
          emitSseUpdate("sandbox", null, { immediate: true });
          return sendJson(res, 402, {
            ok: false,
            code: "OUT_OF_CREDITS",
            error: latest.error || fallbackMsg,
            billingUrl,
            sandbox: {
              ...latest,
              disconnectedReason: "credits",
              billingUrl,
            },
          });
        };
        try {
          const initialStatus = sandboxManager.getStatus();
          const knownOutOfCredits =
            !sandboxManager.isLocalSandbox() &&
            initialStatus.signedIn &&
            !initialStatus.connected &&
            !initialStatus.sandboxRunning &&
            (initialStatus.disconnectedReason === "credits" ||
              initialStatus.hasCredits === false ||
              (typeof initialStatus.credits === "number" && initialStatus.credits <= 0));
          if (knownOutOfCredits) {
            if (typeof sandboxManager.checkBalance === "function") {
              await sandboxManager.checkBalance({ force: true }).catch(() => {});
            }
            const freshStatus = sandboxManager.getStatus();
            if (
              freshStatus.signedIn &&
              !freshStatus.connected &&
              !freshStatus.sandboxRunning &&
              (freshStatus.hasCredits === false ||
                (typeof freshStatus.credits === "number" && freshStatus.credits <= 0))
            ) {
              return sendOutOfCredits();
            }
          }
          const existingDevPort = opts.devPort || warmRuntime.getDevPort() || null;
          emitSseUpdate("sandbox", null, { immediate: true });
          const sandbox = await sandboxManager.connect(
            existingDevPort
              ? {
                  localDevPort: existingDevPort,
                  getDevPort: ensureDevPort,
                  allowLogin: body.allowLogin !== false,
                }
              : {
                  getDevPort: ensureDevPort,
                  allowLogin: body.allowLogin !== false,
                },
          );
          if (sandbox.connected) holdSandboxLease();
          if (sandbox.mobileUnlocked) {
            for (const tid of Object.keys(TARGET_SPECS)) {
              if (TARGET_SPECS[tid]?.engine === "peach") delete targetErrors[tid];
            }
            const connectThemes = getActiveBoardThemes();
            const connectSessions = getActiveBoardSessions({ requireSavedSignedIn: true });
            prewarmAllMobile(connectThemes[0], preferredTarget, preferredOrientation, {
              themes: connectThemes,
              sessions: connectSessions,
            });
          }
          emitSseUpdate("sandbox", null, { immediate: true });
          return sendJson(res, 200, { ok: true, sandbox });
        } catch (err) {
          const latestSandbox = sandboxManager.getStatus();
          if (!latestSandbox.connected) releaseSandboxLease();
          const errMsg = err instanceof Error ? err.message : String(err);
          if (err?.code === "CANCELLED" || latestSandbox.connected) {
            emitSseUpdate("sandbox", null, { immediate: true });
            return sendJson(res, 200, {
              ok: latestSandbox.connected,
              ...(latestSandbox.connected ? {} : { cancelled: true, error: errMsg }),
              sandbox: latestSandbox,
            });
          }
          const isOutOfCredits =
            err?.code === "OUT_OF_CREDITS" ||
            latestSandbox.disconnectedReason === "credits" ||
            (latestSandbox.signedIn &&
              !latestSandbox.localSandbox &&
              !latestSandbox.connected &&
              (latestSandbox.hasCredits === false ||
                (typeof latestSandbox.credits === "number" && latestSandbox.credits <= 0))) ||
            /insufficient credits|out of credits|no credits/i.test(errMsg);
          if (isOutOfCredits) {
            return sendOutOfCredits(errMsg);
          }
          emitSseUpdate("sandbox", null, { immediate: true });
          return sendJson(res, 500, {
            ok: false,
            error: errMsg,
            sandbox: latestSandbox,
          });
        }
      }

      if (p === "/api/sandbox/disconnect" && method === "POST") {
        sandboxUserDisconnectSeq += 1;
        for (const ctrl of activeStreamAborts) {
          ctrl.abort();
        }
        activeStreamAborts.clear();
        sandboxManager.cancelLogin?.();
        sandboxManager.disconnect();
        releaseSandboxLease();
        for (const tid of Object.keys(TARGET_SPECS)) {
          if (TARGET_SPECS[tid]?.engine === "peach") delete targetErrors[tid];
        }
        emitSseUpdate("sandbox", null, { immediate: true });
        return sendJson(res, 200, { ok: true, sandbox: sandboxManager.getStatus() });
      }

      if (p === "/api/dev-server/ensure" && method === "POST") {
        const body = await readJsonBody(req);
        const targetId = typeof body.target === "string" ? body.target : "web-desktop";
        if (TARGET_SPECS[targetId]?.engine === "macos") {
          return sendJson(res, 200, {
            ok: true,
            devUrl: getDevUrl(),
            liveKind: "static",
            interactive: false,
            liveUrl: null,
          });
        }
        const orientParam = typeof body.orientation === "string" ? body.orientation : "portrait";
        const reqTheme = body.theme === "light" || body.theme === "dark" ? body.theme : activeTheme;
        const requireCoepProxy = body.requireCoepProxy === true;
        const reqSessionId =
          body.sessionId === SIGNED_IN_SESSION_ID ? SIGNED_IN_SESSION_ID : DEFAULT_SESSION_ID;
        let reqRoute = "/";
        if (body.route !== undefined && body.route !== null && body.route !== "") {
          try {
            reqRoute = normalizeRoutePath(body.route);
          } catch (err) {
            return sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : "Invalid route.",
            });
          }
        }
        const localDevPort = await ensureDevPort();
        const devUrl = getDevUrl() || `http://127.0.0.1:${localDevPort}`;
        const live = await resolveInteractiveTargetUrl({
          target: targetId,
          orientation: orientParam,
          theme: reqTheme,
          devUrl,
          devPort: localDevPort,
          sandboxStatus: sandboxManager.getStatus(),
          sandboxBrowserUrl: sandboxManager.getBrowserUrl(),
        });
        if (live.kind === "web" && reqSessionId === SIGNED_IN_SESSION_ID) {
          if (!isLoopbackHttpUrl(devUrl)) {
            return sendJson(res, 400, {
              ok: false,
              error: "Refusing to send local signed-in session to non-loopback dev URL.",
            });
          }
          const latestEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
          const convexUrl =
            String(latestEnv.VITE_CONVEX_URL || latestEnv.CONVEX_URL || "")
              .trim()
              .replace(/\/+$/, "") || null;
          const fresh = await ensureFreshCanvasTokens(paths, convexUrl, {
            appDir,
            env: latestEnv,
            devUrl,
          });
          if (!fresh.ok) {
            const status = fresh.code === "non-dev" || fresh.code === "missing-env" ? 400 : 422;
            return sendJson(res, status, {
              ok: false,
              error: fresh.reason,
              code: fresh.code,
            });
          }
          const snap = fresh.session;
          const bootstrapUrl = await liveWebAuthProxy.createBootstrapUrl({
            devUrl,
            route: reqRoute,
            storageState: snap.storageState,
            coepPolicy: requireCoepProxy ? "require-corp" : "credentialless",
          });
          setLiveLease(true, targetId, orientParam);
          return sendJson(res, 200, {
            ok: true,
            devUrl,
            liveKind: "web-auth-bootstrap",
            interactive: true,
            liveUrl: bootstrapUrl,
            sessionId: SIGNED_IN_SESSION_ID,
          });
        }
        if (
          live.kind === "web" &&
          reqSessionId !== SIGNED_IN_SESSION_ID &&
          requireCoepProxy &&
          isLoopbackHttpUrl(devUrl)
        ) {
          const liveUrl = await liveWebSignedOutProxy.createLiveProxyUrl({
            devUrl,
            coepPolicy: "require-corp",
          });
          setLiveLease(true, targetId, orientParam);
          return sendJson(res, 200, {
            ok: true,
            devUrl,
            liveKind: "web",
            interactive: true,
            liveUrl,
            sessionId: DEFAULT_SESSION_ID,
          });
        }
        if (live.interactive || live.kind === "remote-sandbox") {
          setLiveLease(true, targetId, orientParam);
        }
        return sendJson(res, 200, {
          ok: true,
          devUrl,
          liveKind: live.kind,
          interactive: live.interactive,
          liveUrl: live.url,
          sessionId: DEFAULT_SESSION_ID,
        });
      }

      if (p === "/api/live" && method === "POST") {
        const body = await readJsonBody(req);
        setLiveLease(
          Boolean(body.active),
          typeof body.target === "string" ? body.target : null,
          typeof body.orientation === "string" ? body.orientation : null,
        );
        return sendJson(res, 200, { ok: true });
      }

      if (p === "/api/session/tokens" && method === "GET") {
        if (!isLoopbackBind) {
          return sendJson(res, 403, {
            ok: false,
            error: "Session token handoff is restricted to loopback Canvas boards.",
          });
        }
        const latestEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
        const convexUrl =
          String(latestEnv.VITE_CONVEX_URL || latestEnv.CONVEX_URL || "")
            .trim()
            .replace(/\/+$/, "") || null;
        const allowAuto = url.searchParams.get("auto") === "1";
        const current = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, { convexUrl });
        if (!current.hasSession && !allowAuto) {
          return sendJson(res, 200, {
            ok: true,
            hasSession: false,
            sessionId: DEFAULT_SESSION_ID,
            tokens: null,
          });
        }
        const fresh = await ensureFreshCanvasTokens(paths, convexUrl, {
          appDir,
          env: latestEnv,
          devUrl: getDevUrl() || "http://127.0.0.1:3000",
        });
        if (!fresh.ok) {
          const status = fresh.code === "non-dev" || fresh.code === "missing-env" ? 400 : 422;
          return sendJson(res, status, { ok: false, error: fresh.reason, code: fresh.code });
        }
        if (
          !current.hasSession ||
          fresh.provisioned ||
          fresh.refreshed ||
          (fresh.fingerprint && fresh.fingerprint !== current.fingerprint)
        ) {
          emitSseUpdate("session");
        }
        return sendJson(res, 200, {
          ok: true,
          hasSession: Boolean(fresh.session?.hasSession),
          sessionId: SIGNED_IN_SESSION_ID,
          fingerprint: fresh.fingerprint,
          email: fresh.session?.meta?.email ?? null,
          tokens: fresh.tokens ?? null,
        });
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
        if (body.force || auto.provisioned || auto.refreshed) {
          await liveWebAuthProxy.reset().catch(() => {});
          await warmRuntime.clearContexts().catch(() => {});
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
        const latestEnv = loadWorktreeDevEnv(paths.worktreeRoot, appDir);
        const convexUrl =
          String(latestEnv.VITE_CONVEX_URL || latestEnv.CONVEX_URL || "")
            .trim()
            .replace(/\/+$/, "") || null;
        clearSignedInSession(paths, { convexUrl });
        await liveWebAuthProxy.reset().catch(() => {});
        await warmRuntime.clearContexts().catch(() => {});
        emitSseUpdate("session");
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
        const commentId = url.searchParams.get("id");
        const openOnly = url.searchParams.get("all") !== "1";
        const snap = currentSnapshot();
        const all = readComments(paths);
        if (commentId) {
          const match = all.find((c) => c.id === commentId);
          if (!match) return sendJson(res, 404, { error: "Comment not found" });
          return sendJson(res, 200, {
            prompt: formatCommentsPrompt([match], { appName: snap.appName, openOnly: false }),
          });
        }
        return sendJson(res, 200, {
          prompt: formatCommentsPrompt(all, { appName: snap.appName, openOnly }),
        });
      }

      if (p === "/api/comments" && method === "POST") {
        const body = await readJsonBody(req);
        const comment = addComment(paths, body);
        emitSseUpdate("comments");
        return sendJson(res, 201, { comment, comments: readComments(paths) });
      }

      const cm = /^\/api\/comments\/([a-zA-Z0-9_-]+)$/.exec(p);
      if (cm && method === "PATCH") {
        const updated = updateComment(paths, cm[1], await readJsonBody(req));
        if (!updated) return sendJson(res, 404, { error: "Comment not found" });
        emitSseUpdate("comments");
        return sendJson(res, 200, { comment: updated, comments: readComments(paths) });
      }
      if (cm && method === "DELETE") {
        if (!deleteComment(paths, cm[1])) return sendJson(res, 404, { error: "Comment not found" });
        emitSseUpdate("comments");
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

  // Startup DAG (t = 0 ms): launch Web capture, macOS lane, free local-Peach / already-running
  // cloud-sandbox attach, and signed-in token refresh (only if a saved session exists) IN PARALLEL.
  // STRICT RULE: Auto-booting a *stopped* cloud mobile sandbox is OFF by default — it runs ONLY
  // when explicitly opted in via `--auto-mobile` / `--connect` / `DISPOSABL_CANVAS_AUTO_MOBILE=1`
  // (with `credits > 0` guard) or an explicit UI Connect click.
  const autoMobile = Boolean(opts.autoMobile || process.env.DISPOSABL_CANVAS_AUTO_MOBILE === "1");
  if (!opts.noSync) {
    const startupSnap = currentSnapshot();
    const startupThemes = getActiveBoardThemes(initialBoardConfig);
    const startupSessions =
      initialBoardConfig.sessions.includes(SIGNED_IN_SESSION_ID) && startupHasSignedInSession
        ? [...new Set([activeSessionId, DEFAULT_SESSION_ID, SIGNED_IN_SESSION_ID])]
        : [activeSessionId];
    const startupMacosThemes = [...new Set([...startupThemes, ...macosPrewarmThemes(activeTheme)])];
    prewarmMacos(startupMacosThemes, { sessions: startupSessions });
    for (const sess of startupSessions) {
      const uncachedWebTargets = ["web-desktop", "web-mobile"].filter((tid) =>
        hasUncachedForTarget(startupSnap, {
          target: tid,
          themes: startupThemes,
          sessionId: sess,
        }),
      );
      if (uncachedWebTargets.length === 0) continue;
      const uncachedWebThemes = startupThemes.filter((t) =>
        uncachedWebTargets.some((tid) =>
          hasUncachedForTarget(startupSnap, {
            target: tid,
            themes: [t],
            sessionId: sess,
          }),
        ),
      );
      if (uncachedWebThemes.length === 0) continue;
      void triggerSync({
        background: true,
        targets: uncachedWebTargets,
        themes: uncachedWebThemes,
        sessionId: sess,
      }).catch(() => {});
    }
    if (startupHasSignedInSession) {
      void ensureFreshCanvasTokens(paths, startupConvexUrl, {
        appDir,
        env: devEnv,
        devUrl: getDevUrl() || "http://127.0.0.1:3000",
      }).catch(() => {});
    }
    void (async () => {
      const startupDisconnectSeq = sandboxUserDisconnectSeq;
      const localDevPort = opts.devPort || warmRuntime.getDevPort() || null;
      await sandboxManager.probeLocal?.().catch(() => false);
      if (closed || sandboxUserDisconnectSeq !== startupDisconnectSeq) return;
      if (sandboxManager.isLocalSandbox()) {
        emitSseUpdate("sandbox", null, { immediate: true });
        prewarmAllMobile(startupThemes[0], null, null, {
          themes: startupThemes,
          sessions: startupSessions,
        });
        return;
      }
      const hasUncachedMobile = startupSessions.some((sess) =>
        startupSnap.targets.some(
          (t) =>
            t.engine === "peach" &&
            hasUncachedForTarget(startupSnap, {
              target: t.id,
              themes: startupThemes,
              sessionId: sess,
            }),
        ),
      );
      if (!hasUncachedMobile && !autoMobile) {
        return;
      }
      const st = await sandboxManager
        .checkRunning({ localDevPort, getDevPort: ensureDevPort })
        .catch(() => null);
      if (closed || sandboxUserDisconnectSeq !== startupDisconnectSeq) return;
      if (st?.connected) {
        holdSandboxLease();
        emitSseUpdate("sandbox", null, { immediate: true });
        prewarmAllMobile(startupThemes[0], null, null, {
          themes: startupThemes,
          sessions: startupSessions,
        });
        return;
      }
      if (sandboxManager.getStatus().mobileUnlocked) {
        emitSseUpdate("sandbox", null, { immediate: true });
        prewarmAllMobile(startupThemes[0], null, null, {
          themes: startupThemes,
          sessions: startupSessions,
        });
        return;
      }
      // Explicit opt-in auto-boot of a stopped cloud sandbox (strictly OFF by default!)
      if (autoMobile && !closed && sandboxUserDisconnectSeq === startupDisconnectSeq) {
        const latestStatus = {
          ...sandboxManager.getStatus(),
          ...(st && typeof st === "object" ? st : {}),
        };
        const hasPositiveCredits =
          typeof latestStatus?.credits === "number" && latestStatus.credits > 0;
        if (
          latestStatus?.signedIn &&
          hasPositiveCredits &&
          !latestStatus.connected &&
          !latestStatus.connecting
        ) {
          const resolvedPort = await ensureDevPort().catch(() => null);
          const curStatus = sandboxManager.getStatus();
          if (
            resolvedPort &&
            !closed &&
            sandboxUserDisconnectSeq === startupDisconnectSeq &&
            !curStatus.connected &&
            !curStatus.connecting
          ) {
            emitSseUpdate("sandbox", null, { immediate: true });
            const connectedSt = await sandboxManager
              .connect({ localDevPort: resolvedPort, allowLogin: false })
              .catch(() => null);
            if (closed || sandboxUserDisconnectSeq !== startupDisconnectSeq) {
              if (connectedSt?.connected) sandboxManager.disconnect();
              return;
            }
            if (connectedSt?.connected) holdSandboxLease();
            emitSseUpdate("sandbox", null, { immediate: true });
            if (sandboxManager.getStatus().mobileUnlocked) {
              prewarmAllMobile(startupThemes[0], null, null, {
                themes: startupThemes,
                sessions: startupSessions,
              });
            }
          }
        }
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
      if (macosWatchTimer) clearTimeout(macosWatchTimer);
      if (sseTimer) clearTimeout(sseTimer);
      for (const client of sseClients) {
        clearInterval(client.keepalive);
        try {
          client.res.end();
        } catch {
          /* ignore */
        }
      }
      sseClients.clear();
      for (const ctrl of activeStreamAborts) {
        ctrl.abort();
      }
      activeStreamAborts.clear();
      for (const w of watcherMap.values()) w.close();
      watcherMap.clear();
      sandboxManager.cancelLogin?.();
      sandboxManager.disconnect();
      releaseSandboxLease();
      setLiveLease(false);
      while (webQueueState.queue.length) webQueueState.queue.shift().resolve(currentSnapshot());
      while (macosQueueState.queue.length) macosQueueState.queue.shift().resolve(currentSnapshot());
      for (const st of mobileQueueStates.values()) {
        while (st.queue.length) st.queue.shift().resolve(currentSnapshot());
      }
      await Promise.allSettled([
        webQueueState.active,
        macosQueueState.active,
        macosLock,
        ...[...mobileQueueStates.values()].map((st) => st.active),
        ...[...mobileLocks.values()],
      ]);
      await liveWebAuthProxy.close().catch(() => {});
      await liveWebSignedOutProxy.close().catch(() => {});
      await warmRuntime.close().catch(() => {});
      if (readInstance(paths)?.pid === process.pid) clearInstance(paths);
      server.closeAllConnections?.();
      await new Promise((r) => server.close(() => r()));
    })();
    return closePromise;
  };

  return { server, port: actualPort, url: serverUrl, authToken, close };
}
