import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { DEFAULT_SESSION_ID, SIGNED_IN_SESSION_ID } from "./store.mjs";

const execFileAsync = promisify(execFile);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const NONCE_RE = /^[a-f0-9]{16,128}$/i;

function timingSafeMatch(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a), "utf8");
  const bb = Buffer.from(String(b), "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function sendControlJson(res, status, data) {
  const buf = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.byteLength,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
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
    prune();
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const method = req.method || "GET";

    const getMatch = /^\/api\/canvas-control\/([a-f0-9]{16,128})$/i.exec(url.pathname);
    if (getMatch && method === "GET") {
      const hit = findEntry(getMatch[1]);
      if (!hit) {
        return sendControlJson(res, 404, { ok: false, error: "Unknown or expired control nonce." });
      }
      if (hit.entry.consumed) {
        return sendControlJson(res, 410, { ok: false, error: "Control nonce already consumed." });
      }
      const payload = hit.entry.payload;
      hit.entry.consumed = true;
      hit.entry.payload = null;
      return sendControlJson(res, 200, payload);
    }

    const ackMatch = /^\/api\/canvas-control\/([a-f0-9]{16,128})\/ack$/i.exec(url.pathname);
    if (ackMatch && method === "POST") {
      const hit = findEntry(ackMatch[1]);
      if (!hit) {
        return sendControlJson(res, 404, { ok: false, error: "Unknown or expired control nonce." });
      }
      if (hit.entry.acked) {
        return sendControlJson(res, 409, { ok: false, error: "Control nonce already acked." });
      }
      let body = {};
      try {
        body = await readControlJsonBody(req);
      } catch (err) {
        return sendControlJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid ack body",
        });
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
      return sendControlJson(res, 200, { ok: true });
    }

    const waitMatch = /^\/api\/canvas-control\/([a-f0-9]{16,128})\/wait$/i.exec(url.pathname);
    if (waitMatch && method === "GET") {
      const done = findCompletedAck(waitMatch[1]);
      if (done) {
        return sendControlJson(res, done.result.ok ? 200 : 500, done.result);
      }
      const hit = findEntry(waitMatch[1]);
      if (!hit) {
        return sendControlJson(res, 404, { ok: false, error: "Unknown or expired control nonce." });
      }
      const rawTimeout = Number(url.searchParams.get("timeoutMs") || 12_000);
      const timeoutMs = Math.max(500, Math.min(30_000, Number.isFinite(rawTimeout) ? rawTimeout : 12_000));
      let settled = false;
      const onReqClose = () => {
        settled = true;
      };
      req.once("close", onReqClose);
      try {
        const result = await Promise.race([
          hit.entry.ackPromise,
          new Promise((_, reject) => {
            const t = setTimeout(() => reject(new Error("Timed out waiting for Canvas control ack.")), timeoutMs);
            t.unref?.();
          }),
        ]);
        if (!settled && !res.writableEnded) {
          sendControlJson(res, result.ok ? 200 : 500, result);
        }
      } catch (err) {
        if (!settled && !res.writableEnded) {
          sendControlJson(res, 504, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        req.removeListener("close", onReqClose);
      }
      return;
    }

    return sendControlJson(res, 404, { ok: false, error: "Not found" });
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
 * Optional `@e2e-dev/core` + `@e2e-dev/desktop/engine` detector.
 * Auto-used ONLY when both packages resolve at runtime AND macOS Accessibility / Screen
 * Recording permissions pass; otherwise callers fall back cleanly to `OneTestMacosDriver`.
 */
export async function probeE2eDesktopDriver({
  appDir = null,
  worktreeRoot = null,
  resolveModule = null,
  checkPermissions = null,
} = {}) {
  const tryLoad = (specifier) => {
    if (typeof resolveModule === "function") return resolveModule(specifier);
    const anchors = [
      ...(appDir ? [join(appDir, "package.json")] : []),
      ...(worktreeRoot ? [join(worktreeRoot, "package.json")] : []),
    ].filter((f) => existsSync(f));
    for (const anchor of anchors) {
      try {
        return createRequire(anchor)(specifier);
      } catch {
        /* next anchor */
      }
    }
    try {
      return createRequire(import.meta.url)(specifier);
    } catch {
      return null;
    }
  };

  const core = tryLoad("@e2e-dev/core");
  const desktopEngine = tryLoad("@e2e-dev/desktop/engine");
  if (!core || !desktopEngine) {
    return { available: false, reason: "optional-packages-absent" };
  }

  try {
    let perms = null;
    if (typeof checkPermissions === "function") {
      perms = await checkPermissions({ core, desktopEngine });
    } else if (typeof desktopEngine.checkPermissions === "function") {
      perms = await desktopEngine.checkPermissions();
    } else if (typeof desktopEngine.hasPermissions === "function") {
      const ok = await desktopEngine.hasPermissions();
      perms = { accessibility: Boolean(ok), screenRecording: Boolean(ok) };
    }
    const ok =
      perms === true ||
      Boolean(
        perms &&
          typeof perms === "object" &&
          perms.accessibility === true &&
          perms.screenRecording === true,
      );
    if (!ok) {
      return { available: false, reason: "macos-permissions-missing" };
    }
    return { available: true, core, desktopEngine };
  } catch {
    return { available: false, reason: "permission-check-failed" };
  }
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
}) {
  const first = runnable[0];
  const firstHandoff = handoffs[0] ?? null;
  const initialRoute = firstHandoff ? "/" : first.cleanRoute;
  const initialTheme = first.job.theme;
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

  for (let idx = 0; idx < runnable.length; idx++) {
    const handoff = handoffs[idx] ?? null;
    const shotName = `${testPrefix}-${idx}`;
    lines.push(
      `  process.stderr.write(${JSON.stringify(`\n${stderrMarkerPrefix}${idx}__\n`)});`,
    );
    if (handoff) {
      const controlUrl = handoff.urlForScheme(effectiveScheme);
      lines.push(
        `  await deliverCanvasControl(${JSON.stringify(controlUrl)}, ${JSON.stringify(handoff.nonce)});`,
      );
    }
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
 * Implements the `MacosDriver` adapter contract (`ensureAppRunning`, `applyState`, `interact`,
 * `screenshot`, `extractNodes`, `close`, plus `runBatch`) using 1 single app launch per batch.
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
  spawnCommandWithCapture,
  parseOneTestJsonOutput,
  extractMacosJobRuntimeErrors,
}) {
  const effectiveScheme = scheme
    ? canvasDev
      ? `${scheme.toLowerCase()}-canvas`
      : scheme.toLowerCase()
    : null;
  let activeControl = null;
  let activeState = { running: false, sessionId: DEFAULT_SESSION_ID, theme: "dark", route: "/" };

  const ensureAppRunning = async ({ initialRoute = "/", initialTheme = "dark" } = {}) => {
    activeState = {
      running: true,
      sessionId: DEFAULT_SESSION_ID,
      theme: initialTheme,
      route: initialRoute,
    };
    return { appPath, scheme: effectiveScheme };
  };

  const applyState = async ({ sessionId = DEFAULT_SESSION_ID, tokens = null, theme, route, signal = null } = {}) => {
    if (!effectiveScheme) {
      throw new Error('Cannot apply macOS Canvas control state without "scheme" in disposabl.json.');
    }
    if (!activeControl) activeControl = await createCanvasControlServer();
    const handoff = activeControl.registerHandoff({
      sessionId,
      tokens: sessionId === SIGNED_IN_SESSION_ID ? tokens : null,
      theme,
      route,
    });
    const url = handoff.urlForScheme(effectiveScheme);
    await execFileAsync("open", ["-g", "-a", appPath, url], { timeout: 10_000 });
    const ack = await handoff.waitForAck(12_000, signal);
    if (!ack?.ok) throw new Error(ack?.error || "macOS Canvas control ack reported failure.");
    activeState = {
      running: true,
      sessionId,
      theme: theme ?? activeState.theme,
      route: route ?? activeState.route,
    };
    return ack;
  };

  const interact = async () => {
    throw new Error(
      "Interactive macOS steps require the optional `@e2e-dev/desktop` driver; default `one-test` driver captures frames only.",
    );
  };

  const screenshot = async () => {
    throw new Error("Use `runBatch` on OneTestMacosDriver to capture macOS frames in one launch.");
  };

  const extractNodes = async () => null;

  const runBatch = async ({
    runnable,
    tokens = null,
    warnings = [],
    signal = null,
  }) => {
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
        canUseWarmControl
          ? 25_000 + activeRunnable.length * 8_000
          : activeRunnable.length * 15_000,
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
                h ? { nonce: h.nonce, port: h.port, url: h.urlForScheme(effectiveScheme || "app") } : null,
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

  const close = async () => {
    await activeControl?.close().catch(() => {});
    activeControl = null;
    activeState.running = false;
  };

  return {
    name: "one-test",
    ensureAppRunning,
    applyState,
    interact,
    screenshot,
    extractNodes,
    runBatch,
    close,
  };
}

/**
 * Optional `@e2e-dev/desktop/engine` warm macOS driver adapter.
 * Keeps the `.app` warm across frames, applies `(session, theme, route)` via the same loopback
 * single-use control server, and captures screenshots + accessibility nodes directly.
 */
export function createE2eDesktopMacosDriver({
  desktopEngine,
  appPath,
  scheme,
  canvasDev = false,
  env = process.env,
}) {
  const effectiveScheme = scheme
    ? canvasDev
      ? `${scheme.toLowerCase()}-canvas`
      : scheme.toLowerCase()
    : null;
  let session = null;
  let controlServer = null;

  const ensureAppRunning = async ({ initialRoute = "/", initialTheme = "dark", signal = null } = {}) => {
    if (signal?.aborted) throw new Error("macOS driver aborted.");
    if (!controlServer) controlServer = await createCanvasControlServer();
    if (!session) {
      const launchFn =
        desktopEngine.launchApp || desktopEngine.launch || desktopEngine.createSession;
      if (typeof launchFn !== "function") {
        throw new Error("@e2e-dev/desktop/engine does not expose a launch/createSession method.");
      }
      session = await launchFn({
        appPath,
        scheme: effectiveScheme,
        route: initialRoute,
        appearance: initialTheme,
        env,
      });
    }
    return session;
  };

  const applyState = async ({ sessionId = DEFAULT_SESSION_ID, tokens = null, theme, route, signal = null } = {}) => {
    if (!effectiveScheme) {
      throw new Error('Cannot apply macOS Canvas control state without "scheme" in disposabl.json.');
    }
    await ensureAppRunning({ initialRoute: route || "/", initialTheme: theme || "dark", signal });
    const handoff = controlServer.registerHandoff({
      sessionId,
      tokens: sessionId === SIGNED_IN_SESSION_ID ? tokens : null,
      theme,
      route,
    });
    const url = handoff.urlForScheme(effectiveScheme);
    if (typeof session?.openUrl === "function") {
      await session.openUrl(url);
    } else {
      await execFileAsync("open", ["-g", "-a", appPath, url], { timeout: 10_000 });
    }
    const ack = await handoff.waitForAck(12_000, signal);
    if (!ack?.ok) throw new Error(ack?.error || "macOS Canvas control ack reported failure.");
    return ack;
  };

  const interact = async ({ steps = [], signal = null } = {}) => {
    if (!session) throw new Error("macOS app session is not running.");
    if (signal?.aborted) throw new Error("macOS interaction aborted.");
    const results = [];
    for (const step of steps) {
      if (signal?.aborted) break;
      if (typeof session.runStep === "function") {
        results.push(await session.runStep(step));
      } else if (typeof session.interact === "function") {
        results.push(await session.interact(step));
      } else {
        throw new Error("@e2e-dev/desktop/engine session does not implement interact/runStep.");
      }
    }
    return results;
  };

  const screenshot = async ({ signal = null } = {}) => {
    if (!session) throw new Error("macOS app session is not running.");
    if (signal?.aborted) throw new Error("macOS screenshot aborted.");
    const out = await session.screenshot();
    return Buffer.isBuffer(out) ? out : Buffer.from(out);
  };

  const extractNodes = async () => {
    if (!session || typeof session.extractNodes !== "function") return null;
    try {
      const nodes = await session.extractNodes();
      return Array.isArray(nodes) ? nodes : null;
    } catch {
      return null;
    }
  };

  const runBatch = async ({ runnable, tokens = null, warnings = [], signal = null }) => {
    if (!runnable.length || signal?.aborted) return [];
    const outputs = [];
    const canUseWarmControl = Boolean(canvasDev && effectiveScheme);
    const closeSessionOnly = async () => {
      const s = session;
      session = null;
      await s?.close?.().catch?.(() => {});
    };
    try {
      if (canUseWarmControl) {
        const first = runnable[0];
        await ensureAppRunning({
          initialRoute: first.job.sessionId === SIGNED_IN_SESSION_ID ? "/" : first.cleanRoute,
          initialTheme: first.job.theme,
          signal,
        });
      }
      for (let idx = 0; idx < runnable.length; idx++) {
        if (signal?.aborted) break;
        const { job, cleanRoute } = runnable[idx];
        try {
          if (canUseWarmControl) {
            await applyState({
              sessionId: job.sessionId,
              tokens: job.sessionId === SIGNED_IN_SESSION_ID ? tokens : null,
              theme: job.theme,
              route: cleanRoute,
              signal,
            });
          } else {
            if (job.sessionId === SIGNED_IN_SESSION_ID) {
              throw new Error(
                "Signed-in macOS Canvas capture requires a dev Convex deployment and configured app scheme.",
              );
            }
            if (session) await closeSessionOnly();
            await ensureAppRunning({
              initialRoute: cleanRoute,
              initialTheme: job.theme,
              signal,
            });
          }
          const png = await screenshot({ signal });
          if (!png || png.byteLength < 100) {
            warnings.push(
              `macOS capture returned an empty PNG for ${cleanRoute} (${job.variantKey}).`,
            );
            continue;
          }
          const nodes = await extractNodes();
          outputs.push({ job, cleanRoute, png, nodes, runtimeError: null });
        } catch (err) {
          warnings.push(
            `macOS capture failed for ${cleanRoute} (${job.variantKey}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      await close();
    }
    return outputs;
  };

  const close = async () => {
    const s = session;
    session = null;
    await s?.close?.().catch?.(() => {});
    await controlServer?.close().catch(() => {});
    controlServer = null;
  };

  return {
    name: "e2e-desktop",
    ensureAppRunning,
    applyState,
    interact,
    screenshot,
    extractNodes,
    runBatch,
    close,
  };
}

export async function createMacosDriver(opts) {
  if (opts.driver !== "one-test" && typeof opts.runCommand !== "function") {
    const probed = await probeE2eDesktopDriver({
      appDir: opts.appDir,
      worktreeRoot: opts.worktreeRoot,
      resolveModule: opts.resolveModule,
      checkPermissions: opts.checkPermissions,
    });
    if (probed.available) {
      return createE2eDesktopMacosDriver({
        core: probed.core,
        desktopEngine: probed.desktopEngine,
        appPath: opts.appPath,
        scheme: opts.scheme,
        canvasDev: opts.canvasDev,
        env: opts.env,
      });
    }
  }
  return createOneTestMacosDriver(opts);
}
