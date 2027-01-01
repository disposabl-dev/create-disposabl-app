import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildConvexAuthStorageState,
  buildMacosApp,
  captureMacosBatch,
  captureSandboxBatch,
  createWarmCaptureRuntime,
  ensureFreshCanvasTokens,
  isSafeForCanvasDevBuild,
  runCanvasSync,
} from "../canvas/capture.mjs";
import {
  buildMultiLaunchMacosTestScript,
  buildSingleLaunchMacosTestScript,
  createCanvasControlServer,
  createE2eDesktopMacosDriver,
  createMacosDriver,
  probeE2eDesktopDriver,
} from "../canvas/macos-driver.mjs";
import {
  buildSyncPlan,
  classifySurfaceForPath,
  clearFingerprintCache,
  fingerprintTree,
} from "../canvas/planner.mjs";
import { createSandboxManager } from "../canvas/sandbox.mjs";
import { startCanvasBoardServer } from "../canvas/server.mjs";
import {
  clearSignedInSession,
  decodeJwtExpMs,
  ensureCanvasDirs,
  extractConvexTokensFromSession,
  readSessionSnapshot,
  resolveCanvasPaths,
  resolveSharedSessionPath,
  saveSignedInSession,
  SIGNED_IN_SESSION_ID,
} from "../canvas/store.mjs";
import { resolveApp } from "../one";
import { setupEmailPasswordAuth } from "../server/auth/setup";

const KIT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadBundledWebAuthModule(nodeEnv: "development" | "production") {
  const appDir = resolve(KIT_DIR, "..", "..", "apps", "app");
  const res = await Bun.build({
    entrypoints: [join(KIT_DIR, "client", "auth", "web.tsx")],
    target: "bun",
    format: "esm",
    minify: nodeEnv === "production",
    plugins: [
      {
        name: "virtual-stubs",
        setup(b) {
          b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, ({ path }) => ({
            path: Bun.resolveSync(path, appDir),
          }));
          b.onResolve({ filter: /^one$/ }, () => ({ path: "one-stub", namespace: "stub" }));
          b.onResolve({ filter: /^one\/values$/ }, () => ({
            path: "one-values-stub",
            namespace: "stub",
          }));
          b.onResolve({ filter: /^convex\/react$/ }, () => ({
            path: "convex-react-stub",
            namespace: "stub",
          }));
          b.onResolve({ filter: /^@convex-dev\/auth\// }, ({ path }) => ({
            path,
            namespace: "auth-stub",
          }));
          b.onLoad({ filter: /^one-stub$/, namespace: "stub" }, () => ({
            contents:
              "export const useRouteValues = () => ({ pathname: { get: () => '/' }, params: { get: () => ({}) } }); export const useSearchParams = () => new URLSearchParams();",
            loader: "js",
          }));
          b.onLoad({ filter: /^one-values-stub$/, namespace: "stub" }, () => ({
            contents:
              "export const useCurrent = (v) => v; export const useDerive = (fn) => fn();",
            loader: "js",
          }));
          b.onLoad({ filter: /^convex-react-stub$/, namespace: "stub" }, () => ({
            contents:
              "export class ConvexReactClient { constructor(url){ this.url = url; } close(){} } export const ConvexProvider = ({ children }) => children; export const useConvexAuth = () => ({ isAuthenticated: false, isLoading: false }); export const useMutation = () => async () => null; export const useQuery = () => undefined;",
            loader: "js",
          }));
          b.onLoad({ filter: /.*/, namespace: "auth-stub" }, () => ({
            contents:
              "export const DEFAULT_MIN_PASSWORD_LENGTH = 8; export class InMemoryStorage { #m = new Map(); getItem(k){ return this.#m.get(k) ?? null; } setItem(k,v){ this.#m.set(k,v); } removeItem(k){ this.#m.delete(k); } } export const JWT_STORAGE_KEY = '__convexAuthJWT'; export const REFRESH_TOKEN_STORAGE_KEY = '__convexAuthRefreshToken'; export const ConvexAuthProvider = ({ children }) => children; export const useAuthActions = () => ({ setSession: async () => {}, signOut: async () => {} }); export const useSignInWithApple = () => ({ signIn: async () => ({ status: 'error' }) }); export const useSignInWithGoogle = () => ({ signIn: async () => ({ status: 'error' }) }); export const useOauth = () => ({ flowError: null });",
            loader: "js",
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify(nodeEnv),
      "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV": "undefined",
    },
  });
  if (!res.success) {
    throw new Error(res.logs.map((l) => l.message).join("\n"));
  }
  const code = await res.outputs[0].text();
  const tmpDir = mkdtempSync(join(tmpdir(), "canvas-web-mod-"));
  const outPath = join(tmpDir, `web-${nodeEnv}.mjs`);
  writeFileSync(outPath, code, "utf8");
  return { code, mod: await import(outPath), cleanup: () => rmSync(tmpDir, { recursive: true, force: true }) };
}

function makeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub: "user_1", exp: expSeconds })).toString(
    "base64url",
  );
  return `${header}.${payload}.sig`;
}

function makeFakePng(width = 1280, height = 840): Buffer {
  const buf = Buffer.alloc(128, 0x11);
  buf[0] = 0x89;
  buf[1] = 0x50;
  buf[2] = 0x4e;
  buf[3] = 0x47;
  buf[4] = 0x0d;
  buf[5] = 0x0a;
  buf[6] = 0x1a;
  buf[7] = 0x0a;
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

describe("Disposabl Canvas all-platform signed-in & multi-layer caching", () => {
  test("cross-worktree relative-path content hashing produces identical fingerprints across paths and mtimes", () => {
    const base = mkdtempSync(join(tmpdir(), "canvas-cross-wt-fp-"));
    try {
      clearFingerprintCache();
      const wt1 = join(base, "worktree-alpha");
      const wt2 = join(base, "worktree-beta");
      for (const wt of [wt1, wt2]) {
        mkdirSync(join(wt, "routes"), { recursive: true });
        mkdirSync(join(wt, "web"), { recursive: true });
        mkdirSync(join(wt, "macos"), { recursive: true });
        writeFileSync(
          join(wt, "disposabl.json"),
          JSON.stringify({ name: "Demo", scheme: "demo", platforms: ["web", "ios", "android", "macos"] }),
        );
        writeFileSync(join(wt, "routes", "index.tsx"), "export default () => 'home';\n");
        writeFileSync(join(wt, "web", "landing.web.tsx"), "export default () => 'web';\n");
        writeFileSync(join(wt, "routes", "sheet.ios.tsx"), "export default () => 'ios';\n");
        writeFileSync(join(wt, "routes", "panel.macos.tsx"), "export default () => 'mac';\n");
      }
      // Skew mtimes by 1 hour on wt2
      const oldTime = new Date(Date.now() - 3_600_000);
      utimesSync(join(wt2, "routes", "index.tsx"), oldTime, oldTime);
      utimesSync(join(wt2, "web", "landing.web.tsx"), oldTime, oldTime);

      const p1 = buildSyncPlan(wt1, { platform: "darwin", arch: "arm64" });
      const p2 = buildSyncPlan(wt2, { platform: "darwin", arch: "arm64" });
      expect(p1.appFingerprint).toBe(p2.appFingerprint);
      expect(p1.webFingerprint).toBe(p2.webFingerprint);
      expect(p1.mobileFingerprint).toBe(p2.mobileFingerprint);
      expect(p1.macosFingerprint).toBe(p2.macosFingerprint);
      expect(p1.jobs.map((j) => j.inputHash)).toEqual(p2.jobs.map((j) => j.inputHash));

      // Direct fingerprintTree uses relative paths when worktreeRoot is supplied
      const h1 = fingerprintTree([join(wt1, "routes")], wt1);
      const h2 = fingerprintTree([join(wt2, "routes")], wt2);
      expect(h1).toBe(h2);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("surface-scoped fingerprints isolate web, mobile, and macOS edits", () => {
    expect(classifySurfaceForPath("apps/app/web/hero.tsx")).toEqual({
      web: true,
      mobile: false,
      macos: false,
    });
    expect(classifySurfaceForPath("apps/app/routes/home.web.tsx")).toEqual({
      web: true,
      mobile: false,
      macos: false,
    });
    expect(classifySurfaceForPath("apps/app/routes/sheet.ios.tsx")).toEqual({
      web: false,
      mobile: true,
      macos: false,
    });
    expect(classifySurfaceForPath("apps/app/routes/sheet.android.tsx")).toEqual({
      web: false,
      mobile: true,
      macos: false,
    });
    expect(classifySurfaceForPath("apps/app/routes/shared.native.tsx")).toEqual({
      web: false,
      mobile: true,
      macos: true,
    });
    expect(classifySurfaceForPath("apps/app/_desktop.ts")).toEqual({
      web: false,
      mobile: false,
      macos: true,
    });
    expect(classifySurfaceForPath("apps/app/components/Sidebar.macos.tsx")).toEqual({
      web: false,
      mobile: false,
      macos: true,
    });
    expect(classifySurfaceForPath("apps/app/routes/index.tsx")).toEqual({
      web: true,
      mobile: true,
      macos: true,
    });

    const dir = mkdtempSync(join(tmpdir(), "canvas-surface-fp-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      mkdirSync(join(dir, "web"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "Surf", scheme: "surf", platforms: ["web", "ios", "macos"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => 'v1';\n");
      writeFileSync(join(dir, "web", "promo.web.tsx"), "export default () => 'w1';\n");
      writeFileSync(join(dir, "routes", "tab.ios.tsx"), "export default () => 'm1';\n");
      writeFileSync(join(dir, "_desktop.ts"), "export default { main: { size: [1200, 800] } };\n");

      const base = buildSyncPlan(dir, { platform: "darwin", arch: "arm64" });

      // Web-only edit changes ONLY webFingerprint
      writeFileSync(join(dir, "web", "promo.web.tsx"), "export default () => 'w2-changed';\n");
      const afterWeb = buildSyncPlan(dir, { platform: "darwin", arch: "arm64" });
      expect(afterWeb.webFingerprint).not.toBe(base.webFingerprint);
      expect(afterWeb.mobileFingerprint).toBe(base.mobileFingerprint);
      expect(afterWeb.macosFingerprint).toBe(base.macosFingerprint);

      // Mobile-only edit changes ONLY mobileFingerprint
      writeFileSync(join(dir, "routes", "tab.ios.tsx"), "export default () => 'm2-changed';\n");
      const afterMob = buildSyncPlan(dir, { platform: "darwin", arch: "arm64" });
      expect(afterMob.webFingerprint).toBe(afterWeb.webFingerprint);
      expect(afterMob.mobileFingerprint).not.toBe(afterWeb.mobileFingerprint);
      expect(afterMob.macosFingerprint).toBe(afterWeb.macosFingerprint);

      // macOS-only edit changes ONLY macosFingerprint
      writeFileSync(join(dir, "_desktop.ts"), "export default { main: { size: [1280, 840] } };\n");
      const afterMac = buildSyncPlan(dir, { platform: "darwin", arch: "arm64" });
      expect(afterMac.webFingerprint).toBe(afterMob.webFingerprint);
      expect(afterMac.mobileFingerprint).toBe(afterMob.mobileFingerprint);
      expect(afterMac.macosFingerprint).not.toBe(afterMob.macosFingerprint);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("shared cross-worktree session cache, JWT exp decoding, and zero-race ensureFreshCanvasTokens broker", async () => {
    const base = mkdtempSync(join(tmpdir(), "canvas-token-broker-"));
    try {
      // Create a real git repo with a linked worktree to verify shared <git-common-dir> session cache
      const mainRepo = join(base, "repo");
      const linkedWt = join(base, "wt-feature");
      mkdirSync(join(mainRepo, "packages", "backend", "convex"), { recursive: true });
      writeFileSync(
        join(mainRepo, "disposabl.json"),
        JSON.stringify({ name: "BrokerApp", scheme: "broker", platforms: ["web", "macos"] }),
      );
      writeFileSync(join(mainRepo, "README.md"), "init\n");
      execFileSync("git", ["init", "-b", "main"], { cwd: mainRepo, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], {
        cwd: mainRepo,
        stdio: "ignore",
      });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: mainRepo, stdio: "ignore" });
      execFileSync("git", ["add", "."], { cwd: mainRepo, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: mainRepo, stdio: "ignore" });
      execFileSync("git", ["worktree", "add", linkedWt, "-b", "feature"], {
        cwd: mainRepo,
        stdio: "ignore",
      });

      const convexUrl = "https://demo-broker-123.convex.cloud";
      const env = {
        CONVEX_DEPLOYMENT: "dev:demo-broker-123",
        VITE_CONVEX_URL: convexUrl,
      };
      const pathsMain = resolveCanvasPaths("broker-app", mainRepo);
      const pathsWt = resolveCanvasPaths("broker-app", linkedWt);
      expect(resolveSharedSessionPath(pathsMain, convexUrl)).toBe(
        resolveSharedSessionPath(pathsWt, convexUrl),
      );
      expect(resolveSharedSessionPath(pathsMain, convexUrl)).toContain("disposabl-canvas");

      const now = Date.now();
      const freshAccess = makeJwt(Math.floor((now + 4 * 3600 * 1000) / 1000));
      const freshRefresh = "refresh-token-v1";
      const refreshExp = now + 24 * 3600 * 1000;
      const st = buildConvexAuthStorageState("http://127.0.0.1:3000", convexUrl, {
        accessToken: freshAccess,
        refreshToken: freshRefresh,
      });
      saveSignedInSession(pathsMain, st, {
        source: "convex-mint",
        userId: "user_shared_1",
        email: "canvas-shared@canvas.disposabl.local",
        convexUrl,
        refreshTokenExpiresAt: refreshExp,
      });

      // Permissions are 0o600 on shared session file
      const sharedFile = resolveSharedSessionPath(pathsMain, convexUrl);
      expect(existsSync(sharedFile)).toBe(true);
      expect(statSync(sharedFile).mode & 0o777).toBe(0o600);

      // Linked worktree reads the exact same session with decoded accessTokenExpiresAt
      const wtSnap = readSessionSnapshot(pathsWt, SIGNED_IN_SESSION_ID, { convexUrl, now });
      expect(wtSnap.hasSession).toBe(true);
      expect(wtSnap.meta?.accessTokenExpiresAt).toBe(decodeJwtExpMs(freshAccess));
      expect(extractConvexTokensFromSession(wtSnap, convexUrl)).toMatchObject({
        accessToken: freshAccess,
        refreshToken: freshRefresh,
      });

      // 1. Fresh cache hit (> 5m remaining): 0 network calls, 0 CLI calls
      let httpCalls = 0;
      let cliCalls = 0;
      const hitRes = await ensureFreshCanvasTokens(pathsWt, convexUrl, {
        env,
        now,
        fetchImpl: async () => {
          httpCalls += 1;
          throw new Error("should not fetch on fresh cache hit");
        },
        runCommand: async () => {
          cliCalls += 1;
          throw new Error("should not spawn CLI on fresh cache hit");
        },
      });
      expect(hitRes.ok).toBe(true);
      expect(hitRes.source).toBe("cache");
      expect(hitRes.tokens?.accessToken).toBe(freshAccess);
      expect(httpCalls).toBe(0);
      expect(cliCalls).toBe(0);

      // 2. Near-expiry (<= 5m remaining) with 6 CONCURRENT callers: ONLY 1 HTTP refresh, 0 CLI calls!
      const nearExpiryAccess = makeJwt(Math.floor((now + 2 * 60 * 1000) / 1000));
      const rotatedAccess = makeJwt(Math.floor((now + 4 * 3600 * 1000) / 1000));
      const rotatedRefresh = "refresh-token-v2";
      saveSignedInSession(
        pathsMain,
        buildConvexAuthStorageState("http://127.0.0.1:3000", convexUrl, {
          accessToken: nearExpiryAccess,
          refreshToken: freshRefresh,
        }),
        {
          source: "convex-mint",
          userId: "user_shared_1",
          email: "canvas-shared@canvas.disposabl.local",
          convexUrl,
          refreshTokenExpiresAt: refreshExp,
        },
      );

      let refreshBodies: any[] = [];
      const mockFetch = async (_url: string, init: any) => {
        httpCalls += 1;
        refreshBodies.push(JSON.parse(init.body));
        await new Promise((r) => setTimeout(r, 40));
        return new Response(
          JSON.stringify({
            status: "success",
            value: {
              kind: "rotated",
              tokens: {
                accessToken: rotatedAccess,
                refreshToken: rotatedRefresh,
                refreshTokenExpiresAt: now + 24 * 3600 * 1000,
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      };

      const concurrent = await Promise.all(
        Array.from({ length: 6 }, () =>
          ensureFreshCanvasTokens(pathsWt, convexUrl, {
            env,
            now,
            fetchImpl: mockFetch,
            runCommand: async () => {
              cliCalls += 1;
              throw new Error("should not spawn CLI when HTTP refresh succeeds");
            },
          }),
        ),
      );
      expect(httpCalls).toBe(1);
      expect(cliCalls).toBe(0);
      expect(refreshBodies[0]).toEqual({
        path: "auth:refreshSession",
        args: { refreshToken: freshRefresh },
        format: "json",
      });
      for (const r of concurrent) {
        expect(r.ok).toBe(true);
        expect(r.tokens?.accessToken).toBe(rotatedAccess);
        expect(r.tokens?.refreshToken).toBe(rotatedRefresh);
      }
      expect(concurrent.filter((r) => r.source === "refresh")).toHaveLength(1);
      expect(concurrent.filter((r) => r.source === "cache")).toHaveLength(5);

      // 3. Clearing session removes the shared cross-worktree file
      expect(clearSignedInSession(pathsWt, { convexUrl })).toBe(true);
      expect(existsSync(sharedFile)).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("server/auth/setup mintCanvasSession uses 4h (14400s) dev-only accessTokenTtlSeconds", async () => {
    const proxy: any = new Proxy({}, { get: (_t, p) => (typeof p === "symbol" ? undefined : proxy) });
    const auth = setupEmailPasswordAuth(
      proxy,
      proxy,
      { CONVEX_SITE_URL: "http://127.0.0.1:3211" },
      { enabled: true },
    );
    let seenArgs: any = null;
    const mockCtx = {
      db: {
        get: async () => null,
        query: () => ({ withIndex: () => ({ first: async () => null }) }),
        insert: async () => "user_4h_1",
      },
      runMutation: async (_fn: unknown, args: any) => {
        seenArgs = args;
        return {
          accessToken: "jwt-4h",
          refreshToken: "ref-4h",
          refreshTokenExpiresAt: Date.now() + 86_400_000,
        };
      },
    };
    await (auth.mintCanvasSession as any)._handler(mockCtx, { sessionKey: "signed-in-4h" });
    expect(seenArgs?.accessTokenTtlSeconds).toBe(14400);
    expect(seenArgs?.sessionMaxLifetimeSeconds).toBe(24 * 60 * 60);
  });

  test("one.ts isolates macosId, scheme, and router.linking.exclude ONLY when ONE_PUBLIC_DISPOSABL_CANVAS_DEV=1", () => {
    const prevCanvas = process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV;
    const prevMac = process.env.DISPOSABL_MACOS_BUILD;
    try {
      const manifest = {
        name: "MyApp",
        id: "dev.example.myapp",
        macosId: "dev.example.myapp.desktop",
        scheme: "myapp",
        platforms: ["web", "ios", "android", "macos"],
      };
      delete process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV;
      process.env.DISPOSABL_MACOS_BUILD = "1";
      const prodMac = resolveApp(manifest);
      expect(prodMac.options.app.scheme).toBe("myapp");
      expect(prodMac.options.native && prodMac.options.native.app.ios?.bundleId).toBe(
        "dev.example.myapp.desktop",
      );
      expect((prodMac.options as any).router).toBeUndefined();
      expect(
        (prodMac.options as any).nativeCompiler?.define?.[
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV"
        ],
      ).toBe(JSON.stringify("0"));

      process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV = "1";
      const canvasMac = resolveApp(manifest);
      expect(canvasMac.options.app.scheme).toBe("myapp-canvas");
      expect(canvasMac.options.native && canvasMac.options.native.app.ios?.bundleId).toBe(
        "dev.example.myapp.desktop.canvas-dev",
      );
      expect((canvasMac.options as any).router?.linking?.exclude).toContain("/__canvas");
      expect(
        (canvasMac.options as any).nativeCompiler?.define?.[
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV"
        ],
      ).toBe(JSON.stringify("1"));
    } finally {
      if (prevCanvas === undefined) delete process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV;
      else process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV = prevCanvas;
      if (prevMac === undefined) delete process.env.DISPOSABL_MACOS_BUILD;
      else process.env.DISPOSABL_MACOS_BUILD = prevMac;
    }
  });

  test("macOS single-use loopback control server, single-launch script, LRU build cache, --fresh vs --rebuild, and driver fallback", async () => {
    // 1. Control server single-use + /ack + /wait + non-loopback Host guard
    const ctrl = await createCanvasControlServer();
    try {
      const handoff = ctrl.registerHandoff({
        sessionId: "signed-in",
        tokens: { accessToken: "secret-jwt-1", refreshToken: "secret-ref-1" },
        theme: "dark",
        route: "/settings",
      });
      expect(handoff.urlForScheme("demo-canvas")).toBe(
        `demo-canvas://__canvas/control?port=${ctrl.port}&nonce=${handoff.nonce}`,
      );
      expect(handoff.urlForScheme("demo-canvas")).not.toContain("secret-jwt-1");

      // First GET returns payload with Cache-Control: no-store
      const firstGet = await fetch(
        `http://127.0.0.1:${ctrl.port}/api/canvas-control/${handoff.nonce}`,
      );
      expect(firstGet.status).toBe(200);
      expect(firstGet.headers.get("cache-control")).toBe("no-store");
      expect(await firstGet.json()).toMatchObject({
        sessionId: "signed-in",
        tokens: { accessToken: "secret-jwt-1", refreshToken: "secret-ref-1" },
        theme: "dark",
        route: "/settings",
      });

      // Replay GET is strictly rejected with 410 Gone
      const replayGet = await fetch(
        `http://127.0.0.1:${ctrl.port}/api/canvas-control/${handoff.nonce}`,
      );
      expect(replayGet.status).toBe(410);

      // Start long-poll /wait, then POST /ack
      const waitPromise = fetch(
        `http://127.0.0.1:${ctrl.port}/api/canvas-control/${handoff.nonce}/wait?timeoutMs=5000`,
      );
      const ackPromise = handoff.waitForAck(5000);
      const ackPost = await fetch(
        `http://127.0.0.1:${ctrl.port}/api/canvas-control/${handoff.nonce}/ack`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ok: true, state: { isAuthenticated: true, pathname: "/settings" } }),
        },
      );
      expect(ackPost.status).toBe(200);
      expect(await ackPromise).toMatchObject({
        ok: true,
        state: { isAuthenticated: true, pathname: "/settings" },
      });
      const waitRes = await waitPromise;
      expect(waitRes.status).toBe(200);
      expect(await waitRes.json()).toMatchObject({ ok: true });

      // Single-launch script launches app ONCE and contains ZERO tokens on disk
      const script = buildSingleLaunchMacosTestScript({
        runnable: [
          { job: { theme: "dark", sessionId: "signed-in" }, cleanRoute: "/settings" },
          { job: { theme: "light", sessionId: "signed-in" }, cleanRoute: "/profile" },
        ],
        handoffs: [handoff, handoff],
        appPath: "/tmp/Demo.app",
        effectiveScheme: "demo-canvas",
        controlPort: ctrl.port,
        testPrefix: "canvas-macos-test",
        stderrMarkerPrefix: "__M_",
      });
      expect(script.match(/\bawait open\(/g)?.length).toBe(1);
      expect(script).not.toContain("secret-jwt-1");
      expect(script).not.toContain("secret-ref-1");
    } finally {
      await ctrl.close();
    }

    // 2. E2eDesktopMacosDriver falls back cleanly when optional packages absent or permissions missing
    const probeAbsent = await probeE2eDesktopDriver({ resolveModule: () => null });
    expect(probeAbsent).toEqual({ available: false, reason: "optional-packages-absent" });
    const probeDenied = await probeE2eDesktopDriver({
      resolveModule: () => ({}),
      checkPermissions: async () => ({ accessibility: false, screenRecording: true }),
    });
    expect(probeDenied).toEqual({ available: false, reason: "macos-permissions-missing" });
    const fallbackDriver = await createMacosDriver({
      appDir: tmpdir(),
      worktreeRoot: tmpdir(),
      paths: { appRoot: tmpdir() },
      appPath: "/tmp/Demo.app",
      scheme: "demo",
      resolveModule: () => null,
    });
    expect(fallbackDriver.name).toBe("one-test");

    // 3. Shared macOS build cache: dev gate, --fresh vs --rebuild, and LRU keep-2 eviction
    expect(isSafeForCanvasDevBuild({ CONVEX_DEPLOYMENT: "dev:abc-123" })).toBe(true);
    expect(isSafeForCanvasDevBuild({ CONVEX_DEPLOYMENT: "prod:abc-123" })).toBe(false);
    expect(isSafeForCanvasDevBuild({ CONVEX_DEPLOY_KEY: "prod:abc|tok" })).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), "canvas-mac-cache-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "MacCache", scheme: "maccache", platforms: ["web", "macos"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => 'v1';\n");
      const paths = resolveCanvasPaths("mac-cache", dir);
      ensureCanvasDirs(paths);

      let buildCount = 0;
      const seenBuildEnvs: Record<string, string | undefined>[] = [];
      const mockRunner = async (req: Record<string, any>) => {
        if (req.kind === "build") {
          buildCount += 1;
          seenBuildEnvs.push({
            ONE_PUBLIC_DISPOSABL_CANVAS_DEV: req.env?.ONE_PUBLIC_DISPOSABL_CANVAS_DEV,
          });
          const appPath = join(req.buildDir, "macos", "MacCache.app");
          mkdirSync(appPath, { recursive: true });
          return { code: 0, stdout: "", stderr: "", appPath };
        }
        const captures: string[] = [];
        mkdirSync(req.capturesDir, { recursive: true });
        for (let i = 0; i < req.jobs.length; i++) {
          const f = join(req.capturesDir, `${req.testPrefix}-${i}.png`);
          writeFileSync(f, makeFakePng());
          captures.push(f);
        }
        return {
          code: 0,
          stdout: JSON.stringify({ tests: [{ name: "canvas-batch", captures }] }),
          stderr: "",
        };
      };

      await runCanvasSync(paths, {
        targets: ["macos"],
        themes: ["dark"],
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: mockRunner,
      });
      expect(buildCount).toBe(1);
      expect(seenBuildEnvs[0].ONE_PUBLIC_DISPOSABL_CANVAS_DEV).toBe("1");

      // `--fresh` recaptures frames WITHOUT rebuilding the macOS .app!
      await runCanvasSync(paths, {
        targets: ["macos"],
        themes: ["dark"],
        fresh: true,
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: mockRunner,
      });
      expect(buildCount).toBe(1);

      // `--rebuild` forces a fresh macOS .app build
      await runCanvasSync(paths, {
        targets: ["macos"],
        themes: ["dark"],
        rebuild: true,
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: mockRunner,
      });
      expect(buildCount).toBe(2);

      // LRU keep-2 eviction respects active capture leases (never deletes an in-use build!)
      const leasedA = await buildMacosApp(dir, dir, paths, {
        macosFingerprint: "fp-a",
        holdLease: true,
        runCommand: mockRunner,
      });
      await buildMacosApp(dir, dir, paths, {
        macosFingerprint: "fp-b",
        runCommand: mockRunner,
      });
      await buildMacosApp(dir, dir, paths, {
        macosFingerprint: "fp-c",
        runCommand: mockRunner,
      });
      // fp-a is still leased so it MUST survive eviction alongside fp-b and fp-c
      expect(existsSync(leasedA.appPath)).toBe(true);
      leasedA.releaseLease?.();
      // Once lease is released, a subsequent build evicts down to 2 builds cleanly
      await buildMacosApp(dir, dir, paths, {
        macosFingerprint: "fp-d",
        runCommand: mockRunner,
      });
      const remainingDirs = readdirSync(paths.macosBuildsDir, { withFileTypes: true }).filter(
        (d) => d.isDirectory() && !d.name.startsWith("."),
      );
      expect(remainingDirs.length).toBe(2);

      // Multi-launch fallback script when dev bridge / scheme is unavailable
      const fallbackScript = buildMultiLaunchMacosTestScript({
        runnable: [
          { job: { theme: "dark", sessionId: "signed-out" }, cleanRoute: "/" },
          { job: { theme: "light", sessionId: "signed-out" }, cleanRoute: "/" },
        ],
        testPrefix: "canvas-macos-fallback",
        stderrMarkerPrefix: "__FB_",
      });
      expect(fallbackScript.match(/\bawait open\(/g)?.length).toBe(2);
      expect(fallbackScript).not.toContain("deliverCanvasControl");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("web iframe isCanvasDevIframe / isLoopbackOrigin guards and GET /api/session/tokens security", async () => {
    const devBundle = await loadBundledWebAuthModule("development");
    const prodBundle = await loadBundledWebAuthModule("production");
    try {
      const { isCanvasDevIframe, isLoopbackOrigin } = devBundle.mod;
      const fakeParent = {} as Window;
      const fakeSelf = {} as Window;
      expect(
        isCanvasDevIframe({
          top: fakeParent,
          self: fakeSelf,
          location: {
            origin: "http://127.0.0.1:4320",
            hostname: "127.0.0.1",
            hash: "#__canvas_live",
          } as Location,
        }),
      ).toBe(true);
      // Must reject missing #__canvas_live, null origin, non-loopback host, and top-level window
      expect(
        isCanvasDevIframe({
          top: fakeParent,
          self: fakeSelf,
          location: { origin: "http://127.0.0.1:4320", hostname: "127.0.0.1", hash: "" } as Location,
        }),
      ).toBe(false);
      expect(
        isCanvasDevIframe({
          top: fakeParent,
          self: fakeSelf,
          location: { origin: "null", hostname: "127.0.0.1", hash: "#__canvas_live" } as Location,
        }),
      ).toBe(false);
      expect(
        isCanvasDevIframe({
          top: fakeParent,
          self: fakeSelf,
          location: {
            origin: "https://app.example.com",
            hostname: "app.example.com",
            hash: "#__canvas_live",
          } as Location,
        }),
      ).toBe(false);
      expect(
        isCanvasDevIframe({
          top: fakeSelf,
          self: fakeSelf,
          location: {
            origin: "http://127.0.0.1:4320",
            hostname: "127.0.0.1",
            hash: "#__canvas_live",
          } as Location,
        }),
      ).toBe(false);

      // Production bundle always returns false for isCanvasDevIframe
      expect(
        prodBundle.mod.isCanvasDevIframe({
          top: fakeParent,
          self: fakeSelf,
          location: {
            origin: "http://127.0.0.1:4320",
            hostname: "127.0.0.1",
            hash: "#__canvas_live",
          } as Location,
        }),
      ).toBe(false);

      expect(isLoopbackOrigin("http://127.0.0.1:8300")).toBe(true);
      expect(isLoopbackOrigin("http://localhost:3000")).toBe(true);
      expect(isLoopbackOrigin("http://[::1]:8300")).toBe(true);
      expect(isLoopbackOrigin("https://evil.example")).toBe(false);
      expect(isLoopbackOrigin("null")).toBe(false);
    } finally {
      devBundle.cleanup();
      prodBundle.cleanup();
    }

    // GET /api/session/tokens requires X-Canvas-Token (cookie-only is rejected) & sets Cache-Control: no-store
    const dir = mkdtempSync(join(tmpdir(), "canvas-tokens-ep-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "TokApp", scheme: "tok", platforms: ["web"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");
      const paths = resolveCanvasPaths("tok-app", dir);
      ensureCanvasDirs(paths);
      saveSignedInSession(
        paths,
        buildConvexAuthStorageState("http://127.0.0.1:3000", "https://tok.convex.cloud", {
          accessToken: makeJwt(Math.floor((Date.now() + 3_600_000) / 1000)),
          refreshToken: "ref-tok-ep",
        }),
        {
          source: "convex-mint",
          userId: "u_tok",
          email: "canvas-tok@canvas.disposabl.local",
          convexUrl: "https://tok.convex.cloud",
        },
      );

      const srv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        sandboxManager: createSandboxManager({ localSandbox: false }),
      });
      try {
        const unauth = await fetch(`${srv.url}/api/session/tokens`);
        expect(unauth.status).toBe(401);

        const cookieOnly = await fetch(`${srv.url}/api/session/tokens`, {
          headers: { Cookie: `canvas_token_${srv.port}=${srv.authToken}` },
        });
        expect(cookieOnly.status).toBe(401);

        const okRes = await fetch(`${srv.url}/api/session/tokens`, {
          headers: { "X-Canvas-Token": srv.authToken },
        });
        expect(okRes.status).toBe(200);
        expect(okRes.headers.get("cache-control")).toBe("no-store");
        const body = await okRes.json();
        expect(body.hasSession).toBe(true);
        expect(body.tokens?.refreshToken).toBe("ref-tok-ep");
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Peach mobile capture pushes /api/canvas-auth, sorts by (posture, sessionId, theme, route), and degrades gracefully on older daemons", async () => {
    const authCalls: any[] = [];
    let failAuth404 = false;
    const pngB64 = makeFakePng(402, 874).toString("base64");
    const mockDaemon = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      let body: any = {};
      if (req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      }
      if (url.pathname === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ apiSim: true, maxActive: 2, items: [] }));
        return;
      }
      if (url.pathname === "/api/canvas-auth") {
        authCalls.push(body);
        if (failAuth404) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Not found" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (url.pathname === "/api/capture") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, files: [{ id: body.slots?.[0] || "ios-17-pro", dataBase64: pngB64 }] }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, output: "" }));
    });
    await new Promise<void>((r) => mockDaemon.listen(0, "127.0.0.1", () => r()));
    const dPort = (mockDaemon.address() as any).port;

    const dir = mkdtempSync(join(tmpdir(), "canvas-peach-auth-"));
    try {
      const paths = resolveCanvasPaths("peach-auth", dir);
      ensureCanvasDirs(paths);

      const seenOrder: string[] = [];
      const mockMgr = {
        getStatus: () => ({ connected: true, tunnelPort: 4321 }),
        getTunnelPort: () => 4321,
        getHealth: async () => ({ maxActive: 2, items: [] }),
        captureRemoteFrameWithDiagnostics: async (args: any) => {
          seenOrder.push(`${args.posture || "p"}|${args.sessionId}|${args.theme}|${args.route}`);
          const r = await fetch(`http://127.0.0.1:${dPort}/api/canvas-auth`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: args.slotId,
              sessionId: args.sessionId,
              sessionTag: args.sessionTag,
              tokens: args.tokens,
            }),
          });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return { png: makeFakePng(402, 874), errors: "" };
        },
      };

      const warnings: string[] = [];
      const jobs = [
        {
          route: "/settings",
          target: "ios",
          theme: "light",
          orientation: "portrait",
          viewport: { width: 402, height: 874, dpr: 2 },
          sessionId: "signed-in",
          sessionFingerprint: "fp1",
          variantKey: "ios:light:portrait@signed-in",
          inputHash: "h1",
        },
        {
          route: "/",
          target: "ios",
          theme: "dark",
          orientation: "portrait",
          viewport: { width: 402, height: 874, dpr: 2 },
          sessionId: "signed-out",
          sessionFingerprint: "signed-out",
          variantKey: "ios:dark:portrait",
          inputHash: "h2",
        },
        {
          route: "/",
          target: "ios",
          theme: "dark",
          orientation: "portrait",
          viewport: { width: 402, height: 874, dpr: 2 },
          sessionId: "signed-in",
          sessionFingerprint: "fp1",
          variantKey: "ios:dark:portrait@signed-in",
          inputHash: "h3",
        },
      ];

      const captured = await captureSandboxBatch(mockMgr, jobs, paths, "PeachAuth", warnings, null, {
        sessionTokens: { accessToken: "jwt-mobile", refreshToken: "ref-mobile" },
      });
      expect(warnings).toEqual([]);
      expect(captured.length).toBe(3);
      // Sorted by (posture, sessionId, theme, route): signed-out first, then signed-in dark /, then signed-in light /settings
      expect(seenOrder).toEqual([
        "p|signed-out|dark|/",
        "p|signed-in|dark|/",
        "p|signed-in|light|/settings",
      ]);
      expect(authCalls[1]).toMatchObject({
        id: "ios-17-pro",
        sessionId: "signed-in",
        tokens: { accessToken: "jwt-mobile", refreshToken: "ref-mobile" },
      });

      // Older daemon returning 404 on /api/canvas-auth fails gracefully with a warning for signed-in
      failAuth404 = true;
      const olderWarnings: string[] = [];
      await captureSandboxBatch(mockMgr, [jobs[0]], paths, "PeachAuth", olderWarnings, null, {
        sessionTokens: { accessToken: "jwt-mobile", refreshToken: "ref-mobile" },
      });
      expect(olderWarnings.length).toBe(1);
    } finally {
      mockDaemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("warm Playwright BrowserContext pool reuses contexts, evicts LRU, and closes cleanly", async () => {
    const rt = createWarmCaptureRuntime({ maxContexts: 2 });
    let created = 0;
    const closedIds: number[] = [];
    const makeFakeCtx = async () => {
      const id = ++created;
      return {
        id,
        close: async () => {
          closedIds.push(id);
        },
      };
    };

    const a1 = await rt.acquireContext("k1", makeFakeCtx);
    await rt.releaseContext("k1");
    const a2 = await rt.acquireContext("k1", makeFakeCtx);
    expect(a2.ctx).toBe(a1.ctx);
    expect(created).toBe(1);
    await rt.releaseContext("k1");

    await rt.acquireContext("k2", makeFakeCtx);
    await rt.releaseContext("k2");
    expect(rt.getPooledContextCount()).toBe(2);

    // Acquiring k3 evicts LRU k1
    await rt.acquireContext("k3", makeFakeCtx);
    expect(closedIds).toContain(1);
    await rt.releaseContext("k3");

    await rt.clearContexts();
    expect(rt.getPooledContextCount()).toBe(0);
    expect(closedIds).toEqual([1, 2, 3]);
    await rt.close();
  });

  test("production bundles strip 100% of Canvas dev bridge code from web.tsx and native.tsx", async () => {
    const shimPath = join(KIT_DIR, "client", "one-mcp-shim.web.tsx");
    const buildProd = async (entry: string) => {
      const res = await Bun.build({
        entrypoints: [entry],
        target: "browser",
        format: "esm",
        minify: true,
        external: ["react", "react-dom", "convex/react", "convex/server", "@convex-dev/auth/*"],
        plugins: [
          {
            name: "one-external",
            setup(b) {
              b.onResolve({ filter: /^one(\/.*)?$/ }, () => ({ path: shimPath, external: true }));
            },
          },
        ],
        define: {
          "process.env.NODE_ENV": JSON.stringify("production"),
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV": JSON.stringify("0"),
        },
      });
      expect(res.success).toBe(true);
      let code = "";
      for (const out of res.outputs) code += await out.text();
      return code;
    };

    const webProd = await buildProd(join(KIT_DIR, "client", "auth", "web.tsx"));
    const nativeProd = await buildProd(join(KIT_DIR, "client", "auth", "native.tsx"));

    for (const forbidden of [
      "__disposablCanvasBridge",
      "__canvas/control",
      "api/canvas-control",
      "disposabl-canvas:set-session",
      "disposabl-canvas:ready",
      "__canvas_live",
    ]) {
      expect(webProd).not.toContain(forbidden);
      expect(nativeProd).not.toContain(forbidden);
    }
  });

  test("createE2eDesktopMacosDriver sends job-0 handoff when canvasDev=true and relaunches per job when canvasDev=false", async () => {
    const fakePng = Buffer.alloc(160, 0x89);
    const launchesDev: Array<{ route: string; appearance: string }> = [];
    const openedUrlsDev: string[] = [];
    const devDriver = createE2eDesktopMacosDriver({
      desktopEngine: {
        launchApp: async ({ route, appearance }: { route: string; appearance: string }) => {
          launchesDev.push({ route, appearance });
          return {
            openUrl: async (url: string) => {
              openedUrlsDev.push(url);
              const parsed = new URL(url);
              const port = parsed.searchParams.get("port");
              const nonce = parsed.searchParams.get("nonce");
              await fetch(`http://127.0.0.1:${port}/api/canvas-control/${nonce}`);
              await fetch(`http://127.0.0.1:${port}/api/canvas-control/${nonce}/ack`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ok: true }),
              });
            },
            screenshot: async () => fakePng,
            close: async () => {},
          };
        },
      },
      appPath: "/tmp/Demo.app",
      scheme: "demo",
      canvasDev: true,
    });
    const devWarnings: string[] = [];
    const devOutputs = await devDriver.runBatch({
      runnable: [
        {
          job: { sessionId: "signed-out", theme: "dark", variantKey: "macos:dark:default:signed-out" },
          cleanRoute: "/",
        },
        {
          job: { sessionId: "signed-out", theme: "light", variantKey: "macos:light:default:signed-out" },
          cleanRoute: "/settings",
        },
      ],
      warnings: devWarnings,
    });
    expect(devWarnings).toEqual([]);
    expect(devOutputs.length).toBe(2);
    expect(launchesDev.length).toBe(1);
    expect(openedUrlsDev.length).toBe(2); // job 0 + job 1 both got control handoffs

    // Non-dev fallback: relaunches per signed-out job without calling openUrl, and warns on signed-in
    const launchesNonDev: Array<{ route: string; appearance: string }> = [];
    let openUrlCallsNonDev = 0;
    const nonDevDriver = createE2eDesktopMacosDriver({
      desktopEngine: {
        launchApp: async ({ route, appearance }: { route: string; appearance: string }) => {
          launchesNonDev.push({ route, appearance });
          return {
            openUrl: async () => {
              openUrlCallsNonDev += 1;
            },
            screenshot: async () => fakePng,
            close: async () => {},
          };
        },
      },
      appPath: "/tmp/Demo.app",
      scheme: "demo",
      canvasDev: false,
    });
    const nonDevWarnings: string[] = [];
    const nonDevOutputs = await nonDevDriver.runBatch({
      runnable: [
        {
          job: { sessionId: "signed-out", theme: "dark", variantKey: "macos:dark:default:signed-out" },
          cleanRoute: "/",
        },
        {
          job: { sessionId: "signed-out", theme: "light", variantKey: "macos:light:default:signed-out" },
          cleanRoute: "/settings",
        },
        {
          job: { sessionId: "signed-in", theme: "dark", variantKey: "macos:dark:default:signed-in" },
          cleanRoute: "/profile",
        },
      ],
      warnings: nonDevWarnings,
    });
    expect(openUrlCallsNonDev).toBe(0);
    expect(launchesNonDev).toEqual([
      { route: "/", appearance: "dark" },
      { route: "/settings", appearance: "light" },
    ]);
    expect(nonDevOutputs.length).toBe(2);
    expect(nonDevWarnings.length).toBe(1);
    expect(nonDevWarnings[0]).toContain("dev Convex deployment");
  });
});
