import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveInteractiveTargetUrl, runCanvasSync } from "../canvas/capture.mjs";
import { launchCdpBrowser } from "../canvas/cdp.mjs";
import { createCanvasControlServer } from "../canvas/macos-driver.mjs";
import { buildSyncPlan } from "../canvas/planner.mjs";
import {
  createSandboxManager,
  isSandboxEnvironment,
  readLocalPeachDaemon,
} from "../canvas/sandbox.mjs";
import { startCanvasBoardServer } from "../canvas/server.mjs";
import {
  addSavedState,
  deleteSavedState,
  ensureCanvasDirs,
  readBoardStateConfig,
  readSavedStates,
  resolveCanvasPaths,
  updateBoardStateConfig,
  updateSavedState,
  writeCacheEntry,
  writeObjectBlob,
} from "../canvas/store.mjs";
import { resolveApp } from "../one.ts";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

describe("Canvas cloud sandbox default, derived dev bridge, frameless Peach, COOP/COEP & multi-state board", () => {
  test("one.ts derives native Canvas dev bridge from `one dev` argv with zero extra env vars and strips it in build", () => {
    const prevArgv = [...process.argv];
    const prevCanvas = process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevGha = process.env.GITHUB_ACTIONS;
    try {
      delete process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV;
      delete process.env.GITHUB_ACTIONS;
      process.env.NODE_ENV = "development";
      const manifest = {
        name: "Demo",
        id: "dev.example.demo",
        scheme: "demo",
        platforms: ["web", "ios", "android", "macos"],
      };

      process.argv = ["bun", "/$bunfs/root/one", "dev", "--port", "3000"];
      const devRes = resolveApp(manifest);
      expect(
        (devRes.options as any).nativeCompiler?.define?.[
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV"
        ],
      ).toBe(JSON.stringify("1"));
      expect(
        (devRes.options as any).nativeCompiler?.define?.[
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_EPHEMERAL"
        ],
      ).toBe(JSON.stringify("0"));
      expect((devRes.options as any).router?.linking?.exclude).toContain("/__canvas");

      process.argv = ["bun", "/$bunfs/root/one", "build", "--target", "ios"];
      const buildRes = resolveApp(manifest);
      expect(
        (buildRes.options as any).nativeCompiler?.define?.[
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV"
        ],
      ).toBe(JSON.stringify("0"));
      expect(
        (buildRes.options as any).nativeCompiler?.define?.[
          "process.env.ONE_PUBLIC_DISPOSABL_CANVAS_EPHEMERAL"
        ],
      ).toBe(JSON.stringify("0"));
      expect((buildRes.options as any).router).toBeUndefined();
    } finally {
      process.argv = prevArgv;
      if (prevCanvas === undefined) delete process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV;
      else process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV = prevCanvas;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevGha === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = prevGha;
    }
  });

  test("readLocalPeachDaemon ignores ~/.peach/daemon.json by default on laptops and resolveInteractiveTargetUrl routes to cloud sandbox", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "canvas-cloud-default-"));
    try {
      const daemonPath = join(tmp, "daemon.json");
      writeFileSync(
        daemonPath,
        JSON.stringify({ pid: process.pid, host: "127.0.0.1", bridgePort: 7668 }),
      );
      // Explicit peachHome still resolves (for tests / explicit opt-in)
      expect(readLocalPeachDaemon({ peachHome: tmp })?.port).toBe(7668);
      // Default laptop resolution checks only /run/peachd/daemon.json
      const defaultDaemon = readLocalPeachDaemon();
      if (defaultDaemon) {
        expect(defaultDaemon.source).toBe("sandbox");
      } else {
        expect(isSandboxEnvironment()).toBe(false);
      }

      // Cloud sandbox routing on laptops
      const remoteLive = await resolveInteractiveTargetUrl({
        target: "ios",
        orientation: "portrait",
        devUrl: "http://127.0.0.1:3000",
        devPort: 3000,
        sandboxStatus: { localSandbox: false, localMode: null, connected: true },
        sandboxBrowserUrl: "https://sandbox.example/?token=abc",
      });
      expect(remoteLive.kind).toBe("remote-sandbox");

      const disconnectedLive = await resolveInteractiveTargetUrl({
        target: "ios",
        orientation: "portrait",
        devUrl: "http://127.0.0.1:3000",
        devPort: 3000,
        sandboxStatus: { localSandbox: false, localMode: null, connected: false },
      });
      expect(disconnectedLive.kind).toBe("unavailable");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("createCanvasControlServer enforces loopback/*.localhost CORS allowlist and rejects remote origins", async () => {
    const ctrl = await createCanvasControlServer();
    try {
      const handoff = ctrl.registerHandoff({ sessionId: "signed-in", tokens: null });
      const base = `http://127.0.0.1:${ctrl.port}/api/canvas-control/${handoff.nonce}`;

      const preflight = await fetch(base, {
        method: "OPTIONS",
        headers: { Origin: "http://302e312e34333232.runtime.localhost:7668" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(
        "http://302e312e34333232.runtime.localhost:7668",
      );

      const badOrigin = await fetch(base, {
        method: "GET",
        headers: { Origin: "https://evil.example.com" },
      });
      expect(badOrigin.status).toBe(403);

      // Nonce was NOT consumed by the rejected origin
      const ok = await fetch(base, {
        method: "GET",
        headers: { Origin: "http://302e312e34333232.runtime.localhost:7668" },
      });
      expect(ok.status).toBe(200);
      expect(ok.headers.get("access-control-allow-origin")).toBe(
        "http://302e312e34333232.runtime.localhost:7668",
      );
    } finally {
      await ctrl.close();
    }
  });

  test("store.mjs persists boardConfig and saved states atomically, and server.mjs serves COOP/COEP conditionally + 402 out-of-credits + cache-first sync", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-states-srv-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "StateApp", platforms: ["web", "ios", "android"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      const paths = resolveCanvasPaths("StateApp", dir);
      ensureCanvasDirs(paths);

      // 1. Store CRUD & validation
      expect(readBoardStateConfig(paths)).toEqual({
        layout: "stacked",
        sessions: ["signed-out"],
        themes: [],
        showSavedStates: true,
        collapsedGroups: [],
      });
      const updatedCfg = updateBoardStateConfig(paths, {
        layout: "grouped",
        sessions: ["signed-out", "signed-in"],
        themes: ["light", "dark"],
        collapsedGroups: ["light:signed-in"],
      });
      expect(updatedCfg.layout).toBe("grouped");
      expect(updatedCfg.sessions).toEqual(["signed-out", "signed-in"]);
      expect(updatedCfg.themes).toEqual(["light", "dark"]);

      const blob = writeObjectBlob(paths, TINY_PNG, "png");
      const created = addSavedState(paths, {
        name: "Settings sheet open",
        group: "Settings",
        screenId: "home",
        route: "/",
        target: "ios",
        theme: "light",
        orientation: "portrait",
        sessionId: "signed-out",
        frameFile: blob.fileName,
        nodesFile: null,
        viewportWidth: 402,
        viewportHeight: 874,
        contentWidth: 402,
        contentHeight: 874,
        scrollable: false,
      });
      expect(created.id).toMatch(/^st_[a-f0-9]{12}$/);
      expect(readSavedStates(paths)).toHaveLength(1);
      expect(updateSavedState(paths, created.id, { name: "Sheet v2", group: "Modals" })?.name).toBe(
        "Sheet v2",
      );
      expect(deleteSavedState(paths, created.id)).toBe(true);
      expect(readSavedStates(paths)).toHaveLength(0);

      // 2. Cache-first runCanvasSync makes ZERO browser/sandbox calls when jobs are already cached
      const plan = buildSyncPlan(dir, {
        targets: ["web-desktop", "ios"],
        themes: ["light"],
        orientations: ["landscape", "portrait"],
      });
      for (const job of plan.jobs) {
        writeCacheEntry(paths, job.inputHash, {
          frameHash: blob.hash,
          frameFile: blob.fileName,
          nodesFile: null,
          viewportWidth: job.viewport.width,
          viewportHeight: job.viewport.height,
          contentWidth: job.viewport.width,
          contentHeight: job.viewport.height,
          scrollable: false,
        });
      }
      let checkRunningCalls = 0;
      let acquireCalls = 0;
      await runCanvasSync(paths, {
        targets: ["web-desktop", "ios"],
        themes: ["light"],
        orientations: ["landscape", "portrait"],
        warmRuntime: {
          acquire: async () => {
            acquireCalls += 1;
            throw new Error("should not acquire browser when fully cached");
          },
          getDevPort: () => 3000,
        },
        sandboxManager: {
          isLocalSandbox: () => false,
          getStatus: () => ({
            localSandbox: false,
            localMode: null,
            connected: false,
            mobileUnlocked: false,
          }),
          checkRunning: async () => {
            checkRunningCalls += 1;
            return { connected: false, mobileUnlocked: false };
          },
        },
      });
      expect(acquireCalls).toBe(0);
      expect(checkRunningCalls).toBe(0);

      // 3. Server COOP/COEP conditional headers + HTTP 402 OUT_OF_CREDITS + /api/board-config & /api/states
      let sandboxState = {
        localSandbox: false,
        localMode: null as null | "peach-daemon",
        signedIn: true,
        connected: false,
        connecting: false,
        sandboxRunning: false,
        mobileUnlocked: false,
        disconnectedReason: null as null | "credits" | "stopped",
        error: null as string | null,
        billingUrl: "https://www.disposabl.dev/pricing",
        credits: 0,
        hasCredits: false,
      };
      const board = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        devPort: 3000,
        sandboxManager: {
          isLocalSandbox: () => sandboxState.localSandbox,
          getStatus: () => ({ ...sandboxState }),
          getBrowserUrl: () => null,
          checkBalance: async () => ({ ...sandboxState }),
          checkRunning: async () => ({ ...sandboxState }),
          connect: async () => {
            const err = Object.assign(new Error("Out of Disposabl credits"), {
              code: "OUT_OF_CREDITS",
            });
            throw err;
          },
          markDisconnected: (reason: any, msg: any) => {
            sandboxState.disconnectedReason = reason;
            sandboxState.error = msg;
          },
          disconnect: () => {},
        },
      });
      try {
        const hdrs = { "X-Canvas-Token": board.authToken, "Content-Type": "application/json" };

        // Cloud sandbox mode: NO COOP/COEP on GET /
        const rootCloud = await fetch(`${board.url}/`);
        expect(rootCloud.status).toBe(200);
        expect(rootCloud.headers.get("cross-origin-opener-policy")).toBeNull();
        expect(rootCloud.headers.get("cross-origin-embedder-policy")).toBeNull();

        // Peach-daemon mode: sends COOP + COEP on GET /
        sandboxState.localSandbox = true;
        sandboxState.localMode = "peach-daemon";
        const rootPeach = await fetch(`${board.url}/`);
        expect(rootPeach.headers.get("cross-origin-opener-policy")).toBe("same-origin");
        expect(rootPeach.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
        sandboxState.localSandbox = false;
        sandboxState.localMode = null;

        // 0 credits connect returns HTTP 402 OUT_OF_CREDITS
        const connRes = await fetch(`${board.url}/api/sandbox/connect`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ target: "ios", theme: "light" }),
        });
        expect(connRes.status).toBe(402);
        const connJson = (await connRes.json()) as any;
        expect(connJson.code).toBe("OUT_OF_CREDITS");
        expect(connJson.billingUrl).toBe("https://www.disposabl.dev/pricing");

        // /api/board-config & /api/states round-trip
        const cfgRes = await fetch(`${board.url}/api/board-config`, {
          method: "PATCH",
          headers: hdrs,
          body: JSON.stringify({ layout: "stacked", sessions: ["signed-out"] }),
        });
        expect(cfgRes.status).toBe(200);

        const stRes = await fetch(`${board.url}/api/states`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({
            name: "Drawer open",
            group: "Nav",
            screenId: "home",
            route: "/",
            target: "web-desktop",
            theme: "light",
            orientation: "landscape",
            sessionId: "signed-out",
            frameFile: blob.fileName,
            viewportWidth: 1440,
            viewportHeight: 900,
            contentWidth: 1440,
            contentHeight: 900,
            scrollable: false,
          }),
        });
        expect(stRes.status).toBe(201);
        const stJson = (await stRes.json()) as any;
        expect(stJson.state.name).toBe("Drawer open");

        // Headless Chromium check: zero horizontal/vertical shift on desktop topbar across platform & state clicks!
        const browser = await launchCdpBrowser().catch(() => null);
        if (browser) {
          try {
            const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
            const page = await ctx.newPage();
            await page.goto(`${board.url}/`, { waitUntil: "domcontentloaded" });
            await page.waitForTimeout(600);
            const measureTabs = () =>
              page.evaluate(() => {
                const header = document.querySelector("header.lg\\:block");
                const tabs = [...document.querySelectorAll("header.lg\\:block nav button")].map(
                  (b) => {
                    const r = b.getBoundingClientRect();
                    return {
                      text: b.textContent?.trim(),
                      x: Math.round(r.x),
                      y: Math.round(r.y),
                      w: Math.round(r.width),
                    };
                  },
                );
                return {
                  headerH: header ? Math.round(header.getBoundingClientRect().height) : 0,
                  tabs,
                };
              });
            const before = await measureTabs();
            expect(before.headerH).toBeGreaterThan(70);
            expect(before.tabs.length).toBeGreaterThanOrEqual(4);

            // Click Web, Mobile Web, iPhone, All, Dark, Group, Stack and assert 0px tab shift!
            for (const label of ["Web", "Mobile Web", "iPhone", "All", "Dark", "Group", "Stack"]) {
              await page.evaluate((lbl) => {
                const btns = [...document.querySelectorAll("header.lg\\:block button")];
                const hit = btns.find((b) => b.textContent?.trim() === lbl);
                if (hit) (hit as HTMLButtonElement).click();
              }, label);
              await page.waitForTimeout(100);
              const after = await measureTabs();
              expect(after.headerH).toBe(before.headerH);
              expect(after.tabs).toEqual(before.tabs);
            }
            await ctx.close();
          } finally {
            await browser.close();
          }
        }
      } finally {
        await board.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("sandboxManager.login() starts non-blockingly, reuses in-flight login, updates signedIn + balance on approval, cancels cleanly, and is hidden in localSandbox", async () => {
    // 1. localSandbox === true never initiates device login and always exposes false/null login fields
    let localStartCalls = 0;
    const localMgr = createSandboxManager({
      localSandbox: true,
      startBrowserLogin: async () => {
        localStartCalls += 1;
        throw new Error("should not call startBrowserLogin in localSandbox mode");
      },
    });
    const localInit = localMgr.getStatus();
    expect(localInit.localSandbox).toBe(true);
    expect(localInit.signedIn).toBe(true);
    expect(localInit.loggingIn).toBe(false);
    expect(localInit.loginUrl).toBeNull();
    expect(localInit.loginCode).toBeNull();
    expect(localInit.loginExpiresAt).toBeNull();
    expect(localInit.loginError).toBeNull();
    const localAfterLogin = await localMgr.login();
    expect(localStartCalls).toBe(0);
    expect(localAfterLogin.loggingIn).toBe(false);
    expect(localAfterLogin.loginUrl).toBeNull();

    // 2. Non-blocking start, reuse in-flight without aborting, approve -> signedIn + balance check + state notifications
    let signedIn = false;
    let startCalls = 0;
    let waitCalls = 0;
    let balanceCalls = 0;
    const openedUrls: string[] = [];
    const waitSignals: AbortSignal[] = [];
    const transitions: Array<ReturnType<typeof localMgr.getStatus>> = [];
    let resolveWait!: (v: { origin: string; userId: string }) => void;

    const mgr = createSandboxManager({
      localSandbox: false,
      hasSession: () => signedIn,
      callApi: async (path: string) => {
        if (path === "/api/payments/balance") {
          balanceCalls += 1;
          return { credits: 420, plan: "pro" };
        }
        return {};
      },
      startBrowserLogin: async () => {
        startCalls += 1;
        return {
          status: "pending",
          origin: "https://www.disposabl.dev",
          request: `req_${startCalls}`,
          code: "ABCD-1234",
          url: `https://www.disposabl.dev/device?request=req_${startCalls}&code=ABCD1234`,
          expiresAt: Date.now() + 300_000,
        };
      },
      waitBrowserLogin: async (_origin: string, opts: { signal?: AbortSignal }) => {
        waitCalls += 1;
        if (opts?.signal) waitSignals.push(opts.signal);
        return await new Promise<{ origin: string; userId: string }>((res) => {
          resolveWait = res;
        });
      },
      openHttpUrl: (url: string) => {
        openedUrls.push(url);
        return true;
      },
      onStateChange: (st: any) => {
        transitions.push(st);
      },
    });

    const initial = mgr.getStatus();
    expect(initial.signedIn).toBe(false);
    expect(initial.loggingIn).toBe(false);
    expect(initial.loginUrl).toBeNull();
    expect(initial.loginCode).toBeNull();
    expect(initial.loginExpiresAt).toBeNull();
    expect(initial.loginError).toBeNull();

    const started = await mgr.login({ openBrowser: true });
    expect(started.signedIn).toBe(false);
    expect(started.loggingIn).toBe(true);
    expect(started.loginCode).toBe("ABCD-1234");
    expect(started.loginUrl).toBe("https://www.disposabl.dev/device?request=req_1&code=ABCD1234");
    expect(typeof started.loginExpiresAt).toBe("number");
    expect(started.loginError).toBeNull();
    expect(startCalls).toBe(1);
    expect(waitCalls).toBe(1);
    expect(openedUrls).toEqual([started.loginUrl!]);
    expect(transitions.some((t) => t.loggingIn && t.loginUrl === started.loginUrl)).toBe(true);

    // Calling login() again while unexpired reuses in-flight login without aborting or restarting
    const reused = await mgr.login({ openBrowser: true });
    expect(startCalls).toBe(1);
    expect(waitCalls).toBe(1);
    expect(waitSignals[0]?.aborted).toBe(false);
    expect(openedUrls).toHaveLength(2);
    expect(reused.loginUrl).toBe(started.loginUrl);

    const reusedSilent = await mgr.login({ openBrowser: false });
    expect(openedUrls).toHaveLength(2);
    expect(reusedSilent.loggingIn).toBe(true);

    // Approving browser login flips signedIn -> true, clears login fields, checks balance, notifies state change
    signedIn = true;
    resolveWait({ origin: "https://www.disposabl.dev", userId: "usr_1" });
    await new Promise((r) => setTimeout(r, 30));

    const approved = mgr.getStatus();
    expect(approved.signedIn).toBe(true);
    expect(approved.loggingIn).toBe(false);
    expect(approved.loginUrl).toBeNull();
    expect(approved.loginCode).toBeNull();
    expect(approved.loginExpiresAt).toBeNull();
    expect(approved.loginError).toBeNull();
    expect(balanceCalls).toBe(1);
    expect(approved.credits).toBe(420);
    expect(approved.plan).toBe("pro");
    expect(transitions.some((t) => t.signedIn && !t.loggingIn)).toBe(true);

    // 3. cancelLogin() aborts cleanly with no loginError; non-cancel rejection records loginError
    let rejectWait2!: (err: Error) => void;
    let lastSignal: AbortSignal | undefined;
    const cancelMgr = createSandboxManager({
      localSandbox: false,
      hasSession: () => false,
      startBrowserLogin: async () => ({
        status: "pending",
        origin: "https://www.disposabl.dev",
        request: "req_cancel",
        code: "EFGH-5678",
        url: "https://www.disposabl.dev/device?request=req_cancel&code=EFGH5678",
        expiresAt: Date.now() + 300_000,
      }),
      waitBrowserLogin: async (_origin: string, opts: { signal?: AbortSignal }) => {
        lastSignal = opts?.signal;
        return await new Promise((_res, rej) => {
          rejectWait2 = rej;
        });
      },
      openHttpUrl: () => true,
    });

    await cancelMgr.login({ openBrowser: false });
    expect(cancelMgr.getStatus().loggingIn).toBe(true);
    const cancelledSt = cancelMgr.cancelLogin();
    expect(lastSignal?.aborted).toBe(true);
    expect(cancelledSt.loggingIn).toBe(false);
    expect(cancelledSt.loginUrl).toBeNull();
    expect(cancelledSt.loginCode).toBeNull();
    expect(cancelledSt.loginError).toBeNull();
    rejectWait2(Object.assign(new Error("Login cancelled."), { code: "CANCELLED" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(cancelMgr.getStatus().loginError).toBeNull();

    // Non-cancel failure stores loginError and clears loggingIn
    await cancelMgr.login({ openBrowser: false });
    rejectWait2(new Error("Sign-in request expired. Try again."));
    await new Promise((r) => setTimeout(r, 20));
    expect(cancelMgr.getStatus().loggingIn).toBe(false);
    expect(cancelMgr.getStatus().loginUrl).toBeNull();
    expect(cancelMgr.getStatus().loginError).toBe("Sign-in request expired. Try again.");

    // 4. connect() when signed out also surfaces loginUrl/loginCode and cancels cleanly via cancelLogin()
    let rejectConnectWait!: (err: Error) => void;
    const connectMgr = createSandboxManager({
      localSandbox: false,
      hasSession: () => false,
      startBrowserLogin: async () => ({
        status: "pending",
        origin: "https://www.disposabl.dev",
        request: "req_conn",
        code: "WXYZ-9876",
        url: "https://www.disposabl.dev/device?request=req_conn&code=WXYZ9876",
        expiresAt: Date.now() + 300_000,
      }),
      waitBrowserLogin: async (_origin: string, opts: { signal?: AbortSignal }) =>
        await new Promise((_res, rej) => {
          rejectConnectWait = rej;
          opts?.signal?.addEventListener(
            "abort",
            () => rej(Object.assign(new Error("Login cancelled."), { code: "CANCELLED" })),
            { once: true },
          );
        }),
      openHttpUrl: () => true,
    });
    const connectPromise = connectMgr.connect({ localDevPort: 3000, allowLogin: true });
    await new Promise((r) => setTimeout(r, 20));
    const midConnect = connectMgr.getStatus();
    expect(midConnect.connecting).toBe(true);
    expect(midConnect.loggingIn).toBe(true);
    expect(midConnect.loginCode).toBe("WXYZ-9876");
    expect(midConnect.loginUrl).toBe(
      "https://www.disposabl.dev/device?request=req_conn&code=WXYZ9876",
    );
    connectMgr.cancelLogin();
    await expect(connectPromise).rejects.toThrow(/Login cancelled/i);
    const postCancel = connectMgr.getStatus();
    expect(postCancel.connecting).toBe(false);
    expect(postCancel.loggingIn).toBe(false);
    expect(postCancel.disconnectedReason).toBeNull();
    expect(postCancel.error).toBeNull();
    void rejectConnectWait;
  });

  test("POST /api/sandbox/login & /api/sandbox/login/cancel enforce X-Canvas-Token, push SSE updates, and render Sign in pill/modal cleanly with 0px desktop tab shift", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-local-login-srv-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "LoginApp", platforms: ["web", "ios", "android"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      const paths = resolveCanvasPaths("LoginApp", dir);
      ensureCanvasDirs(paths);

      let signedIn = false;
      let startSeq = 0;
      let resolveActiveWait: ((v: { origin: string; userId: string }) => void) | null = null;
      const loginUrlFor = (seq: number) =>
        `https://www.disposabl.dev/device?request=req_${seq}&code=LIVE4242`;

      const sandboxMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => signedIn,
        callApi: async (path: string) => {
          if (path === "/api/payments/balance") return { credits: 325, plan: "starter" };
          if (path === "/api/canvas/status") return { running: false };
          return {};
        },
        startBrowserLogin: async () => {
          startSeq += 1;
          return {
            status: "pending",
            origin: "https://www.disposabl.dev",
            request: `req_${startSeq}`,
            code: "LIVE-4242",
            url: loginUrlFor(startSeq),
            expiresAt: Date.now() + 300_000,
          };
        },
        waitBrowserLogin: async (_origin: string, opts: { signal?: AbortSignal }) =>
          await new Promise<{ origin: string; userId: string }>((res, rej) => {
            resolveActiveWait = res;
            opts?.signal?.addEventListener(
              "abort",
              () => rej(Object.assign(new Error("Login cancelled."), { code: "CANCELLED" })),
              { once: true },
            );
          }),
        openHttpUrl: () => true,
      });

      const board = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        devPort: 3000,
        sandboxManager: sandboxMgr,
      });
      try {
        const hdrs = { "X-Canvas-Token": board.authToken, "Content-Type": "application/json" };

        // 1. CSRF / token enforcement on both login endpoints
        const unauthLogin = await fetch(`${board.url}/api/sandbox/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ openBrowser: false }),
        });
        expect(unauthLogin.status).toBe(401);

        const unauthCancel = await fetch(`${board.url}/api/sandbox/login/cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        expect(unauthCancel.status).toBe(401);

        // 2. Open SSE stream and verify immediate "sandbox" updates on login & cancel
        const sseAbort = new AbortController();
        const sseRes = await fetch(`${board.url}/api/events`, {
          headers: { "X-Canvas-Token": board.authToken },
          signal: sseAbort.signal,
        });
        expect(sseRes.status).toBe(200);
        const reader = sseRes.body!.getReader();
        const decoder = new TextDecoder();
        let sseBuf = "";
        let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
        const readSseUntil = async (predicate: (chunk: string) => boolean, timeoutMs = 2000) => {
          const startIdx = sseBuf.length;
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const slice = sseBuf.slice(startIdx);
            if (predicate(slice)) return slice;
            if (!pendingRead) pendingRead = reader.read();
            const remaining = Math.max(1, deadline - Date.now());
            const next = await Promise.race([
              pendingRead.then((r) => ({ kind: "read" as const, r })),
              new Promise<{ kind: "timeout" }>((resolve) =>
                setTimeout(() => resolve({ kind: "timeout" }), Math.min(150, remaining)),
              ),
            ]);
            if (next.kind === "read") {
              pendingRead = null;
              if (next.r.done) break;
              if (next.r.value) {
                sseBuf += decoder.decode(next.r.value, { stream: true });
              }
            }
          }
          return sseBuf.slice(startIdx);
        };

        // Drain initial "connected" event
        await readSseUntil((s) => s.includes('"connected"'));

        const loginRes = await fetch(`${board.url}/api/sandbox/login`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ openBrowser: false }),
        });
        expect(loginRes.status).toBe(200);
        const loginJson = (await loginRes.json()) as any;
        expect(loginJson.ok).toBe(true);
        expect(loginJson.status.loggingIn).toBe(true);
        expect(loginJson.status.loginCode).toBe("LIVE-4242");
        expect(loginJson.status.loginUrl).toBe(loginUrlFor(1));

        const sseAfterLogin = await readSseUntil((s) => s.includes('"sandbox"'));
        expect(sseAfterLogin).toContain('"sandbox"');

        const cancelRes = await fetch(`${board.url}/api/sandbox/login/cancel`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({}),
        });
        expect(cancelRes.status).toBe(200);
        const cancelJson = (await cancelRes.json()) as any;
        expect(cancelJson.ok).toBe(true);
        expect(cancelJson.status.loggingIn).toBe(false);
        expect(cancelJson.status.loginUrl).toBeNull();

        const sseAfterCancel = await readSseUntil((s) => s.includes('"sandbox"'));
        expect(sseAfterCancel).toContain('"sandbox"');
        sseAbort.abort();

        // 3. Headless Chromium check: "Sign in" pill -> dialog -> waiting -> approved -> "Connect Mobile"
        // with 0px desktop topbar tab shift, plus hidden local login when localSandbox === true
        const browser = await launchCdpBrowser().catch(() => null);
        if (browser) {
          try {
            const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
            const page = await ctx.newPage();
            const pageErrors: string[] = [];
            const consoleErrors: string[] = [];
            page.on("pageerror", (err: Error) => pageErrors.push(err?.message || String(err)));
            page.on("console", (msg: { type: () => string; text: () => string }) => {
              if (msg.type() === "error") consoleErrors.push(msg.text());
            });
            await page.goto(`${board.url}/`, { waitUntil: "domcontentloaded" });
            await page.getByText("Sign in", { exact: true }).first().waitFor({
              state: "visible",
              timeout: 8000,
            });

            const measureHeader = () =>
              page.evaluate(() => {
                const header = document.querySelector("header.lg\\:block");
                const tabs = [...document.querySelectorAll("header.lg\\:block nav button")].map(
                  (b) => {
                    const r = b.getBoundingClientRect();
                    return {
                      text: b.textContent?.trim(),
                      x: Math.round(r.x),
                      y: Math.round(r.y),
                      w: Math.round(r.width),
                    };
                  },
                );
                const leftButtons = [
                  ...document.querySelectorAll(
                    "header.lg\\:block > div:first-child > div:first-child button",
                  ),
                ].map((b) => b.textContent?.trim());
                return {
                  headerH: header ? Math.round(header.getBoundingClientRect().height) : 0,
                  tabs,
                  leftButtons,
                };
              });

            const before = await measureHeader();
            expect(before.leftButtons).toContain("Sign in");
            expect(before.leftButtons).not.toContain("Connect Mobile");

            // Open Sign in dialog and start browser login
            await page.getByText("Sign in", { exact: true }).first().click();
            await page.getByText("Sign in with Disposabl").first().waitFor({
              state: "visible",
              timeout: 5000,
            });
            await page.getByText("Sign in with Disposabl").first().click();

            // Approval code & clickable link render immediately
            await page.getByText("LIVE-4242").first().waitFor({ state: "visible", timeout: 5000 });
            const approvalHref = await page.evaluate(() => {
              const link = [...document.querySelectorAll("a")].find((a) =>
                a.textContent?.includes("Open approval link"),
              );
              return link?.getAttribute("href") ?? null;
            });
            expect(approvalHref).toBe(loginUrlFor(2));

            // Topbar pill transitions to "Signing in…" with 0px shift on platform tabs!
            const whileSigningIn = await measureHeader();
            expect(whileSigningIn.leftButtons).toContain("Signing in…");
            expect(whileSigningIn.headerH).toBe(before.headerH);
            expect(whileSigningIn.tabs).toEqual(before.tabs);

            // Approve login -> dialog smoothly celebrates and shows credits; topbar transitions to "Connect Mobile" with 0px shift!
            signedIn = true;
            resolveActiveWait?.({ origin: "https://www.disposabl.dev", userId: "usr_ui" });
            await page.getByText("Signed in to Disposabl").first().waitFor({
              state: "visible",
              timeout: 6000,
            });
            await page.getByText("325 credits available").first().waitFor({
              state: "visible",
              timeout: 6000,
            });
            await page.getByText("Done", { exact: true }).first().click();
            await page.getByText("Connect Mobile", { exact: true }).first().waitFor({
              state: "visible",
              timeout: 5000,
            });

            const afterSignedIn = await measureHeader();
            expect(afterSignedIn.leftButtons).toContain("Connect Mobile");
            expect(afterSignedIn.leftButtons).not.toContain("Sign in");
            expect(afterSignedIn.headerH).toBe(before.headerH);
            expect(afterSignedIn.tabs).toEqual(before.tabs);
            expect(pageErrors).toEqual([]);
            expect(consoleErrors).toEqual([]);
            await ctx.close();

            // 4. Verify localSandbox === true completely hides local Sign in & Connect Mobile UI
            const localBoard = await startCanvasBoardServer(paths, {
              port: 0,
              noSync: true,
              watch: false,
              devPort: 3000,
              sandboxManager: createSandboxManager({ localSandbox: true }),
            });
            try {
              const ctxLocal = await browser.newContext({ viewport: { width: 1440, height: 900 } });
              const pageLocal = await ctxLocal.newPage();
              await pageLocal.goto(`${localBoard.url}/`, { waitUntil: "domcontentloaded" });
              await pageLocal.getByText("Comments").first().waitFor({
                state: "visible",
                timeout: 8000,
              });
              const localHeaderButtons = await pageLocal.evaluate(() =>
                [
                  ...document.querySelectorAll(
                    "header.lg\\:block > div:first-child > div:first-child button",
                  ),
                ].map((b) => b.textContent?.trim()),
              );
              expect(localHeaderButtons).not.toContain("Sign in");
              expect(localHeaderButtons).not.toContain("Signing in…");
              expect(localHeaderButtons).not.toContain("Connect Mobile");
              await ctxLocal.close();
            } finally {
              await localBoard.close();
            }
          } finally {
            await browser.close();
          }
        }
      } finally {
        await board.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
