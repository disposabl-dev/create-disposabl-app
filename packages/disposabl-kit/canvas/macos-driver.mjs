import { LOOPBACK_HOSTS } from "./loopback.mjs";
import { killProcessGroup } from "./process.mjs";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { SIGNED_IN_SESSION_ID } from "./store.mjs";

const execFileAsync = promisify(execFile);
const NONCE_RE = /^[a-f0-9]{16,128}$/i;

function timingSafeMatch(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a), "utf8");
  const bb = Buffer.from(String(b), "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function getAllowedControlCorsOrigin(rawOrigin) {
  if (typeof rawOrigin !== "string") return null;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === "null") return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.origin !== trimmed) return null;
  const host = parsed.hostname.toLowerCase();
  if (
    LOOPBACK_HOSTS.has(host) ||
    (host.endsWith(".localhost") && host.length > ".localhost".length)
  ) {
    return parsed.origin;
  }
  return null;
}

function buildControlCorsHeaders(allowedOrigin) {
  if (!allowedOrigin) return {};
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "60",
  };
}

function sendControlJson(res, status, data, allowedOrigin = null) {
  const buf = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.byteLength,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...buildControlCorsHeaders(allowedOrigin),
  });
  res.end(buf);
}

function readControlJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let failed = false;
    const chunks = [];
    req.on("data", (chunk) => {
      if (failed) return;
      size += chunk.byteLength;
      if (size > maxBytes) {
        failed = true;
        req.pause();
        reject(new Error("Control ack body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (failed) return;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", (err) => {
      if (!failed) reject(err);
    });
  });
}

/**
 * Ephemeral loopback-only control server for single-use native/macOS Canvas handoffs.
 * Tokens never appear in deep-link URLs, argv, env vars, or temporary test scripts on disk:
 * the running app fetches the payload once via `GET /api/canvas-control/<nonce>` and reports
 * completion via `POST /api/canvas-control/<nonce>/ack`.
 */
export async function createCanvasControlServer() {
  const entries = new Map();
  const completedAcks = new Map();
  let closed = false;

  const prune = () => {
    const now = Date.now();
    for (const [k, entry] of entries.entries()) {
      if (entry.expiresAt <= now) {
        entries.delete(k);
        if (!entry.acked) {
          entry.ackReject(new Error("Canvas control handoff expired before ack."));
        }
      }
    }
    for (const [k, done] of completedAcks.entries()) {
      if (done.expiresAt <= now) completedAcks.delete(k);
    }
  };

  const findEntry = (provided) => {
    if (!NONCE_RE.test(provided)) return null;
    for (const [nonce, entry] of entries.entries()) {
      if (timingSafeMatch(provided, nonce)) return { nonce, entry };
    }
    return null;
  };

  const findCompletedAck = (provided) => {
    if (!NONCE_RE.test(provided)) return null;
    for (const [nonce, done] of completedAcks.entries()) {
      if (timingSafeMatch(provided, nonce)) return done;
    }
    return null;
  };

  const server = http.createServer(async (req, res) => {
    const host = String(req.headers.host || "").trim();
    const hostName = host.startsWith("[")
      ? host.slice(0, host.indexOf("]") + 1)
      : host.split(":")[0];
    if (!host || !LOOPBACK_HOSTS.has(hostName.toLowerCase())) {
      return sendControlJson(res, 403, { ok: false, error: "Forbidden Host" });
    }
    const rawOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    const allowedOrigin = rawOrigin ? getAllowedControlCorsOrigin(rawOrigin) : null;
    if (rawOrigin && !allowedOrigin) {
      return sendControlJson(res, 403, { ok: false, error: "Forbidden Origin" });
    }
    const method = req.method || "GET";
    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...buildControlCorsHeaders(allowedOrigin),
      });
      res.end();
      return;
    }
    prune();
    const url = new URL(req.url || "/", "http://127.0.0.1");

    const getMatch = /^\/api\/canvas-control\/([a-f0-9]{16,128})$/i.exec(url.pathname);
    if (getMatch && method === "GET") {
      const hit = findEntry(getMatch[1]);
      if (!hit) {
        return sendControlJson(
          res,
          404,
          { ok: false, error: "Unknown or expired control nonce." },
          allowedOrigin,
        );
      }
      if (hit.entry.consumed) {
        return sendControlJson(
          res,
          410,
          { ok: false, error: "Control nonce already consumed." },
          allowedOrigin,
        );
      }
      const payload = hit.entry.payload;
      hit.entry.consumed = true;
      hit.entry.payload = null;
      return sendControlJson(res, 200, payload, allowedOrigin);
    }

    const ackMatch = /^\/api\/canvas-control\/([a-f0-9]{16,128})\/ack$/i.exec(url.pathname);
    if (ackMatch && method === "POST") {
      const hit = findEntry(ackMatch[1]);
      if (!hit) {
        return sendControlJson(
          res,
          404,
          { ok: false, error: "Unknown or expired control nonce." },
          allowedOrigin,
        );
      }
      if (hit.entry.acked) {
        return sendControlJson(
          res,
          409,
          { ok: false, error: "Control nonce already acked." },
          allowedOrigin,
        );
      }
      let body = {};
      try {
        body = await readControlJsonBody(req);
      } catch (err) {
        return sendControlJson(
          res,
          400,
          {
            ok: false,
            error: err instanceof Error ? err.message : "Invalid ack body",
          },
          allowedOrigin,
        );
      }
      hit.entry.acked = true;
      hit.entry.payload = null;
      const result = {
        ok: body?.ok !== false,
        state: body?.state ?? null,
        error: typeof body?.error === "string" ? body.error : null,
      };
      entries.delete(hit.nonce);
      completedAcks.set(hit.nonce, { result, expiresAt: Date.now() + 20_000 });
      hit.entry.ackResolve(result);
      return sendControlJson(res, 200, { ok: true }, allowedOrigin);
    }

    const waitMatch = /^\/api\/canvas-control\/([a-f0-9]{16,128})\/wait$/i.exec(url.pathname);
    if (waitMatch && method === "GET") {
      const done = findCompletedAck(waitMatch[1]);
      if (done) {
        return sendControlJson(res, done.result.ok ? 200 : 500, done.result, allowedOrigin);
      }
      const hit = findEntry(waitMatch[1]);
      if (!hit) {
        return sendControlJson(
          res,
          404,
          { ok: false, error: "Unknown or expired control nonce." },
          allowedOrigin,
        );
      }
      const rawTimeout = Number(url.searchParams.get("timeoutMs") || 12_000);
      const timeoutMs = Math.max(
        500,
        Math.min(30_000, Number.isFinite(rawTimeout) ? rawTimeout : 12_000),
      );
      let settled = false;
      const onReqClose = () => {
        settled = true;
      };
      req.once("close", onReqClose);
      try {
        const result = await Promise.race([
          hit.entry.ackPromise,
          new Promise((_, reject) => {
            const t = setTimeout(
              () => reject(new Error("Timed out waiting for Canvas control ack.")),
              timeoutMs,
            );
            t.unref?.();
          }),
        ]);
        if (!settled && !res.writableEnded) {
          sendControlJson(res, result.ok ? 200 : 500, result, allowedOrigin);
        }
      } catch (err) {
        if (!settled && !res.writableEnded) {
          sendControlJson(
            res,
            504,
            {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            allowedOrigin,
          );
        }
      } finally {
        req.removeListener("close", onReqClose);
      }
      return;
    }

    return sendControlJson(res, 404, { ok: false, error: "Not found" }, allowedOrigin);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  const registerHandoff = (payload, { ttlMs = 60_000 } = {}) => {
    if (closed) throw new Error("Canvas control server is closed.");
    prune();
    const nonce = randomBytes(24).toString("hex");
    let ackResolve;
    let ackReject;
    const ackPromise = new Promise((resolve, reject) => {
      ackResolve = resolve;
      ackReject = reject;
    });
    // Prevent unhandled rejection when a handoff expires or server closes before anyone awaits it.
    ackPromise.catch(() => {});
    const entry = {
      payload: payload && typeof payload === "object" ? { ...payload } : {},
      consumed: false,
      acked: false,
      ackPromise,
      ackResolve,
      ackReject,
      expiresAt: Date.now() + ttlMs,
    };
    entries.set(nonce, entry);
    return {
      port,
      nonce,
      urlForScheme: (scheme) =>
        `${String(scheme || "app").toLowerCase()}://__canvas/control?port=${port}&nonce=${nonce}`,
      isConsumed: () => entry.consumed,
      isAcked: () => entry.acked,
      waitForAck: (timeoutMs = 12_000, signal = null) => {
        const done = findCompletedAck(nonce);
        if (done) return Promise.resolve(done.result);
        return new Promise((resolve, reject) => {
          let finished = false;
          const finish = (fn, val) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            fn(val);
          };
          const onAbort = () => finish(reject, new Error("Canvas control wait aborted."));
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
          const timer = setTimeout(
            () => finish(reject, new Error("Timed out waiting for Canvas control ack.")),
            timeoutMs,
          );
          timer.unref?.();
          ackPromise.then(
            (val) => finish(resolve, val),
            (err) => finish(reject, err),
          );
        });
      },
    };
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    for (const entry of entries.values()) {
      entry.payload = null;
      if (!entry.acked) entry.ackReject(new Error("Canvas control server closed."));
    }
    entries.clear();
    completedAcks.clear();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
  };

  return {
    port,
    registerHandoff,
    close,
  };
}

/**
 * Generates the single-launch `one/test` batch script.
 * Launches the macOS `.app` ONCE and transitions `(session, theme, route)` in-process via
 * single-use loopback `/api/canvas-control/<nonce>` deep links + `/wait` ack synchronization.
 * Zero tokens ever touch disk, argv, env vars, or deep-link URLs.
 */
export function buildSingleLaunchMacosTestScript({
  runnable,
  handoffs,
  appPath,
  effectiveScheme,
  controlPort,
  testPrefix,
  stderrMarkerPrefix,
  postAuthSettleMs = 400,
}) {
  const first = runnable[0];
  const firstHandoff = handoffs[0] ?? null;
  const initialRoute = firstHandoff ? "/" : first.cleanRoute;
  const initialTheme = first.job.theme;
  const effectivePostAuthSettleMs =
    Number.isFinite(Number(postAuthSettleMs)) && Number(postAuthSettleMs) > 0
      ? Math.trunc(Number(postAuthSettleMs))
      : 0;
  const lines = [
    'import { execFileSync } from "node:child_process";',
    'import { open, test } from "one/test";',
    "",
    `async function deliverCanvasControl(url: string, nonce: string) {`,
    `  execFileSync("open", ["-g", "-a", ${JSON.stringify(appPath)}, url], { stdio: "ignore" });`,
    `  const res = await fetch(\`http://127.0.0.1:${controlPort}/api/canvas-control/\${nonce}/wait?timeoutMs=12000\`);`,
    `  if (!res.ok) {`,
    `    const detail = await res.text().catch(() => "");`,
    `    throw new Error(\`Canvas control handoff failed (HTTP \${res.status}): \${detail}\`);`,
    `  }`,
    `}`,
    "",
    `test("canvas-batch", async () => {`,
    `  const app = await open({ path: ${JSON.stringify(initialRoute)}, appearance: ${JSON.stringify(initialTheme)} });`,
  ];

  let prevSessionId = null;
  for (let idx = 0; idx < runnable.length; idx++) {
    const { job } = runnable[idx];
    const handoff = handoffs[idx] ?? null;
    const shotName = `${testPrefix}-${idx}`;
    lines.push(`  process.stderr.write(${JSON.stringify(`\n${stderrMarkerPrefix}${idx}__\n`)});`);
    if (handoff) {
      const controlUrl = handoff.urlForScheme(effectiveScheme);
      lines.push(
        `  await deliverCanvasControl(${JSON.stringify(controlUrl)}, ${JSON.stringify(handoff.nonce)});`,
      );
    }
    const transitioningToSignedIn =
      job?.sessionId === SIGNED_IN_SESSION_ID && prevSessionId !== SIGNED_IN_SESSION_ID;
    if (transitioningToSignedIn && effectivePostAuthSettleMs > 0) {
      lines.push(`  await new Promise((r) => setTimeout(r, ${effectivePostAuthSettleMs}));`);
    }
    prevSessionId = job?.sessionId ?? null;
    lines.push(
      `  await app.clock.settle({ timeoutMs: 4000 }).catch(() => app.clock.advance(250));`,
    );
    lines.push(`  await app.screenshot(${JSON.stringify(shotName)});`);
  }

  lines.push("});");
  lines.push("");
  return lines.join("\n");
}

/**
 * Fallback multi-launch `one/test` script used when the Canvas dev bridge is unavailable
 * (non-dev Convex deployment or no custom URL scheme in `disposabl.json`).
 */
export function buildMultiLaunchMacosTestScript({ runnable, testPrefix, stderrMarkerPrefix }) {
  const lines = [
    'import { open, test } from "one/test";',
    "",
    ...runnable.map(({ job, cleanRoute }, idx) => {
      const testName = `job-${idx}`;
      const shotName = `${testPrefix}-${idx}`;
      return [
        `test(${JSON.stringify(testName)}, async () => {`,
        `  process.stderr.write(${JSON.stringify(`\n${stderrMarkerPrefix}${idx}__\n`)});`,
        `  const app = await open({ path: ${JSON.stringify(cleanRoute)}, appearance: ${JSON.stringify(job.theme)} });`,
        `  await app.clock.settle({ timeoutMs: 5000 }).catch(() => app.clock.advance(400));`,
        `  await app.screenshot(${JSON.stringify(shotName)});`,
        `});`,
      ].join("\n");
    }),
    "",
  ];
  return lines.join("\n");
}

/**
 * Default macOS Canvas driver built on `one/test`.
 */
export function createOneTestMacosDriver({
  appDir,
  paths,
  appPath,
  scheme,
  canvasDev = false,
  oneBin = null,
  env = process.env,
  runCommand = null,
  postAuthSettleMs = 400,
  spawnCommandWithCapture,
  parseOneTestJsonOutput,
  extractMacosJobRuntimeErrors,
}) {
  const effectiveScheme = scheme
    ? canvasDev
      ? `${scheme.toLowerCase()}-canvas`
      : scheme.toLowerCase()
    : null;
  const runBatch = async ({ runnable, tokens = null, warnings = [], signal = null }) => {
    if (!runnable.length || signal?.aborted) return [];
    const canUseWarmControl = Boolean(canvasDev && effectiveScheme);
    const activeRunnable = canUseWarmControl
      ? runnable
      : runnable.filter(({ job, cleanRoute }) => {
          if (job.sessionId === SIGNED_IN_SESSION_ID) {
            warnings.push(
              `Skipped macOS signed-in capture for ${cleanRoute}: requires Canvas dev bridge and "scheme" in disposabl.json.`,
            );
            return false;
          }
          return true;
        });
    if (!activeRunnable.length) return [];

    const runId = randomBytes(4).toString("hex");
    const testPrefix = `canvas-macos-${runId}`;
    const stderrMarkerPrefix = `__CANVAS_MACOS_JOB_${runId}_`;
    const tmpTestFile = join(paths.appRoot, `.${testPrefix}-${process.pid}.one.test.ts`);
    const capturesDir = join(appDir, ".one", "captures", "macos");

    let controlServer = null;
    const handoffs = new Array(activeRunnable.length).fill(null);
    let script;
    if (canUseWarmControl) {
      controlServer = await createCanvasControlServer();
      // Always deliver a control handoff (including job 0) when Canvas dev bridge is active
      // so explicit theme, session, and route always override any persisted macOS state.
      for (let idx = 0; idx < activeRunnable.length; idx++) {
        const { job, cleanRoute } = activeRunnable[idx];
        handoffs[idx] = controlServer.registerHandoff(
          {
            sessionId: job.sessionId,
            tokens: job.sessionId === SIGNED_IN_SESSION_ID ? tokens : null,
            theme: job.theme,
            route: cleanRoute,
          },
          { ttlMs: Math.max(60_000, activeRunnable.length * 15_000) },
        );
      }
      script = buildSingleLaunchMacosTestScript({
        runnable: activeRunnable,
        handoffs,
        appPath,
        effectiveScheme,
        controlPort: controlServer.port,
        testPrefix,
        stderrMarkerPrefix,
        postAuthSettleMs,
      });
    } else {
      script = buildMultiLaunchMacosTestScript({
        runnable: activeRunnable,
        testPrefix,
        stderrMarkerPrefix,
      });
    }
    writeFileSync(tmpTestFile, script, "utf8");

    const createdCaptureFiles = new Set();
    const outputs = [];
    try {
      const args = [
        "test",
        tmpTestFile,
        "--root",
        appDir,
        "--target",
        "macos",
        "--app",
        appPath,
        ...(effectiveScheme ? ["--scheme", effectiveScheme] : []),
        "--json",
      ];
      const timeoutMs = Math.max(
        45_000,
        canUseWarmControl ? 25_000 + activeRunnable.length * 8_000 : activeRunnable.length * 15_000,
      );
      const res =
        typeof runCommand === "function"
          ? await runCommand({
              kind: "test",
              bin: oneBin || "one",
              args,
              cwd: appDir,
              env,
              appPath,
              testFile: tmpTestFile,
              jobs: activeRunnable,
              testPrefix,
              stderrMarkerPrefix,
              capturesDir,
              warmControl: canUseWarmControl,
              controlPort: controlServer?.port ?? null,
              handoffs: handoffs.map((h) =>
                h
                  ? { nonce: h.nonce, port: h.port, url: h.urlForScheme(effectiveScheme || "app") }
                  : null,
              ),
              signal,
            })
          : await spawnCommandWithCapture(oneBin, args, {
              cwd: appDir,
              env,
              timeoutMs,
              signal,
            });

      if (res?.aborted || signal?.aborted) return outputs;
      if (res?.timedOut) {
        warnings.push("Timed out capturing macOS screenshots.");
        return outputs;
      }

      const parsed = parseOneTestJsonOutput(res?.stdout || "");
      if (!parsed) {
        const detail = `${res?.stderr || ""}\n${res?.stdout || ""}`
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-4)
          .join(" | ")
          .slice(0, 320);
        warnings.push(`macOS screenshot capture failed${detail ? `: ${detail}` : "."}`);
        return outputs;
      }

      const jobRuntimeErrors = extractMacosJobRuntimeErrors(
        res?.stderr || "",
        activeRunnable.length,
        stderrMarkerPrefix,
      );
      const byName = new Map();
      const allReportedCaptures = [];
      for (const t of parsed.tests) {
        if (t && typeof t.name === "string") byName.set(t.name, t);
        if (Array.isArray(t?.captures)) {
          for (const cap of t.captures) {
            if (typeof cap === "string") allReportedCaptures.push(cap);
          }
        }
      }
      const batchTest = byName.get("canvas-batch") ?? parsed.tests[0] ?? null;

      for (let idx = 0; idx < activeRunnable.length; idx++) {
        if (signal?.aborted) break;
        const { job, cleanRoute } = activeRunnable[idx];
        const expectedName = `${testPrefix}-${idx}.png`;
        const expectedFile = join(capturesDir, expectedName);
        const perJobTest = byName.get(`job-${idx}`);
        const matchedReported =
          (Array.isArray(perJobTest?.captures) && typeof perJobTest.captures[0] === "string"
            ? perJobTest.captures[0]
            : null) ||
          allReportedCaptures.find((p) => basename(p) === expectedName) ||
          (Array.isArray(batchTest?.captures) && typeof batchTest.captures[idx] === "string"
            ? batchTest.captures[idx]
            : null);
        const capturePath =
          matchedReported && existsSync(matchedReported)
            ? matchedReported
            : existsSync(expectedFile)
              ? expectedFile
              : null;
        if (capturePath) createdCaptureFiles.add(capturePath);
        if (!capturePath) {
          const errSource = perJobTest?.error || batchTest?.error;
          const errLine =
            typeof errSource === "string"
              ? errSource.split(/\r?\n/)[0].trim().slice(0, 220)
              : "No screenshot captured";
          warnings.push(`macOS capture failed for ${cleanRoute} (${job.variantKey}): ${errLine}`);
          continue;
        }
        const png = readFileSync(capturePath);
        if (png.byteLength < 100) {
          warnings.push(
            `macOS capture returned an empty PNG for ${cleanRoute} (${job.variantKey}).`,
          );
          continue;
        }
        outputs.push({
          job,
          cleanRoute,
          png,
          nodes: null,
          runtimeError: jobRuntimeErrors[idx] ?? null,
        });
      }
    } finally {
      await controlServer?.close().catch(() => {});
      rmSync(tmpTestFile, { force: true });
      for (const file of createdCaptureFiles) {
        if (basename(file).startsWith(`${testPrefix}-`)) {
          rmSync(file, { force: true });
        }
      }
      if (existsSync(capturesDir)) {
        try {
          for (const name of readdirSync(capturesDir)) {
            if (name.startsWith(`${testPrefix}-`) && name.endsWith(".png")) {
              rmSync(join(capturesDir, name), { force: true });
            }
          }
        } catch {
          /* ignore cleanup errors */
        }
      }
    }
    return outputs;
  };

  return { name: "one-test", runBatch, close: async () => {} };
}

class DirectOneFallbackError extends Error {
  constructor(message) {
    super(message);
    this.name = "DirectOneFallbackError";
  }
}

function isUnhandledSocketResponse(resp) {
  return /^error\s+unhandled\b/i.test(String(resp || "").trim());
}

/**
 * Resolves `<appPath>/Contents/MacOS/<CFBundleExecutable>` from `<appPath>/Contents/Info.plist`.
 * Uses `plutil` on macOS (supporting binary & XML plists) with an XML regex fallback.
 */
export function resolveMacosBundleExecutable(
  appPath,
  { execFileSyncImpl = execFileSync, platform = process.platform } = {},
) {
  if (!appPath || typeof appPath !== "string") return null;
  const plistPath = join(appPath, "Contents", "Info.plist");
  if (!existsSync(plistPath)) return null;
  let execName = "";
  if (platform === "darwin") {
    try {
      execName = String(
        execFileSyncImpl("plutil", ["-extract", "CFBundleExecutable", "raw", plistPath], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 3000,
        }),
      ).trim();
    } catch {
      /* fall through to XML plist parse */
    }
  }
  if (!execName) {
    try {
      const xml = readFileSync(plistPath, "utf8");
      const m = /<key>\s*CFBundleExecutable\s*<\/key>\s*<string>\s*([^<\r\n]+?)\s*<\/string>/.exec(
        xml,
      );
      if (m) execName = m[1].trim();
    } catch {
      return null;
    }
  }
  if (!execName || execName.includes("/") || execName.includes("\\") || execName.includes("..")) {
    return null;
  }
  const full = join(appPath, "Contents", "MacOS", execName);
  return existsSync(full) ? full : null;
}

/**
 * Builds deterministic macOS launch args with explicit `-NSWindow Frame main` so
 * `UserDefaults` window restoration never stretches Retina captures to 3840x1920.
 */
export function buildDirectMacosSpawnArgs(desktopWindowSize = null) {
  const w =
    Number.isInteger(desktopWindowSize?.width) && desktopWindowSize.width > 0
      ? desktopWindowSize.width
      : 1280;
  const h =
    Number.isInteger(desktopWindowSize?.height) && desktopWindowSize.height > 0
      ? desktopWindowSize.height
      : 840;
  return [
    "-ApplePersistenceIgnoreState",
    "YES",
    "-NSQuitAlwaysKeepsWindows",
    "NO",
    "-NSWindow Frame main",
    `100 100 ${w} ${h} 0 0 1920 1050 `,
  ];
}

/**
 * Sends a single newline-delimited command over One's `ONE_TEST_INPUT` Unix domain socket
 * and returns the trimmed response line.
 */
export function sendOneTestSocketCommand(
  sockPath,
  command,
  { timeoutMs = 5000, signal = null } = {},
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("macOS test socket command aborted."));
      return;
    }
    const socket = net.createConnection(sockPath);
    socket.setEncoding("utf8");
    let buf = "";
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      if (err) reject(err);
      else resolve(val);
    };
    const onAbort = () => finish(new Error("macOS test socket command aborted."));
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(
      () => finish(new Error(`Timed out waiting for macOS test socket response (${command}).`)),
      timeoutMs,
    );
    timer.unref?.();

    socket.once("error", (err) => finish(err));
    socket.once("connect", () => {
      socket.write(`${command}\n`);
    });
    socket.on("data", (chunk) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl >= 0) {
        finish(null, buf.slice(0, nl).trim());
      }
    });
    socket.once("end", () => {
      if (!settled) {
        finish(new Error("The macOS app closed its ONE_TEST_INPUT socket unexpectedly."));
      }
    });
  });
}

/**
 * Primary direct `ONE_TEST_INPUT` Unix-socket macOS Canvas driver.
 * Spawns `<appPath>/Contents/MacOS/<CFBundleExecutable>` directly (zero `xcrun swiftc`,
 * zero Accessibility/Screen-Recording permission prompts, zero focus stealing, exact 2x Retina
 * sizing via `-NSWindow Frame main`, and `PEACH_NO_KEYCHAIN_PROMPT=1`).
 * Falls back cleanly to `OneTestMacosDriver` if the socket fails to connect or returns
 * `error unhandled` on older One runtimes.
 */
export function createDirectOneMacosDriver(opts) {
  const {
    appPath,
    scheme,
    canvasDev = false,
    desktopWindowSize = null,
    env = process.env,
    paths,
    spawnApp = null,
    openUrl = null,
    sendSocketCommand = sendOneTestSocketCommand,
    socketReadyTimeoutMs = 15_000,
    settleTimeoutMs = 4000,
    postAuthSettleMs = 400,
  } = opts;
  const effectivePostAuthSettleMs =
    Number.isFinite(Number(postAuthSettleMs)) && Number(postAuthSettleMs) > 0
      ? Math.trunc(Number(postAuthSettleMs))
      : 0;

  const effectiveScheme = scheme
    ? canvasDev
      ? `${scheme.toLowerCase()}-canvas`
      : scheme.toLowerCase()
    : null;
  const activeChildren = new Set();
  const tempFiles = new Set();
  let activeControl = null;

  const openBackgroundUrl = async (url, signal = null) => {
    if (signal?.aborted) throw new Error("macOS deep-link open aborted.");
    if (typeof openUrl === "function") {
      await openUrl({ appPath, url, args: ["-g", "-a", appPath, url], signal });
      return;
    }
    await execFileAsync("open", ["-g", "-a", appPath, url], { timeout: 10_000 });
  };

  const cleanupTempFile = (filePath) => {
    if (!filePath) return;
    tempFiles.delete(filePath);
    try {
      rmSync(filePath, { force: true });
    } catch {
      /* ignore */
    }
  };

  const stopChild = async (child) => {
    if (!child) return;
    activeChildren.delete(child);
    if (typeof child.stop === "function") {
      await Promise.resolve(child.stop()).catch(() => {});
      return;
    }
    if (child.exitCode !== null) return;
    const exited = new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      t.unref?.();
      child.once?.("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
    killProcessGroup(child, 1200);
    await exited;
  };

  const spawnDirectSession = ({ execPath, theme, sockPath, signal }) => {
    const args = buildDirectMacosSpawnArgs(desktopWindowSize);
    const spawnEnv = {
      ...env,
      ONE_TEST_INPUT: sockPath,
      ONE_TEST_APPEARANCE: theme,
      PEACH_NO_KEYCHAIN_PROMPT: "1",
    };
    let stderr = "";
    let exited = false;
    let exitCode = null;
    let spawnErr = null;

    const child =
      typeof spawnApp === "function"
        ? spawnApp({ execPath, args, env: spawnEnv, sockPath, theme, signal })
        : spawn(execPath, args, {
            detached: process.platform !== "win32",
            stdio: ["ignore", "ignore", "pipe"],
            env: spawnEnv,
            windowsHide: true,
          });

    child?.once?.("error", (err) => {
      spawnErr = err;
      exited = true;
    });
    child?.once?.("exit", (code) => {
      exited = true;
      exitCode = code ?? 1;
    });
    child?.stderr?.on?.("data", (d) => {
      stderr = (stderr + String(d)).slice(-64 * 1024);
    });

    activeChildren.add(child);
    tempFiles.add(sockPath);

    return {
      child,
      sockPath,
      getStderr: () => stderr,
      consumeStderr: () => {
        const out = stderr;
        stderr = "";
        return out;
      },
      hasExited: () => exited || (child && child.exitCode !== null),
      getExitCode: () => exitCode ?? child?.exitCode ?? null,
      getSpawnError: () => spawnErr,
    };
  };

  const waitForSocketReady = async (sess, signal) => {
    const deadline = Date.now() + socketReadyTimeoutMs;
    let lastErr = null;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("macOS capture aborted.");
      if (sess.getSpawnError()) {
        throw new DirectOneFallbackError(
          `Failed spawning macOS app: ${sess.getSpawnError().message}`,
        );
      }
      if (sess.hasExited()) {
        throw new DirectOneFallbackError(
          `macOS app exited (${sess.getExitCode() ?? "unknown"}) before ONE_TEST_INPUT socket became ready`,
        );
      }
      try {
        const resp = await sendSocketCommand(sess.sockPath, "unsettled", {
          timeoutMs: 2500,
          signal,
        });
        if (isUnhandledSocketResponse(resp)) {
          throw new DirectOneFallbackError(`ONE_TEST_INPUT returned "${resp}"`);
        }
        return resp;
      } catch (err) {
        if (err instanceof DirectOneFallbackError) throw err;
        if (signal?.aborted) throw new Error("macOS capture aborted.");
        lastErr = err;
        await new Promise((r) => setTimeout(r, 40));
      }
    }
    throw new DirectOneFallbackError(
      `ONE_TEST_INPUT socket did not become ready within ${socketReadyTimeoutMs}ms${lastErr ? ` (${lastErr.message})` : ""}`,
    );
  };

  const waitForSettle = async (sockPath, signal) => {
    const deadline = Date.now() + settleTimeoutMs;
    let consecutiveClear = 0;
    while (consecutiveClear < 2 && Date.now() < deadline) {
      if (signal?.aborted) return;
      const resp = await sendSocketCommand(sockPath, "unsettled", {
        timeoutMs: 3000,
        signal,
      });
      if (isUnhandledSocketResponse(resp)) {
        throw new DirectOneFallbackError(`ONE_TEST_INPUT returned "${resp}"`);
      }
      consecutiveClear = resp ? 0 : consecutiveClear + 1;
      if (consecutiveClear < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 16));
      }
    }
  };

  const captureShot = async (sockPath, tmpPng, signal) => {
    tempFiles.add(tmpPng);
    const resp = await sendSocketCommand(sockPath, `screenshot ${tmpPng}`, {
      timeoutMs: 8000,
      signal,
    });
    if (isUnhandledSocketResponse(resp)) {
      throw new DirectOneFallbackError(`ONE_TEST_INPUT screenshot returned "${resp}"`);
    }
    if (resp !== "ok") {
      throw new Error(`macOS socket screenshot failed: ${resp || "empty response"}`);
    }
    if (!existsSync(tmpPng)) {
      throw new Error("macOS socket screenshot reported ok but wrote no PNG file.");
    }
    const png = readFileSync(tmpPng);
    if (png.byteLength < 100) {
      throw new Error("macOS socket screenshot returned an empty PNG.");
    }
    return png;
  };

  const close = async () => {
    const children = [...activeChildren];
    activeChildren.clear();
    await Promise.allSettled(children.map((c) => stopChild(c)));
    await activeControl?.close().catch(() => {});
    activeControl = null;
    for (const f of [...tempFiles]) cleanupTempFile(f);
  };

  const extractStderrError = (rawStderr) => {
    if (!rawStderr) return null;
    if (typeof opts.extractMacosJobRuntimeErrors === "function") {
      return opts.extractMacosJobRuntimeErrors(rawStderr, 1)?.[0] ?? null;
    }
    return null;
  };

  const runBatch = async ({
    runnable,
    tokens = null,
    warnings = [],
    signal = null,
    onItemCaptured = null,
  }) => {
    if (!runnable.length || signal?.aborted) return [];
    const execPath =
      typeof spawnApp === "function"
        ? join(appPath, "Contents", "MacOS", "App")
        : resolveMacosBundleExecutable(appPath);
    if (!execPath) {
      warnings.push(
        "Direct macOS capture could not resolve CFBundleExecutable; falling back to one/test driver.",
      );
      const fallback = createOneTestMacosDriver(opts);
      try {
        return await fallback.runBatch({ runnable, tokens, warnings, signal });
      } finally {
        await fallback.close().catch(() => {});
      }
    }

    const canUseWarmControl = Boolean(canvasDev && effectiveScheme);
    const activeRunnable = canUseWarmControl
      ? runnable
      : runnable.filter(({ job, cleanRoute }) => {
          if (job.sessionId === SIGNED_IN_SESSION_ID) {
            warnings.push(
              `Skipped macOS signed-in capture for ${cleanRoute}: requires Canvas dev bridge and "scheme" in disposabl.json.`,
            );
            return false;
          }
          return true;
        });
    if (!activeRunnable.length) return [];

    const runId = randomBytes(4).toString("hex");
    const outputs = [];
    const capturedSet = new Set();
    const fallbackEntries = [];
    const fallbackReasons = [];
    const onAbort = () => {
      void close().catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const needsDeepLink = activeRunnable.some(
      ({ job, cleanRoute }) => job.sessionId === SIGNED_IN_SESSION_ID || cleanRoute !== "/",
    );

    // A warm bridge can change theme and session in place. Without it, only
    // independent root captures can run concurrently (open -g targets a single app).
    const groups = new Map();
    for (const entry of activeRunnable) {
      const theme =
        (canUseWarmControl ? activeRunnable[0] : entry).job.theme === "light" ? "light" : "dark";
      if (!groups.has(theme)) groups.set(theme, []);
      groups.get(theme).push(entry);
    }
    const runSession = async ([theme, themeJobs]) => {
      if (signal?.aborted) return;
      const sockPath = join(tmpdir(), `input-${runId}-${theme}.sock`);
      rmSync(sockPath, { force: true });
      const sess = spawnDirectSession({ execPath, theme, sockPath, signal });
      try {
        await waitForSocketReady(sess, signal);
        let prevSessionId = null;
        for (let idx = 0; idx < themeJobs.length; idx++) {
          if (signal?.aborted) break;
          const entry = themeJobs[idx];
          const { job, cleanRoute } = entry;
          if (idx > 0) sess.consumeStderr();
          const tmpPng = join(paths.appRoot, `.canvas-macos-direct-${runId}-${theme}-${idx}.png`);
          try {
            if (canUseWarmControl) {
              const handoff = activeControl.registerHandoff(
                {
                  sessionId: job.sessionId,
                  tokens: job.sessionId === SIGNED_IN_SESSION_ID ? tokens : null,
                  theme: job.theme,
                  route: cleanRoute,
                },
                { ttlMs: 30_000 },
              );
              const url = handoff.urlForScheme(effectiveScheme);
              await openBackgroundUrl(url, signal);
              const ack = await handoff.waitForAck(12_000, signal);
              if (!ack?.ok) {
                throw new Error(ack?.error || "macOS Canvas control ack reported failure.");
              }
              const transitioningToSignedIn =
                job.sessionId === SIGNED_IN_SESSION_ID && prevSessionId !== SIGNED_IN_SESSION_ID;
              prevSessionId = job.sessionId;
              if (transitioningToSignedIn && effectivePostAuthSettleMs > 0) {
                await new Promise((resolve) => {
                  if (signal?.aborted) return resolve();
                  const onAbort = () => {
                    clearTimeout(timer);
                    resolve();
                  };
                  const timer = setTimeout(() => {
                    signal?.removeEventListener("abort", onAbort);
                    resolve();
                  }, effectivePostAuthSettleMs);
                  signal?.addEventListener("abort", onAbort, { once: true });
                });
              }
            } else if (cleanRoute !== "/" && effectiveScheme) {
              await openBackgroundUrl(`${effectiveScheme}://${cleanRoute}`, signal);
              await new Promise((r) => setTimeout(r, 150));
            }
            if (signal?.aborted) break;
            await waitForSettle(sockPath, signal).catch((err) => {
              if (err instanceof DirectOneFallbackError) throw err;
            });
            if (signal?.aborted) break;
            const png = await captureShot(sockPath, tmpPng, signal);
            const runtimeError = extractStderrError(sess.consumeStderr());
            const capturedItem = {
              job,
              cleanRoute,
              png,
              nodes: null,
              runtimeError,
            };
            capturedSet.add(entry);
            onItemCaptured?.(capturedItem);
            outputs.push(capturedItem);
          } catch (err) {
            if (err instanceof DirectOneFallbackError) throw err;
            if (!signal?.aborted) {
              warnings.push(
                `macOS capture failed for ${cleanRoute} (${job.variantKey}): ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          } finally {
            cleanupTempFile(tmpPng);
          }
        }
      } catch (err) {
        if (err instanceof DirectOneFallbackError) {
          fallbackReasons.push(`${theme}: ${err.message}`);
          for (const entry of themeJobs) {
            if (!capturedSet.has(entry)) fallbackEntries.push(entry);
          }
        } else if (!signal?.aborted) {
          warnings.push(
            `macOS capture failed (${theme}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } finally {
        await stopChild(sess.child);
        cleanupTempFile(sockPath);
      }
    };

    try {
      if (canUseWarmControl) activeControl = await createCanvasControlServer();
      if (needsDeepLink || canUseWarmControl) {
        for (const group of groups) await runSession(group);
      } else {
        await Promise.all(Array.from(groups, runSession));
      }

      // Run OneTestMacosDriver fallback for ANY remaining uncaptured jobs (including partial
      // theme failures when one theme captured cleanly and the sibling theme failed!).
      if (fallbackEntries.length > 0 && !signal?.aborted) {
        await close().catch(() => {});
        const reasonSummary = [...new Set(fallbackReasons)].join("; ");
        warnings.push(
          `Direct macOS ONE_TEST_INPUT capture unavailable (${reasonSummary}); falling back to one/test driver.`,
        );
        const fallback = createOneTestMacosDriver(opts);
        try {
          const fbItems = await fallback.runBatch({
            runnable: fallbackEntries,
            tokens,
            warnings,
            signal,
          });
          for (const item of fbItems) {
            onItemCaptured?.(item);
            outputs.push(item);
          }
        } finally {
          await fallback.close().catch(() => {});
        }
      }

      return outputs;
    } catch (err) {
      await close().catch(() => {});
      if (!signal?.aborted) {
        warnings.push(`macOS capture failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return outputs;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      await close().catch(() => {});
    }
  };

  return {
    name: "direct-one",
    runBatch,
    close,
  };
}

export async function createMacosDriver(opts) {
  if (opts.driver === "one-test" || typeof opts.runCommand === "function") {
    return createOneTestMacosDriver(opts);
  }
  if (
    opts.driver === "direct-one" ||
    typeof opts.spawnApp === "function" ||
    resolveMacosBundleExecutable(opts.appPath)
  ) {
    return createDirectOneMacosDriver(opts);
  }
  return createOneTestMacosDriver(opts);
}
