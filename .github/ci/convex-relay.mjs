import { randomBytes } from "node:crypto";

const audience = "https://www.disposabl.dev/github/convex";
const config = await Bun.file(`${process.env.GITHUB_WORKSPACE}/disposabl.json`).json();
if (config.serviceOrigin !== "https://www.disposabl.dev") throw new Error("Expected the Disposabl deployment service.");
const endpoint = config.serviceOrigin + "/github/convex";
const authUrl = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
authUrl.searchParams.set("audience", audience);
const oidc = await fetch(authUrl, {
  headers: { Authorization: "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
  redirect: "error", signal: AbortSignal.timeout(15000),
});
if (!oidc.ok) throw new Error(`GitHub deployment identity failed (HTTP ${oidc.status}).`);
const { value: identity } = await oidc.json();
const authorized = await fetch(endpoint, {
  method: "POST", headers: { Authorization: "Bearer " + identity },
  redirect: "error", signal: AbortSignal.timeout(30000),
});
if (!authorized.ok) throw new Error(`Disposabl deployment authorization failed (HTTP ${authorized.status}).`);
const { session, cloud, site } = await authorized.json();
if (typeof session !== "string" || !/^https:\/\/[a-z0-9-]+\.convex\.cloud$/.test(cloud) ||
  site !== cloud.replace(/\.cloud$/, ".site")) throw new Error("Invalid Disposabl deployment targets.");

const relay = (operation, body, compressed = false) => fetch(endpoint, {
  method: "POST", redirect: "error", signal: AbortSignal.timeout(120000),
  headers: {
    Authorization: "Bearer " + session, "X-Disposabl-Operation": operation,
    ...(compressed ? { "X-Disposabl-Encoding": "br" } : {}),
  },
  body,
});

const [command, method, name, ...extra] = process.argv.slice(2);
if (command === "origins") {
  console.log(cloud);
  console.log(site);
} else if (command === "env" && ["get", "set"].includes(method) && name && !extra.length) {
  const value = method === "set" ? (await Bun.stdin.text()).trimEnd() : undefined;
  const response = await relay("env", JSON.stringify({ name, value }));
  if (!response.ok) throw new Error(`Convex environment ${method} failed (HTTP ${response.status}).`);
  if (method === "get") console.log((await response.json()).value);
} else if (command === "run" && method) {
  const localKey = "disposabl_ci_" + randomBytes(32).toString("hex");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    maxRequestBodySize: 4_000_000,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== "POST" || request.headers.get("Authorization") !== "Convex " + localKey || url.search) {
        return new Response(null, { status: 403 });
      }
      const response = await relay(url.pathname, await request.arrayBuffer(), request.headers.get("Content-Encoding") === "br");
      const body = await response.text();
      return new Response(body || null, {
        status: response.status, headers: { "Content-Type": "application/json" },
      });
    },
  });
  try {
    const child = Bun.spawn(process.argv.slice(3), {
      stdin: "inherit", stdout: "inherit", stderr: "inherit",
      env: {
        ...process.env, CONVEX_SELF_HOSTED_URL: server.url.origin, CONVEX_SELF_HOSTED_ADMIN_KEY: localKey,
        CONVEX_RELAY_CLOUD: cloud, CONVEX_RELAY_SITE: site,
      },
    });
    process.exitCode = await child.exited;
  } finally {
    await server.stop();
  }
} else {
  throw new Error("Expected origins, env, or a command to run with the Convex relay.");
}
