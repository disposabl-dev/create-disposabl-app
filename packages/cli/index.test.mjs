import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, publicEncrypt } from "node:crypto";
import { once } from "node:events";
import { existsSync, chmodSync, copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

function runBinStatus(binPath, args, env = {}) {
  return runBin(binPath, args, env).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    (err) => ({ code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout || "", stderr: err.stderr || "" }),
  );
}

function createIsolatedCli(extraOps = []) {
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
        ...extraOps,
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
        const { stdout, stderr } = await runBin(cli.bin, ["login", "--no-browser", "--origin", origin], {
          XDG_CONFIG_HOME: configHome,
        });
        assert.match(stderr, /\/device\?request=req_1&code=ABCD1234&client=cli/);
        assert.match(stderr, /Code: ABCD-1234/);
        assert.equal(rotatedRefresh, "rt_secret_1");
        assert.deepEqual(JSON.parse(stdout), { origin, userId: "u1" });
      },
    );
  } finally {
    cli.cleanup();
    rmSync(configHome, { recursive: true, force: true });
  }
});

test("login status returns exit codes and JSON output for signed-out, session, API key, and expired states", async () => {
  const cli = createIsolatedCli();
  const profileCli = createIsolatedCli([
    {
      path: "users/profile",
      name: "users_profile",
      method: "GET",
      kind: "query",
      destructive: false,
      description: "Get profile.",
      platforms: { api: true, mcp: true },
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      outputSchema: { type: "object", properties: {} },
    },
  ]);
  const configHome = mkdtempSync(join(tmpdir(), "disposabl-status-cfg-"));
  const validJwt = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.s`;
  const expiredJwt = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 })).toString("base64url")}.s`;
  let serverPubKey = null;
  let accountResponse = { label: "alice@example.com", email: "alice@example.com" };
  let profileStatus = 200;
  try {
    await withServer(
      ({ url, headers, body }) => {
        const arg = Array.isArray(body?.args) ? body.args[0] : body?.args;
        if (url === "/api/users/profile") {
          if (profileStatus !== 200) return { status: profileStatus, body: { error: "Unauthorized" } };
          return {
            status: 200,
            body: { email: headers.authorization === "Bearer env_key_1" ? "bot@example.com" : "alice@example.com" },
          };
        }
        if (url === "/api/mutation" && body?.path === "auth:startDesktop") {
          serverPubKey = Buffer.from(arg.publicKey.$bytes, "base64");
          return { status: "success", value: { id: "req_s1", code: "1234ABCD", proof: "proof_s1", expiresAt: Date.now() + 60_000 } };
        }
        if (url === "/api/query" && body?.path === "auth:desktopStatus") {
          return { status: "success", value: { id: "req_s1", approved: true } };
        }
        if (url === "/api/mutation" && body?.path === "auth:takeDesktop") {
          const sealed = publicEncrypt(
            { key: serverPubKey, format: "der", type: "spki", oaepHash: "sha256" },
            Buffer.from("rt_s1"),
          );
          return { status: "success", value: { sealed: { $bytes: sealed.toString("base64") }, userId: "u_s1" } };
        }
        if (url === "/api/mutation" && body?.path === "auth:refreshSession") {
          if (arg.refreshToken === "rt_expired") return { status: "success", value: { kind: "noSession" } };
          return { status: "success", value: { kind: "rotated", tokens: { accessToken: validJwt, refreshToken: "rt_s2" } } };
        }
        if (url === "/api/action" && body?.path === "platformKeys:createApiKey") {
          return { status: "success", value: { id: "k_s1", apiKey: "mcp_sk_live_s1" } };
        }
        if (url === "/api/query" && body?.path === "auth:account") {
          return { status: "success", value: accountResponse };
        }
        return { status: "success", value: null };
      },
      async (origin) => {
        const env = { XDG_CONFIG_HOME: configHome };

        // 1. Signed out (human & JSON)
        const outHuman = await runBinStatus(cli.bin, ["login", "status", "--origin", origin], env);
        assert.equal(outHuman.code, 1);
        assert.match(outHuman.stdout, /Not signed in/);

        const outJson = await runBinStatus(cli.bin, ["login", "status", "--json", "--origin", origin], env);
        assert.equal(outJson.code, 1);
        const parsedOut = JSON.parse(outJson.stdout);
        assert.equal(parsedOut.signedIn, false);
        assert.equal(parsedOut.reason, "not_signed_in");
        assert.equal(parsedOut.origin, origin);

        // 2. Sign in, then check signed-in status (human & JSON)
        await runBin(cli.bin, ["login", "--no-browser", "--origin", origin], env);

        const inHuman = await runBinStatus(cli.bin, ["login", "status", "--origin", origin], env);
        assert.equal(inHuman.code, 0);
        assert.match(inHuman.stdout, /Signed in to .* as alice@example\.com/);

        const inJson = await runBinStatus(cli.bin, ["login", "status", "--json", "--origin", origin], env);
        assert.equal(inJson.code, 0);
        const parsedIn = JSON.parse(inJson.stdout);
        assert.equal(parsedIn.signedIn, true);
        assert.equal(parsedIn.authMethod, "session");
        assert.deepEqual(parsedIn.account, accountResponse);

        // 3. Env API key via users/profile operation (valid + invalid 401)
        const keyOk = await runBinStatus(
          profileCli.bin,
          ["login", "status", "--json", "--origin", origin],
          { ...env, EXAMPLE_API_KEY: "env_key_1" },
        );
        assert.equal(keyOk.code, 0);
        const parsedKeyOk = JSON.parse(keyOk.stdout);
        assert.equal(parsedKeyOk.signedIn, true);
        assert.equal(parsedKeyOk.authMethod, "apiKey");
        assert.equal(parsedKeyOk.account.email, "bot@example.com");

        profileStatus = 401;
        const keyBad = await runBinStatus(
          profileCli.bin,
          ["login", "status", "--json", "--origin", origin],
          { ...env, EXAMPLE_API_KEY: "bad_key" },
        );
        assert.equal(keyBad.code, 1);
        const parsedKeyBad = JSON.parse(keyBad.stdout);
        assert.equal(parsedKeyBad.signedIn, false);
        assert.equal(parsedKeyBad.reason, "invalid_api_key");

        // 4. Expired session returns non-zero & session_expired
        const sessionPath = join(configHome, "example", `session-${Buffer.from(origin).toString("hex")}.json`);
        writeFileSync(sessionPath, JSON.stringify({ accessToken: expiredJwt, refreshToken: "rt_expired" }));
        const expRes = await runBinStatus(cli.bin, ["login", "status", "--json", "--origin", origin], env);
        assert.equal(expRes.code, 1);
        assert.equal(JSON.parse(expRes.stdout).reason, "session_expired");

        // 5. Corrupted session JSON returns non-zero & invalid_session
        writeFileSync(sessionPath, "{corrupt");
        const corruptRes = await runBinStatus(cli.bin, ["login", "status", "--json", "--origin", origin], env);
        assert.equal(corruptRes.code, 1);
        assert.equal(JSON.parse(corruptRes.stdout).reason, "invalid_session");

        // 6. Invalid cloud origin still emits valid JSON on stdout with --json
        const badCloud = await runBinStatus(
          cli.bin,
          ["login", "status", "--json", "--origin", origin],
          { ...env, DISPOSABL_CLOUD_ORIGIN: "not-a-url" },
        );
        assert.equal(badCloud.code, 1);
        assert.equal(badCloud.stderr, "");
        const parsedBadCloud = JSON.parse(badCloud.stdout);
        assert.equal(parsedBadCloud.signedIn, false);
        assert.equal(parsedBadCloud.origin, origin);
        assert.equal(parsedBadCloud.reason, "invalid_config");

        // 7. Help output for login status
        const helpRes = await runBinStatus(cli.bin, ["login", "status", "--help"], env);
        assert.equal(helpRes.code, 0);
        assert.match(helpRes.stdout, /Usage: example login status \[--json\]/);
      },
    );
  } finally {
    cli.cleanup();
    profileCli.cleanup();
    rmSync(configHome, { recursive: true, force: true });
  }
});

test("agent-friendly login --start/--wait and timeout/cancel handling work cleanly", async () => {
  const cli = createIsolatedCli();
  const configHome = mkdtempSync(join(tmpdir(), "disposabl-start-wait-"));
  const validJwt = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.s`;
  const devices = new Map();
  let nextSeq = 1;
  let cancelledCount = 0;
  let statusDelayMs = 0;
  let holdStatusRequestId = null;
  let notifyStatusHeld = null;
  let releaseHeldStatus = null;
  try {
    await withServer(
      async ({ url, body }) => {
        const arg = Array.isArray(body?.args) ? body.args[0] : body?.args;
        if (url === "/api/mutation" && body?.path === "auth:startDesktop") {
          const seq = nextSeq++;
          const id = `req_aw${seq}`;
          const code = seq === 1 ? "BEEF5678" : `CAFE000${seq}`;
          const proof = `proof_aw${seq}`;
          devices.set(id, {
            id,
            code,
            proof,
            publicKey: Buffer.from(arg.publicKey.$bytes, "base64"),
            approved: false,
            cancelled: false,
          });
          return { status: "success", value: { id, code, proof, expiresAt: Date.now() + 60_000 } };
        }
        if (url === "/api/query" && body?.path === "auth:desktopStatus") {
          if (holdStatusRequestId && arg.request === holdStatusRequestId) {
            holdStatusRequestId = null;
            notifyStatusHeld?.();
            await new Promise((r) => {
              releaseHeldStatus = r;
            });
          } else if (statusDelayMs > 0) {
            await new Promise((r) => setTimeout(r, statusDelayMs));
          }
          const dev = devices.get(arg.request);
          if (!dev || dev.cancelled) return { status: "success", value: null };
          return { status: "success", value: { id: dev.id, approved: dev.approved } };
        }
        if (url === "/api/mutation" && body?.path === "auth:takeDesktop") {
          const dev = devices.get(arg.id);
          if (arg.cancel) {
            if (dev) dev.cancelled = true;
            cancelledCount += 1;
            return { status: "success", value: null };
          }
          if (!dev || !dev.approved) return { status: "success", value: null };
          const sealed = publicEncrypt(
            { key: dev.publicKey, format: "der", type: "spki", oaepHash: "sha256" },
            Buffer.from(`rt_${dev.id}`),
          );
          return { status: "success", value: { sealed: { $bytes: sealed.toString("base64") }, userId: `u_${dev.id}` } };
        }
        if (url === "/api/mutation" && body?.path === "auth:refreshSession") {
          return { status: "success", value: { kind: "rotated", tokens: { accessToken: validJwt, refreshToken: "rt_aw2" } } };
        }
        if (url === "/api/action" && body?.path === "platformKeys:createApiKey") {
          return { status: "success", value: { id: "k_aw1", apiKey: "mcp_sk_aw1" } };
        }
        return { status: "success", value: null };
      },
      async (origin) => {
        const env = { XDG_CONFIG_HOME: configHome };
        const pendingReqFile = (reqId) =>
          join(
            configHome,
            "example",
            `pending-login-${Buffer.from(origin).toString("hex")}-${createHash("sha256").update(reqId).digest("hex").slice(0, 16)}.json`,
          );

        // Step 1: --start returns immediately with one-click URL and saves request-scoped pending key
        const startRes = await runBinStatus(cli.bin, ["login", "--start", "--origin", origin], env);
        assert.equal(startRes.code, 0);
        const started = JSON.parse(startRes.stdout);
        assert.equal(started.status, "pending");
        assert.equal(started.request, "req_aw1");
        assert.equal(started.code, "BEEF-5678");
        assert.equal(started.url, `${origin}/device?request=req_aw1&code=BEEF5678&client=cli`);
        assert.equal(existsSync(pendingReqFile("req_aw1")), true);

        // Step 2: --wait times out cleanly without deleting pending state when still valid
        const timeoutRes = await runBinStatus(cli.bin, ["login", "--wait", "--timeout", "0.05", "--origin", origin], env);
        assert.equal(timeoutRes.code, 1);
        assert.match(timeoutRes.stderr, /Timed out/);
        assert.equal(existsSync(pendingReqFile("req_aw1")), true);
        assert.equal(cancelledCount, 0);

        // Step 3: User approves on another device -> --wait completes and cleans up request file
        devices.get("req_aw1").approved = true;
        const waitRes = await runBinStatus(cli.bin, ["login", "--wait", "--origin", origin], env);
        assert.equal(waitRes.code, 0);
        assert.deepEqual(JSON.parse(waitRes.stdout), { origin, userId: "u_req_aw1" });
        assert.equal(existsSync(pendingReqFile("req_aw1")), false);

        // Step 4: Stale --wait for request A does NOT delete a newer --start request B's file
        const startA = JSON.parse((await runBinStatus(cli.bin, ["login", "--start", "--origin", origin], env)).stdout);
        const statusHeld = new Promise((r) => {
          notifyStatusHeld = r;
        });
        holdStatusRequestId = startA.request;
        const waitAPromise = runBinStatus(cli.bin, ["login", "--wait", "--origin", origin], env);
        await statusHeld;
        let startB;
        try {
          startB = JSON.parse((await runBinStatus(cli.bin, ["login", "--start", "--origin", origin], env)).stdout);
        } finally {
          releaseHeldStatus?.();
        }
        const waitARes = await waitAPromise;
        assert.equal(waitARes.code, 1);
        assert.equal(existsSync(pendingReqFile(startA.request)), false);
        assert.equal(existsSync(pendingReqFile(startB.request)), true);
        devices.get(startB.request).approved = true;
        const waitBRes = await runBinStatus(cli.bin, ["login", "--wait", "--origin", origin], env);
        assert.equal(waitBRes.code, 0);
        assert.deepEqual(JSON.parse(waitBRes.stdout), { origin, userId: `u_${startB.request}` });
        assert.equal(existsSync(pendingReqFile(startB.request)), false);

        // Step 5: In-flight slow desktopStatus poll honors --timeout deadline and cancels blocking login
        const beforeCancels = cancelledCount;
        statusDelayMs = 800;
        const t0 = Date.now();
        const cancelTimeoutRes = await runBinStatus(
          cli.bin,
          ["login", "--no-browser", "--timeout", "0.1", "--origin", origin],
          env,
        );
        const elapsedMs = Date.now() - t0;
        statusDelayMs = 0;
        assert.equal(cancelTimeoutRes.code, 1);
        assert.match(cancelTimeoutRes.stderr, /Timed out/);
        assert.ok(elapsedMs < 650, `Expected timeout < 650ms, got ${elapsedMs}ms`);
        assert.equal(cancelledCount, beforeCancels + 1);

        // Step 6: Invalid flag combos fail closed
        const badCombo = await runBinStatus(cli.bin, ["login", "--start", "--wait", "--origin", origin], env);
        assert.equal(badCombo.code, 1);
        assert.match(badCombo.stderr, /Cannot combine --start and --wait/);
      },
    );
  } finally {
    cli.cleanup();
    rmSync(configHome, { recursive: true, force: true });
  }
});
