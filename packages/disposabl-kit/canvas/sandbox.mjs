import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { convexRpc, envApiKey, loadSession, resolveApiKey } from "../cli/auth.mjs";

export const DEFAULT_DISPOSABL_ORIGIN = "https://www.disposabl.dev";
export const DEFAULT_DISPOSABL_CLOUD_ORIGIN = "https://patient-giraffe-483.convex.cloud";

const RSA = { name: "RSA-OAEP", hash: "SHA-256" };
const HOP_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "content-encoding",
  "accept-encoding",
]);

export function isSandboxEnvironment(env = process.env) {
  if (env.DISPOSABL_SANDBOX === "1" || env.DISPOSABL_SANDBOX === "true") return true;
  if (env.DISPOSABL_CANVAS_LOCAL_PEACH === "1" || env.DISPOSABL_CANVAS_LOCAL_PEACH === "true") {
    return true;
  }
  // Inside Disposabl cloud sandboxes, peachd always writes /run/peachd/daemon.json.
  if (existsSync("/run/peachd/daemon.json")) return true;
  return false;
}

export function resolveDisposablAccountConfig(env = process.env) {
  const origin = (
    env.DISPOSABL_CANVAS_ORIGIN ||
    env.DISPOSABL_API_ORIGIN ||
    DEFAULT_DISPOSABL_ORIGIN
  ).replace(/\/+$/, "");
  const cloudOrigin = (
    env.DISPOSABL_CANVAS_CLOUD_ORIGIN ||
    env.DISPOSABL_CLOUD_ORIGIN ||
    DEFAULT_DISPOSABL_CLOUD_ORIGIN
  ).replace(/\/+$/, "");
  return { origin, cloudOrigin, scheme: "disposabl", bin: "disposabl", env };
}

export function getDisposablAuthStatus(env = process.env) {
  const cfg = resolveDisposablAccountConfig(env);
  if (envApiKey("disposabl", env)) {
    return { signedIn: true, source: "api-key", origin: cfg.origin };
  }
  try {
    const sess = loadSession(cfg.origin, cfg);
    if (sess && (sess.apiKey || sess.accessToken || sess.refreshToken)) {
      return {
        signedIn: true,
        source: "session",
        origin: cfg.origin,
        userId: sess.userId || null,
      };
    }
  } catch {
    /* not signed in */
  }
  return { signedIn: false, source: null, origin: cfg.origin };
}

function saveDisposablSession(origin, data, env = process.env) {
  const dir = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "disposabl");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, `session-${Buffer.from(origin).toString("hex")}.json`);
  const tmp = `${target}.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  renameSync(tmp, target);
}

const decodeBytes = (v) =>
  v instanceof ArrayBuffer
    ? new Uint8Array(v)
    : ArrayBuffer.isView(v)
      ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
      : typeof v?.$bytes === "string"
        ? Buffer.from(v.$bytes, "base64")
        : (() => {
            throw new Error("Unexpected binary payload from Disposabl auth.");
          })();

async function callDisposablCanvasApi(path, body, timeoutMs = 120_000, env = process.env) {
  const cfg = resolveDisposablAccountConfig(env);
  const { apiKey } = await resolveApiKey(cfg.origin, cfg);
  const res = await fetch(`${cfg.origin}/api/${path.replace(/^\/+/, "")}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || json?.message || `Disposabl API ${path} failed (${res.status})`);
  }
  return json;
}

function buildPreviewHeaders(session) {
  if (session.authMode === "cubicle_token") {
    return { "X-Cubicle-Preview-Token": session.previewToken };
  }
  return session.cookie ? { Cookie: session.cookie } : {};
}

function buildTunnelWsTarget(session, port, tunnelId) {
  const wsBase = session.hostOrigin.replace(/^http/, "ws");
  const idParam = tunnelId ? `&id=${encodeURIComponent(tunnelId)}` : "";
  if (session.authMode === "cubicle_token") {
    return {
      url: `${wsBase}/tunnel?port=${port}${idParam}`,
      options: { headers: { "X-Cubicle-Preview-Token": session.previewToken } },
    };
  }
  return {
    url: `${wsBase}/tunnel?port=${port}${idParam}${session.query ? `&${session.query.replace(/^\?/, "")}` : ""}`,
    options: undefined,
  };
}

async function sandboxCanvasFetch(session, pathname, body, timeoutMs = 120_000) {
  const url = `${session.hostOrigin}${pathname}${session.authMode === "boat_cookie" ? session.query : ""}`;
  const headers = {
    ...buildPreviewHeaders(session),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
  };
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error || `Sandbox Canvas ${pathname} failed (${res.status})`);
  return json;
}

async function openReverseTunnel(session, localPort, sandboxPort, { onDisconnect } = {}) {
  const WebSocketCtor = globalThis.WebSocket;
  if (!WebSocketCtor) {
    throw new Error("Node 22+ WebSocket support is required for Disposabl sandbox tunneling.");
  }
  const tunnelId = randomUUID();
  const target = buildTunnelWsTarget(session, sandboxPort, tunnelId);
  let closed = false;
  let ws = null;
  let pingTimer = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  const MAX_RECONNECT_ATTEMPTS = 3;

  const openOnce = () =>
    new Promise((resolveReady, rejectReady) => {
      let settled = false;
      const sock = target.options
        ? new WebSocketCtor(target.url, target.options)
        : new WebSocketCtor(target.url);
      ws = sock;
      const safeSend = (payload) => {
        if (sock.readyState === 1) {
          try {
            sock.send(JSON.stringify(payload));
          } catch {
            /* ignore */
          }
        }
      };
      const fail = (err) => {
        if (!settled) {
          settled = true;
          rejectReady(err);
        }
      };
      sock.addEventListener("error", () => fail(new Error("Sandbox WebSocket tunnel failed.")));
      sock.addEventListener("close", (ev) => {
        if (ws === sock && pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!settled) return fail(new Error(`Sandbox tunnel closed before ready (${ev.code}).`));
        if (!closed) {
          reconnectAttempts++;
          if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
            closed = true;
            onDisconnect?.("timeout", "Mobile sandbox connection timed out.");
            return;
          }
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (!closed) {
              openOnce().catch(() => {
                if (!closed && reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
                  closed = true;
                  onDisconnect?.("timeout", "Mobile sandbox disconnected.");
                }
              });
            }
          }, 1500);
          reconnectTimer.unref?.();
        }
      });
      sock.addEventListener("message", async (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.type === "ready") {
          reconnectAttempts = 0;
          if (!settled) {
            settled = true;
            pingTimer = setInterval(() => safeSend({ type: "ping" }), 20_000);
            pingTimer.unref?.();
            resolveReady();
          }
          return;
        }
        if (msg.type === "stopped") {
          closed = true;
          try {
            sock.close(1000);
          } catch {
            /* ignore */
          }
          onDisconnect?.("timeout", "Mobile sandbox stopped after timeout.");
          return;
        }
        if (msg.type !== "req" || !msg.id) return;
        try {
          const reqHeaders = {};
          for (const [k, v] of Object.entries(msg.headers || {})) {
            if (!HOP_HEADERS.has(k.toLowerCase())) reqHeaders[k] = v;
          }
          const resp = await fetch(`http://127.0.0.1:${localPort}${msg.path || "/"}`, {
            method: msg.method || "GET",
            headers: reqHeaders,
            body: msg.bodyBase64 ? Buffer.from(msg.bodyBase64, "base64") : undefined,
            redirect: "manual",
            signal: AbortSignal.timeout(40_000),
          });
          const resHeaders = {};
          resp.headers.forEach((v, k) => {
            if (!HOP_HEADERS.has(k.toLowerCase())) resHeaders[k] = v;
          });
          let bodyBuf = Buffer.from(await resp.arrayBuffer());
          const ct = String(resHeaders["content-type"] || "").toLowerCase();
          if (
            localPort !== sandboxPort &&
            (ct.includes("javascript") ||
              ct.includes("json") ||
              ct.includes("text/") ||
              ct.includes("ecmascript"))
          ) {
            const rewritten = bodyBuf
              .toString("utf8")
              .replaceAll(`127.0.0.1:${localPort}`, `127.0.0.1:${sandboxPort}`)
              .replaceAll(`localhost:${localPort}`, `127.0.0.1:${sandboxPort}`);
            bodyBuf = Buffer.from(rewritten, "utf8");
          }
          const bodyBase64 = bodyBuf.toString("base64");
          safeSend({
            type: "res",
            id: msg.id,
            status: resp.status,
            headers: resHeaders,
            bodyBase64,
          });
        } catch (err) {
          safeSend({
            type: "res",
            id: msg.id,
            status: 502,
            headers: { "content-type": "text/plain" },
            bodyBase64: Buffer.from(err instanceof Error ? err.message : String(err)).toString(
              "base64",
            ),
          });
        }
      });
    });

  await openOnce();
  return {
    tunnelId,
    localPort,
    sandboxPort,
    close: () => {
      closed = true;
      if (pingTimer) clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try {
        ws?.close(1000);
      } catch {
        /* ignore */
      }
    },
  };
}

/**
 * Manages mobile simulator access for a Canvas board server:
 * - Inside a Disposabl Sandbox (`isSandboxEnvironment()`): mobile devices are automatically unlocked
 *   and run against the local sandbox Peach runtime.
 * - On localhost: mobile devices are locked by default. When clicked, the user connects their
 *   Disposabl account and streams their local dev server over a reverse WebSocket tunnel into
 *   their Disposabl cloud sandbox running Peach.
 */
export function createSandboxManager(env = process.env) {
  const localSandbox = isSandboxEnvironment(env);
  let remoteSession = null;
  let tunnel = null;
  let connectingPromise = null;
  let lastError = null;
  let pendingAuth = null;
  let balanceCache = null;
  let wasConnected = false;
  let disconnectedReason = null;

  const billingUrl = () => `${resolveDisposablAccountConfig(env).origin}/pricing`;

  const markDisconnected = (reason, message = null) => {
    if (tunnel) {
      try {
        tunnel.close();
      } catch {
        /* ignore */
      }
      tunnel = null;
    }
    remoteSession = null;
    wasConnected = true;
    disconnectedReason = reason || "timeout";
    if (message) lastError = message;
    void checkBalance({ force: true })
      .then((st) => {
        if (typeof st?.credits === "number" && st.credits <= 0) {
          disconnectedReason = "credits";
          lastError = "Out of Disposabl credits. Add credits in Billing, then click Resume Mobile.";
        }
      })
      .catch(() => {});
  };

  const getStatus = () => {
    const auth = getDisposablAuthStatus(env);
    if (localSandbox) {
      return {
        mode: "sandbox",
        mobileUnlocked: true,
        connected: true,
        wasConnected: true,
        disconnectedReason: null,
        connecting: false,
        signedIn: true,
        origin: auth.origin,
        billingUrl: billingUrl(),
        credits: null,
        hasCredits: true,
        balanceChecked: true,
        sandboxId: env.DISPOSABL_SANDBOX_ID || "local-sandbox",
        browserUrl: null,
        error: null,
        pendingAuth: null,
      };
    }
    const credits = auth.signedIn ? (balanceCache?.credits ?? null) : null;
    const hasCredits = credits === null ? null : credits > 0;
    const connected = Boolean(remoteSession && tunnel);
    const effectiveReason =
      !connected && wasConnected
        ? credits !== null && credits <= 0
          ? "credits"
          : disconnectedReason || "timeout"
        : null;
    return {
      mode: "localhost",
      mobileUnlocked: connected,
      connected,
      wasConnected,
      disconnectedReason: effectiveReason,
      connecting: Boolean(connectingPromise),
      signedIn: auth.signedIn,
      origin: auth.origin,
      billingUrl: billingUrl(),
      credits,
      hasCredits,
      plan: auth.signedIn ? (balanceCache?.plan ?? null) : null,
      balanceChecked: Boolean(auth.signedIn && balanceCache),
      balanceError: auth.signedIn ? (balanceCache?.error ?? null) : null,
      sandboxId: remoteSession?.sandboxId || null,
      browserUrl: remoteSession?.browserUrl || remoteSession?.canvasUrl || null,
      error: lastError,
      pendingAuth: pendingAuth
        ? {
            url: pendingAuth.url,
            code: pendingAuth.code,
            expiresAt: pendingAuth.expiresAt,
            status: pendingAuth.status,
            error: pendingAuth.error,
          }
        : null,
    };
  };

  const checkBalance = async ({ force = false } = {}) => {
    if (localSandbox) return getStatus();
    const auth = getDisposablAuthStatus(env);
    if (!auth.signedIn) {
      balanceCache = null;
      return getStatus();
    }
    if (
      !force &&
      balanceCache &&
      Date.now() - balanceCache.checkedAt < 15_000 &&
      !balanceCache.error
    ) {
      return getStatus();
    }
    try {
      const res = await callDisposablCanvasApi("payments/balance", {}, 20_000, env);
      const credits =
        typeof res?.credits === "number" && Number.isFinite(res.credits) ? res.credits : 0;
      balanceCache = {
        credits,
        plan: res?.plan ?? null,
        checkedAt: Date.now(),
        error: null,
      };
      if (credits > 0 && lastError && /credit/i.test(lastError)) lastError = null;
    } catch (err) {
      balanceCache = {
        credits: balanceCache?.credits ?? null,
        plan: balanceCache?.plan ?? null,
        checkedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return getStatus();
  };

  const startAuth = async () => {
    const cfg = resolveDisposablAccountConfig(env);
    const { publicKey, privateKey } = await globalThis.crypto.subtle.generateKey(
      { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      false,
      ["encrypt", "decrypt"],
    );
    const device = await convexRpc(
      cfg.origin,
      "mutation",
      "auth:startDesktop",
      {
        publicKey: {
          $bytes: Buffer.from(await globalThis.crypto.subtle.exportKey("spki", publicKey)).toString(
            "base64",
          ),
        },
      },
      undefined,
      cfg.cloudOrigin,
    );
    const url = new URL("/device", cfg.origin);
    url.searchParams.set("request", device.id);
    url.searchParams.set("client", "cli");
    const formattedCode = `${device.code.slice(0, 4)}-${device.code.slice(4)}`;
    const state = {
      id: device.id,
      proof: device.proof,
      url: url.href,
      code: formattedCode,
      expiresAt: device.expiresAt,
      status: "pending",
      error: null,
      cancelled: false,
    };
    pendingAuth = state;

    // Poll in background until approved or expired
    (async () => {
      try {
        while (!state.cancelled && Date.now() < device.expiresAt) {
          const st = await convexRpc(
            cfg.origin,
            "query",
            "auth:desktopStatus",
            { request: device.id },
            undefined,
            cfg.cloudOrigin,
          );
          if (!st) throw new Error("Sign-in request expired.");
          if (st.approved) break;
          await new Promise((r) => setTimeout(r, 1500));
        }
        if (state.cancelled) return;
        const ap = await convexRpc(
          cfg.origin,
          "mutation",
          "auth:takeDesktop",
          { id: device.id, proof: device.proof, cancel: false },
          undefined,
          cfg.cloudOrigin,
        );
        if (!ap) throw new Error("Sign-in request expired.");
        const rt = new TextDecoder().decode(
          await globalThis.crypto.subtle.decrypt(RSA, privateKey, decodeBytes(ap.sealed)),
        );
        const rot = await convexRpc(
          cfg.origin,
          "mutation",
          "auth:refreshSession",
          { refreshToken: rt },
          undefined,
          cfg.cloudOrigin,
        );
        if (rot.kind !== "rotated") throw new Error("Failed to establish Disposabl session.");
        const keyRes = await convexRpc(
          cfg.origin,
          "action",
          "platformKeys:createApiKey",
          { name: `Disposabl Canvas (${hostname().slice(0, 40) || "local"})` },
          rot.tokens.accessToken,
          cfg.cloudOrigin,
        );
        saveDisposablSession(
          cfg.origin,
          { ...rot.tokens, userId: ap.userId, keyId: keyRes.id, apiKey: keyRes.apiKey },
          env,
        );
        state.status = "approved";
        pendingAuth = null;
        await checkBalance({ force: true }).catch(() => {});
      } catch (err) {
        state.status = "error";
        state.error = err instanceof Error ? err.message : String(err);
      }
    })();

    return {
      url: state.url,
      code: state.code,
      expiresAt: state.expiresAt,
      status: state.status,
    };
  };

  const connect = async ({ localDevPort, ttlSeconds = null } = {}) => {
    if (localSandbox) return getStatus();
    if (remoteSession && tunnel && (!localDevPort || tunnel.localPort === localDevPort)) {
      return getStatus();
    }
    if (connectingPromise) return connectingPromise;
    lastError = null;

    connectingPromise = (async () => {
      try {
        const bal = await checkBalance({ force: true });
        if (!bal.signedIn) {
          throw new Error("Sign in to your Disposabl account first to connect a mobile sandbox.");
        }
        if (bal.credits !== null && bal.credits <= 0) {
          throw new Error(
            "Out of Disposabl credits. Add credits in Billing to launch cloud mobile simulators.",
          );
        }
        const res = await callDisposablCanvasApi(
          "canvas/start",
          ttlSeconds ? { ttlSeconds } : {},
          240_000,
          env,
        );
        const parsed = new URL(res.canvasUrl);
        let session = { ...res, hostOrigin: parsed.origin, query: parsed.search };
        if (res.authMode !== "cubicle_token") {
          const authRes = await fetch(res.canvasUrl, {
            redirect: "manual",
            signal: AbortSignal.timeout(20_000),
          });
          const raw =
            typeof authRes.headers.getSetCookie === "function"
              ? authRes.headers.getSetCookie()
              : [authRes.headers.get("set-cookie")].filter(Boolean);
          session = {
            ...session,
            cookie: raw
              .map((c) => c.split(";")[0])
              .filter(Boolean)
              .join("; "),
          };
        }
        remoteSession = session;

        if (localDevPort) {
          if (tunnel) tunnel.close();
          const sandboxPort = localDevPort >= 1024 && localDevPort <= 65535 ? localDevPort : 4320;
          tunnel = await openReverseTunnel(session, localDevPort, sandboxPort, {
            onDisconnect: (reason, msg) => markDisconnected(reason, msg),
          });
        }
        wasConnected = true;
        disconnectedReason = null;
        return getStatus();
      } catch (err) {
        let msg = err instanceof Error ? err.message : String(err);
        if (/cubicle could not start/i.test(msg)) {
          const st = await callDisposablCanvasApi("canvas/status", {}, 15_000, env).catch(
            () => null,
          );
          if (st?.state === "failed" && st?.sandboxId) {
            msg = `Your Disposabl cloud sandbox (${st.sandboxId}) is in a "failed" state on ${resolveDisposablAccountConfig(env).origin} and needs to be recreated.`;
          }
        }
        lastError = msg;
        throw new Error(msg);
      } finally {
        connectingPromise = null;
      }
    })();

    return connectingPromise;
  };

  const ensureTunnelForPort = async (localDevPort) => {
    if (localSandbox || !remoteSession) return null;
    if (tunnel && tunnel.localPort === localDevPort) return tunnel;
    if (tunnel) tunnel.close();
    const sandboxPort = localDevPort >= 1024 && localDevPort <= 65535 ? localDevPort : 4320;
    tunnel = await openReverseTunnel(remoteSession, localDevPort, sandboxPort, {
      onDisconnect: (reason, msg) => markDisconnected(reason, msg),
    });
    return tunnel;
  };

  const captureRemoteFrame = async ({
    slotId,
    theme,
    posture = null,
    orientation = null,
    appName = "App",
    localDevPort,
  }) => {
    if (!remoteSession) throw new Error("Disposabl mobile sandbox is not connected.");
    const activeTunnel = await ensureTunnelForPort(localDevPort);
    if (!activeTunnel) throw new Error("Sandbox reverse tunnel is not connected.");
    try {
      await sandboxCanvasFetch(
        remoteSession,
        "/api/load",
        {
          target: String(activeTunnel.sandboxPort),
          slots: slotId,
          appName,
        },
        180_000,
      );
      if (posture) {
        await sandboxCanvasFetch(remoteSession, "/api/sim", {
          id: slotId,
          args: ["device", "posture", posture],
        }).catch(() => {});
      } else if (orientation === "portrait" || orientation === "landscape") {
        await sandboxCanvasFetch(remoteSession, "/api/sim", {
          id: slotId,
          args: ["device", "orientation", orientation],
        }).catch(() => {});
      }
      await sandboxCanvasFetch(remoteSession, "/api/sim", {
        id: slotId,
        args: ["settings", "--theme", theme],
      }).catch(() => {});
      await sandboxCanvasFetch(remoteSession, "/api/sim", {
        id: slotId,
        args: ["do", "settle", "1"],
      }).catch(() => {});

      const cap = await sandboxCanvasFetch(
        remoteSession,
        "/api/capture",
        {
          slots: slotId,
          fresh: true,
          includeData: true,
        },
        180_000,
      );
      const hit = cap?.files?.find((f) => f.id === slotId) || cap?.files?.[0];
      const b64 = hit?.dataBase64 || hit?.base64 || null;
      if (b64) return Buffer.from(b64, "base64");
      throw new Error(`Sandbox did not return a frame for ${slotId}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/401|402|404|410|502|503|credit|stopped|expired|timeout|fetch failed/i.test(msg)) {
        const reason = /402|credit/i.test(msg) ? "credits" : "timeout";
        markDisconnected(reason, msg);
      }
      throw err;
    }
  };

  const disconnect = () => {
    if (pendingAuth) {
      pendingAuth.cancelled = true;
      pendingAuth = null;
    }
    if (tunnel) {
      tunnel.close();
      tunnel = null;
    }
    remoteSession = null;
    wasConnected = false;
    disconnectedReason = null;
    lastError = null;
  };

  return {
    isLocalSandbox: () => localSandbox,
    getStatus,
    checkBalance,
    startAuth,
    connect,
    disconnect,
    markDisconnected,
    ensureTunnelForPort,
    captureRemoteFrame,
  };
}
