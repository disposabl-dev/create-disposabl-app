import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const audience = "https://www.disposabl.dev/github/convex";
const config = await Bun.file(`${process.env.GITHUB_WORKSPACE}/disposabl.json`).json();
if (config.serviceOrigin !== "https://www.disposabl.dev") throw new Error("Expected the Disposabl deployment service.");
const endpoint = config.serviceOrigin + "/github/convex";
const cachePath = join(process.env.RUNNER_TEMP || "/tmp", "convex-relay-session.json");
const cloudPattern = /^https:\/\/[a-z0-9-]+\.convex\.cloud$/;

const [command, method, name, ...extra] = process.argv.slice(2);
const isOrigins = command === "origins", isEnv = command === "env" && ["get", "set"].includes(method) && Boolean(name) && !extra.length, isRun = command === "run" && Boolean(method);
if (!isOrigins && !isEnv && !isRun) throw new Error("Expected origins, env, or a command to run with the Convex relay.");

const isValidSession = (d) => Boolean(d && typeof d === "object" && typeof d.session === "string" && d.session &&
  typeof d.cloud === "string" && cloudPattern.test(d.cloud) && d.site === d.cloud.replace(/\.cloud$/, ".site") && typeof d.expiresAt === "number" && Number.isFinite(d.expiresAt));

function readCachedSession() {
  try {
    const p = JSON.parse(readFileSync(cachePath, "utf8"));
    if (isValidSession(p) && p.expiresAt > Date.now() + 60_000) return { session: p.session, cloud: p.cloud, site: p.site, expiresAt: p.expiresAt };
  } catch {}
  return null;
}

function writeCachedSession(data) {
  const dir = dirname(cachePath), tmp = join(dir, `.convex-relay-session.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try { mkdirSync(dir, { recursive: true }); writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, cachePath); }
  catch { try { unlinkSync(tmp); } catch {} }
}

async function authorize() {
  const authUrl = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  authUrl.searchParams.set("audience", audience);
  const oidc = await fetch(authUrl, { headers: { Authorization: "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN }, redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!oidc.ok) throw new Error(`GitHub deployment identity failed (HTTP ${oidc.status}).`);
  const res = await fetch(endpoint, { method: "POST", headers: { Authorization: "Bearer " + (await oidc.json()).value }, redirect: "error", signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Disposabl deployment authorization failed (HTTP ${res.status}).`);
  const raw = await res.json(), { session, cloud, site } = raw;
  if (typeof session !== "string" || !session || !cloudPattern.test(cloud) || site !== cloud.replace(/\.cloud$/, ".site")) throw new Error("Invalid Disposabl deployment targets.");
  const auth = { session, cloud, site, expiresAt: typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt) ? raw.expiresAt : Date.now() + 10 * 60_000 };
  if (auth.expiresAt > Date.now() + 60_000) writeCachedSession(auth);
  return auth;
}

let auth = readCachedSession() ?? await authorize(), refreshing = null;
async function refreshAuth(failed) {
  if (auth.session !== failed) return;
  if (!refreshing) refreshing = (async () => { try { unlinkSync(cachePath); } catch {} auth = await authorize(); })().finally(() => { refreshing = null; });
  await refreshing;
}

async function relay(operation, body, compressed = false) {
  const send = () => fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(120000), body, headers: { Authorization: "Bearer " + auth.session, "X-Disposabl-Operation": operation, ...(compressed ? { "X-Disposabl-Encoding": "br" } : {}) } });
  const used = auth.session, res = await send();
  if (res.status !== 401) return res;
  await refreshAuth(used);
  return send();
}

if (isOrigins) { console.log(auth.cloud); console.log(auth.site); }
else if (isEnv) {
  const res = await relay("env", JSON.stringify({ name, value: method === "set" ? (await Bun.stdin.text()).trimEnd() : undefined }));
  if (!res.ok) throw new Error(`Convex environment ${method} failed (HTTP ${res.status}).`);
  if (method === "get") console.log((await res.json()).value);
} else {
  const localKey = "disposabl_ci_" + randomBytes(32).toString("hex");
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 120, maxRequestBodySize: 4_000_000,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method !== "POST" || req.headers.get("Authorization") !== "Convex " + localKey || url.search) return new Response(null, { status: 403 });
      const res = await relay(url.pathname, await req.arrayBuffer(), req.headers.get("Content-Encoding") === "br");
      return new Response((await res.text()) || null, { status: res.status, headers: { "Content-Type": "application/json" } });
    },
  });
  try {
    const child = Bun.spawn(process.argv.slice(3), {
      stdin: "inherit", stdout: "inherit", stderr: "inherit",
      env: { ...process.env, CONVEX_SELF_HOSTED_URL: server.url.origin, CONVEX_SELF_HOSTED_ADMIN_KEY: localKey, CONVEX_RELAY_CLOUD: auth.cloud, CONVEX_RELAY_SITE: auth.site },
    });
    process.exitCode = await child.exited;
  } finally { await server.stop(); }
}
