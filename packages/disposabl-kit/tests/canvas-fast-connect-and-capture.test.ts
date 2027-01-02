import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  captureSandboxBatch,
  isFatalSlotError,
  normalizeRuntimeError,
} from "../canvas/capture.mjs";
import {
  buildSingleLaunchMacosTestScript,
  createCanvasControlServer,
  createDirectOneMacosDriver,
} from "../canvas/macos-driver.mjs";
import { navigateViaCanvasBridge } from "../canvas/navigation.mjs";
import { createSandboxManager } from "../canvas/sandbox.mjs";
import { startCanvasBoardServer } from "../canvas/server.mjs";
import {
  DEFAULT_SESSION_ID,
  ensureCanvasDirs,
  resolveCanvasPaths,
  SIGNED_IN_SESSION_ID,
} from "../canvas/store.mjs";

const KIT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function makeFakePng(width = 402, height = 874): Buffer {
  const buf = Buffer.alloc(128, 0x22);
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

function createFakeMacosAppBundle(baseDir: string, appName = "FastMacApp") {
  const appPath = join(baseDir, `${appName}.app`);
  mkdirSync(join(appPath, "Contents", "MacOS"), { recursive: true });
  writeFileSync(
    join(appPath, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>${appName}</string>
</dict></plist>`,
    "utf8",
  );
  writeFileSync(join(appPath, "Contents", "MacOS", appName), "#!/bin/sh\n", { mode: 0o755 });
  return appPath;
}

describe("Canvas fast connect, query-string navigation, warm slot batching & ResizeObserver filtering", () => {
  test("sandboxManager.connect() skips /api/canvas/status, overlaps /api/canvas/start + checkBalance + lazy getDevPort, and handles 402 race safely", async () => {
    const mockSandbox = Bun.serve({
      port: 0,
      fetch(req, server) {
        const u = new URL(req.url);
        if (u.pathname === "/tunnel") {
          if (server.upgrade(req)) return;
          return new Response("upgrade failed", { status: 400 });
        }
        return new Response("ok");
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ type: "ready" }));
        },
        message() {},
      },
    });
    const localApp = Bun.serve({ port: 0, fetch: () => new Response("ok") });

    try {
      // 1. Missing both localDevPort and getDevPort still rejects
      const guardMgr = createSandboxManager({ localSandbox: false, hasSession: () => true });
      await expect(guardMgr.connect({})).rejects.toThrow(/Local dev server port is required/i);

      // 2. connect() skips /api/canvas/status completely and runs /api/canvas/start, checkBalance, and getDevPort in parallel
      const calledPaths: string[] = [];
      let balanceResolved = false;
      let releaseBalance!: () => void;
      const balanceGate = new Promise<void>((r) => {
        releaseBalance = r;
      });
      const events: string[] = [];

      const parallelMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          calledPaths.push(path);
          if (path === "/api/canvas/start") {
            events.push("start:begin");
            await new Promise((r) => setTimeout(r, 60));
            events.push("start:end");
            return {
              canvasUrl: `http://127.0.0.1:${mockSandbox.port}`,
              previewToken: "tok-parallel-1",
              authMode: "cubicle_token",
            };
          }
          if (path === "/api/payments/balance") {
            events.push("balance:begin");
            await balanceGate;
            balanceResolved = true;
            return { credits: 320, plan: "pro" };
          }
          throw new Error(`Unexpected API path: ${path}`);
        },
      });

      const t0 = performance.now();
      const connected = await parallelMgr.connect({
        getDevPort: async () => {
          events.push("devport:begin");
          await new Promise((r) => setTimeout(r, 60));
          events.push("devport:end");
          return localApp.port;
        },
        allowLogin: false,
      });
      const elapsedMs = performance.now() - t0;

      expect(connected.connected).toBe(true);
      // ZERO /api/canvas/status roundtrips during connect()!
      expect(calledPaths).not.toContain("/api/canvas/status");
      expect(calledPaths).toContain("/api/canvas/start");
      expect(calledPaths).toContain("/api/payments/balance");
      // start and getDevPort started before either finished (true overlap)
      expect(events.indexOf("devport:begin")).toBeLessThan(events.indexOf("start:end"));
      expect(events.indexOf("start:begin")).toBeLessThan(events.indexOf("devport:end"));
      // Slow balance API did NOT block connect/attach
      expect(balanceResolved).toBe(false);
      expect(elapsedMs).toBeLessThan(350);

      // Once background balance check finishes, status reflects fresh credits
      releaseBalance();
      await new Promise((r) => setTimeout(r, 25));
      expect(parallelMgr.getStatus().credits).toBe(320);
      parallelMgr.disconnect();

      // 3. Passing a Promise directly as getDevPort also works cleanly
      const promisePortMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          if (path === "/api/canvas/start") {
            return {
              canvasUrl: `http://127.0.0.1:${mockSandbox.port}`,
              previewToken: "tok-parallel-2",
              authMode: "cubicle_token",
            };
          }
          return { credits: 100 };
        },
      });
      const stPromisePort = await promisePortMgr.connect({
        getDevPort: Promise.resolve(localApp.port),
        allowLogin: false,
      });
      expect(stPromisePort.connected).toBe(true);
      promisePortMgr.disconnect();

      // 4. 402 OUT_OF_CREDITS from /api/canvas/start is NOT clobbered by a slower in-flight balance response
      let releaseStaleBal!: () => void;
      const staleBalGate = new Promise<void>((r) => {
        releaseStaleBal = r;
      });
      const creditsRaceMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          if (path === "/api/canvas/start") {
            throw Object.assign(new Error("Out of Disposabl credits."), { code: "OUT_OF_CREDITS" });
          }
          if (path === "/api/payments/balance") {
            await staleBalGate;
            return { credits: 50, plan: "starter" };
          }
          return {};
        },
      });
      await expect(
        creditsRaceMgr.connect({ localDevPort: localApp.port, allowLogin: false }),
      ).rejects.toThrow(/Out of Disposabl credits/i);
      releaseStaleBal();
      await new Promise((r) => setTimeout(r, 25));
      expect(creditsRaceMgr.getStatus().disconnectedReason).toBe("credits");
      expect(creditsRaceMgr.getStatus().credits).toBe(0);
    } finally {
      mockSandbox.stop(true);
      localApp.stop(true);
    }
  });

  test("POST /api/sandbox/connect avoids duplicate checkBalance on normal connects, overlaps getDevPort, falls back to viewTargetContext, and preserves 402 fail-closed + Recheck recovery", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-fast-connect-srv-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "FastConn", platforms: ["web", "ios", "android"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");
      const paths = resolveCanvasPaths("fast-conn", dir);
      ensureCanvasDirs(paths);

      let credits: number | null = 120;
      let balanceCalls = 0;
      let connectCalls = 0;
      let lastConnectArgs: any = null;
      let connected = false;
      let disconnectedReason: "credits" | "stopped" | null = null;
      let failStartWith402 = false;

      const fakeMgr = {
        isLocalSandbox: () => false,
        getStatus: () => ({
          localSandbox: false,
          localMode: null,
          signedIn: true,
          connected,
          connecting: false,
          sandboxRunning: connected,
          mobileUnlocked: connected,
          disconnectedReason,
          error: disconnectedReason === "credits" ? "Out of credits" : null,
          billingUrl: "https://www.disposabl.dev/pricing",
          credits,
          hasCredits: credits === null ? null : credits > 0,
        }),
        getBrowserUrl: () => null,
        checkBalance: async () => {
          balanceCalls += 1;
          return fakeMgr.getStatus();
        },
        checkRunning: async () => fakeMgr.getStatus(),
        connect: async (args: any) => {
          connectCalls += 1;
          lastConnectArgs = args;
          if (failStartWith402) {
            credits = 0;
            disconnectedReason = "credits";
            throw Object.assign(new Error("Out of Disposabl credits."), { code: "OUT_OF_CREDITS" });
          }
          connected = true;
          disconnectedReason = null;
          return fakeMgr.getStatus();
        },
        markDisconnected: (reason: any) => {
          connected = false;
          disconnectedReason = reason;
        },
        disconnect: () => {
          connected = false;
        },
      };

      const board = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        // Intentionally omit devPort so POST /api/sandbox/connect passes getDevPort instead of blocking first!
        sandboxManager: fakeMgr,
      });

      try {
        const hdrs = { "X-Canvas-Token": board.authToken, "Content-Type": "application/json" };

        // 1. Set viewTargetContext to android, then connect with target: "all"
        const viewRes = await fetch(`${board.url}/api/view`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ target: "android" }),
        });
        expect(viewRes.status).toBe(200);

        const okRes = await fetch(`${board.url}/api/sandbox/connect`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ target: "all", theme: "dark" }),
        });
        expect(okRes.status).toBe(200);
        // Normal connect with positive credits does NOT pay a duplicate upfront checkBalance call
        expect(balanceCalls).toBe(0);
        expect(connectCalls).toBe(1);
        // Passes lazy getDevPort so dev server startup overlaps cloud sandbox boot
        expect(typeof lastConnectArgs?.getDevPort).toBe("function");

        let nextCheckCredits: number | null = null;
        const fakeMgrCheck = fakeMgr.checkBalance;
        fakeMgr.checkBalance = async () => {
          if (nextCheckCredits !== null) {
            credits = nextCheckCredits;
            disconnectedReason = credits > 0 ? null : "credits";
          }
          return fakeMgrCheck();
        };

        // 2. Known zero-credit state rechecks balance once and fast-fails 402 WITHOUT calling connect()
        connected = false;
        credits = 0;
        disconnectedReason = "credits";
        balanceCalls = 0;
        connectCalls = 0;
        const zeroRes = await fetch(`${board.url}/api/sandbox/connect`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ target: "ios" }),
        });
        expect(zeroRes.status).toBe(402);
        expect((await zeroRes.json()).code).toBe("OUT_OF_CREDITS");
        expect(balanceCalls).toBe(1);
        expect(connectCalls).toBe(0);

        // 2b. "Recheck & Connect": after topping up from 0 -> 500 credits, recheck clears 0-credit lock and connects!
        nextCheckCredits = 500;
        balanceCalls = 0;
        connectCalls = 0;
        const recoveredRes = await fetch(`${board.url}/api/sandbox/connect`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ target: "ios" }),
        });
        expect(recoveredRes.status).toBe(200);
        expect(balanceCalls).toBe(1);
        expect(connectCalls).toBe(1);
        nextCheckCredits = null;
        connected = false;

        // 3. Unknown credits (null) skips upfront checkBalance and surfaces 402 from /api/canvas/start cleanly
        credits = null;
        disconnectedReason = null;
        failStartWith402 = true;
        balanceCalls = 0;
        connectCalls = 0;
        const start402Res = await fetch(`${board.url}/api/sandbox/connect`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({}),
        });
        expect(start402Res.status).toBe(402);
        expect((await start402Res.json()).code).toBe("OUT_OF_CREDITS");
        expect(balanceCalls).toBe(0);
        expect(connectCalls).toBe(1);
      } finally {
        await board.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("checkRunning() attaches directly in 1 call when /api/canvas/status returns cubicle_token or boat_cookie creds", async () => {
    let seenCookieHeader = "";
    const mockSandbox = Bun.serve({
      port: 0,
      fetch(req, server) {
        const u = new URL(req.url);
        if (u.pathname === "/tunnel") {
          seenCookieHeader = req.headers.get("cookie") || "";
          if (server.upgrade(req)) return;
          return new Response("upgrade failed", { status: 400 });
        }
        return new Response("ok", {
          status: 200,
          headers: { "Set-Cookie": "boat_session=sess_123; Path=/; HttpOnly" },
        });
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ type: "ready" }));
        },
        message() {},
      },
    });
    const localApp = Bun.serve({ port: 0, fetch: () => new Response("ok") });

    try {
      // 1. cubicle_token direct attach (ZERO /api/canvas/start calls)
      const cubicleCalls: string[] = [];
      const cubicleMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          cubicleCalls.push(path);
          if (path === "/api/canvas/status") {
            return {
              running: true,
              canvasReady: true,
              canvasUrl: `http://127.0.0.1:${mockSandbox.port}`,
              previewToken: "cubicle-direct-tok",
              authMode: "cubicle_token",
            };
          }
          if (path === "/api/payments/balance") return { credits: 250 };
          throw new Error(`Should not call ${path}`);
        },
      });
      const stCubicle = await cubicleMgr.checkRunning({ localDevPort: localApp.port });
      expect(stCubicle.connected).toBe(true);
      expect(cubicleCalls).toContain("/api/canvas/status");
      expect(cubicleCalls).not.toContain("/api/canvas/start");
      cubicleMgr.disconnect();

      // 2. boat_cookie direct attach (ZERO /api/canvas/start calls)
      const boatCalls: string[] = [];
      const boatMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          boatCalls.push(path);
          if (path === "/api/canvas/status") {
            return {
              running: true,
              canvasReady: true,
              canvasUrl: `http://127.0.0.1:${mockSandbox.port}/?auth=ok`,
              authMode: "boat_cookie",
            };
          }
          if (path === "/api/payments/balance") return { credits: 250 };
          throw new Error(`Should not call ${path}`);
        },
      });
      const stBoat = await boatMgr.checkRunning({ localDevPort: localApp.port });
      expect(stBoat.connected).toBe(true);
      expect(boatCalls).toContain("/api/canvas/status");
      expect(boatCalls).not.toContain("/api/canvas/start");
      expect(seenCookieHeader).toContain("boat_session=sess_123");
      boatMgr.disconnect();
    } finally {
      mockSandbox.stop(true);
      localApp.stop(true);
    }
  });

  test("normalizeRuntimeError filters benign Chromium ResizeObserver loop warnings while preserving real errors", () => {
    // 1. Sole Peach ResizeObserver entries (both variants, including http: host without //) -> null
    const soleBlankSeparated = [
      "2 error(s):",
      "",
      "  [12:01:27 +1s] ResizeObserver loop completed with undelivered notifications. http:302e312e34333232.runtime.localhost:7668/rn/3000?host=peach",
      "",
      "  [12:01:28 +2s] ResizeObserver loop limit exceeded",
    ].join("\n");
    expect(normalizeRuntimeError(soleBlankSeparated)).toBeNull();

    const soleNewlineSeparated = [
      "2 error(s):",
      "",
      "  [12:01:27 +1s] ResizeObserver loop completed with undelivered notifications. http://127.0.0.1:7668/rn/3000",
      "  [12:01:28 +2s] ResizeObserver loop limit exceeded",
    ].join("\n");
    expect(normalizeRuntimeError(soleNewlineSeparated)).toBeNull();

    // 2. Mixed Peach entries: strips ResizeObserver warnings and rewrites count header
    const mixed = [
      "3 error(s):",
      "",
      "  [12:01:27 +1s] ResizeObserver loop completed with undelivered notifications. http:302e312e34333232.runtime.localhost:7668/rn/3000?x=1",
      "",
      "  [12:01:28 +2s] TypeError: Cannot read properties of undefined (reading 'id')",
      "    at Workspace (bundle.js:42:10)",
      "",
      "  [12:01:29 +3s] ResizeObserver loop limit exceeded",
    ].join("\n");
    const cleaned = normalizeRuntimeError(mixed);
    expect(cleaned).toBe(
      [
        "1 error(s):",
        "",
        "  [12:01:28 +2s] TypeError: Cannot read properties of undefined (reading 'id')",
        "    at Workspace (bundle.js:42:10)",
      ].join("\n"),
    );

    // 3. Mixed single-newline timestamp entries without blank lines
    const mixedCompact = [
      "2 error(s):",
      "",
      "  [12:01:27 +1s] ResizeObserver loop completed with undelivered notifications.",
      "  [12:01:28 +2s] ReferenceError: foo is not defined",
    ].join("\n");
    expect(normalizeRuntimeError(mixedCompact)).toBe(
      "1 error(s):\n\n  [12:01:28 +2s] ReferenceError: foo is not defined",
    );

    // 4. Truncates rewritten mixed output to 600 chars
    const longReal = `2 error(s):\n\n  [12:01:27 +1s] ResizeObserver loop limit exceeded\n\n  [12:01:28 +2s] Error: ${"x".repeat(700)}`;
    const truncated = normalizeRuntimeError(longReal);
    expect(truncated).not.toBeNull();
    expect(truncated!.startsWith("1 error(s):")).toBe(true);
    expect(truncated!.length).toBe(600);

    // 5. Non-Peach standalone strings
    expect(
      normalizeRuntimeError("ResizeObserver loop completed with undelivered notifications."),
    ).toBeNull();
    expect(normalizeRuntimeError("ResizeObserver loop limit exceeded")).toBeNull();
    expect(normalizeRuntimeError("ReferenceError: foo is not defined")).toBe(
      "ReferenceError: foo is not defined",
    );
    expect(normalizeRuntimeError("no errors captured")).toBeNull();
  });

  test("navigateViaCanvasBridge skips redundant hasGetter polling after b.navigate succeeds and respects query-string routes", async () => {
    const prevBridge = (globalThis as any).__disposablCanvasBridge;
    try {
      let currentRouteValue = "/";
      let navigateCalls: string[] = [];
      let getterCalls = 0;

      (globalThis as any).__disposablCanvasBridge = {
        currentRoute: () => {
          getterCalls += 1;
          return currentRouteValue;
        },
        navigate: async (route: string) => {
          navigateCalls.push(route);
          await new Promise((r) => setTimeout(r, 10));
          currentRouteValue = route;
          return { ok: true, route };
        },
      };

      const evalCalls: string[] = [];
      const evalTenantJs = async (expr: string) => {
        evalCalls.push(expr);
        // eslint-disable-next-line no-eval
        return { ok: true, value: eval(expr) };
      };

      // 1. "/" -> "/?demo=1" must NOT skip, resolves async navigate, and makes ZERO extra hasGetter polls!
      const res1 = await navigateViaCanvasBridge({
        route: "/?demo=1",
        evalTenantJs,
        pollIntervalMs: 15,
        maxPolls: 10,
      });
      expect(res1).toEqual({ supported: true, skipped: false });
      expect(navigateCalls).toEqual(["/?demo=1"]);
      // getter was only called ONCE during the initial invoke expression (NOT in a post-navigate poll loop!)
      expect(getterCalls).toBe(1);

      // 2. "/?demo=1" -> "/?demo=1" (or "/index?demo=1") skips in 1 single eval!
      evalCalls.length = 0;
      const resSkip = await navigateViaCanvasBridge({
        route: "/index?demo=1",
        evalTenantJs,
        pollIntervalMs: 15,
      });
      expect(resSkip).toEqual({ supported: true, skipped: true });
      expect(evalCalls).toHaveLength(1);
      expect(navigateCalls).toEqual(["/?demo=1"]);

      // 3. Sync b.navigate returning { ok: true } completes in 1 single eval without extra polling
      (globalThis as any).__disposablCanvasBridge = {
        currentRoute: () => {
          getterCalls += 1;
          return currentRouteValue;
        },
        navigate: (route: string) => {
          navigateCalls.push(route);
          currentRouteValue = route;
          return { ok: true };
        },
      };
      evalCalls.length = 0;
      getterCalls = 0;
      const resSync = await navigateViaCanvasBridge({
        route: "/",
        evalTenantJs,
        pollIntervalMs: 15,
      });
      expect(resSync).toEqual({ supported: true, skipped: false });
      expect(evalCalls).toHaveLength(1);
      expect(getterCalls).toBe(1);
    } finally {
      if (prevBridge === undefined) delete (globalThis as any).__disposablCanvasBridge;
      else (globalThis as any).__disposablCanvasBridge = prevBridge;
    }
  });

  test("NativeCanvasControlBridgeImpl preserves query-string routes (/?demo=1 vs /) and exposes currentRoute()", async () => {
    const appDir = resolve(KIT_DIR, "..", "..", "apps", "app");
    const tmpDir = mkdtempSync(join(tmpdir(), "canvas-native-bridge-"));
    const win = new Window({ url: "http://127.0.0.1:3000" });
    const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
    const savedBridge = (globalThis as any).__disposablCanvasBridge;

    const assignGlobal = (key: string, val: unknown) => {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
    };

    try {
      // Build native.tsx in development mode with reactive routeValues stubs so we exercise the real bridge!
      const res = await Bun.build({
        entrypoints: [join(KIT_DIR, "client", "auth", "native.tsx")],
        target: "bun",
        format: "esm",
        plugins: [
          {
            name: "native-bridge-test-stubs",
            setup(b) {
              b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, ({ path }) => ({
                path: Bun.resolveSync(path, appDir),
                external: true,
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
                contents: `
                  const ctrl = globalThis.__TEST_ONE_ROUTER__;
                  export const One = {
                    platform: "android",
                    Updates: { isEnabled: false, fetch: async () => {} },
                    AppState: { subscribe: () => () => {} },
                    Linking: { initialURL: async () => null, subscribe: () => () => {} },
                    SecureStore: { getItem: async () => null, setItem: async () => {}, deleteItem: async () => {} },
                    Storage: { removeItem: () => {} },
                  };
                  export const useRouter = () => ({
                    replace: async (href) => ctrl.replace(href),
                    push: async (href) => ctrl.replace(href),
                    back: () => {},
                  });
                  export const useRouteValues = () => ctrl.routeValues;
                  export const useUserScheme = () => ({ value: "light", set: () => {} });
                  export const useColorScheme = () => "light";
                  export const getUserScheme = () => "light";
                  export const setUserScheme = () => {};
                  export const SchemeProvider = ({ children }) => children;
                  export const Slot = () => null;
                `,
                loader: "js",
              }));
              b.onLoad({ filter: /^one-values-stub$/, namespace: "stub" }, () => ({
                contents: `
                  import { useSyncExternalStore } from "react";
                  export const useCurrent = (sig) => useSyncExternalStore(sig.subscribe, sig.get, sig.get);
                `,
                loader: "js",
              }));
              b.onLoad({ filter: /^convex-react-stub$/, namespace: "stub" }, () => ({
                contents: `
                  export class ConvexReactClient { constructor(url){ this.url = url; } close(){} }
                  export const ConvexProvider = ({ children }) => children;
                  export const useConvexAuth = () => ({ isAuthenticated: false, isLoading: false });
                  export const useQuery = () => undefined;
                `,
                loader: "js",
              }));
              b.onLoad({ filter: /.*/, namespace: "auth-stub" }, () => ({
                contents: `
                  export const DEFAULT_MIN_PASSWORD_LENGTH = 8;
                  export class InMemoryStorage { #m = new Map(); getItem(k){ return this.#m.get(k) ?? null; } setItem(k,v){ this.#m.set(k,v); } removeItem(k){ this.#m.delete(k); } }
                  export const ConvexAuthProvider = ({ children }) => children;
                  export const useAuthActions = () => ({ setSession: async () => {}, signOut: async () => {} });
                `,
                loader: "js",
              }));
            },
          },
        ],
        define: {
          "process.env.NODE_ENV": JSON.stringify("development"),
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV": JSON.stringify("1"),
        },
      });
      expect(res.success).toBe(true);
      const outFile = join(tmpDir, "native-dev.mjs");
      writeFileSync(outFile, await res.outputs[0].text(), "utf8");

      const makeSignal = (initial: string) => {
        let value = initial;
        const listeners = new Set<() => void>();
        return {
          get: () => value,
          set: (next: string) => {
            if (next === value) return;
            value = next;
            for (const fn of listeners) fn();
          },
          subscribe: (fn: () => void) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
          },
        };
      };
      const hrefSig = makeSignal("/");
      const pathSig = makeSignal("/");
      const replaceHistory: string[] = [];

      assignGlobal("__TEST_ONE_ROUTER__", {
        routeValues: { href: hrefSig, pathname: pathSig },
        replace: async (target: string) => {
          replaceHistory.push(target);
          setTimeout(() => {
            const pathOnly = target.split(/[?#]/)[0] || "/";
            pathSig.set(pathOnly);
            hrefSig.set(target);
          }, 5);
        },
      });
      assignGlobal("window", win);
      assignGlobal("document", win.document);
      assignGlobal("HTMLElement", win.HTMLElement);
      assignGlobal("Node", win.Node);
      assignGlobal("IS_REACT_ACT_ENVIRONMENT", true);

      const mod = await import(outFile);
      const container = win.document.createElement("div");
      win.document.body.appendChild(container);
      const root = createRoot(container as unknown as HTMLElement);

      try {
        await act(async () => {
          root.render(
            createElement(mod.NativeAuthProvider, {
              auth: {} as any,
              features: { authenticationEnabled: false } as any,
              children: createElement("div", null, "app"),
            }),
          );
        });

        const bridge = (globalThis as any).__disposablCanvasBridge;
        expect(bridge).toBeTruthy();
        expect(typeof bridge.currentRoute).toBe("function");
        expect(bridge.currentRoute()).toBe("/");
        expect(bridge.getState()).toMatchObject({ pathname: "/", route: "/" });

        // Switching "/" -> "/?demo=1" MUST invoke router.replace("/?demo=1") and update currentRoute()!
        let stateAfterDemo: any = null;
        await act(async () => {
          stateAfterDemo = await bridge.navigate("/?demo=1");
        });
        expect(replaceHistory).toEqual(["/?demo=1"]);
        expect(stateAfterDemo).toMatchObject({ pathname: "/", route: "/?demo=1" });
        expect(bridge.currentRoute()).toBe("/?demo=1");

        // Navigating to "/?demo=1" again is a no-op (no extra router.replace)
        await act(async () => {
          await bridge.navigate("/?demo=1");
        });
        expect(replaceHistory).toEqual(["/?demo=1"]);

        // Switching back "/?demo=1" -> "/" MUST invoke router.replace("/") and update currentRoute()!
        let stateAfterHome: any = null;
        await act(async () => {
          stateAfterHome = await bridge.navigate("/");
        });
        expect(replaceHistory).toEqual(["/?demo=1", "/"]);
        expect(stateAfterHome).toMatchObject({ pathname: "/", route: "/" });
        expect(bridge.currentRoute()).toBe("/");

        // applyHandoff also preserves query-string routes and acks with route: "/?demo=1"
        const ctrl = await createCanvasControlServer();
        try {
          const handoff = ctrl.registerHandoff({ route: "/?demo=1" });
          const ackPromise = handoff.waitForAck(4000);
          await act(async () => {
            await bridge.applyHandoff(handoff.urlForScheme("test-canvas"));
          });
          const ack = await ackPromise;
          expect(ack.ok).toBe(true);
          expect(ack.state).toMatchObject({ pathname: "/", route: "/?demo=1" });
          expect(bridge.currentRoute()).toBe("/?demo=1");
        } finally {
          await ctrl.close();
        }
      } finally {
        await act(async () => {
          root.unmount();
        });
      }
    } finally {
      if (savedBridge === undefined) delete (globalThis as any).__disposablCanvasBridge;
      else (globalThis as any).__disposablCanvasBridge = savedBridge;
      for (const [k, desc] of savedGlobals) {
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete (globalThis as any)[k];
      }
      await win.happyDOM.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("captureSandboxBatch skips redundant /health + theme + auth roundtrips on warm slots and does NOT reboot slot on soft route failure", async () => {
    const fakePngB64 = makeFakePng(402, 874).toString("base64");
    const reqs: Array<{ method: string; path: string; body?: any }> = [];
    let currentLoadedTarget: string | null = null;
    let failSoftRouteOnce = true;

    const mockDaemon = Bun.serve({
      port: 0,
      async fetch(req, server) {
        const u = new URL(req.url);
        if (u.pathname === "/tunnel") {
          if (server.upgrade(req)) return;
          return new Response("upgrade failed", { status: 400 });
        }
        const body = req.method === "POST" ? await req.json().catch(() => ({})) : undefined;
        reqs.push({ method: req.method, path: u.pathname, body });

        if (u.pathname === "/health") {
          return Response.json({
            apiSim: true,
            maxActive: 4,
            items: currentLoadedTarget
              ? [
                  {
                    id: "ios-17-pro",
                    status: "ready",
                    simId: "sim-ios-1",
                    appTarget: currentLoadedTarget,
                    currentTheme: "dark",
                    currentRoute: "/",
                    currentSessionId: "signed-out",
                    currentSessionTag: "signed-out",
                  },
                ]
              : [],
          });
        }
        if (u.pathname === "/api/load") {
          currentLoadedTarget = String(body?.target || "");
          return Response.json({ ok: true });
        }
        if (u.pathname === "/api/canvas-auth") {
          return Response.json({ ok: true });
        }
        if (u.pathname === "/api/sim") {
          const args = Array.isArray(body?.args) ? body.args : [];
          if (args[0] === "canvas-route" && args[1] === "/?demo=1" && failSoftRouteOnce) {
            failSoftRouteOnce = false;
            return Response.json({ ok: false, error: "Failed opening native route /?demo=1" });
          }
          if (args[0] === "get" && args[1] === "errors") {
            return Response.json({
              ok: true,
              output:
                "2 error(s):\n\n  [12:01:27 +1s] ResizeObserver loop completed with undelivered notifications. http:302e312e34333232.runtime.localhost:7668/rn/3000?x=1",
            });
          }
          return Response.json({ ok: true, output: "" });
        }
        if (u.pathname === "/api/capture") {
          return Response.json({
            ok: true,
            files: [{ id: "ios-17-pro", dataBase64: fakePngB64 }],
          });
        }
        return new Response("not found", { status: 404 });
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ type: "ready" }));
        },
        message() {},
      },
    });
    const localApp = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    const dir = mkdtempSync(join(tmpdir(), "canvas-warm-slot-batch-"));

    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "WarmSlotApp", platforms: ["web", "ios"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");
      const paths = resolveCanvasPaths("warm-slot", dir);
      ensureCanvasDirs(paths);

      const mgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (p: string) => {
          if (p === "/api/canvas/start") {
            return {
              canvasUrl: `http://127.0.0.1:${mockDaemon.port}`,
              previewToken: "tok-warm-slot",
              authMode: "cubicle_token",
            };
          }
          return { credits: 200 };
        },
      });
      await mgr.connect({ localDevPort: localApp.port, allowLogin: false });
      reqs.length = 0;

      // Batch 1: 4 jobs on same slot (signed-out /, signed-out /?demo=1 [soft-fails], signed-in /, signed-in /settings)
      const warnings: string[] = [];
      const jobs = [
        {
          route: "/",
          target: "ios",
          theme: "dark",
          orientation: "portrait",
          viewport: { width: 402, height: 874, dpr: 2 },
          sessionId: DEFAULT_SESSION_ID,
          sessionFingerprint: DEFAULT_SESSION_ID,
          variantKey: "ios:dark:portrait",
          inputHash: "h-out-home",
        },
        {
          route: "/?demo=1",
          target: "ios",
          theme: "dark",
          orientation: "portrait",
          viewport: { width: 402, height: 874, dpr: 2 },
          sessionId: DEFAULT_SESSION_ID,
          sessionFingerprint: DEFAULT_SESSION_ID,
          variantKey: "ios:dark:portrait",
          inputHash: "h-out-demo",
        },
        {
          route: "/",
          target: "ios",
          theme: "dark",
          orientation: "portrait",
          viewport: { width: 402, height: 874, dpr: 2 },
          sessionId: SIGNED_IN_SESSION_ID,
          sessionFingerprint: "fp-signed-in",
          variantKey: "ios:dark:portrait@signed-in",
          inputHash: "h-in-home",
        },
        {
          route: "/settings",
          target: "ios",
          theme: "dark",
          orientation: "portrait",
          viewport: { width: 402, height: 874, dpr: 2 },
          sessionId: SIGNED_IN_SESSION_ID,
          sessionFingerprint: "fp-signed-in",
          variantKey: "ios:dark:portrait@signed-in",
          inputHash: "h-in-settings",
        },
      ];

      const captured = await captureSandboxBatch(mgr, jobs, paths, "WarmSlotApp", warnings, null, {
        sessionTokens: { accessToken: "jwt-1", refreshToken: "ref-1" },
      });

      // 3 of 4 routes succeeded; soft error on /?demo=1 emitted 1 warning
      expect(captured).toHaveLength(3);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("Failed opening native route /?demo=1");

      // CRITICAL: Only 1 cold /api/load across the ENTIRE 4-route batch (ZERO reboot cascade after soft route error!)
      const loadCalls = reqs.filter((r) => r.path === "/api/load");
      expect(loadCalls).toHaveLength(1);

      // /health called at most twice: 1 upfront + 1 re-check after the soft error (NOT before every route!)
      const healthCalls = reqs.filter((r) => r.path === "/health");
      expect(healthCalls).toHaveLength(2);

      // settings --theme dark sent ONLY ONCE on initial load (skipped on subsequent warm routes!)
      const themeCalls = reqs.filter(
        (r) => r.path === "/api/sim" && r.body?.args?.[0] === "settings",
      );
      expect(themeCalls).toHaveLength(1);

      // /api/canvas-auth called ONLY ONCE on signed-out -> signed-in transition (skipped on 2nd signed-in route!)
      const authCalls = reqs.filter((r) => r.path === "/api/canvas-auth");
      expect(authCalls).toHaveLength(1);

      // Benign ResizeObserver warning from `get errors 5` filtered cleanly to runtimeError: null!
      expect(captured.every((c: any) => c.entry.runtimeError === null)).toBe(true);

      // Verify fatal vs soft error classifier directly
      expect(isFatalSlotError(new Error("Failed opening native route /?demo=1"))).toBe(false);
      expect(isFatalSlotError(Object.assign(new Error("Bad gateway"), { status: 502 }))).toBe(true);
      expect(isFatalSlotError(new Error("Mobile sandbox is not connected."))).toBe(true);
      expect(isFatalSlotError(new Error("Failed to activate slot ios-17-pro"))).toBe(true);

      mgr.disconnect();
    } finally {
      mockDaemon.stop(true);
      localApp.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("macos-driver applies post-auth settle grace ONLY when transitioning into signed-in session", async () => {
    // 1. Single-launch script generator inserts grace sleep ONLY on signed-in transitions
    const fakeHandoff = {
      nonce: "a".repeat(32),
      urlForScheme: (s: string) => `${s}://__canvas/control?port=9999&nonce=${"a".repeat(32)}`,
    };
    const script = buildSingleLaunchMacosTestScript({
      runnable: [
        { job: { theme: "dark", sessionId: DEFAULT_SESSION_ID }, cleanRoute: "/" },
        { job: { theme: "dark", sessionId: SIGNED_IN_SESSION_ID }, cleanRoute: "/" },
        { job: { theme: "light", sessionId: SIGNED_IN_SESSION_ID }, cleanRoute: "/settings" },
        { job: { theme: "dark", sessionId: DEFAULT_SESSION_ID }, cleanRoute: "/" },
        { job: { theme: "dark", sessionId: SIGNED_IN_SESSION_ID }, cleanRoute: "/" },
      ],
      handoffs: [fakeHandoff, fakeHandoff, fakeHandoff, fakeHandoff, fakeHandoff],
      appPath: "/tmp/Demo.app",
      effectiveScheme: "demo-canvas",
      controlPort: 9999,
      testPrefix: "canvas-mac-grace",
      stderrMarkerPrefix: "__M_",
      postAuthSettleMs: 375,
    });
    const sleepMatches = script.match(/setTimeout\(r, 375\)/g) ?? [];
    // Transitions: job 1 (signed-out -> signed-in) and job 4 (signed-out -> signed-in), NOT job 2 (already signed-in)!
    expect(sleepMatches).toHaveLength(2);

    const zeroScript = buildSingleLaunchMacosTestScript({
      runnable: [{ job: { theme: "dark", sessionId: SIGNED_IN_SESSION_ID }, cleanRoute: "/" }],
      handoffs: [fakeHandoff],
      appPath: "/tmp/Demo.app",
      effectiveScheme: "demo-canvas",
      controlPort: 9999,
      testPrefix: "canvas-mac-grace-0",
      stderrMarkerPrefix: "__M_",
      postAuthSettleMs: 0,
    });
    expect(zeroScript).not.toContain("setTimeout(r,");

    // 2. DirectOneMacosDriver waits postAuthSettleMs before waitForSettle ONLY on signed-in transition
    const dir = mkdtempSync(join(tmpdir(), "canvas-mac-postauth-"));
    try {
      const appPath = createFakeMacosAppBundle(dir, "PostAuthApp");
      const ackTimestamps: number[] = [];
      const firstUnsettledAfterAck: number[] = [];
      let currentJobIdx = -1;

      const driver = createDirectOneMacosDriver({
        appDir: dir,
        worktreeRoot: dir,
        paths: { appRoot: dir },
        appPath,
        scheme: "postauth",
        canvasDev: true,
        postAuthSettleMs: 120,
        spawnApp: ({ sockPath }: any) => {
          const srv = net.createServer((conn) => {
            conn.setEncoding("utf8");
            let buf = "";
            conn.on("data", (chunk) => {
              buf += chunk;
              const nl = buf.indexOf("\n");
              if (nl < 0) return;
              const cmd = buf.slice(0, nl).trim();
              if (cmd === "unsettled") {
                if (currentJobIdx >= 0 && firstUnsettledAfterAck[currentJobIdx] === undefined) {
                  firstUnsettledAfterAck[currentJobIdx] = performance.now();
                }
                conn.end("\n");
                return;
              }
              if (cmd.startsWith("screenshot ")) {
                const outFile = cmd.slice("screenshot ".length).trim();
                writeFileSync(outFile, makeFakePng(2560, 1680));
                conn.end("ok\n");
                return;
              }
              conn.end("error unknown\n");
            });
          });
          srv.listen(sockPath);
          return {
            pid: 99998,
            exitCode: null,
            once() {},
            stderr: { on() {} },
            stop: async () => {
              await new Promise<void>((r) => srv.close(() => r()));
            },
          };
        },
        openUrl: async ({ url }: any) => {
          const u = new URL(url);
          const port = u.searchParams.get("port");
          const nonce = u.searchParams.get("nonce");
          await fetch(`http://127.0.0.1:${port}/api/canvas-control/${nonce}`);
          currentJobIdx += 1;
          ackTimestamps[currentJobIdx] = performance.now();
          await fetch(`http://127.0.0.1:${port}/api/canvas-control/${nonce}/ack`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ok: true }),
          });
        },
      });

      const warnings: string[] = [];
      const out = await driver.runBatch({
        runnable: [
          {
            job: { theme: "dark", sessionId: DEFAULT_SESSION_ID, variantKey: "m-out" },
            cleanRoute: "/",
          },
          {
            job: { theme: "dark", sessionId: SIGNED_IN_SESSION_ID, variantKey: "m-in-1" },
            cleanRoute: "/",
          },
          {
            job: { theme: "light", sessionId: SIGNED_IN_SESSION_ID, variantKey: "m-in-2" },
            cleanRoute: "/settings",
          },
        ],
        tokens: { accessToken: "jwt-mac", refreshToken: "ref-mac" },
        warnings,
      });

      expect(warnings).toEqual([]);
      expect(out).toHaveLength(3);
      const gap0 = firstUnsettledAfterAck[0] - ackTimestamps[0]; // signed-out: no grace wait
      const gap1 = firstUnsettledAfterAck[1] - ackTimestamps[1]; // signed-out -> signed-in: ~120ms grace wait!
      const gap2 = firstUnsettledAfterAck[2] - ackTimestamps[2]; // signed-in -> signed-in: no extra grace wait
      expect(gap0).toBeLessThan(80);
      expect(gap1).toBeGreaterThanOrEqual(95);
      expect(gap2).toBeLessThan(80);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("regression: sync fire-and-forget b.navigate() polls hasGetter until route settles, and query normalization aligns", async () => {
    const savedBridge = (globalThis as any).__disposablCanvasBridge;
    try {
      let current = "/";
      let evalCount = 0;
      (globalThis as any).__disposablCanvasBridge = {
        currentRoute: () => current,
        navigate: (target: string) => {
          // Synchronous fire-and-forget returning undefined; updates route asynchronously
          setTimeout(() => {
            current = "/?flag=&q=a%20b";
          }, 25);
        },
      };
      const res = await navigateViaCanvasBridge({
        route: "/?q=a+b&flag",
        pollIntervalMs: 10,
        maxPolls: 15,
        evalTenantJs: async (expr: string) => {
          evalCount += 1;
          return { ok: true, value: (0, eval)(expr) };
        },
      });
      expect(res).toEqual({ supported: true, skipped: false });
      // Must have polled currentRoute() until it actually updated rather than returning on eval #1!
      expect(evalCount).toBeGreaterThan(1);
      expect(current).toBe("/?flag=&q=a%20b");

      // Subsequent call with equivalent reordered query params skips in 1 eval
      evalCount = 0;
      const skipped = await navigateViaCanvasBridge({
        route: "/?flag&q=a+b",
        pollIntervalMs: 10,
        maxPolls: 5,
        evalTenantJs: async (expr: string) => {
          evalCount += 1;
          return { ok: true, value: (0, eval)(expr) };
        },
      });
      expect(skipped).toEqual({ supported: true, skipped: true });
      expect(evalCount).toBe(1);

      // Repeated query keys with different value ordering MUST NOT compare equal!
      current = "/?step=first&step=second";
      let navTargetSeen: string | null = null;
      (globalThis as any).__disposablCanvasBridge = {
        currentRoute: () => current,
        navigate: (target: string) => {
          navTargetSeen = target;
          current = target;
          return { ok: true };
        },
      };
      const diffOrder = await navigateViaCanvasBridge({
        route: "/?step=second&step=first",
        pollIntervalMs: 10,
        maxPolls: 5,
        evalTenantJs: async (expr: string) => ({ ok: true, value: (0, eval)(expr) }),
      });
      expect(diffOrder).toEqual({ supported: true, skipped: false });
      expect(navTargetSeen).toBe("/?step=second&step=first");
    } finally {
      if (savedBridge === undefined) delete (globalThis as any).__disposablCanvasBridge;
      else (globalThis as any).__disposablCanvasBridge = savedBridge;
    }
  });

  test("regression: isFatalSlotError classifies TimeoutError, HTTP 500/504, and undici cause.code as fatal", async () => {
    const sig = AbortSignal.timeout(1);
    await new Promise((r) => setTimeout(r, 15));
    const timeoutErr = sig.reason;
    expect(timeoutErr?.name).toBe("TimeoutError");
    expect(isFatalSlotError(timeoutErr)).toBe(true);
    expect(isFatalSlotError(Object.assign(new Error("Internal error"), { status: 500 }))).toBe(
      true,
    );
    expect(isFatalSlotError(Object.assign(new Error("Gateway timeout"), { status: 504 }))).toBe(
      true,
    );
    expect(
      isFatalSlotError(
        Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }),
      ),
    ).toBe(true);
    expect(isFatalSlotError(new Error("Mobile sandbox daemon did not return a frame"))).toBe(true);
    expect(isFatalSlotError(new Error("Failed opening native route /apps"))).toBe(false);
  });

  test("regression: stale cancelled connect() rejecting 402 does NOT clobber newer connection balanceCache", async () => {
    let rejectFirstStart!: (err: Error) => void;
    let startCalls = 0;
    const mockDaemon = Bun.serve({
      port: 0,
      fetch(req, server) {
        if (new URL(req.url).pathname === "/tunnel") {
          if (server.upgrade(req)) return;
          return new Response("upgrade failed", { status: 400 });
        }
        return Response.json({ ok: true });
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ type: "ready" }));
        },
        message() {},
      },
    });
    const localApp = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    try {
      const mgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (p: string) => {
          if (p === "/api/canvas/start") {
            startCalls += 1;
            if (startCalls === 1) {
              return new Promise((_res, rej) => {
                rejectFirstStart = rej;
              });
            }
            return {
              canvasUrl: `http://127.0.0.1:${mockDaemon.port}`,
              previewToken: "tok-new",
              authMode: "cubicle_token",
            };
          }
          return { credits: 500 };
        },
      });
      const firstConnect = mgr.connect({ localDevPort: localApp.port, allowLogin: false });
      firstConnect.catch(() => {});
      await new Promise((r) => setTimeout(r, 10));

      // User disconnects & starts a fresh connection after topping up
      mgr.disconnect();
      const secondStatus = await mgr.connect({ localDevPort: localApp.port, allowLogin: false });
      expect(secondStatus.connected).toBe(true);
      await mgr.checkBalance({ force: true });
      expect(mgr.getStatus().credits).toBe(500);

      // Slow 402 rejection from superseded Connect #1 arrives late
      rejectFirstStart(
        Object.assign(new Error("Out of Disposabl credits"), { code: "OUT_OF_CREDITS" }),
      );
      await firstConnect.catch(() => {});

      expect(mgr.getStatus().connected).toBe(true);
      expect(mgr.getStatus().credits).toBe(500);
      expect(mgr.getStatus().disconnectedReason).toBeNull();
      mgr.disconnect();
    } finally {
      mockDaemon.stop(true);
      localApp.stop(true);
    }
  });

  test("regression: captureSandboxBatch re-checks /health inside withMobileLock and forces canvas-route / on auth transition", async () => {
    const fakePngB64 = makeFakePng(402, 874).toString("base64");
    const simRoutes: string[] = [];
    const themeChanges: string[] = [];
    let currentTheme = "dark";
    let lockHeld = false;

    const mockDaemon = Bun.serve({
      port: 0,
      async fetch(req, server) {
        const u = new URL(req.url);
        if (u.pathname === "/tunnel") {
          if (server.upgrade(req)) return;
          return new Response("upgrade failed", { status: 400 });
        }
        const body = req.method === "POST" ? await req.json().catch(() => ({})) : undefined;
        if (u.pathname === "/health") {
          return Response.json({
            apiSim: true,
            maxActive: 4,
            items: [
              {
                id: "ios-17-pro",
                status: "ready",
                simId: "sim-locked-1",
                appTarget: String(localApp.port),
                currentTheme,
                currentRoute: "/",
                currentSessionId: "signed-out",
                currentSessionTag: "signed-out",
              },
            ],
          });
        }
        if (u.pathname === "/api/canvas-auth") return Response.json({ ok: true });
        if (u.pathname === "/api/sim") {
          const args = Array.isArray(body?.args) ? body.args : [];
          if (args[0] === "settings") themeChanges.push(args[2]);
          if (args[0] === "canvas-route") simRoutes.push(args[1]);
          return Response.json({ ok: true, output: "" });
        }
        if (u.pathname === "/api/capture") {
          return Response.json({ ok: true, files: [{ id: "ios-17-pro", dataBase64: fakePngB64 }] });
        }
        return Response.json({ ok: true });
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ type: "ready" }));
        },
        message() {},
      },
    });
    const localApp = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    const dir = mkdtempSync(join(tmpdir(), "canvas-lock-auth-nav-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "LockAuthApp", platforms: ["web", "ios"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");
      const paths = resolveCanvasPaths("lock-auth", dir);
      ensureCanvasDirs(paths);

      const mgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (p: string) =>
          p === "/api/canvas/start"
            ? {
                canvasUrl: `http://127.0.0.1:${mockDaemon.port}`,
                previewToken: "tok-lock",
                authMode: "cubicle_token",
              }
            : { credits: 100 },
      });
      await mgr.connect({ localDevPort: localApp.port, allowLogin: false });

      const jobs = [
        {
          route: "/",
          target: "ios",
          theme: "dark",
          orientation: "portrait",
          viewport: { width: 402, height: 874, dpr: 2 },
          sessionId: DEFAULT_SESSION_ID,
          sessionFingerprint: DEFAULT_SESSION_ID,
          variantKey: "ios:dark:portrait",
          inputHash: "h1",
        },
        {
          route: "/",
          target: "ios",
          theme: "dark",
          orientation: "portrait",
          viewport: { width: 402, height: 874, dpr: 2 },
          sessionId: SIGNED_IN_SESSION_ID,
          sessionFingerprint: "fp-in",
          variantKey: "ios:dark:portrait@signed-in",
          inputHash: "h2",
        },
      ];

      const warnings: string[] = [];
      const out = await captureSandboxBatch(mgr, jobs, paths, "LockAuthApp", warnings, null, {
        sessionTokens: { accessToken: "a", refreshToken: "r" },
        withMobileLock: async (fn: () => Promise<void>) => {
          // Simulate a concurrent live op mutating theme to "light" before batch acquires the lock!
          currentTheme = "light";
          lockHeld = true;
          try {
            return await fn();
          } finally {
            lockHeld = false;
          }
        },
      });
      expect(lockHeld).toBe(false);
      expect(warnings).toEqual([]);
      expect(out).toHaveLength(2);
      // Must detect the post-lock theme change ("light" -> "dark") instead of trusting stale pre-lock health!
      expect(themeChanges).toEqual(["dark"]);
      // Must re-navigate to "/" after signed-out -> signed-in auth transition!
      expect(simRoutes).toEqual(["/"]);
      mgr.disconnect();
    } finally {
      mockDaemon.stop(true);
      localApp.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("regression: connect() stops newly booted cloud sandbox if lazy getDevPort() fails", async () => {
    const apiCalls: string[] = [];
    let resolveStart!: (v: unknown) => void;
    const mgr = createSandboxManager({
      localSandbox: false,
      hasSession: () => true,
      callApi: async (p: string) => {
        apiCalls.push(p);
        if (p === "/api/canvas/start") {
          return new Promise((res) => {
            resolveStart = res;
          });
        }
        return { ok: true, credits: 100 };
      },
    });

    const err = await mgr
      .connect({
        getDevPort: async () => {
          throw new Error("one dev exited early");
        },
        allowLogin: false,
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("one dev exited early");

    // Once the in-flight /api/canvas/start finishes, orphaned cloud box is cleaned up via /api/canvas/stop
    resolveStart({
      canvasUrl: "https://sandbox.example.test",
      previewToken: "tok-orphan",
      authMode: "cubicle_token",
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(apiCalls).toContain("/api/canvas/stop");
  });
});
