import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

const root = resolve(import.meta.dir, ".."), hostname = "127.0.0.1";
const webActions = new Set(["/api/auth/web", "/api/platform/web", "/api/billing/web"]);
const localEnv = async dir => { const f = Bun.file(resolve(root, dir, ".env.local")); return await f.exists() ? parseEnv(await f.text()) : {}; };
const listen = (server, port) => new Promise((res, rej) => {
  server.once("error", rej);
  server.listen(port, hostname, () => { server.off("error", rej); res(server.address().port); });
});

async function main() {
  const [fe, be] = await Promise.all([localEnv("apps/apps"), localEnv("packages/backend")]);
  const site = new URL(process.env.CONVEX_SITE_ORIGIN || fe.CONVEX_SITE_ORIGIN || process.env.CONVEX_SITE_URL || be.CONVEX_SITE_URL || "http://127.0.0.1:3211");
  const loopback = ["localhost", hostname, "[::1]"].includes(site.hostname);
  if ((site.protocol !== "https:" && !(site.protocol === "http:" && loopback)) || site.href !== site.origin + "/") {
    throw new Error("Set CONVEX_SITE_URL to an HTTPS Convex site origin or a loopback HTTP origin.");
  }
  const sessionCookie = "__Host-exact-session";
  const devCookie = `${sessionCookie}-${createHash("sha256").update(root).update("\0").update(site.origin).digest("hex").slice(0, 20)}`;
  const port = Number(process.env.EXACT_PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("EXACT_PORT must be a port number from 1 to 65535.");
  const publicURL = new URL(`http://${hostname}:${port}`);
  const reservation = createServer();
  const exactPort = await listen(reservation, 0);
  const exact = new URL(`http://${hostname}:${exactPort}`);

  const server = createServer((req, res) => {
    const { headers, method, url } = req;
    if (req.socket.remoteAddress !== hostname || headers.host !== publicURL.host ||
        (headers.origin !== undefined && headers.origin !== publicURL.origin) ||
        Object.keys(headers).some(k => k === "forwarded" || k.startsWith("x-forwarded-")) ||
        !url?.startsWith("/") || url.startsWith("//") || url.includes("\\")) {
      return void res.writeHead(403).end();
    }
    const action = webActions.has(url);
    if (action && (method !== "POST" || headers.origin !== publicURL.origin || headers["x-exact-auth"] !== "1")) return void res.writeHead(403).end();
    const target = action ? site : exact;
    const requestHeaders = action
      ? { host: site.host, origin: site.origin, "x-exact-auth": "1",
          ...(headers["content-type"] !== undefined ? { "content-type": headers["content-type"] } : {}),
          ...(headers["content-length"] !== undefined ? { "content-length": headers["content-length"] } : {}) }
      : { ...headers, host: exact.host, ...(headers.origin ? { origin: exact.origin } : {}) };
    if (action) {
      const cookie = (headers.cookie ?? "").split(/; */).find(v => v.startsWith(`${devCookie}=`));
      if (cookie) requestHeaders.cookie = sessionCookie + cookie.slice(devCookie.length);
    } else delete requestHeaders.cookie;

    const upstream = (target.protocol === "https:" ? httpsRequest : httpRequest)(target, { method, path: url, headers: requestHeaders }, r => {
      if (action && r.headers["set-cookie"]) {
        const sessions = r.headers["set-cookie"].filter(v => v.startsWith(`${sessionCookie}=`)).map(v => devCookie + v.slice(sessionCookie.length));
        delete r.headers["set-cookie"];
        if (sessions.length) r.headers["set-cookie"] = sessions;
      }
      res.writeHead(r.statusCode, r.headers);
      r.on("error", e => res.destroy(e));
      r.pipe(res);
    });
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else if (!action && method === "GET" && headers["sec-fetch-mode"] === "navigate") {
        res.writeHead(503, { "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8" })
          .end('<!doctype html><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="2"><title>Starting Exact</title><p>Exact is starting. This page will refresh automatically.</p>');
      } else res.writeHead(502, { "Cache-Control": "no-store" }).end("The development server is unavailable.");
    });
    res.on("close", () => upstream.destroy());
    req.on("error", e => upstream.destroy(e));
    req.pipe(upstream);
  });

  try { await listen(server, port); } finally { await new Promise(r => reservation.close(r)); }
  console.log(`Open the app at ${publicURL.href}`);
  const child = spawn(process.execPath, ["--no-env-file", resolve(root, "scripts/exact.mjs"), "web", "--port", String(exactPort)], {
    cwd: root, env: { ...process.env, CONVEX_SITE_ORIGIN: publicURL.origin }, stdio: "inherit",
  });
  const onSig = s => child.kill(s);
  process.on("SIGINT", onSig);
  process.on("SIGTERM", onSig);
  try {
    process.exitCode = await new Promise((res, rej) => {
      child.once("error", rej);
      child.once("exit", (code, sig) => res(code ?? (sig === "SIGINT" ? 130 : 143)));
    });
  } finally {
    server.close();
    server.closeAllConnections();
    process.off("SIGINT", onSig);
    process.off("SIGTERM", onSig);
  }
}

try { await main(); } catch (e) { console.error(`dev-web: ${e.message}`); process.exitCode = 1; }
