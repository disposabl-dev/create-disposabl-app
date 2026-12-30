import { spawn } from "node:child_process";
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

function saveSession(origin, data, scheme, env = process.env) {
  mkdirSync(configDir(scheme, env), { recursive: true, mode: 0o700 });
  const target = sessionFile(origin, scheme, env),
    tmp = `${target}.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  renameSync(tmp, target);
}
export function loadSession(origin, { scheme, bin = "disposabl", env = process.env }) {
  try {
    return JSON.parse(readFileSync(sessionFile(origin, scheme, env), "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    throw new Error(`Not signed in. Run \`${bin} login\`.`);
  }
}
export async function convexRpc(origin, type, path, args, accessToken, cloudOrigin) {
  const res = await fetch(new URL(`/api/${type}`, siteToCloudOrigin(origin, cloudOrigin)), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
    },
    body: JSON.stringify({ path, format: "convex_encoded_json", args: [args] }),
    signal: AbortSignal.timeout(30_000),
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

export async function loginBrowser(origin, opts) {
  const { openBrowser = true, pollIntervalMs = 1500, cloudOrigin, signal } = opts;
  const { publicKey, privateKey } = await globalThis.crypto.subtle.generateKey(
    { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    false,
    ["encrypt", "decrypt"],
  );
  const device = await convexRpc(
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
  const url = new URL("/device", origin);
  url.searchParams.set("request", device.id);
  url.searchParams.set("client", "cli");
  process.stderr.write(
    `Open this URL to sign in:\n  ${url.href}\nCode: ${device.code.slice(0, 4)}-${device.code.slice(4)}\n`,
  );
  if (openBrowser) openHttpUrl(url.href);
  let cancelled = false;
  const onSig = () => {
    cancelled = true;
  };
  process.on("SIGINT", onSig);
  process.on("SIGTERM", onSig);
  signal?.addEventListener("abort", onSig, { once: true });
  try {
    while (!cancelled && !signal?.aborted && Date.now() < device.expiresAt) {
      const st = await convexRpc(
        origin,
        "query",
        "auth:desktopStatus",
        { request: device.id },
        undefined,
        cloudOrigin,
      );
      if (!st) throw new Error("Sign-in request expired. Try again.");
      if (st.approved) break;
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
    if (cancelled || signal?.aborted) {
      await convexRpc(
        origin,
        "mutation",
        "auth:takeDesktop",
        { id: device.id, proof: device.proof, cancel: true },
        undefined,
        cloudOrigin,
      ).catch(() => {});
      throw new Error("Login cancelled.");
    }
    const ap = await convexRpc(
      origin,
      "mutation",
      "auth:takeDesktop",
      { id: device.id, proof: device.proof, cancel: false },
      undefined,
      cloudOrigin,
    );
    if (!ap) throw new Error("Sign-in request expired. Try again.");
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
    process.removeListener("SIGINT", onSig);
    process.removeListener("SIGTERM", onSig);
    signal?.removeEventListener("abort", onSig);
  }
}

export async function sessionToken(origin, o) {
  const s = loadSession(origin, o);
  if (
    JSON.parse(Buffer.from(s.accessToken.split(".")[1], "base64url").toString("utf8")).exp * 1000 >
    Date.now() + 5_000
  )
    return s.accessToken;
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
