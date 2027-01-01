import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

const RSA = { name: "RSA-OAEP", hash: "SHA-256" },
  LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
const ORIGIN_ERR = "Expected an HTTPS origin or loopback HTTP URL, optionally ending in /api.";
const configDir = (scheme, env = process.env) =>
  join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), scheme || "disposabl");
const sessionFile = (origin, scheme, env = process.env) =>
  join(configDir(scheme, env), `session-${Buffer.from(origin).toString("hex")}.json`);
const pendingLoginPointerFile = (origin, scheme, env = process.env) =>
  join(configDir(scheme, env), `pending-login-${Buffer.from(origin).toString("hex")}.json`);
const pendingLoginRequestFile = (origin, requestId, scheme, env = process.env) => {
  const originHex = Buffer.from(origin).toString("hex");
  const reqHash = createHash("sha256").update(String(requestId)).digest("hex").slice(0, 16);
  return join(configDir(scheme, env), `pending-login-${originHex}-${reqHash}.json`);
};
export const formatDeviceCode = (code) => {
  const cleaned = String(code || "")
    .replace(/[\s-]/g, "")
    .toUpperCase();
  return cleaned.length > 4 ? `${cleaned.slice(0, 4)}-${cleaned.slice(4)}` : cleaned;
};
export function buildDeviceLoginUrl(origin, requestId, code, client = "cli") {
  const url = new URL("/device", origin);
  url.searchParams.set("request", requestId);
  if (code) url.searchParams.set("code", code);
  if (client) url.searchParams.set("client", client);
  return url;
}
export const envPrefix = (bin) =>
  String(bin || "disposabl")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
export const isWorkspaceCheckout = (pkgDir) =>
  !String(pkgDir || "")
    .replaceAll("\\", "/")
    .split("/")
    .includes("node_modules") && existsSync(join(pkgDir, "../../disposabl.json"));
export const envApiKey = (bin, env = process.env) =>
  env[`${envPrefix(bin)}_API_KEY`] || env.DISPOSABL_API_KEY || "";

export function normalizeOrigin(baseUrl) {
  let u;
  try {
    u = new URL(baseUrl);
  } catch {
    throw new Error(ORIGIN_ERR);
  }
  if (
    (u.protocol !== "https:" && !(LOCAL.has(u.hostname) && u.protocol === "http:")) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !/^\/(api\/?)?$/.test(u.pathname)
  )
    throw new Error(ORIGIN_ERR);
  return u.origin;
}
export function cloudToSiteOrigin(rawUrl) {
  const u = new URL(rawUrl);
  if (u.hostname.endsWith(".convex.cloud")) u.hostname = u.hostname.replace(/\.cloud$/, ".site");
  else if (LOCAL.has(u.hostname) && u.port === "3210") u.port = "3211";
  return normalizeOrigin(u.origin);
}
export function siteToCloudOrigin(origin, cloudOrigin) {
  const u = new URL(origin);
  if (u.hostname.endsWith(".convex.site")) {
    u.hostname = u.hostname.replace(/\.site$/, ".cloud");
    return u.origin;
  }
  if (LOCAL.has(u.hostname)) {
    if (u.port === "3211") u.port = "3210";
    return u.origin;
  }
  if (cloudOrigin) return normalizeOrigin(cloudOrigin);
  throw new Error("Use an API key for custom domains.");
}

const readEnvFile = (f) =>
  !existsSync(f)
    ? {}
    : Object.fromEntries(
        readFileSync(f, "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("#") && l.includes("="))
          .map((l) => {
            const i = l.indexOf("=");
            return [
              l.slice(0, i).trim(),
              l
                .slice(i + 1)
                .trim()
                .replace(/^(['"])(.*)\1$/, "$2"),
            ];
          }),
      );
const workspaceUrls = (pkgDir, env) => {
  const r = readEnvFile(join(pkgDir, "../../.env.local")),
    b = readEnvFile(join(pkgDir, "../../packages/backend/.env.local"));
  return {
    site: env.CONVEX_SITE_URL || r.CONVEX_SITE_URL || b.CONVEX_SITE_URL,
    cloud:
      env.VITE_CONVEX_URL || env.CONVEX_URL || r.VITE_CONVEX_URL || r.CONVEX_URL || b.CONVEX_URL,
  };
};

export function resolveCloudOrigin({ origin, manifest, pkg, pkgDir, env = process.env }) {
  const direct = env[`${envPrefix(manifest.bin)}_CLOUD_ORIGIN`] || env.DISPOSABL_CLOUD_ORIGIN;
  if (direct) return normalizeOrigin(direct);
  const u = new URL(origin);
  if (u.hostname.endsWith(".convex.site") || LOCAL.has(u.hostname))
    return siteToCloudOrigin(origin);
  const cfgO = pkg.disposabl?.origin || manifest.defaultOrigin,
    cfgC = pkg.disposabl?.cloudOrigin || manifest.defaultCloudOrigin;
  if (cfgO && cfgC && normalizeOrigin(cfgO) === origin) return normalizeOrigin(cfgC);
  const cloud = isWorkspaceCheckout(pkgDir) ? workspaceUrls(pkgDir, env).cloud : undefined;
  return cloud ? normalizeOrigin(cloud) : undefined;
}
export function resolveOrigin({ flagOrigin, manifest, pkg, pkgDir, env = process.env }) {
  const prefix = envPrefix(manifest.bin),
    direct = flagOrigin || env[`${prefix}_API_ORIGIN`] || env.DISPOSABL_API_ORIGIN;
  if (direct) return normalizeOrigin(direct);
  if (isWorkspaceCheckout(pkgDir)) {
    const { site, cloud } = workspaceUrls(pkgDir, env);
    if (site) return normalizeOrigin(site);
    if (cloud) return cloudToSiteOrigin(cloud);
  }
  const cfg = pkg.disposabl?.origin || manifest.defaultOrigin;
  if (cfg) return normalizeOrigin(cfg);
  throw new Error(
    `Missing API origin. Pass --origin <url>, set ${prefix}_API_ORIGIN, or configure Convex in .env.local.`,
  );
}

function writeConfigJson(target, data, scheme, env = process.env) {
  mkdirSync(configDir(scheme, env), { recursive: true, mode: 0o700 });
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  renameSync(tmp, target);
}
function saveSession(origin, data, scheme, env = process.env) {
  writeConfigJson(sessionFile(origin, scheme, env), data, scheme, env);
}
function savePendingLogin(origin, data, scheme, env = process.env) {
  writeConfigJson(pendingLoginRequestFile(origin, data.id, scheme, env), data, scheme, env);
  writeConfigJson(pendingLoginPointerFile(origin, scheme, env), { id: data.id }, scheme, env);
}
function loadPendingLogin(origin, { scheme, env = process.env }) {
  let pointer;
  try {
    pointer = JSON.parse(readFileSync(pendingLoginPointerFile(origin, scheme, env), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  if (!pointer?.id || typeof pointer.id !== "string") return null;
  try {
    return JSON.parse(
      readFileSync(pendingLoginRequestFile(origin, pointer.id, scheme, env), "utf8"),
    );
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw Object.assign(e, { pendingRequestId: pointer.id });
  }
}
function clearPendingLoginRequest(origin, requestId, scheme, env = process.env) {
  if (!requestId) return;
  rmSync(pendingLoginRequestFile(origin, requestId, scheme, env), { force: true });
}
export function hasSession(origin, { scheme, env = process.env } = {}) {
  return existsSync(sessionFile(origin, scheme, env));
}
export function loadSession(origin, { scheme, bin = "disposabl", env = process.env }) {
  try {
    return JSON.parse(readFileSync(sessionFile(origin, scheme, env), "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    throw new Error(`Not signed in. Run \`${bin} login\`.`);
  }
}
export async function convexRpc(origin, type, path, args, accessToken, cloudOrigin, signal) {
  const timeoutSignal = AbortSignal.timeout(30_000);
  const combinedSignal =
    signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([timeoutSignal, signal])
      : signal || timeoutSignal;
  const res = await fetch(new URL(`/api/${type}`, siteToCloudOrigin(origin, cloudOrigin)), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
    },
    body: JSON.stringify({ path, format: "convex_encoded_json", args: [args] }),
    signal: combinedSignal,
    redirect: "error",
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.status !== "success")
    throw new Error(
      `Request to ${path} failed (${body?.errorMessage?.trim() || `HTTP ${res.status}`}).`,
    );
  return body.value;
}
async function readHiddenPassword(label) {
  if (!process.stdin.isTTY) return (await text(process.stdin)).replace(/\r?\n$/, "");
  return new Promise((resolve, reject) => {
    const { stdin, stderr } = process,
      wasRaw = Boolean(stdin.isRaw);
    let value = "";
    stderr.write(`${label}: `);
    stdin.setRawMode?.(true);
    stdin.resume();
    const done = () => {
      stdin.removeListener("data", onData);
      stdin.setRawMode?.(wasRaw);
      stdin.pause();
    };
    function onData(chunk) {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\u0003") {
          done();
          stderr.write("\n");
          return reject(new Error("Login cancelled."));
        }
        if (ch === "\r" || ch === "\n") {
          done();
          stderr.write("\n");
          return resolve(value);
        }
        value = ch === "\u007f" || ch === "\b" ? value.slice(0, -1) : value + ch;
      }
    }
    stdin.on("data", onData);
  });
}

const decodeBytes = (v) =>
  v instanceof ArrayBuffer
    ? new Uint8Array(v)
    : ArrayBuffer.isView(v)
      ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
      : typeof v?.$bytes === "string"
        ? Buffer.from(v.$bytes, "base64")
        : (() => {
            throw new Error("Unexpected binary payload from server.");
          })();
const mintCliKey = async (origin, token, bin, cloud) => {
  const c = await convexRpc(
    origin,
    "action",
    "platformKeys:createApiKey",
    { name: `${bin} CLI (${hostname().slice(0, 40) || "local"})` },
    token,
    cloud,
  );
  return { keyId: c.id, apiKey: c.apiKey };
};
const saveWithCliKey = async (
  origin,
  tokens,
  { scheme, bin = "disposabl", env = process.env, cloudOrigin },
) => {
  saveSession(
    origin,
    { ...tokens, ...(await mintCliKey(origin, tokens.accessToken, bin, cloudOrigin)) },
    scheme,
    env,
  );
  return { origin, userId: tokens.userId };
};

export async function loginPassword(origin, id, opts) {
  const { name = "Disposabl", cloudOrigin, passwordField = "username" } = opts;
  const password = await readHiddenPassword(`${name} password`);
  if (!password) throw new Error("Enter a password or supply it on stdin.");
  const res = await convexRpc(
    origin,
    "mutation",
    passwordField === "email" ? "auth:signInWithEmailPassword" : "auth:signInWithUsernamePassword",
    { [passwordField]: id, password },
    undefined,
    cloudOrigin,
  );
  if (res.status !== "complete")
    throw new Error(`Login failed (${res.userError?.error || "invalid credentials"}).`);
  return saveWithCliKey(origin, res.tokens, opts);
}

export function openHttpUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  try {
    const [cmd, ...args] =
      process.platform === "darwin"
        ? ["open", u.href]
        : process.platform === "win32"
          ? ["rundll32.exe", "url.dll,FileProtocolHandler", u.href]
          : ["xdg-open", u.href];
    const c = spawn(cmd, args, { stdio: "ignore", detached: true });
    c.on("error", () => {});
    c.unref();
    return true;
  } catch {
    return false;
  }
}

function abortableSleep(ms, signal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function generateDeviceKeyPair(extractable) {
  return globalThis.crypto.subtle.generateKey(
    { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    extractable,
    ["encrypt", "decrypt"],
  );
}

async function requestDesktopDevice(origin, publicKey, cloudOrigin) {
  return convexRpc(
    origin,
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
    cloudOrigin,
  );
}

async function cancelDesktopDevice(origin, id, proof, cloudOrigin) {
  await convexRpc(
    origin,
    "mutation",
    "auth:takeDesktop",
    { id, proof, cancel: true },
    undefined,
    cloudOrigin,
  ).catch(() => {});
}

function combineSignals(signals) {
  const active = signals.filter(Boolean);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(active);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  for (const s of active) {
    if (s.aborted) {
      controller.abort();
      return controller.signal;
    }
    s.addEventListener("abort", onAbort, { once: true });
  }
  return controller.signal;
}

async function waitForDeviceApproval(origin, { id, proof, privateKey, expiresAt }, opts) {
  const {
    pollIntervalMs = 1500,
    cloudOrigin,
    signal,
    timeoutMs,
    cancelOnTimeout = true,
    bin = "disposabl",
  } = opts;
  const cancelController = new AbortController();
  const deadlineController = new AbortController();
  const onCancel = () => cancelController.abort();
  process.on("SIGINT", onCancel);
  process.on("SIGTERM", onCancel);
  if (signal?.aborted) cancelController.abort();
  else signal?.addEventListener("abort", onCancel, { once: true });

  const deadline =
    typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(expiresAt, Date.now() + timeoutMs)
      : expiresAt;
  const initialRemaining = deadline - Date.now();
  let deadlineTimer;
  if (initialRemaining <= 0) {
    deadlineController.abort();
  } else {
    deadlineTimer = setTimeout(
      () => deadlineController.abort(),
      Math.min(2_147_483_647, initialRemaining),
    );
  }
  const pollSignal = combineSignals([cancelController.signal, deadlineController.signal]);
  let approved = false;
  try {
    while (
      !cancelController.signal.aborted &&
      !deadlineController.signal.aborted &&
      Date.now() < deadline
    ) {
      let st;
      try {
        st = await convexRpc(
          origin,
          "query",
          "auth:desktopStatus",
          { request: id },
          undefined,
          cloudOrigin,
          pollSignal,
        );
      } catch (err) {
        if (cancelController.signal.aborted || deadlineController.signal.aborted) break;
        throw err;
      }
      if (
        cancelController.signal.aborted ||
        deadlineController.signal.aborted ||
        Date.now() >= deadline
      )
        break;
      if (!st)
        throw Object.assign(new Error("Sign-in request expired. Try again."), { code: "EXPIRED" });
      if (st.approved) {
        approved = true;
        break;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await abortableSleep(Math.min(pollIntervalMs, remaining), pollSignal);
    }
    if (cancelController.signal.aborted) {
      await cancelDesktopDevice(origin, id, proof, cloudOrigin);
      throw Object.assign(new Error("Login cancelled."), { code: "CANCELLED" });
    }
    if (!approved) {
      if (Date.now() >= expiresAt) {
        throw Object.assign(
          new Error(`Sign-in request expired. Run \`${bin} login\` to try again.`),
          { code: "EXPIRED" },
        );
      }
      if (cancelOnTimeout) await cancelDesktopDevice(origin, id, proof, cloudOrigin);
      throw Object.assign(new Error("Timed out waiting for sign-in approval."), {
        code: "TIMEOUT",
      });
    }
    const ap = await convexRpc(
      origin,
      "mutation",
      "auth:takeDesktop",
      { id, proof, cancel: false },
      undefined,
      cloudOrigin,
    );
    if (!ap)
      throw Object.assign(new Error("Sign-in request expired. Try again."), { code: "EXPIRED" });
    const rt = new TextDecoder().decode(
      await globalThis.crypto.subtle.decrypt(RSA, privateKey, decodeBytes(ap.sealed)),
    );
    const rot = await convexRpc(
      origin,
      "mutation",
      "auth:refreshSession",
      { refreshToken: rt },
      undefined,
      cloudOrigin,
    );
    if (rot.kind !== "rotated") throw new Error("Failed to establish session. Try again.");
    return saveWithCliKey(origin, { ...rot.tokens, userId: ap.userId }, opts);
  } finally {
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    process.removeListener("SIGINT", onCancel);
    process.removeListener("SIGTERM", onCancel);
    signal?.removeEventListener("abort", onCancel);
  }
}

export async function startBrowserLogin(origin, opts = {}) {
  const { scheme, env = process.env, cloudOrigin } = opts;
  const previous = (() => {
    try {
      return loadPendingLogin(origin, { scheme, env });
    } catch {
      return null;
    }
  })();
  if (previous?.id && previous?.proof && Date.now() < Number(previous.expiresAt || 0)) {
    await cancelDesktopDevice(origin, previous.id, previous.proof, cloudOrigin);
  }
  const { publicKey, privateKey } = await generateDeviceKeyPair(true);
  const device = await requestDesktopDevice(origin, publicKey, cloudOrigin);
  const url = buildDeviceLoginUrl(origin, device.id, device.code, "cli");
  const privateKeyPkcs8 = Buffer.from(
    await globalThis.crypto.subtle.exportKey("pkcs8", privateKey),
  ).toString("base64");
  savePendingLogin(
    origin,
    {
      id: device.id,
      proof: device.proof,
      code: device.code,
      url: url.href,
      expiresAt: device.expiresAt,
      privateKeyPkcs8,
    },
    scheme,
    env,
  );
  if (previous?.id && previous.id !== device.id) {
    clearPendingLoginRequest(origin, previous.id, scheme, env);
  }
  return {
    status: "pending",
    origin,
    request: device.id,
    code: formatDeviceCode(device.code),
    url: url.href,
    expiresAt: device.expiresAt,
  };
}

export async function waitBrowserLogin(origin, opts = {}) {
  const { scheme, bin = "disposabl", env = process.env } = opts;
  let pending;
  try {
    pending = loadPendingLogin(origin, { scheme, env });
  } catch (err) {
    if (err?.pendingRequestId) clearPendingLoginRequest(origin, err.pendingRequestId, scheme, env);
    throw new Error(`Pending login state was corrupted. Run \`${bin} login --start\` again.`);
  }
  if (!pending?.id || !pending?.proof || !pending?.privateKeyPkcs8) {
    throw new Error(`No pending login found. Run \`${bin} login --start\` or \`${bin} login\`.`);
  }
  if (Date.now() >= Number(pending.expiresAt || 0)) {
    clearPendingLoginRequest(origin, pending.id, scheme, env);
    throw new Error(`Pending login expired. Run \`${bin} login --start\` or \`${bin} login\`.`);
  }
  const privateKey = await globalThis.crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(pending.privateKeyPkcs8, "base64"),
    RSA,
    false,
    ["decrypt"],
  );
  try {
    const result = await waitForDeviceApproval(
      origin,
      { id: pending.id, proof: pending.proof, privateKey, expiresAt: pending.expiresAt },
      { ...opts, cancelOnTimeout: false },
    );
    clearPendingLoginRequest(origin, pending.id, scheme, env);
    return result;
  } catch (err) {
    if (err?.code === "EXPIRED" || err?.code === "CANCELLED") {
      clearPendingLoginRequest(origin, pending.id, scheme, env);
    }
    throw err;
  }
}

export async function loginBrowser(origin, opts = {}) {
  const { openBrowser = true, cloudOrigin } = opts;
  const { publicKey, privateKey } = await generateDeviceKeyPair(false);
  const device = await requestDesktopDevice(origin, publicKey, cloudOrigin);
  const url = buildDeviceLoginUrl(origin, device.id, device.code, "cli");
  process.stderr.write(
    `Open this link on any device to approve sign-in:\n  ${url.href}\nCode: ${formatDeviceCode(device.code)}\n`,
  );
  if (openBrowser) openHttpUrl(url.href);
  return waitForDeviceApproval(
    origin,
    { id: device.id, proof: device.proof, privateKey, expiresAt: device.expiresAt },
    { ...opts, cancelOnTimeout: true },
  );
}

export async function loginStatus(origin, opts = {}) {
  const { scheme, bin = "disposabl", env = process.env, cloudOrigin, whoamiOp, callOp } = opts;
  const apiKey = envApiKey(bin, env);
  if (apiKey && whoamiOp && callOp) {
    try {
      const account = await callOp(origin, whoamiOp, {}, opts);
      if (account !== null && account !== undefined) {
        return { signedIn: true, origin, authMethod: "apiKey", account };
      }
      return {
        signedIn: false,
        origin,
        authMethod: "apiKey",
        reason: "invalid_api_key",
        message: `API key is not valid for ${origin}.`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAuthFailure = /401|403|unauthor|invalid.*key|forbidden/i.test(msg);
      return {
        signedIn: false,
        origin,
        authMethod: "apiKey",
        reason: isAuthFailure ? "invalid_api_key" : "error",
        message: msg,
      };
    }
  }
  if (!hasSession(origin, { scheme, env })) {
    return {
      signedIn: false,
      origin,
      reason: "not_signed_in",
      message: `Not signed in to ${origin}. Run \`${bin} login\`.`,
    };
  }
  try {
    const account =
      whoamiOp && callOp
        ? await callOp(origin, whoamiOp, {}, opts)
        : await convexRpc(
            origin,
            "query",
            "auth:account",
            {},
            await sessionToken(origin, opts),
            cloudOrigin,
          );
    if (account !== null && account !== undefined) {
      return { signedIn: true, origin, authMethod: "session", account };
    }
    return {
      signedIn: false,
      origin,
      reason: "session_expired",
      message: `Session is no longer valid for ${origin}. Run \`${bin} login\`.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isSessionError = /session|not signed in|401|403|unauthor/i.test(msg);
    const isCorrupt =
      err?.code === "INVALID_SESSION" ||
      err instanceof SyntaxError ||
      /Unexpected token|JSON|corrupted/i.test(msg);
    return {
      signedIn: false,
      origin,
      reason: isCorrupt ? "invalid_session" : isSessionError ? "session_expired" : "error",
      message: isCorrupt ? `Saved session for ${origin} is corrupted. Run \`${bin} login\`.` : msg,
    };
  }
}

export async function sessionToken(origin, o) {
  const s = loadSession(origin, o);
  const parts = typeof s?.accessToken === "string" ? s.accessToken.split(".") : [];
  if (parts.length !== 3) {
    throw Object.assign(
      new Error(`Saved session for ${origin} is corrupted. Run \`${o.bin || "disposabl"} login\`.`),
      { code: "INVALID_SESSION" },
    );
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw Object.assign(
      new Error(`Saved session for ${origin} is corrupted. Run \`${o.bin || "disposabl"} login\`.`),
      { code: "INVALID_SESSION" },
    );
  }
  if (typeof payload?.exp === "number" && payload.exp * 1000 > Date.now() + 5_000)
    return s.accessToken;
  if (!s.refreshToken) throw new Error(`Session expired. Run \`${o.bin || "disposabl"} login\`.`);
  const r = await convexRpc(
    origin,
    "mutation",
    "auth:refreshSession",
    { refreshToken: s.refreshToken },
    undefined,
    o.cloudOrigin,
  );
  if (r.kind !== "rotated")
    throw new Error(`Session expired. Run \`${o.bin || "disposabl"} login\`.`);
  saveSession(origin, { ...s, ...r.tokens }, o.scheme, o.env);
  return r.tokens.accessToken;
}
async function mintAndSaveKey(origin, o, revokeOld) {
  const token = await sessionToken(origin, o),
    s = loadSession(origin, o),
    key = await mintCliKey(origin, token, o.bin || "disposabl", o.cloudOrigin);
  if (revokeOld && s.keyId)
    await convexRpc(
      origin,
      "mutation",
      "platformKeys:revokeConnection",
      { id: s.keyId },
      token,
      o.cloudOrigin,
    ).catch(() => {});
  saveSession(origin, { ...s, ...key }, o.scheme, o.env);
  return key.apiKey;
}
export async function resolveApiKey(origin, o) {
  const k = envApiKey(o.bin, o.env);
  return k
    ? { apiKey: k, managed: false }
    : {
        apiKey: loadSession(origin, o).apiKey || (await mintAndSaveKey(origin, o, false)),
        managed: true,
      };
}
export const rotateCliApiKey = (origin, o) => mintAndSaveKey(origin, o, true);
export const keysRpc = async (origin, type, method, args, o) =>
  convexRpc(
    origin,
    type,
    `platformKeys:${method}`,
    args,
    await sessionToken(origin, o),
    o.cloudOrigin,
  );
export async function logout(origin, o) {
  const s = loadSession(origin, o);
  if (s.keyId)
    try {
      await convexRpc(
        origin,
        "mutation",
        "platformKeys:revokeConnection",
        { id: s.keyId },
        await sessionToken(origin, o),
        o.cloudOrigin,
      );
    } catch {}
  if (s.refreshToken)
    await convexRpc(
      origin,
      "mutation",
      "auth:signOut",
      { refreshToken: s.refreshToken },
      undefined,
      o.cloudOrigin,
    );
  rmSync(sessionFile(origin, o.scheme, o.env), { force: true });
  return { origin, signedOut: true };
}
