import { createServer } from "node:http";
import { lock } from "proper-lockfile";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { setTimeout as delay } from "node:timers/promises";
import { randomBytes, createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
export function openUrl(url) {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32" : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  const child = spawn(command, args, { stdio: "ignore" });
  child.on("error", () => console.error("Open the URL manually."));
  child.unref();
}

export class NotAuthenticated extends Error {
}
const directory = () => process.env.DISPOSABL_CONFIG_DIR || join(homedir(), ".config", "disposabl");
const sessionPath = (url) => join(directory(), `${createHash("sha256").update(url).digest("hex")}.json`);
const fetchFor = (origin) => Object.assign(async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== origin)
    throw new Error("OAuth endpoint must belong to the configured API origin.");
  return fetch(input, {
    ...init,
    redirect: "error",
    signal: init?.signal ?? AbortSignal.timeout(30000)
  });
}, {
  preconnect: fetch.preconnect
});
async function load(url) {
  try {
    return JSON.parse(await readFile(sessionPath(url), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT")
      return {};
    throw error;
  }
}
async function save(url, session) {
  await mkdir(directory(), { recursive: true, mode: 0o700 });
  await chmod(directory(), 0o700);
  const temporary = `${sessionPath(url)}.${randomBytes(8).toString("hex")}`;
  try {
    await writeFile(temporary, JSON.stringify(session), {
      mode: 0o600,
      flag: "wx"
    });
    await rename(temporary, sessionPath(url));
  } finally {
    await rm(temporary, { force: true });
  }
}
function provider(url, session, redirect, state, { persist = true } = {}) {
  let verifier = "";
  return {
    redirectUrl: session.redirectUrl,
    clientMetadata: {
      client_name: "Disposabl CLI",
      redirect_uris: session.redirectUrl ? [session.redirectUrl] : [],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none"
    },
    state: () => state ?? "",
    clientInformation: () => session.client,
    saveClientInformation: (client) => {
      session.client = client;
    },
    tokens: () => session.tokens,
    saveTokens: async (tokens) => {
      session.tokens = tokens;
      session.expiresAt = tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : 0;
      if (persist) await save(url, session);
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
    redirectToAuthorization: redirect,
    invalidateCredentials: async (scope) => {
      if (scope === "all" || scope === "tokens") {
        delete session.tokens;
        delete session.expiresAt;
      }
      if (scope === "all" || scope === "client")
        delete session.client;
      if (scope === "all" || scope === "verifier")
        verifier = "";
      if (persist) await save(url, session);
    }
  };
}
async function localLogin(url, openBrowser, signal) {
  const state = randomBytes(32).toString("base64url");
  const deadline = AbortSignal.timeout(300_000);
  const waiting = signal ? AbortSignal.any([signal, deadline]) : deadline;
  waiting.throwIfAborted();

  const server = createServer();
  const page = (response, status, message) => response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  }).end(message);

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const host = `127.0.0.1:${server.address().port}`;
    const session = { redirectUrl: `http://${host}/callback` };
    const fetchEndpoint = fetchFor(url);
    const fetchFn = (input, init) => fetchEndpoint(input, {
      ...init,
      signal: AbortSignal.any([waiting, init?.signal ?? AbortSignal.timeout(30_000)]),
    });
    const oauth = provider(url, session, (authorizationUrl) => {
      if (authorizationUrl.origin !== url) throw new Error("Unexpected authorization server.");
      console.error(`Open this URL on this machine to sign in:\n${authorizationUrl.href}`);
      if (openBrowser) openUrl(authorizationUrl.href);
    }, state, { persist: false });

    const { promise, resolve, reject } = Promise.withResolvers();
    const interrupt = () => reject(new Error(deadline.aborted ? "Login timed out." : "Sign-in paused."));
    waiting.addEventListener("abort", interrupt, { once: true });
    if (waiting.aborted) interrupt();

    let received = false;
    server.on("request", async (request, response) => {
      const callback = URL.parse(request.url ?? "/", session.redirectUrl);
      if (request.method !== "GET" || request.headers.host !== host || callback?.host !== host ||
          callback.pathname !== "/callback" || callback.searchParams.getAll("state").length !== 1 ||
          callback.searchParams.get("state") !== state || received) {
        page(response, 400, "Invalid sign-in callback.");
        return;
      }
      received = true;
      try {
        if (callback.searchParams.getAll("iss").length !== 1 || callback.searchParams.get("iss")?.replace(/\/$/, "") !== url) {
          throw new Error("Unexpected OAuth issuer.");
        }
        const code = callback.searchParams.get("code");
        if (!code || callback.searchParams.getAll("code").length !== 1 || callback.searchParams.has("error")) {
          throw new Error("Login was not approved.");
        }
        const result = await auth(oauth, { serverUrl: `${url}/mcp`, authorizationCode: code, fetchFn });
        if (result !== "AUTHORIZED" || !session.tokens?.refresh_token) {
          throw new Error("Disposabl did not issue a renewable session.");
        }
        await save(url, session);
        page(response, 200, "Signed in to Disposabl. You can close this tab.");
        resolve();
      } catch (error) {
        page(response, 400, "Sign-in failed. Return to your terminal.");
        reject(error);
      }
    });

    try {
      const authorize = auth(oauth, { serverUrl: `${url}/mcp`, fetchFn });
      await Promise.race([authorize.then(() => promise), promise]);
    } finally {
      waiting.removeEventListener("abort", interrupt);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function deviceLogin(url, openBrowser, signal) {
  const fetchEndpoint = fetchFor(url);
  const request = (endpoint, options = {}) => {
    const timeout = options.signal ?? AbortSignal.timeout(30_000);
    return fetchEndpoint(endpoint, { ...options, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  };
  const metadataResponse = await request(`${url}/.well-known/oauth-authorization-server`);
  if (!metadataResponse.ok) throw new Error("Could not discover Disposabl sign-in.");
  const metadata = await metadataResponse.json();
  if ((metadata.issuer !== url && metadata.issuer !== `${url}/`) || typeof metadata.token_endpoint !== "string") {
    throw new Error("Unexpected OAuth issuer or token endpoint.");
  }
  if (typeof metadata.device_authorization_endpoint !== "string") {
    throw new Error("This deployment does not support cross-device CLI sign-in yet.");
  }

  const clientId = "mcp-agent";
  const started = await request(metadata.device_authorization_endpoint, {
    method: "POST",
    body: new URLSearchParams({ client_id: clientId, client_name: "Disposabl CLI", scope: "read write", resource: `${url}/mcp` }),
  });
  if (!started.ok) throw new Error(`Could not start Disposabl sign-in (HTTP ${started.status}).`);
  const device = await started.json();
  const verification = URL.parse(device.verification_uri_complete);
  if (verification?.origin !== url || verification.username || verification.password ||
      typeof device.device_code !== "string" || !device.device_code ||
      typeof device.user_code !== "string" || !/^[A-Z0-9-]{4,16}$/.test(device.user_code) ||
      !Number.isFinite(device.expires_in) || device.expires_in <= 0 ||
      (device.interval !== undefined && (!Number.isFinite(device.interval) || device.interval <= 0))) {
    throw new Error("Invalid Disposabl sign-in response.");
  }

  console.error(`Open this URL on any device to sign in:\n${verification.href}\nConfirm code ${device.user_code}.`);
  if (openBrowser) openUrl(verification.href);
  const deadline = Date.now() + device.expires_in * 1000;
  let interval = (device.interval ?? 5) * 1000;
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    client_id: clientId,
    device_code: device.device_code,
    resource: `${url}/mcp`,
  });
  while (Date.now() + interval < deadline) {
    await delay(interval, undefined, { signal });
    let response;
    try {
      response = await request(metadata.token_endpoint, {
        method: "POST", body, signal: AbortSignal.timeout(Math.min(30_000, Math.max(1, deadline - Date.now()))),
      });
    } catch (error) {
      if (error.name !== "TimeoutError") throw error;
      interval *= 2;
      continue;
    }
    const result = await response.json();
    if (response.ok) {
      if (typeof result.access_token !== "string" || !result.access_token ||
          !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
        throw new Error("Invalid Disposabl session response.");
      }
      await save(url, {
        client: { client_id: clientId },
        tokens: result,
        expiresAt: Date.now() + result.expires_in * 1000,
      });
      return;
    }
    if (result.error === "authorization_pending") continue;
    if (result.error === "slow_down") {
      interval += 5000;
      continue;
    }
    if (result.error === "expired_token") break;
    if (result.error === "access_denied") throw new Error("Login was not approved.");
    throw new Error(`Could not complete Disposabl sign-in (HTTP ${response.status}).`);
  }
  throw new Error("Login timed out. Start login again.");
}
async function unlockedAccessToken(url, forceRefresh = false) {
  if (process.env.DISPOSABL_API_KEY)
    return process.env.DISPOSABL_API_KEY;
  const session = await load(url);
  if (!session.tokens)
    throw new NotAuthenticated("Run disposabl login or set DISPOSABL_API_KEY.");
  const refreshWindow = session.tokens.refresh_token ? 30000 : 0;
  if (forceRefresh || !session.expiresAt || Date.now() >= session.expiresAt - refreshWindow) {
    if (!session.client || !session.tokens.refresh_token)
      throw new NotAuthenticated("Session cannot be renewed. Sign in again or start a newly authorized agent run.");
    const oauth = provider(url, session, () => {
      throw new NotAuthenticated("Session expired. Run disposabl login again.");
    });
    await auth(oauth, { serverUrl: `${url}/mcp`, fetchFn: fetchFor(url) });
  }
  if (!session.tokens)
    throw new NotAuthenticated("Session expired. Run disposabl login again.");
  return session.tokens.access_token;
}
async function unlockedLogout(url) {
  const session = await load(url);
  if (session.tokens) {
    for (const token of [
      session.tokens.refresh_token,
      session.tokens.access_token
    ].filter(Boolean)) {
      const response = await fetchFor(url)(`${url}/mcp/oauth/revoke`, {
        method: "POST",
        body: new URLSearchParams({
          token,
          client_id: session.client?.client_id ?? ""
        })
      });
      if (!response.ok)
        throw new Error("Revocation failed; credentials retained so logout can be retried.");
    }
  }
  await rm(sessionPath(url), { force: true });
}
async function withCredentials(url, operation) {
  await mkdir(directory(), { recursive: true, mode: 0o700 });
  const release = await lock(sessionPath(url), {
    realpath: false,
    stale: 1e4,
    retries: { retries: 8, minTimeout: 100, maxTimeout: 1000 }
  });
  try {
    return await operation();
  } finally {
    await release();
  }
}
export const login = (url, browser = true, signal, device = false) =>
  withCredentials(url, () => (device ? deviceLogin : localLogin)(url, browser, signal));
export const accessToken = (url, refresh = false) => withCredentials(url, () => unlockedAccessToken(url, refresh));
export const logout = (url) => withCredentials(url, () => unlockedLogout(url));
export const hasCredentials = async (url) => Boolean(process.env.DISPOSABL_API_KEY || (await load(url)).tokens?.access_token);
export const hasRenewableCredentials = async (url) => Boolean(process.env.DISPOSABL_API_KEY || (await load(url)).tokens?.refresh_token);
