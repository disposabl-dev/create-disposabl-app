import { existsSync } from "node:fs";
import http from "node:http";
import {
  loadSession,
  loginBrowser,
  normalizeOrigin,
  resolveApiKey,
  rotateCliApiKey,
} from "../cli/auth.mjs";

const DEFAULT_API_ORIGIN = "https://www.disposabl.dev";
const DEFAULT_CLOUD_ORIGIN = "https://patient-giraffe-483.convex.cloud";
const BILLING_URL = "https://www.disposabl.dev/pricing";

export function isRemoteSandboxHost(env = process.env) {
  return env.DISPOSABL_SANDBOX === "1" || existsSync("/run/peachd/daemon.json");
}

export function isSandboxEnvironment(env = process.env) {
  return isRemoteSandboxHost(env) || env.DISPOSABL_CANVAS_LOCAL_PEACH === "1";
}

export function resolveSandboxTunnelPort(localDevPort) {
  const port = Number(localDevPort);
  if (Number.isInteger(port) && port >= 3000 && port <= 9999 && port !== 7668 && port !== 7670) {
    return port;
  }
  return 4320 + (Math.abs(Number.isFinite(port) ? Math.trunc(port) : 0) % 500);
}

function getDisposablOrigins(env = process.env) {
  const rawOrigin = env.DISPOSABL_API_ORIGIN || DEFAULT_API_ORIGIN;
  const origin = normalizeOrigin(rawOrigin);
  const cloudOrigin = env.DISPOSABL_CLOUD_ORIGIN
    ? normalizeOrigin(env.DISPOSABL_CLOUD_ORIGIN)
    : origin === DEFAULT_API_ORIGIN
      ? DEFAULT_CLOUD_ORIGIN
      : undefined;
  return { origin, cloudOrigin };
}

function hasCliSession(env = process.env) {
  if (env.DISPOSABL_API_KEY) return true;
  try {
    const { origin } = getDisposablOrigins(env);
    loadSession(origin, { scheme: "disposabl", bin: "disposabl", env });
    return true;
  } catch {
    return false;
  }
}

async function callCanvasApi(path, body, env = process.env, timeoutMs = 45_000) {
  const { origin, cloudOrigin } = getDisposablOrigins(env);
  const authOpts = { scheme: "disposabl", bin: "disposabl", env, cloudOrigin };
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

  let { apiKey, managed } = await resolveApiKey(origin, authOpts);
  let out = await doFetch(apiKey);
  if (out.res.status === 401 && managed) {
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
    const reqHeaders = { ...(reqMsg.headers || {}), host: `127.0.0.1:${localPort}` };
    delete reqHeaders["content-length"];
    const bodyBuf = reqMsg.body ? Buffer.from(reqMsg.body, "base64") : null;
    if (bodyBuf) reqHeaders["content-length"] = String(bodyBuf.byteLength);

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: localPort,
        method: reqMsg.method || "GET",
        path: reqMsg.path || "/",
        headers: reqHeaders,
        timeout: 25_000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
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
          resolve({
            type: "res",
            id: reqMsg.id,
            status: res.statusCode || 200,
            headers,
            body: buf.toString("base64"),
          });
        });
      },
    );
    req.on("error", (err) =>
      resolve({
        type: "res",
        id: reqMsg.id,
        status: 502,
        headers: { "content-type": "text/plain" },
        body: Buffer.from(`Local dev proxy error: ${err.message}`).toString("base64"),
      }),
    );
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function openReverseTunnel({ wsUrl, localDevPort, tunnelPort, onDrop }) {
  return new Promise((resolve, reject) => {
    const WS = globalThis.WebSocket;
    if (!WS) return reject(new Error("WebSocket is not available in this Node/Bun runtime."));
    let settled = false;
    let ready = false;
    const ws = new WS(wsUrl);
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

export function createSandboxManager(env = process.env, callbacks = {}) {
  const localSandbox = isSandboxEnvironment(env);
  const remoteHost = isRemoteSandboxHost(env);
  let state = {
    localSandbox,
    remoteHost,
    signedIn: hasCliSession(env),
    connected: localSandbox,
    connecting: false,
    sandboxRunning: localSandbox,
    disconnectedReason: null, // "stopped" | "credits" | null
    error: null,
    browserUrl: null,
    canvasUrl: null,
    token: null,
    tunnelPort: null,
    billingUrl: BILLING_URL,
  };

  let tunnel = null;
  let connectGen = 0;

  const closeTunnel = () => {
    const t = tunnel;
    tunnel = null;
    t?.close();
  };

  const getStatus = () => ({
    ...state,
    signedIn: state.localSandbox ? true : hasCliSession(env),
    mobileUnlocked: state.localSandbox || state.connected,
  });

  const markDisconnected = (reason = "stopped", message = null) => {
    connectGen += 1;
    closeTunnel();
    const wasConnected = state.connected;
    state = {
      ...state,
      connected: false,
      connecting: false,
      sandboxRunning: false,
      disconnectedReason: reason,
      error: message,
      canvasUrl: null,
      token: null,
      tunnelPort: null,
    };
    if (wasConnected) callbacks.onDisconnect?.(reason);
  };

  const attachToRemote = async (info, localDevPort, myGen) => {
    const canvasUrl = String(info.canvasUrl || info.url || "").replace(/\/+$/, "");
    const token = String(info.token || "");
    if (!canvasUrl || !token) throw new Error("Sandbox response missing canvasUrl or token.");
    const tunnelPort = resolveSandboxTunnelPort(localDevPort);
    const wsBase = canvasUrl.replace(/^http/, "ws");
    const wsUrl = `${wsBase}/tunnel?port=${tunnelPort}&token=${encodeURIComponent(token)}`;
    closeTunnel();
    const opened = await openReverseTunnel({
      wsUrl,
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
      throw new Error("Connection cancelled.");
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
      browserUrl: info.browserUrl || `${canvasUrl}/?token=${encodeURIComponent(token)}`,
      canvasUrl,
      token,
      tunnelPort,
    };
    return getStatus();
  };

  /**
   * Read-only status probe (`POST /api/canvas/status` — never boots or bills).
   * If a sandbox is ALREADY running and `localDevPort` is given, attaches automatically for free!
   */
  const checkRunning = async ({ localDevPort = null } = {}) => {
    if (localSandbox) return getStatus();
    if (!hasCliSession(env)) {
      state = { ...state, signedIn: false, sandboxRunning: false };
      return getStatus();
    }
    try {
      const info = await callCanvasApi("/api/canvas/status", {}, env, 10_000);
      state = { ...state, signedIn: true, sandboxRunning: Boolean(info?.running) };
      if (info?.running && info.canvasUrl && info.token && localDevPort && !state.connected) {
        const myGen = ++connectGen;
        return await attachToRemote(info, localDevPort, myGen);
      }
      if (!info?.running && state.connected) {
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
   * Connects mobile simulators using the shared Disposabl CLI session:
   * - Attaches free if already running;
   * - Runs `loginBrowser` from `@disposabl/kit/cli/auth.mjs` if not signed in;
   * - Calls `POST /api/canvas/start` and surfaces billing link on 402/out-of-credits.
   */
  const connect = async ({ localDevPort, allowLogin = true } = {}) => {
    if (localSandbox) return getStatus();
    if (!localDevPort)
      throw new Error("Local dev server port is required to connect mobile sandbox.");
    const myGen = ++connectGen;
    state = { ...state, connecting: true, error: null };
    try {
      if (!hasCliSession(env)) {
        if (!allowLogin)
          throw new Error(
            "Not signed in to Disposabl CLI. Run `disposabl login` or click Connect.",
          );
        const { origin, cloudOrigin } = getDisposablOrigins(env);
        await loginBrowser(origin, {
          scheme: "disposabl",
          bin: "disposabl",
          openBrowser: true,
          cloudOrigin,
          env,
        });
        if (connectGen !== myGen) throw new Error("Connection cancelled.");
      }
      const status = await callCanvasApi("/api/canvas/status", {}, env, 12_000).catch(() => null);
      if (connectGen !== myGen) throw new Error("Connection cancelled.");
      const info =
        status?.running && status.canvasUrl && status.token
          ? status
          : await callCanvasApi("/api/canvas/start", {}, env, 240_000);
      if (connectGen !== myGen) throw new Error("Connection cancelled.");
      return await attachToRemote(info, localDevPort, myGen);
    } catch (err) {
      const reason = err?.code === "OUT_OF_CREDITS" ? "credits" : "stopped";
      const msg = err instanceof Error ? err.message : String(err);
      if (connectGen === myGen) markDisconnected(reason, msg);
      throw err;
    }
  };

  const disconnect = () => markDisconnected(null, null);

  const remotePost = async (path, body, timeoutMs = 45_000) => {
    if (!state.connected || !state.canvasUrl || !state.token) {
      throw new Error("Mobile sandbox is not connected.");
    }
    const res = await fetch(`${state.canvasUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${state.token}`,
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
    if (!res.ok || data?.ok === false) {
      throw new Error(
        data?.error || text.slice(0, 180) || `Sandbox request failed (HTTP ${res.status}).`,
      );
    }
    return data;
  };

  const captureRemoteFrame = async ({ slotId, theme, posture, orientation, appName }) => {
    await remotePost("/api/load", { port: state.tunnelPort, slots: [slotId], appName }, 60_000);
    if (posture) {
      await remotePost("/api/sim", { slot: slotId, args: ["device", "posture", posture] }, 15_000);
    } else if (orientation) {
      await remotePost(
        "/api/sim",
        { slot: slotId, args: ["device", "orientation", orientation] },
        15_000,
      );
    }
    await remotePost("/api/sim", { slot: slotId, args: ["settings", "--theme", theme] }, 15_000);
    const cap = await remotePost(
      "/api/capture",
      { slots: [slotId], fresh: true, includeData: true },
      45_000,
    );
    const frames = Array.isArray(cap?.frames) ? cap.frames : [];
    const hit = frames.find((f) => f?.slot === slotId || f?.id === slotId) || frames[0];
    const b64 = hit?.dataBase64 || hit?.base64;
    if (!b64) throw new Error(`Sandbox did not return a frame for ${slotId}.`);
    return Buffer.from(b64, "base64");
  };

  return {
    isLocalSandbox: () => localSandbox,
    isRemoteSandboxHost: () => remoteHost,
    getStatus,
    checkRunning,
    connect,
    disconnect,
    markDisconnected,
    captureRemoteFrame,
  };
}
