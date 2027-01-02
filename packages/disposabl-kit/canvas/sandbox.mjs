import { LOOPBACK_HOSTS } from "./loopback.mjs";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import { join } from "node:path";
import {
  loadSession,
  normalizeOrigin,
  openHttpUrl,
  rotateCliApiKey,
  startBrowserLogin,
  waitBrowserLogin,
} from "../cli/auth.mjs";
import { normalizeRoutePath } from "./store.mjs";

const DEFAULT_API_ORIGIN = "https://www.disposabl.dev";
const DEFAULT_CLOUD_ORIGIN = "https://patient-giraffe-483.convex.cloud";
const BILLING_URL = "https://www.disposabl.dev/pricing";
const MAX_TUNNEL_RESPONSE_BYTES = 50 * 1024 * 1024;
const SANDBOX_DAEMON_PATH = "/run/peachd/daemon.json";

export function formatUrlHost(host) {
  const h = String(host || "127.0.0.1").trim();
  return h.includes(":") && !h.startsWith("[") ? `[${h}]` : h;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function readLocalPeachDaemon(opts = {}) {
  const candidates = Array.isArray(opts.daemonPaths)
    ? opts.daemonPaths
    : opts.peachHome
      ? [SANDBOX_DAEMON_PATH, join(opts.peachHome, "daemon.json")]
      : [SANDBOX_DAEMON_PATH];
  for (const filePath of candidates) {
    if (!filePath || !existsSync(filePath)) continue;
    const isLinuxSandboxFile = filePath === SANDBOX_DAEMON_PATH;
    let data = null;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object") data = parsed;
    } catch {
      if (!isLinuxSandboxFile) continue;
    }
    const rawHost =
      typeof data?.host === "string" && data.host.trim() ? data.host.trim() : "127.0.0.1";
    if (!LOOPBACK_HOSTS.has(rawHost.toLowerCase())) {
      if (!isLinuxSandboxFile) continue;
    }
    const host = LOOPBACK_HOSTS.has(rawHost.toLowerCase()) ? rawHost : "127.0.0.1";
    const rawPort = Number(data?.bridgePort ?? data?.port ?? data?.runtimePort ?? 7668);
    if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
      if (!isLinuxSandboxFile) continue;
    }
    const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 7668;
    const rawPid = Number(data?.pid);
    const pid = Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null;
    if (!isLinuxSandboxFile && pid && opts.checkPid !== false && !isPidAlive(pid)) {
      continue;
    }
    const token =
      typeof data?.token === "string" && data.token.trim()
        ? data.token.trim()
        : typeof data?.authToken === "string" && data.authToken.trim()
          ? data.authToken.trim()
          : null;
    const activeRuntime = typeof data?.activeRuntime === "string" ? data.activeRuntime.trim() : "";
    return {
      source: isLinuxSandboxFile ? "sandbox" : "local-peach",
      path: filePath,
      host,
      port,
      token,
      pid,
      activeRuntime,
      raw: data,
    };
  }
  return null;
}

export function isSandboxEnvironment(opts = {}) {
  if (!opts.daemonPaths && !opts.peachHome && existsSync(SANDBOX_DAEMON_PATH)) {
    return true;
  }
  return readLocalPeachDaemon(opts) !== null;
}

export async function probeLocalPeachRuntime(opts = {}) {
  const fetchImpl = typeof opts.fetchImpl === "function" ? opts.fetchImpl : fetch;
  const timeoutMs =
    Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
      ? Number(opts.timeoutMs)
      : 1000;
  const daemon = readLocalPeachDaemon(opts);

  if (opts.checkCanvasService !== false) {
    const canvasServiceUrl = String(opts.canvasServiceUrl || "http://127.0.0.1:7670").replace(
      /\/+$/,
      "",
    );
    try {
      const res = await fetchImpl(`${canvasServiceUrl}/health`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        const health = await res.json().catch(() => null);
        if (health?.apiSim === true) {
          const parsed = new URL(canvasServiceUrl);
          return {
            available: true,
            mode: "canvas-service",
            source: daemon?.source || "local-canvas",
            host: parsed.hostname,
            port: Number(parsed.port || 7670),
            token: null,
            daemon,
            health,
          };
        }
      }
    } catch {
      /* local canvas service not running */
    }
  }

  if (daemon) {
    try {
      const headers = daemon.token ? { Authorization: `Bearer ${daemon.token}` } : undefined;
      const res = await fetchImpl(`http://${formatUrlHost(daemon.host)}:${daemon.port}/`, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status < 500) {
        return {
          available: true,
          mode: "peach-daemon",
          source: daemon.source,
          host: daemon.host,
          port: daemon.port,
          token: daemon.token,
          daemon,
          health: null,
        };
      }
    } catch {
      /* daemon unreachable */
    }
  }

  return {
    available: false,
    mode: null,
    source: null,
    host: null,
    port: null,
    token: null,
    daemon: null,
    health: null,
  };
}

function assertSafeRemoteUrl(rawUrl, label = "URL") {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch {
    throw new Error(`Invalid ${label} returned by sandbox.`);
  }
  const ok = u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname));
  if (!ok) {
    throw new Error(`Refusing insecure ${label} protocol "${u.protocol}".`);
  }
  return u.href;
}

export function resolveSandboxTunnelPort(localDevPort) {
  const port = Number(localDevPort);
  if (Number.isInteger(port) && port >= 3000 && port <= 9999 && port !== 7668 && port !== 7670) {
    return port;
  }
  return 4320 + (Math.abs(Number.isFinite(port) ? Math.trunc(port) : 0) % 500);
}

function getDisposablOrigins() {
  return {
    origin: normalizeOrigin(DEFAULT_API_ORIGIN),
    cloudOrigin: normalizeOrigin(DEFAULT_CLOUD_ORIGIN),
  };
}

function hasCliSession() {
  try {
    const { origin } = getDisposablOrigins();
    loadSession(origin, { scheme: "disposabl", bin: "disposabl" });
    return true;
  } catch {
    return false;
  }
}

async function callCanvasApi(path, body, timeoutMs = 45_000) {
  const { origin, cloudOrigin } = getDisposablOrigins();
  const authOpts = { scheme: "disposabl", bin: "disposabl", cloudOrigin };
  const doFetch = async (apiKey) => {
    const res = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text().catch(() => "");
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* non-json */
    }
    return { res, data, text };
  };

  let apiKey = loadSession(origin, authOpts).apiKey || (await rotateCliApiKey(origin, authOpts));
  let out = await doFetch(apiKey);
  if (out.res.status === 401) {
    apiKey = await rotateCliApiKey(origin, authOpts);
    out = await doFetch(apiKey);
  }
  if (out.res.status === 402 || /insufficient credits|out of credits|no credits/i.test(out.text)) {
    const err = new Error(
      out.data?.error || "Out of Disposabl credits. Top up billing to resume mobile simulators.",
    );
    err.code = "OUT_OF_CREDITS";
    throw err;
  }
  if (!out.res.ok) {
    throw new Error(out.data?.error || out.text.slice(0, 200) || `HTTP ${out.res.status}`);
  }
  return out.data;
}

function forwardLocalHttp(localPort, reqMsg, tunnelPort) {
  return new Promise((resolve) => {
    const rawPath = typeof reqMsg.path === "string" ? reqMsg.path : "/";
    if (!rawPath.startsWith("/") || /[\r\n]/.test(rawPath)) {
      resolve({
        type: "res",
        id: reqMsg.id,
        status: 400,
        headers: { "content-type": "text/plain" },
        bodyBase64: Buffer.from("Invalid request path").toString("base64"),
      });
      return;
    }
    const reqHeaders = { ...(reqMsg.headers || {}), host: `127.0.0.1:${localPort}` };
    delete reqHeaders["content-length"];
    const rawBodyB64 = reqMsg.bodyBase64 || reqMsg.body || "";
    const bodyBuf = rawBodyB64 ? Buffer.from(rawBodyB64, "base64") : null;
    if (bodyBuf) reqHeaders["content-length"] = String(bodyBuf.byteLength);

    let totalBytes = 0;
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: localPort,
        method: reqMsg.method || "GET",
        path: rawPath,
        headers: reqHeaders,
        timeout: 25_000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => {
          totalBytes += c.byteLength;
          if (totalBytes > MAX_TUNNEL_RESPONSE_BYTES) {
            req.destroy(new Error("Local dev response exceeded size limit"));
            finish({
              type: "res",
              id: reqMsg.id,
              status: 502,
              headers: { "content-type": "text/plain" },
              bodyBase64: Buffer.from("Local dev response exceeded size limit").toString("base64"),
            });
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          if (settled) return;
          let buf = Buffer.concat(chunks);
          const ct = String(res.headers["content-type"] || "");
          if (tunnelPort !== localPort && /(javascript|json|text|html|css)/i.test(ct)) {
            const rewritten = buf
              .toString("utf8")
              .replaceAll(`127.0.0.1:${localPort}`, `127.0.0.1:${tunnelPort}`)
              .replaceAll(`localhost:${localPort}`, `127.0.0.1:${tunnelPort}`);
            buf = Buffer.from(rewritten, "utf8");
          }
          const headers = { ...res.headers };
          delete headers["transfer-encoding"];
          headers["content-length"] = String(buf.byteLength);
          finish({
            type: "res",
            id: reqMsg.id,
            status: res.statusCode || 200,
            headers,
            bodyBase64: buf.toString("base64"),
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Local dev proxy timed out")));
    req.on("error", (err) =>
      finish({
        type: "res",
        id: reqMsg.id,
        status: 502,
        headers: { "content-type": "text/plain" },
        bodyBase64: Buffer.from(`Local dev proxy error: ${err.message}`).toString("base64"),
      }),
    );
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function openReverseTunnel({ wsUrl, wsOptions, localDevPort, tunnelPort, onDrop }) {
  return new Promise((resolve, reject) => {
    const WS = globalThis.WebSocket;
    if (!WS) return reject(new Error("WebSocket is not available in this Node/Bun runtime."));
    let settled = false;
    let ready = false;
    let ws;
    try {
      ws = wsOptions ? new WS(wsUrl, wsOptions) : new WS(wsUrl);
    } catch (err) {
      return reject(
        new Error(
          `Failed creating authenticated WebSocket tunnel (requires Node 22+ or Bun): ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error("Timed out connecting Canvas reverse tunnel."));
      }
    }, 20_000);

    ws.addEventListener("message", async (ev) => {
      let msg;
      try {
        msg = JSON.parse(
          typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"),
        );
      } catch {
        return;
      }
      if (msg.type === "ready" && !ready) {
        ready = true;
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve({
            close: () => {
              try {
                ws.close();
              } catch {
                /* ignore */
              }
            },
          });
        }
      } else if (msg.type === "req") {
        const resMsg = await forwardLocalHttp(localDevPort, msg, tunnelPort);
        try {
          if (ws.readyState === WS.OPEN) ws.send(JSON.stringify(resMsg));
        } catch {
          /* ignore */
        }
      } else if (msg.type === "stopped") {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      }
    });

    ws.addEventListener("error", () => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(new Error("Failed connecting Canvas reverse tunnel."));
      }
    });

    ws.addEventListener("close", () => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(new Error("Canvas reverse tunnel closed before ready."));
      } else if (ready) {
        onDrop?.();
      }
    });
  });
}

export function mapMobileSimStep(step) {
  if (!step || typeof step !== "object") {
    throw new Error("Mobile interaction step must be an object.");
  }
  const action = String(step.action || "").trim();
  if (action === "tap-text") {
    const text = String(step.text || "").trim();
    if (!text) throw new Error('Mobile step "tap-text" requires a non-empty "text".');
    return ["do", "tap-text", text, ...(step.first === false ? [] : ["--first"])];
  }
  if (action === "tap") {
    const x = Number(step.x);
    const y = Number(step.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('Mobile step "tap" requires finite numeric "x" and "y".');
    }
    return ["do", "tap", String(Math.round(x)), String(Math.round(y))];
  }
  if (action === "swipe") {
    const coords = [step.x1, step.y1, step.x2, step.y2].map(Number);
    if (coords.some((n) => !Number.isFinite(n))) {
      throw new Error('Mobile step "swipe" requires finite numeric x1, y1, x2, y2.');
    }
    return ["do", "swipe", ...coords.map((n) => String(Math.round(n)))];
  }
  if (action === "type") {
    const text = String(step.text ?? step.value ?? "");
    return ["do", "type", text];
  }
  if (action === "key") {
    const key = String(step.key || "").trim();
    if (!key) throw new Error('Mobile step "key" requires a non-empty "key".');
    return ["do", "key", key];
  }
  if (action === "posture") {
    const posture = String(step.posture || "").trim();
    if (!["closed", "book", "open", "laptop", "tent"].includes(posture)) {
      throw new Error(`Invalid mobile posture "${posture}".`);
    }
    return ["device", "posture", posture];
  }
  if (action === "theme") {
    const theme = String(step.theme || "").trim();
    if (theme !== "light" && theme !== "dark") {
      throw new Error(`Invalid mobile theme "${theme}".`);
    }
    return ["settings", "--theme", theme];
  }
  if (action === "errors") {
    const count = Math.max(1, Math.min(50, Math.trunc(Number(step.count ?? 5) || 5)));
    return ["get", "errors", String(count)];
  }
  if (action === "describe") {
    return ["describe"];
  }
  if (action === "goto") {
    const route = normalizeRoutePath(step.route || "/");
    return ["canvas-route", route];
  }
  if (action === "wait") {
    const ms = Math.max(0, Math.min(10_000, Math.trunc(Number(step.ms ?? 300) || 0)));
    return { waitMs: ms };
  }
  throw new Error(
    `Unsupported mobile interaction action "${action}". Allowed: tap-text, tap, swipe, type, key, posture, theme, errors, describe, goto, wait.`,
  );
}

export function buildRemotePreviewAuth(info) {
  const rawCanvasUrl = String(info?.canvasUrl || info?.url || "");
  if (!rawCanvasUrl) throw new Error("Sandbox response missing canvasUrl.");
  const safeCanvasUrl = assertSafeRemoteUrl(rawCanvasUrl, "sandbox canvasUrl");
  const parsed = new URL(safeCanvasUrl);
  const token = String(info?.previewToken || info?.token || "");
  const authMode = info?.authMode || (token ? "cubicle_token" : "boat_cookie");
  if (authMode === "cubicle_token" && !token) {
    throw new Error("Sandbox response missing previewToken.");
  }
  const browserUrl = info?.browserUrl
    ? assertSafeRemoteUrl(info.browserUrl, "sandbox browserUrl")
    : authMode === "cubicle_token"
      ? `${parsed.origin}/?token=${encodeURIComponent(token)}`
      : safeCanvasUrl;
  return {
    authMode,
    token,
    hostOrigin: parsed.origin,
    query: parsed.search,
    canvasUrl: safeCanvasUrl,
    browserUrl,
  };
}

export function createSandboxManager(callbacks = {}) {
  const explicitLocalSandbox = typeof callbacks.localSandbox === "boolean";
  const initialDaemon = explicitLocalSandbox ? null : readLocalPeachDaemon();
  const initialLocalSandbox = explicitLocalSandbox
    ? callbacks.localSandbox
    : existsSync(SANDBOX_DAEMON_PATH) || initialDaemon !== null;
  const initialLocalMode = initialLocalSandbox
    ? existsSync(SANDBOX_DAEMON_PATH)
      ? "canvas-service"
      : initialDaemon
        ? "peach-daemon"
        : "canvas-service"
    : null;
  const apiCall = typeof callbacks.callApi === "function" ? callbacks.callApi : callCanvasApi;
  const checkHasSession =
    typeof callbacks.hasSession === "function" ? callbacks.hasSession : hasCliSession;
  const runLocalProbe =
    typeof callbacks.probeLocal === "function" ? callbacks.probeLocal : probeLocalPeachRuntime;
  const startLoginFn =
    typeof callbacks.startBrowserLogin === "function"
      ? callbacks.startBrowserLogin
      : startBrowserLogin;
  const waitLoginFn =
    typeof callbacks.waitBrowserLogin === "function"
      ? callbacks.waitBrowserLogin
      : waitBrowserLogin;
  const openUrlFn =
    typeof callbacks.openHttpUrl === "function" ? callbacks.openHttpUrl : openHttpUrl;
  let state = {
    localSandbox: initialLocalSandbox,
    localMode: initialLocalMode,
    signedIn: checkHasSession(),
    connected: initialLocalSandbox,
    connecting: false,
    sandboxRunning: initialLocalSandbox,
    disconnectedReason: null, // "stopped" | "credits" | null
    error: null,
    loggingIn: false,
    loginUrl: null,
    loginCode: null,
    loginExpiresAt: null,
    loginError: null,
    browserUrl: null,
    canvasUrl: null,
    hostOrigin: null,
    query: "",
    authMode: null,
    cookie: null,
    token: null,
    tunnelPort: null,
    billingUrl: BILLING_URL,
  };

  let tunnel = null;
  let connectGen = 0;
  let connectWaitingOnLoginGen = null;
  let balanceGen = 0;
  let inFlightBalance = null;
  let loginController = null;
  let loginGen = 0;
  let inFlightLoginStart = null;
  let inFlightLoginWait = null;
  let balanceCache = null;
  const lastSlotSession = new Map();

  const computeStateKey = () => {
    const signedIn = state.localSandbox ? true : checkHasSession();
    const loggingIn = state.localSandbox || signedIn ? false : state.loggingIn;
    const loginUrl = state.localSandbox || signedIn ? "" : (state.loginUrl ?? "");
    const loginError = state.localSandbox || signedIn ? "" : (state.loginError ?? "");
    const credits = state.localSandbox
      ? ""
      : signedIn && typeof balanceCache?.credits === "number"
        ? String(balanceCache.credits)
        : "";
    return `${state.localSandbox}|${signedIn}|${state.connected}|${state.connecting}|${state.sandboxRunning}|${state.disconnectedReason ?? ""}|${loggingIn}|${loginUrl}|${loginError}|${credits}`;
  };
  let lastEmittedKey = computeStateKey();

  const notifyStateChange = () => {
    const nextKey = computeStateKey();
    if (nextKey === lastEmittedKey) return;
    lastEmittedKey = nextKey;
    try {
      callbacks.onStateChange?.(getStatus());
    } catch {
      /* isolate state listener errors */
    }
  };

  const abortActiveLogin = ({ clearError = true } = {}) => {
    loginGen += 1;
    const lc = loginController;
    loginController = null;
    inFlightLoginWait = null;
    lc?.abort();
    if (
      state.loggingIn ||
      state.loginUrl ||
      state.loginCode ||
      state.loginExpiresAt ||
      (clearError && state.loginError)
    ) {
      state = {
        ...state,
        loggingIn: false,
        loginUrl: null,
        loginCode: null,
        loginExpiresAt: null,
        ...(clearError ? { loginError: null } : {}),
      };
    }
  };

  const probeLocal = async () => {
    if (explicitLocalSandbox) return state.localSandbox;
    const probed = await runLocalProbe().catch(() => null);
    if (probed?.available) {
      if (!state.localSandbox) {
        connectGen += 1;
        closeTunnel();
        abortActiveLogin({ clearError: true });
      }
      state = {
        ...state,
        localSandbox: true,
        localMode: probed.mode ?? "peach-daemon",
        signedIn: true,
        connected: true,
        connecting: false,
        sandboxRunning: true,
        disconnectedReason: null,
        error: null,
        loggingIn: false,
        loginUrl: null,
        loginCode: null,
        loginExpiresAt: null,
        loginError: null,
        browserUrl: null,
        canvasUrl: null,
        hostOrigin: null,
        query: "",
        authMode: null,
        cookie: null,
        token: null,
        tunnelPort: null,
      };
      notifyStateChange();
      return true;
    }
    if (state.localSandbox && !existsSync(SANDBOX_DAEMON_PATH)) {
      const wasConnected = state.connected;
      connectGen += 1;
      closeTunnel();
      state = {
        ...state,
        localSandbox: false,
        localMode: null,
        connected: false,
        sandboxRunning: false,
      };
      notifyStateChange();
      if (wasConnected) callbacks.onDisconnect?.("stopped");
      return false;
    }
    return state.localSandbox;
  };

  const closeTunnel = () => {
    lastSlotSession.clear();
    const t = tunnel;
    tunnel = null;
    t?.close();
  };

  const getStatus = () => {
    const signedIn = state.localSandbox ? true : checkHasSession();
    const loggingIn = state.localSandbox || signedIn ? false : state.loggingIn;
    const loginUrl = state.localSandbox || signedIn ? null : state.loginUrl;
    const loginCode = state.localSandbox || signedIn ? null : state.loginCode;
    const loginExpiresAt = state.localSandbox || signedIn ? null : state.loginExpiresAt;
    const loginError = state.localSandbox || signedIn ? null : state.loginError;
    const credits = state.localSandbox ? null : signedIn ? (balanceCache?.credits ?? null) : null;
    const hasCredits = state.localSandbox ? true : credits === null ? null : credits > 0;
    const plan = state.localSandbox ? null : signedIn ? (balanceCache?.plan ?? null) : null;
    const balanceChecked = state.localSandbox ? true : Boolean(signedIn && balanceCache);
    const balanceError = state.localSandbox
      ? null
      : signedIn
        ? (balanceCache?.error ?? null)
        : null;
    const effectiveReason =
      !state.localSandbox && !state.connected && state.disconnectedReason
        ? credits !== null && credits <= 0
          ? "credits"
          : state.disconnectedReason
        : state.disconnectedReason;
    return {
      localSandbox: state.localSandbox,
      localMode: state.localMode,
      signedIn,
      connected: state.connected,
      connecting: state.connecting,
      sandboxRunning: state.sandboxRunning,
      mobileUnlocked: state.localSandbox || state.connected,
      disconnectedReason: effectiveReason,
      error: state.error,
      loggingIn,
      loginUrl,
      loginCode,
      loginExpiresAt,
      loginError,
      canvasUrl: state.canvasUrl,
      tunnelPort: state.tunnelPort,
      billingUrl: state.billingUrl,
      origin: getDisposablOrigins().origin.replace(/^https?:\/\//, ""),
      credits,
      hasCredits,
      plan,
      balanceChecked,
      balanceError,
    };
  };

  const checkBalance = async ({ force = false } = {}) => {
    if (state.localSandbox) return getStatus();
    if (!checkHasSession()) {
      balanceGen += 1;
      balanceCache = null;
      return getStatus();
    }
    if (!force && balanceCache && Date.now() - balanceCache.checkedAt < 15_000) {
      return getStatus();
    }
    if (!force && inFlightBalance) {
      return inFlightBalance;
    }
    const myBalGen = ++balanceGen;
    const reqPromise = (async () => {
      try {
        const res = await apiCall("/api/payments/balance", {}, 10_000);
        if (myBalGen !== balanceGen) return getStatus();
        const rawCredits =
          typeof res?.credits === "number" && Number.isFinite(res.credits)
            ? res.credits
            : typeof res?.balance === "number" && Number.isFinite(res.balance)
              ? res.balance
              : null;
        if (rawCredits !== null) {
          balanceCache = {
            credits: rawCredits,
            plan: typeof res?.plan === "string" ? res.plan : null,
            checkedAt: Date.now(),
            error: null,
          };
          if (rawCredits > 0) {
            if (state.error && /credit/i.test(state.error)) {
              state = { ...state, error: null };
            }
            if (state.disconnectedReason === "credits") {
              state = { ...state, disconnectedReason: null };
            }
          }
        }
      } catch (err) {
        if (myBalGen !== balanceGen) return getStatus();
        if (err?.code === "OUT_OF_CREDITS") {
          balanceCache = {
            credits: 0,
            plan: balanceCache?.plan ?? null,
            checkedAt: Date.now(),
            error: null,
          };
        } else {
          balanceCache = {
            credits: balanceCache?.credits ?? null,
            plan: balanceCache?.plan ?? null,
            checkedAt: Date.now(),
            error: err instanceof Error ? err.message : String(err),
          };
        }
      } finally {
        if (inFlightBalance === reqPromise) inFlightBalance = null;
      }
      return getStatus();
    })();
    inFlightBalance = reqPromise;
    return reqPromise;
  };

  const getBrowserUrl = () => (state.connected ? state.browserUrl : null);

  const markDisconnected = (reason = "stopped", message = null) => {
    const myGen = ++connectGen;
    closeTunnel();
    const wasConnected = state.connected;
    state = {
      ...state,
      connected: false,
      connecting: false,
      sandboxRunning: false,
      disconnectedReason: reason,
      error: message,
      browserUrl: null,
      canvasUrl: null,
      hostOrigin: null,
      query: "",
      authMode: null,
      cookie: null,
      token: null,
      tunnelPort: null,
    };
    if (wasConnected) callbacks.onDisconnect?.(reason);
    notifyStateChange();
    if (!state.localSandbox && reason && reason !== "credits" && checkHasSession()) {
      void checkBalance({ force: true })
        .then((st) => {
          if (connectGen !== myGen || state.connected) return;
          if (typeof st?.credits === "number" && st.credits <= 0) {
            state = {
              ...state,
              disconnectedReason: "credits",
              error: "Out of Disposabl credits. Add credits in Billing, then click Reconnect.",
            };
          }
        })
        .catch(() => {});
    }
  };

  const attachToRemote = async (info, localDevPort, myGen) => {
    const auth = buildRemotePreviewAuth(info);
    let cookie = null;
    if (auth.authMode === "boat_cookie") {
      try {
        const authRes = await fetch(auth.canvasUrl, {
          redirect: "manual",
          signal: AbortSignal.timeout(20_000),
        });
        const raw =
          typeof authRes.headers.getSetCookie === "function"
            ? authRes.headers.getSetCookie()
            : [authRes.headers.get("set-cookie")].filter(Boolean);
        cookie =
          raw
            .map((c) => c.split(";")[0])
            .filter(Boolean)
            .join("; ") || null;
      } catch {
        /* fallback to query param */
      }
      if (connectGen !== myGen) {
        throw Object.assign(new Error("Connection cancelled."), { code: "CANCELLED" });
      }
    }
    const tunnelPort = resolveSandboxTunnelPort(localDevPort);
    const tunnelId = randomUUID();
    const wsBase = auth.hostOrigin.replace(/^http/, "ws");
    const wsUrl =
      auth.authMode === "cubicle_token"
        ? `${wsBase}/tunnel?port=${tunnelPort}&id=${encodeURIComponent(tunnelId)}`
        : `${wsBase}/tunnel?port=${tunnelPort}&id=${encodeURIComponent(tunnelId)}${
            auth.query ? `&${auth.query.replace(/^\?/, "")}` : ""
          }`;
    const wsOptions =
      auth.authMode === "cubicle_token"
        ? { headers: { "X-Cubicle-Preview-Token": auth.token } }
        : cookie
          ? { headers: { Cookie: cookie } }
          : undefined;
    closeTunnel();
    const opened = await openReverseTunnel({
      wsUrl,
      wsOptions,
      localDevPort,
      tunnelPort,
      onDrop: () => {
        if (connectGen === myGen && state.connected) {
          markDisconnected(
            "stopped",
            "Mobile sandbox disconnected. Click a mobile platform to reconnect.",
          );
        }
      },
    });
    if (connectGen !== myGen) {
      opened.close();
      throw Object.assign(new Error("Connection cancelled."), { code: "CANCELLED" });
    }
    tunnel = opened;
    state = {
      ...state,
      signedIn: true,
      connected: true,
      connecting: false,
      sandboxRunning: true,
      disconnectedReason: null,
      error: null,
      browserUrl: auth.browserUrl,
      canvasUrl: auth.hostOrigin,
      hostOrigin: auth.hostOrigin,
      query: auth.query,
      authMode: auth.authMode,
      cookie,
      token: auth.token || null,
      tunnelPort,
    };
    notifyStateChange();
    return getStatus();
  };

  /**
   * Read-only status probe (`POST /api/canvas/status` — never boots or bills).
   * If a sandbox is ALREADY running and `localDevPort` (or lazy `getDevPort()`) resolves,
   * attaches automatically for free!
   */
  const checkRunning = async ({ localDevPort = null, getDevPort = null } = {}) => {
    if (!explicitLocalSandbox) {
      if (await probeLocal()) return getStatus();
    } else if (state.localSandbox) {
      return getStatus();
    }
    if (!checkHasSession()) {
      balanceCache = null;
      state = { ...state, signedIn: false, sandboxRunning: false };
      notifyStateChange();
      return getStatus();
    }
    // Do not issue a status probe while a user-initiated connect() is already in flight,
    // so a stale `{ running: false }` response cannot tear down the freshly established tunnel.
    if (state.connecting) return getStatus();
    const startGen = connectGen;
    const wasConnected = state.connected;
    try {
      const [info] = await Promise.all([
        apiCall("/api/canvas/status", {}, 10_000),
        checkBalance().catch(() => null),
      ]);
      if (connectGen !== startGen || state.connecting) return getStatus();
      const isRunning = Boolean(info?.running);
      state = { ...state, signedIn: true, sandboxRunning: isRunning };
      notifyStateChange();
      if (isRunning && !state.connected && !state.connecting && connectGen === startGen) {
        const resolvedDevPort =
          localDevPort ||
          (typeof getDevPort === "function"
            ? await Promise.resolve(getDevPort()).catch(() => null)
            : null);
        // Re-check generation and in-flight state AFTER awaiting getDevPort so a concurrent
        // user disconnect() or connect() is never undone or cancelled.
        if (resolvedDevPort && !state.connected && !state.connecting && connectGen === startGen) {
          const myGen = ++connectGen;
          const hasAttachCreds = Boolean(
            (info.canvasUrl || info.url) &&
            (info.previewToken || info.token || info.authMode === "boat_cookie"),
          );
          const attachInfo = hasAttachCreds
            ? info
            : info.canvasReady !== false
              ? await apiCall("/api/canvas/start", {}, 45_000)
              : null;
          if (attachInfo && connectGen === myGen && !state.connected && !state.connecting) {
            return await attachToRemote(attachInfo, resolvedDevPort, myGen);
          }
        }
      }
      if (
        !isRunning &&
        wasConnected &&
        state.connected &&
        !state.connecting &&
        connectGen === startGen
      ) {
        markDisconnected("stopped", "Mobile sandbox stopped.");
      }
      return getStatus();
    } catch (err) {
      if (err?.code === "OUT_OF_CREDITS") {
        markDisconnected("credits", err.message);
      }
      return getStatus();
    }
  };

  /**
   * Starts (or reuses an unexpired in-flight) Disposabl CLI browser device login without
   * blocking on user approval, so Canvas can immediately display the approval link & code
   * and push live SSE updates on completion or error.
   */
  const startOrReuseLogin = async ({ openBrowser = true } = {}) => {
    if (state.localSandbox || checkHasSession()) {
      abortActiveLogin({ clearError: true });
      state = { ...state, signedIn: true, ...(state.connected ? {} : { error: null }) };
      notifyStateChange();
      if (!state.localSandbox) {
        void checkBalance({ force: true })
          .then(() => notifyStateChange())
          .catch(() => {});
      }
      return { status: getStatus(), waitPromise: Promise.resolve() };
    }
    if (inFlightLoginStart) {
      const startWaitGen = loginGen;
      await inFlightLoginStart.catch(() => null);
      if (loginGen !== startWaitGen) {
        throw Object.assign(new Error("Login cancelled."), { code: "CANCELLED" });
      }
      if (state.localSandbox || checkHasSession()) {
        return { status: getStatus(), waitPromise: Promise.resolve() };
      }
    }
    if (
      state.loggingIn &&
      state.loginUrl &&
      inFlightLoginWait &&
      Date.now() < (state.loginExpiresAt || 0) - 5_000
    ) {
      if (openBrowser) {
        try {
          openUrlFn(state.loginUrl);
        } catch {
          /* ignore browser open failures */
        }
      }
      return { status: getStatus(), waitPromise: inFlightLoginWait };
    }

    abortActiveLogin({ clearError: true });
    const myLoginGen = loginGen;
    const lc = new AbortController();
    loginController = lc;
    const { origin, cloudOrigin } = getDisposablOrigins();

    const startPromise = (async () => {
      let started;
      try {
        started = await startLoginFn(origin, {
          scheme: "disposabl",
          cloudOrigin,
        });
      } catch (err) {
        if (loginController === lc) loginController = null;
        if (loginGen === myLoginGen) {
          const msg = err instanceof Error ? err.message : String(err);
          state = {
            ...state,
            loggingIn: false,
            loginUrl: null,
            loginCode: null,
            loginExpiresAt: null,
            loginError: msg,
          };
          notifyStateChange();
        }
        throw err;
      }

      if (lc.signal.aborted || loginGen !== myLoginGen || state.localSandbox) {
        throw Object.assign(new Error("Login cancelled."), { code: "CANCELLED" });
      }
      const url = typeof started?.url === "string" ? started.url : null;
      const code = typeof started?.code === "string" ? started.code : null;
      const expiresAt = typeof started?.expiresAt === "number" ? started.expiresAt : null;
      state = {
        ...state,
        loggingIn: true,
        loginUrl: url,
        loginCode: code,
        loginExpiresAt: expiresAt,
        loginError: null,
      };
      notifyStateChange();
      if (openBrowser && url) {
        try {
          openUrlFn(url);
        } catch {
          /* ignore browser open failures; Canvas displays the clickable approval link */
        }
      }

      const waitPromise = Promise.resolve()
        .then(() =>
          waitLoginFn(origin, {
            scheme: "disposabl",
            bin: "disposabl",
            cloudOrigin,
            signal: lc.signal,
          }),
        )
        .then(async (res) => {
          if (loginController === lc) loginController = null;
          if (inFlightLoginWait === waitPromise) inFlightLoginWait = null;
          if (loginGen !== myLoginGen || lc.signal.aborted) {
            throw Object.assign(new Error("Login cancelled."), { code: "CANCELLED" });
          }
          state = {
            ...state,
            signedIn: true,
            loggingIn: false,
            loginUrl: null,
            loginCode: null,
            loginExpiresAt: null,
            loginError: null,
            ...(state.connected ? {} : { error: null }),
          };
          notifyStateChange();
          await checkBalance({ force: true }).catch(() => null);
          if (loginGen !== myLoginGen || lc.signal.aborted) {
            throw Object.assign(new Error("Login cancelled."), { code: "CANCELLED" });
          }
          notifyStateChange();
          return res;
        })
        .catch((err) => {
          if (loginController === lc) loginController = null;
          if (inFlightLoginWait === waitPromise) inFlightLoginWait = null;
          if (loginGen === myLoginGen) {
            const cancelled = err?.code === "CANCELLED" || lc.signal.aborted;
            const msg = err instanceof Error ? err.message : String(err);
            state = {
              ...state,
              loggingIn: false,
              loginUrl: null,
              loginCode: null,
              loginExpiresAt: null,
              loginError: cancelled ? null : msg,
            };
            notifyStateChange();
          }
          throw err;
        });
      // Prevent unhandled rejection when login() launches waitPromise in the background
      waitPromise.catch(() => {});
      inFlightLoginWait = waitPromise;
      return { status: getStatus(), waitPromise };
    })();

    inFlightLoginStart = startPromise;
    try {
      return await startPromise;
    } finally {
      if (inFlightLoginStart === startPromise) inFlightLoginStart = null;
    }
  };

  const login = async ({ openBrowser = true } = {}) => {
    const { status } = await startOrReuseLogin({ openBrowser });
    return status;
  };

  const cancelLogin = () => {
    const wasConnectingOnLogin = Boolean(
      (connectWaitingOnLoginGen !== null && connectWaitingOnLoginGen === connectGen) ||
      (state.connecting &&
        !state.connected &&
        (state.loggingIn || inFlightLoginStart || inFlightLoginWait)),
    );
    abortActiveLogin({ clearError: true });
    if (wasConnectingOnLogin) {
      connectGen += 1;
      connectWaitingOnLoginGen = null;
      state = { ...state, connecting: false, error: null };
    }
    notifyStateChange();
    return getStatus();
  };

  /**
   * Connects mobile simulators using the shared Disposabl CLI session:
   * - Starts/reuses device browser login (`startBrowserLogin` + `waitBrowserLogin`) if not signed in;
   * - Calls `POST /api/canvas/start` directly (idempotent; backend fast-paths running sandboxes)
   *   in parallel with `checkBalance({ force: true })` and optional lazy `getDevPort`;
   * - Surfaces billing link on 402/out-of-credits.
   */
  const connect = async ({ localDevPort = null, getDevPort = null, allowLogin = true } = {}) => {
    // Attach a no-op handler immediately if caller passed an already-in-flight Promise so it
    // cannot emit an unhandled rejection while probeLocal() or browser login is awaited.
    if (getDevPort && typeof getDevPort.then === "function") {
      getDevPort.catch(() => {});
    }
    if (!explicitLocalSandbox) {
      if (await probeLocal()) return getStatus();
    } else if (state.localSandbox) {
      return getStatus();
    }
    if (!localDevPort && !getDevPort)
      throw new Error("Local dev server port is required to connect mobile sandbox.");
    if (!allowLogin && !checkHasSession()) {
      throw Object.assign(
        new Error("Not signed in to Disposabl CLI. Run `disposabl login` or click Connect."),
        { code: "NOT_SIGNED_IN" },
      );
    }
    const myGen = ++connectGen;
    const wasAlreadyRunning = Boolean(state.sandboxRunning);
    state = { ...state, connecting: true, error: null };
    notifyStateChange();
    let startPromise = null;
    try {
      if (!checkHasSession()) {
        connectWaitingOnLoginGen = myGen;
        try {
          const { waitPromise } = await startOrReuseLogin({ openBrowser: true });
          await waitPromise;
        } finally {
          if (connectWaitingOnLoginGen === myGen) connectWaitingOnLoginGen = null;
        }
        if (connectGen !== myGen) {
          throw Object.assign(new Error("Connection cancelled."), { code: "CANCELLED" });
        }
      }
      startPromise = apiCall("/api/canvas/start", {}, 240_000);
      const devPortPromise = localDevPort
        ? Promise.resolve(localDevPort)
        : typeof getDevPort === "function"
          ? Promise.resolve().then(() => getDevPort())
          : Promise.resolve(getDevPort);
      // Avoid unhandled rejections if one promise settles with an error before the other finishes.
      startPromise.catch(() => {});
      devPortPromise.catch(() => {});
      // Refresh credits in parallel without blocking /api/canvas/start (which enforces 402 server-side).
      void checkBalance({ force: true })
        .then(() => {
          if (connectGen === myGen) notifyStateChange();
        })
        .catch(() => null);
      const [info, resolvedDevPort] = await Promise.all([startPromise, devPortPromise]);
      if (connectGen !== myGen) {
        throw Object.assign(new Error("Connection cancelled."), { code: "CANCELLED" });
      }
      if (!resolvedDevPort) {
        throw new Error("Local dev server port is required to connect mobile sandbox.");
      }
      return await attachToRemote(info, resolvedDevPort, myGen);
    } catch (err) {
      if (startPromise && !wasAlreadyRunning) {
        const orphanedStart = startPromise;
        // If local dev-server startup, attach, or cancellation fails after we kicked off
        // /api/canvas/start for a previously stopped sandbox, stop it once start resolves
        // so unused cloud boxes don't keep burning credits (non-forced stop preserves active
        // agents/other tunnels, and the state guard protects any newer Connect attempt).
        void orphanedStart
          .then((startedInfo) => {
            if (startedInfo && !state.connected && !state.connecting) {
              return apiCall("/api/canvas/stop", {}, 15_000).catch(() => null);
            }
          })
          .catch(() => null);
      }
      if (err?.code === "CANCELLED" || err?.code === "NOT_SIGNED_IN") {
        if (connectGen === myGen) {
          state = { ...state, connecting: false, error: null };
          notifyStateChange();
        }
        throw err;
      }
      if (connectGen === myGen && err?.code === "OUT_OF_CREDITS") {
        balanceGen += 1;
        balanceCache = {
          credits: 0,
          plan: balanceCache?.plan ?? null,
          checkedAt: Date.now(),
          error: null,
        };
      }
      const reason =
        err?.code === "OUT_OF_CREDITS" ? "credits" : checkHasSession() ? "stopped" : null;
      const msg = err instanceof Error ? err.message : String(err);
      if (connectGen === myGen) markDisconnected(reason, msg);
      throw err;
    }
  };

  const disconnect = () => {
    abortActiveLogin({ clearError: false });
    markDisconnected(null, null);
  };

  const composeSignal = (timeoutMs, signal) =>
    signal
      ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal])
      : AbortSignal.timeout(timeoutMs);

  const throwIfAborted = (signal) => {
    if (signal?.aborted) {
      throw signal.reason ?? Object.assign(new Error("Aborted"), { name: "AbortError" });
    }
  };

  const remotePost = async (
    path,
    body,
    timeoutMs = 45_000,
    { allowSoftFailure = false, signal = null } = {},
  ) => {
    throwIfAborted(signal);
    if (!state.connected || !state.hostOrigin) {
      throw new Error("Mobile sandbox is not connected.");
    }
    const headers = { "Content-Type": "application/json" };
    if (state.authMode === "cubicle_token" && state.token) {
      headers["X-Cubicle-Preview-Token"] = state.token;
    } else if (state.cookie) {
      headers.Cookie = state.cookie;
    } else if (state.token) {
      headers.Authorization = `Bearer ${state.token}`;
    }
    const url = `${state.hostOrigin}${path}${state.authMode === "boat_cookie" ? state.query : ""}`;
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body ?? {}),
      signal: composeSignal(timeoutMs, signal),
    });
    const text = await res.text().catch(() => "");
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* non-json */
    }
    if (res.status === 402 || /insufficient credits|out of credits/i.test(text)) {
      markDisconnected(
        "credits",
        "Out of Disposabl credits. Top up billing to resume mobile simulators.",
      );
      throw new Error("Out of Disposabl credits.");
    }
    if (res.status === 401 || res.status === 502 || res.status === 503) {
      markDisconnected("stopped", "Mobile sandbox stopped. Click a mobile platform to reconnect.");
      throw new Error(`Mobile sandbox unreachable (HTTP ${res.status}).`);
    }
    if (!res.ok || (!allowSoftFailure && data?.ok === false)) {
      const err = new Error(
        data?.error ||
          data?.output ||
          text.slice(0, 180) ||
          `Sandbox request failed (HTTP ${res.status}).`,
      );
      err.status = res.status;
      throw err;
    }
    return data;
  };

  const buildRemoteAuthHeaders = () => {
    const headers = {};
    if (state.authMode === "cubicle_token" && state.token) {
      headers["X-Cubicle-Preview-Token"] = state.token;
    } else if (state.cookie) {
      headers.Cookie = state.cookie;
    } else if (state.token) {
      headers.Authorization = `Bearer ${state.token}`;
    }
    return headers;
  };

  const remoteGet = async (path, timeoutMs = 8_000, signal = null) => {
    if (!state.connected || !state.hostOrigin || signal?.aborted) return null;
    const url = `${state.hostOrigin}${path}${state.authMode === "boat_cookie" ? state.query : ""}`;
    try {
      const res = await fetch(url, {
        method: "GET",
        headers: buildRemoteAuthHeaders(),
        signal: composeSignal(timeoutMs, signal),
      });
      if (!res.ok) return null;
      return await res.json().catch(() => null);
    } catch {
      return null;
    }
  };

  const openRemoteStream = async (slotId, signal, opts = {}) => {
    if (!state.connected || !state.hostOrigin) {
      const err = new Error("Mobile sandbox is not connected.");
      err.status = 404;
      throw err;
    }
    const baseQuery = state.authMode === "boat_cookie" && state.query ? state.query : "";
    const sep = baseQuery ? "&" : "?";
    const extraParams = new URLSearchParams();
    extraParams.set("slot", slotId);
    if (opts?.sessionId) extraParams.set("sessionId", String(opts.sessionId));
    if (opts?.sessionTag) extraParams.set("sessionTag", String(opts.sessionTag));
    const url = `${state.hostOrigin}/api/stream${baseQuery}${sep}${extraParams.toString()}`;
    const res = await fetch(url, {
      method: "GET",
      headers: buildRemoteAuthHeaders(),
      signal,
    });
    return res;
  };

  const {
    ensureSlotReady: ensureRemoteSlotReady,
    dispatchLiveInput: dispatchRemoteLiveInput,
    captureFrameWithDiagnostics: captureRemoteFrameWithDiagnostics,
    interact: interactRemote,
  } = createSimulatorClient({
    post: remotePost,
    getHealth: (signal) => remoteGet("/health", 6_000, signal),
    getPort: () => state.tunnelPort,
    lastSlotSession,
    service: "Mobile sandbox daemon",
  });

  const captureRemoteFrame = async (opts) => {
    const { png } = await captureRemoteFrameWithDiagnostics(opts);
    return png;
  };

  return {
    isLocalSandbox: () => state.localSandbox,
    probeLocal,
    getStatus,
    getBrowserUrl,
    getTunnelPort: () => state.tunnelPort,
    getHealth: () => remoteGet("/health", 5_000),
    checkBalance,
    checkRunning,
    login,
    cancelLogin,
    connect,
    disconnect,
    markDisconnected,
    ensureRemoteSlotReady,
    openRemoteStream,
    dispatchRemoteLiveInput,
    captureRemoteFrame,
    captureRemoteFrameWithDiagnostics,
    interactRemote,
  };
}

// Share the simulator protocol, never the auth cache, across daemon connections.
export function createSimulatorClient({
  post,
  getHealth,
  getPort,
  lastSlotSession = new Map(),
  service,
}) {
  const normalizeReportedRoute = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return null;
    try {
      const norm = normalizeRoutePath(raw);
      if (norm === "/index") return "/";
      if (norm.startsWith("/index?")) return `/${norm.slice("/index".length)}`;
      return norm;
    } catch {
      return null;
    }
  };

  const extractCapturedFrame = (cap, slotId) => {
    const list = Array.isArray(cap?.files)
      ? cap.files
      : Array.isArray(cap?.frames)
        ? cap.frames
        : [];
    const hit = list.find((f) => f?.id === slotId || f?.slot === slotId) || list[0];
    const b64 = hit?.dataBase64 || hit?.base64;
    if (!b64) throw new Error(`${service} did not return a frame for ${slotId}.`);
    return Buffer.from(b64, "base64");
  };

  const applyCanvasAuth = async ({
    slotId,
    sessionId = "signed-out",
    sessionTag = null,
    tokens = null,
    alreadyLoaded = false,
    slotSessionId = null,
    slotSessionTag = null,
    signal = null,
  }) => {
    const wantSignedIn = sessionId === "signed-in";
    const effectiveTag = wantSignedIn ? sessionTag || "signed-in" : "signed-out";
    const prevTag = lastSlotSession.get(slotId) ?? null;
    if (wantSignedIn) {
      const alreadyMatching =
        alreadyLoaded &&
        slotSessionId === "signed-in" &&
        (!sessionTag || slotSessionTag === sessionTag) &&
        prevTag === effectiveTag;
      if (alreadyMatching) return { authChanged: false, transitionedToSignedIn: false };
      try {
        await post(
          "/api/canvas-auth",
          {
            id: slotId,
            sessionId: "signed-in",
            sessionTag: effectiveTag,
            tokens: tokens ?? null,
          },
          20_000,
          { signal },
        );
        lastSlotSession.set(slotId, effectiveTag);
      } catch (err) {
        if (err?.status === 404 || err?.status === 405 || err?.status === 501) {
          throw new Error(
            `${service} does not expose /api/canvas-auth for Signed-in sessions yet.`,
          );
        }
        throw err;
      }
      return { authChanged: true, transitionedToSignedIn: true };
    }

    const needsClear =
      slotSessionId === "signed-in" || (prevTag !== null && prevTag !== "signed-out");
    if (!needsClear) {
      lastSlotSession.set(slotId, "signed-out");
      return { authChanged: false, transitionedToSignedIn: false };
    }
    const clearRes = await post(
      "/api/canvas-auth",
      {
        id: slotId,
        sessionId: "signed-out",
        sessionTag: "signed-out",
        tokens: null,
      },
      15_000,
      { signal },
    );
    if (clearRes?.ok === false) {
      throw new Error(
        clearRes?.error || clearRes?.output || `Failed clearing Signed-in session on ${slotId}.`,
      );
    }
    lastSlotSession.set(slotId, "signed-out");
    return { authChanged: true, transitionedToSignedIn: false };
  };

  const ensureSlotReady = async ({
    port,
    slotId,
    theme,
    posture,
    appName,
    route = "/",
    sessionId = "signed-out",
    sessionTag = null,
    tokens = null,
    preserveSession = false,
    navigateRoute = false,
    health: providedHealth = null,
    postAuthSettleMs = 350,
    signal = null,
  }) => {
    signal?.throwIfAborted();
    let alreadyLoaded = false;
    let slotSimId = null;
    let slotPosture = null;
    let slotTheme = null;
    let slotRoute = null;
    let slotSessionId = null;
    let slotSessionTag = null;
    let health = providedHealth;
    if (preserveSession) {
      if (!health) {
        health = await getHealth(signal);
        signal?.throwIfAborted();
      }
      const item = Array.isArray(health?.items)
        ? health.items.find((it) => it?.id === slotId)
        : null;
      if (
        item &&
        item.status === "ready" &&
        item.simId &&
        String(item.appTarget || "") === String(getPort(port))
      ) {
        alreadyLoaded = true;
        slotSimId = item.simId;
        slotPosture = item.currentPosture ?? item.posture ?? null;
        slotTheme = item.currentTheme ?? null;
        slotRoute = normalizeReportedRoute(item.currentRoute);
        slotSessionId = typeof item.currentSessionId === "string" ? item.currentSessionId : null;
        slotSessionTag = typeof item.currentSessionTag === "string" ? item.currentSessionTag : null;
      }
    }
    if (!alreadyLoaded) {
      await post("/api/load", { target: String(getPort(port)), slots: [slotId], appName }, 60_000, {
        signal,
      });
      lastSlotSession.delete(slotId);
    }
    signal?.throwIfAborted();
    if (posture && (!alreadyLoaded || slotPosture !== posture)) {
      await post(
        "/api/sim",
        { id: slotId, args: ["device", "posture", posture], skipCapture: true },
        15_000,
        { signal },
      );
    }
    signal?.throwIfAborted();
    if (theme && (!alreadyLoaded || slotTheme !== theme)) {
      await post(
        "/api/sim",
        { id: slotId, args: ["settings", "--theme", theme], skipCapture: true },
        15_000,
        { signal },
      );
    }
    signal?.throwIfAborted();
    const { authChanged, transitionedToSignedIn } = await applyCanvasAuth({
      slotId,
      sessionId,
      sessionTag,
      tokens,
      alreadyLoaded,
      slotSessionId,
      slotSessionTag,
      signal,
    });
    signal?.throwIfAborted();
    const cleanRoute = route ? normalizeRoutePath(route) : "/";
    const shouldNavigate = navigateRoute
      ? slotRoute !== cleanRoute || authChanged
      : !preserveSession
        ? cleanRoute !== "/" || authChanged
        : !alreadyLoaded && cleanRoute !== "/";
    let navSucceeded = true;
    if (shouldNavigate) {
      const navRes = await post(
        "/api/sim",
        { id: slotId, args: ["canvas-route", cleanRoute], skipCapture: true },
        20_000,
        { allowSoftFailure: true, signal },
      );
      if (navRes?.ok === false) {
        navSucceeded = false;
        if (cleanRoute !== "/") {
          throw new Error(
            navRes?.output || navRes?.error || `Failed opening native route ${cleanRoute}.`,
          );
        }
      }
    }
    const effectivePostAuthSettleMs =
      Number.isFinite(Number(postAuthSettleMs)) && Number(postAuthSettleMs) > 0
        ? Math.trunc(Number(postAuthSettleMs))
        : 0;
    if (transitionedToSignedIn && effectivePostAuthSettleMs > 0) {
      await sleepWithSignal(effectivePostAuthSettleMs, signal);
    }
    const resolvedSessionId = sessionId === "signed-in" ? "signed-in" : "signed-out";
    const resolvedSessionTag =
      resolvedSessionId === "signed-in" ? sessionTag || "signed-in" : "signed-out";
    const slotState = {
      id: slotId,
      status: "ready",
      simId: slotSimId || slotId,
      appTarget: String(getPort(port)),
      currentPosture: posture ?? slotPosture,
      currentTheme: theme ?? slotTheme,
      currentRoute: shouldNavigate
        ? navSucceeded
          ? cleanRoute
          : null
        : authChanged
          ? null
          : (slotRoute ?? (alreadyLoaded ? null : "/")),
      currentSessionId: resolvedSessionId,
      currentSessionTag: resolvedSessionTag,
    };
    return { alreadyLoaded, health, slotState };
  };

  const capture = async (slotId, diagnosticsTimeoutMs = 12_000, signal = null) => {
    signal?.throwIfAborted();
    const [cap, errRes] = await Promise.all([
      post("/api/capture", { slots: [slotId], fresh: true, includeData: true }, 45_000, { signal }),
      post(
        "/api/sim",
        { id: slotId, args: ["get", "errors", "5"], skipCapture: true },
        diagnosticsTimeoutMs,
        { allowSoftFailure: true, signal },
      ).catch(() => null),
    ]);
    return {
      png: extractCapturedFrame(cap, slotId),
      errors: typeof errRes?.output === "string" ? errRes.output.trim() : "",
    };
  };

  const captureFrameWithDiagnostics = async (opts) => {
    const { slotState } = await ensureSlotReady(opts);
    return { ...(await capture(opts.slotId, 12_000, opts.signal ?? null)), slotState };
  };

  const MAX_BATCH_HTTP_TIMEOUT_MS = 55_000;
  const BATCH_TIMEOUT_OVERHEAD_MS = 5_000;
  const MAX_COALESCED_DO_GROUP = 8;
  const canCoalesceDo = (cmd) =>
    Array.isArray(cmd) && cmd[0] === "do" && cmd.length > 1 && !cmd.includes("--then");
  const splitBatchChunks = (entries, stepTimeoutMs, coalesceDo) => {
    const groups = [];
    for (const entry of entries) {
      const prev = groups.at(-1);
      if (
        coalesceDo &&
        canCoalesceDo(entry.cmd) &&
        prev?.coalesceDo &&
        prev.entries.length < MAX_COALESCED_DO_GROUP
      ) {
        prev.entries.push(entry);
      } else {
        groups.push({ entries: [entry], coalesceDo: coalesceDo && canCoalesceDo(entry.cmd) });
      }
    }
    const maxGroups = Math.max(
      1,
      Math.floor((MAX_BATCH_HTTP_TIMEOUT_MS - BATCH_TIMEOUT_OVERHEAD_MS) / stepTimeoutMs),
    );
    const batches = [];
    for (let i = 0; i < groups.length; i += maxGroups) {
      const slice = groups.slice(i, i + maxGroups);
      batches.push({
        entries: slice.flatMap((g) => g.entries),
        timeoutMs: slice.length * stepTimeoutMs + BATCH_TIMEOUT_OVERHEAD_MS,
      });
    }
    return batches;
  };

  const isPreDispatchError = (err) => {
    if (err?.status === 404 || err?.status === 405 || err?.status === 501) return true;
    const code = err?.code ?? err?.cause?.code;
    if (code === "ECONNREFUSED" || code === "ENOTFOUND") return true;
    return typeof err?.message === "string" && err.message.includes("not connected");
  };

  const sleepWithSignal = (ms, signal) => {
    if (signal?.aborted) {
      return Promise.reject(
        signal.reason ?? Object.assign(new Error("Aborted"), { name: "AbortError" }),
      );
    }
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason ?? Object.assign(new Error("Aborted"), { name: "AbortError" }));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  const mapSteps = (steps) => steps.map((step) => ({ step, cmd: mapMobileSimStep(step) }));
  const dispatchLiveInput = ({ slotId, steps = [], signal = null }) =>
    dispatch(slotId, mapSteps(steps), true, 15_000, false, { returnPartialOnError: true, signal });
  const dispatch = async (
    slotId,
    mapped,
    useBatch,
    stepTimeoutMs,
    coalesceDo = false,
    { returnPartialOnError = false, signal = null } = {},
  ) => {
    signal?.throwIfAborted();
    const stepResults = [];
    let usedMode = useBatch ? "batch" : "sequential";
    let batchSucceeded = false;
    let dispatchedToDaemon = false;
    let dispatchError = null;
    let pending = [];

    const recordPostError = (action, err) => {
      const msg = err instanceof Error ? err.message : String(err);
      dispatchError = msg;
      stepResults.push({ action: action || "step", ok: false, output: msg });
      return false;
    };

    const flushBatch = async () => {
      if (pending.length === 0) return true;
      const chunk = pending;
      pending = [];
      const batches =
        usedMode === "batch"
          ? splitBatchChunks(chunk, stepTimeoutMs, coalesceDo)
          : [{ entries: chunk, timeoutMs: stepTimeoutMs }];
      for (const batch of batches) {
        signal?.throwIfAborted();
        if (usedMode === "batch") {
          try {
            const res = await post(
              "/api/sim/batch",
              {
                id: slotId,
                commands: batch.entries.map((c) => c.cmd),
                skipCapture: true,
                capture: false,
                includeErrors: false,
              },
              batch.timeoutMs,
              { allowSoftFailure: true, signal },
            );
            batchSucceeded = true;
            dispatchedToDaemon = true;
            const results = Array.isArray(res?.results) ? res.results : null;
            if (results) {
              for (let i = 0; i < batch.entries.length; i++) {
                const r = results[i];
                const ok = r?.ok === true && (i < batch.entries.length - 1 || res?.ok !== false);
                stepResults.push({
                  action: batch.entries[i].step.action,
                  ok,
                  output:
                    typeof r?.output === "string"
                      ? r.output
                      : typeof r?.error === "string"
                        ? r.error
                        : "",
                });
                if (!ok) return false;
              }
              if (res?.ok === false) return false;
              continue;
            }
            const ok = res?.ok === true;
            for (const c of batch.entries) {
              stepResults.push({ action: c.step.action, ok });
            }
            if (!ok) return false;
            continue;
          } catch (err) {
            if (signal?.aborted) throw signal.reason ?? err;
            if (
              !batchSucceeded &&
              (err?.status === 404 || err?.status === 405 || err?.status === 501)
            ) {
              usedMode = "sequential";
            } else if (returnPartialOnError && (dispatchedToDaemon || !isPreDispatchError(err))) {
              return recordPostError(batch.entries[0]?.step?.action, err);
            } else {
              throw err;
            }
          }
        }
        for (const c of batch.entries) {
          signal?.throwIfAborted();
          let res;
          try {
            res = await post(
              "/api/sim",
              { id: slotId, args: c.cmd, skipCapture: true },
              stepTimeoutMs,
              { allowSoftFailure: true, signal },
            );
          } catch (err) {
            if (signal?.aborted) throw signal.reason ?? err;
            if (returnPartialOnError && (dispatchedToDaemon || !isPreDispatchError(err))) {
              return recordPostError(c.step?.action, err);
            }
            throw err;
          }
          dispatchedToDaemon = true;
          const ok = res?.ok !== false;
          stepResults.push({
            action: c.step.action,
            ok,
            output:
              typeof res?.output === "string"
                ? res.output
                : typeof res?.error === "string"
                  ? res.error
                  : "",
          });
          if (!ok) return false;
        }
      }
      return true;
    };

    for (const entry of mapped) {
      signal?.throwIfAborted();
      if (!Array.isArray(entry.cmd) && typeof entry.cmd?.waitMs === "number") {
        const ok = await flushBatch();
        if (!ok) break;
        await sleepWithSignal(entry.cmd.waitMs, signal);
        stepResults.push({ action: entry.step.action, ok: true });
        continue;
      }
      pending.push(entry);
    }
    if (pending.length > 0) await flushBatch();
    return {
      ok: !dispatchError && stepResults.every((r) => r.ok !== false),
      ...(dispatchError ? { error: dispatchError } : {}),
      stepResults,
      mode: usedMode,
    };
  };

  const interact = async ({ steps = [], ...opts }) => {
    const signal = opts.signal ?? null;
    const mapped = mapSteps(steps);
    const { health } = await ensureSlotReady(opts);
    // Legacy batch endpoints run later commands even after an earlier step fails.
    const batchStopsOnError =
      mapped.length > 1
        ? (health ?? (await getHealth(signal)))?.batchStopsOnError === true
        : health?.batchStopsOnError === true;
    const useBatch = mapped.length <= 1 || batchStopsOnError;
    const { stepResults } = await dispatch(
      opts.slotId,
      mapped,
      useBatch,
      25_000,
      batchStopsOnError,
      { returnPartialOnError: true, signal },
    );
    return { ...(await capture(opts.slotId, 15_000, signal)), stepResults };
  };

  return { ensureSlotReady, dispatchLiveInput, captureFrameWithDiagnostics, interact };
}
