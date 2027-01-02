import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveInteractiveTargetUrl, runCanvasSync } from "../canvas/capture.mjs";
import { launchCdpBrowser } from "../canvas/cdp.mjs";
import { createCanvasControlServer } from "../canvas/macos-driver.mjs";
import { buildSyncPlan } from "../canvas/planner.mjs";
import { isSandboxEnvironment, readLocalPeachDaemon } from "../canvas/sandbox.mjs";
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
});
