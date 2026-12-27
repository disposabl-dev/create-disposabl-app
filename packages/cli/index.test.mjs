import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { publicEncrypt } from "node:crypto";
import { once } from "node:events";
import { chmodSync, copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { compareSemver, extractGlobalFlags, findWhoamiOperation, isStringUnion, resolveCloudOrigin, runCli } from "@disposabl/kit/cli";

const execFileAsync = promisify(execFile);
const cliDir = dirname(fileURLToPath(import.meta.url));
const entry = join(cliDir, "index.mjs");

async function withServer(handler, fn) {
  const server = createServer(async (req, res) => {
    const raw = req.method === "GET" ? "" : await text(req);
    const result = await handler({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
    const status = typeof result?.status === "number" ? result.status : 200;
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(typeof result?.status === "number" ? result.body : result));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

function runBin(binPath, args, env = {}) {
  const p = execFileAsync(process.execPath, [binPath, ...args], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DISPOSABL_NO_AUTO_UPDATE: "1", ...env },
  });
  p.child.stdin.end("");
  return p;
}

function createIsolatedCli() {
  const dir = mkdtempSync(join(tmpdir(), "disposabl-cli-"));
  copyFileSync(join(cliDir, "index.mjs"), join(dir, "index.mjs"));
  symlinkSync(join(cliDir, "../../node_modules"), join(dir, "node_modules"));
  chmodSync(join(dir, "index.mjs"), 0o755);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "@example/cli", version: "1.0.0", type: "module", bin: { example: "./index.mjs" } }),
  );
  writeFileSync(
    join(dir, "platforms.generated.json"),
    JSON.stringify({
      version: 1,
      app: { name: "Example", version: "1.0.0", scheme: "example" },
      cli: { name: "Example", packageName: "@example/cli", bin: "example", scheme: "example", private: false },
      operations: [
        {
          path: "items/get",
          name: "items_get",
          method: "GET",
          kind: "query",
          destructive: false,
          description: "Get item.",
          platforms: { api: true, mcp: true },
          inputSchema: { type: "object", properties: { itemId: { type: "string" } }, required: ["itemId"], additionalProperties: false },
          outputSchema: { type: "object", properties: {} },
        },
        {
          path: "items/delete",
          name: "items_delete",
          method: "DELETE",
          kind: "mutation",
          destructive: true,
          description: "Delete item.",
          platforms: { api: true, mcp: false },
          inputSchema: { type: "object", properties: { itemId: { type: "string" } }, required: ["itemId"], additionalProperties: false },
          outputSchema: { type: "object", properties: {} },
        },
      ],
    }),
  );
  return { dir, bin: join(dir, "index.mjs"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("help, version, semver, and CLI parity helpers work", async () => {
  const { stdout: help } = await runBin(entry, ["--help"]);
  assert.match(help, /Usage:/);
  const { stdout: ver } = await runBin(entry, ["--version"]);
  assert.match(ver.trim(), /^\d+\.\d+\.\d+/);
  assert.equal(compareSemver("1.2.0", "1.1.9") > 0, true);
  assert.equal(findWhoamiOperation([{ path: "users/me" }, { path: "users/profile" }])?.path, "users/profile");
  assert.equal(extractGlobalFlags(["-v"]).version, true);
  assert.equal(extractGlobalFlags(["items", "-v"]).version, false);
  assert.equal(isStringUnion({ anyOf: [{ type: "string" }, { type: "string" }] }), true);
  assert.equal(isStringUnion({ anyOf: [{ type: "string" }, { type: "number" }] }), false);
  assert.equal(
    resolveCloudOrigin({
      origin: "https://www.example.com",
      manifest: { bin: "example", defaultOrigin: "https://www.example.com", defaultCloudOrigin: "https://abc.convex.cloud" },
      pkg: {},
      pkgDir: tmpdir(),
      env: {},
    }),
    "https://abc.convex.cloud",
  );
  let customRan = null;
  await runCli({
    manifest: { name: "Example", bin: "example", scheme: "example", operations: [] },
    pkg: { name: "@example/cli", version: "1.0.0" },
    pkgDir: tmpdir(),
    entryPath: entry,
    argv: ["canvas", "status"],
    env: {},
    commands: { canvas: { summary: "Manage canvas", run: ({ tail }) => { customRan = tail; } } },
  });
  assert.deepEqual(customRan, ["status"]);
});

test("dynamic commands enforce HTTP method mapping and destructive confirmation", async () => {
  const cli = createIsolatedCli();
  const seen = [];
  try {
    await withServer(
      ({ method, url, body }) => {
        seen.push({ method, url, body });
        return { ok: true };
      },
      async (origin) => {
        const env = { EXAMPLE_API_ORIGIN: origin, EXAMPLE_API_KEY: "test_key" };
        await runBin(cli.bin, ["items", "get", "--item-id", "i1"], env);
        await assert.rejects(() => runBin(cli.bin, ["items", "delete", "--item-id", "i1"], env));
        await runBin(cli.bin, ["items", "delete", "--item-id", "i1", "--yes"], env);
      },
    );
    assert.deepEqual(
      seen.map((s) => `${s.method} ${s.url.split("?")[0]}`),
      ["GET /api/items/get", "DELETE /api/items/delete"],
    );
  } finally {
    cli.cleanup();
  }
});

test("device login encrypts and decrypts credentials via RSA-OAEP", async () => {
  const cli = createIsolatedCli();
  const configHome = mkdtempSync(join(tmpdir(), "disposabl-cfg-"));
  let serverPubKey = null;
  let rotatedRefresh = null;
  const jwt = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.s`;
  try {
    await withServer(
      ({ url, body }) => {
        const arg = Array.isArray(body?.args) ? body.args[0] : body?.args;
        if (url === "/api/mutation" && body?.path === "auth:startDesktop") {
          serverPubKey = Buffer.from(arg.publicKey.$bytes, "base64");
          return { status: "success", value: { id: "req_1", code: "ABCD1234", proof: "proof_1", expiresAt: Date.now() + 60_000 } };
        }
        if (url === "/api/query" && body?.path === "auth:desktopStatus") {
          return { status: "success", value: { id: "req_1", approved: true } };
        }
        if (url === "/api/mutation" && body?.path === "auth:takeDesktop") {
          const sealed = publicEncrypt(
            { key: serverPubKey, format: "der", type: "spki", oaepHash: "sha256" },
            Buffer.from("rt_secret_1"),
          );
          return { status: "success", value: { sealed: { $bytes: sealed.toString("base64") }, userId: "u1" } };
        }
        if (url === "/api/mutation" && body?.path === "auth:refreshSession") {
          rotatedRefresh = arg.refreshToken;
          return { status: "success", value: { kind: "rotated", tokens: { accessToken: jwt, refreshToken: "rt_2" } } };
        }
        if (url === "/api/action" && body?.path === "platformKeys:createApiKey") {
          return { status: "success", value: { id: "k1", apiKey: "mcp_sk_live_1" } };
        }
        return { status: "success", value: null };
      },
      async (origin) => {
        const { stderr } = await runBin(cli.bin, ["login", "--no-browser", "--origin", origin], {
          XDG_CONFIG_HOME: configHome,
        });
        assert.match(stderr, /ABCD-1234/);
        assert.equal(rotatedRefresh, "rt_secret_1");
      },
    );
  } finally {
    cli.cleanup();
    rmSync(configHome, { recursive: true, force: true });
  }
});
