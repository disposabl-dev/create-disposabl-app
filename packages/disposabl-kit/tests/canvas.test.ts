import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderBoardHtml } from "../canvas/board-html.mjs";
import {
  buildConvexAuthStorageState,
  buildLiveSnapshot,
  capturePeachDeviceBatch,
  captureWebGroup,
  createWarmCaptureRuntime,
  ensureAutoSignedInSession,
  isDestructiveTrigger,
  isDevConvexDeployment,
  loadVerifiedSessionState,
  loadWorktreeDevEnv,
  prepareCommandInvocation,
  remapLoopbackStorageState,
  resolveSourceKey,
} from "../canvas/capture.mjs";
import { createCanvasFlowRecorder } from "../canvas/e2e.mjs";
import { parseCanvasArgs } from "../canvas/index.mjs";
import {
  buildSyncPlan,
  discoverScreens,
  extractAppDesignTokens,
  matchDynamicRoute,
  routeToScreenId,
} from "../canvas/planner.mjs";
import { createSandboxManager, isSandboxEnvironment } from "../canvas/sandbox.mjs";
import { startCanvasBoardServer } from "../canvas/server.mjs";
import {
  addComment,
  deleteSession,
  formatCommentsPrompt,
  getSessionFingerprint,
  hasAuthState,
  lookupCacheEntry,
  readDiscoveredRoutes,
  readFlows,
  readSessions,
  recordDiscoveredRoutes,
  resolveCanvasPaths,
  upsertSession,
  writeCacheEntry,
  writeObjectBlob,
} from "../canvas/store.mjs";
import { canvasTriggerProps } from "../client/ui/utils";
import { buildSyntheticCanvasEmail, isNonProdCanvasSite } from "../server/auth/setup";

describe("@disposabl/kit canvas", () => {
  test("provides default signed-out and auto-provisioned signed-in users plus custom roles, rejects empty auth state, and never leaks secrets", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-users-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({
          name: "Demo",
          features: ["authentication"],
          platforms: ["web", "ios", "android"],
        }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      const paths = resolveCanvasPaths("demo", dir);

      // Default sessions always contain built-in signed-out AND default signed-in
      const initial = readSessions(paths);
      expect(initial.map((s) => s.id)).toEqual(["signed-out", "signed-in"]);
      expect(initial[0].hasSession).toBe(true);
      expect(initial[1].autoProvision).toBe(true);
      expect(initial[1].hasSession).toBe(false);

      // Empty storageState is never treated as a valid signed-in session
      expect(hasAuthState({ cookies: [], origins: [] })).toBe(false);
      expect(
        hasAuthState({
          cookies: [],
          origins: [{ origin: "http://127.0.0.1:3000", localStorage: [] }],
        }),
      ).toBe(false);
      expect(
        hasAuthState({
          cookies: [],
          origins: [
            {
              origin: "http://127.0.0.1:3000",
              localStorage: [{ name: "__convexAuthJWT", value: "tok" }],
            },
          ],
        }),
      ).toBe(true);

      expect(() =>
        upsertSession(paths, {
          id: "empty-role",
          label: "Empty",
          storageState: { cookies: [], origins: [] },
        }),
      ).toThrow(/No authentication session/i);

      const srv = await startCanvasBoardServer(paths, { port: 0, noSync: true });
      try {
        // Creating a custom Admin role succeeds and never leaks token secrets
        const res = await fetch(`${srv.url}/api/sessions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: "admin",
            label: "Admin",
            role: "Administrator",
            storageState: {
              cookies: [
                {
                  name: "session_token",
                  value: "secret_admin_tok",
                  domain: "127.0.0.1",
                  path: "/",
                },
              ],
              origins: [],
            },
          }),
        });
        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body.session).toMatchObject({
          id: "admin",
          label: "Admin",
          hasSession: true,
          cookieCount: 1,
        });
        expect(JSON.stringify(body)).not.toContain("secret_admin_tok");

        const st = await (await fetch(`${srv.url}/api/state`)).json();
        expect(st.sessions.map((s: { id: string }) => s.id)).toEqual([
          "signed-out",
          "signed-in",
          "admin",
        ]);
        expect(JSON.stringify(st)).not.toContain("secret_admin_tok");

        // Rotating session changes fingerprint for cache invalidation
        const fp1 = getSessionFingerprint(paths, "admin");
        upsertSession(paths, {
          id: "admin",
          label: "Admin",
          storageState: {
            cookies: [
              { name: "session_token", value: "rotated_tok", domain: "127.0.0.1", path: "/" },
            ],
            origins: [],
          },
        });
        expect(getSessionFingerprint(paths, "admin")).not.toBe(fp1);

        // Built-in signed-out and signed-in cannot be deleted; custom roles can
        expect(
          (await fetch(`${srv.url}/api/sessions/signed-out`, { method: "DELETE" })).status,
        ).toBe(400);
        expect(
          (await fetch(`${srv.url}/api/sessions/signed-in`, { method: "DELETE" })).status,
        ).toBe(400);
        expect((await fetch(`${srv.url}/api/sessions/admin`, { method: "DELETE" })).status).toBe(
          200,
        );
        expect(readSessions(paths).map((s) => s.id)).toEqual(["signed-out", "signed-in"]);
        expect(deleteSession(paths, "signed-in")).toBe(false);

        // Comments include role in AI fix prompt and point to disposabl-kit canvas
        const cm = addComment(paths, {
          screenId: "home",
          target: "web-desktop",
          theme: "dark",
          orientation: "landscape",
          sessionId: "signed-in",
          sessionLabel: "Signed in",
          route: "/",
          body: "Increase contrast on Account button",
        });
        const prompt = formatCommentsPrompt("demo", "main", [cm]);
        expect(prompt).toContain("Signed in (Signed in)");
        expect(prompt).toContain("disposabl-kit canvas");
        expect(existsSync(join(paths.cacheDir, "manifest.json"))).toBe(false);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("locks mobile simulators by default on localhost and unlocks automatically inside Disposabl sandbox", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-sandbox-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "MobileApp", platforms: ["web", "ios", "android"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      const paths = resolveCanvasPaths("mobile-app", dir);

      // Localhost mode: web & web-mobile unlocked, ios/ios-duo/android locked
      const localMgr = createSandboxManager({} as NodeJS.ProcessEnv);
      expect(localMgr.getStatus().mode).toBe("localhost");
      expect(localMgr.getStatus().mobileUnlocked).toBe(false);
      const localSrv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        sandboxManager: localMgr,
      });
      try {
        const st = await (await fetch(`${localSrv.url}/api/state`)).json();
        const byId = Object.fromEntries(
          st.availableTargets.map((t: { id: string; locked: boolean }) => [t.id, t.locked]),
        );
        expect(byId).toEqual({
          "web-desktop": false,
          "web-mobile": false,
          ios: true,
          "ios-duo": true,
          android: true,
        });
      } finally {
        await localSrv.close();
      }

      // Sandbox mode: mobile simulators unlocked automatically
      expect(isSandboxEnvironment({ DISPOSABL_SANDBOX: "1" } as NodeJS.ProcessEnv)).toBe(true);
      const sbMgr = createSandboxManager({ DISPOSABL_SANDBOX: "1" } as NodeJS.ProcessEnv);
      expect(sbMgr.getStatus().mode).toBe("sandbox");
      expect(sbMgr.getStatus().mobileUnlocked).toBe(true);
      const sbSrv = await startCanvasBoardServer(paths, {
        host: "127.0.0.1",
        port: 0,
        noSync: true,
        sandboxManager: sbMgr,
      });
      try {
        const st = await (await fetch(`${sbSrv.url}/api/state`)).json();
        const byId = Object.fromEntries(
          st.availableTargets.map((t: { id: string; locked: boolean }) => [t.id, t.locked]),
        );
        expect(byId).toEqual({
          "web-desktop": false,
          "web-mobile": false,
          ios: false,
          "ios-duo": false,
          android: false,
        });
      } finally {
        await sbSrv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("extracts app globals.css design tokens safely and injects them into Canvas HTML", () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-theme-"));
    try {
      mkdirSync(join(dir, "styles"), { recursive: true });
      writeFileSync(
        join(dir, "styles", "globals.css"),
        `:root {
  --background: light-dark(#faf9f6, #0c1220);
  --foreground: light-dark(#101a32, #faf9f6);
  --radius: 0.75rem;
  --primary: url(javascript:alert(1));
  --unknown-var: red;
}`,
      );
      const extracted = extractAppDesignTokens(dir, dir);
      expect(extracted.tokens["--background"]).toBe("light-dark(#faf9f6, #0c1220)");
      expect(extracted.tokens["--radius"]).toBe("0.75rem");
      expect(extracted.tokens["--primary"]).toBeUndefined();
      expect(extracted.tokens["--unknown-var"]).toBeUndefined();

      const html = renderBoardHtml({
        appId: "demo",
        appName: "Demo App",
        branch: "main",
        hasAppIcon: true,
        designTokens: extracted,
      });
      expect(html).toContain("--background: light-dark(#faf9f6, #0c1220);");
      expect(html).toContain("/api/app-icon");
      expect(html).toContain("Unlock Mobile Simulators");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("maps packages/backend/.env.local CONVEX_URL to VITE_CONVEX_URL and separates cache by sourceKey", () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-env-"));
    try {
      mkdirSync(join(dir, "packages", "backend"), { recursive: true });
      writeFileSync(
        join(dir, "packages", "backend", ".env.local"),
        "CONVEX_URL=https://demo-frog-1.convex.cloud\n",
      );
      const env = loadWorktreeDevEnv(dir, dir, {});
      expect(env.VITE_CONVEX_URL).toBe("https://demo-frog-1.convex.cloud");

      // Explicit env overrides file
      const overridden = loadWorktreeDevEnv(dir, dir, {
        VITE_CONVEX_URL: "https://override.convex.cloud",
      });
      expect(overridden.VITE_CONVEX_URL).toBe("https://override.convex.cloud");

      expect(resolveSourceKey({}, env)).not.toBe(resolveSourceKey({}, overridden));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("prevents TOCTOU session cache poisoning on web and native capture and guarantees collision-free IDs", async () => {
    expect(new Set(["/", "/home", "/a/b", "/a__b"].map(routeToScreenId)).size).toBe(4);

    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-toctou-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "Demo", platforms: ["web", "android"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      const paths = resolveCanvasPaths("demo", dir);

      const viewer = upsertSession(paths, {
        id: "account",
        label: "Account",
        storageState: {
          cookies: [{ name: "role", value: "viewer", domain: "127.0.0.1", path: "/" }],
          origins: [],
        },
      });
      const plan = buildSyncPlan(dir, {
        appId: "demo",
        targets: ["web-desktop", "android"],
        themes: ["dark"],
        orientations: ["portrait"],
        sessions: [viewer],
      });
      const webJob = plan.jobs.find((j) => j.engine === "web")!;
      const nativeJob = plan.jobs.find((j) => j.engine === "peach")!;

      // Rotate login to Admin before capture starts
      const admin = upsertSession(paths, {
        id: "account",
        label: "Account",
        storageState: {
          cookies: [{ name: "role", value: "admin", domain: "127.0.0.1", path: "/" }],
          origins: [],
        },
      });

      const fakeBrowser = {
        newContext: async () => {
          throw new Error("should not launch context");
        },
      };
      const w1: string[] = [];
      expect(
        await captureWebGroup(fakeBrowser, "http://127.0.0.1:3000", [webJob], paths, 1, w1),
      ).toEqual([]);
      expect(w1.some((w) => w.includes("saved login changed before capture"))).toBe(true);
      expect(lookupCacheEntry(paths, webJob.inputHash)).toBeNull();

      const w2: string[] = [];
      expect(
        await capturePeachDeviceBatch(
          fakeBrowser,
          "peach",
          { runtimeHost: "http://127.0.0.1:7668", bridgePort: 7668 },
          3000,
          [nativeJob],
          paths,
          w2,
        ),
      ).toEqual([]);
      expect(w2.some((w) => w.includes("saved login changed before capture"))).toBe(true);

      const adminPlan = buildSyncPlan(dir, {
        appId: "demo",
        targets: ["web-desktop"],
        themes: ["dark"],
        sessions: [admin],
      });
      expect(loadVerifiedSessionState(paths, adminPlan.jobs[0], []).ok).toBe(true);

      // Loopback storage remapping across dev ports
      const remapped = remapLoopbackStorageState(
        {
          cookies: [],
          origins: [{ origin: "http://127.0.0.1:3000", localStorage: [{ name: "k", value: "v" }] }],
        },
        "http://127.0.0.1:4555",
      );
      expect(
        remapped.origins.some((o: { origin: string }) => o.origin === "http://127.0.0.1:4555"),
      ).toBe(true);

      // CLI arg parsing
      const parsed = parseCanvasArgs(["sync", "--orientation", "p", "--theme", "dark"], dir);
      expect(parsed.subcommand).toBe("sync");
      expect(parsed.orientations).toEqual(["portrait"]);
      expect(parsed.themes).toEqual(["dark"]);

      // Kit route discovery supplements normal routes
      writeFileSync(
        join(dir, "one.config.ts"),
        "import { resolveApp } from '@disposabl/kit/one'\nexport default resolveApp({}).options\n",
      );
      const disc = discoverScreens(dir);
      expect(disc.screens.map((s) => s.route)).toContain("/");
      expect(disc.screens.map((s) => s.route)).toContain("/legal/privacy");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("discovers dynamic [id] routes, enforces maxPerPattern cap, and watches new route files live", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-dyn-watch-"));
    try {
      mkdirSync(join(dir, "routes", "items"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "Shop", platforms: ["web"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      writeFileSync(join(dir, "routes", "items", "[id].tsx"), "export default function Item() {}");

      const paths = resolveCanvasPaths("shop", dir);
      const initialDisc = discoverScreens(dir);
      expect(initialDisc.screens.map((s) => s.route)).toEqual(["/"]);
      expect(initialDisc.dynamicPatterns.map((d) => d.pattern)).toEqual(["/items/:id"]);

      // Pattern matching & maxPerPattern cap
      expect(matchDynamicRoute("/items/sku-1", initialDisc.dynamicPatterns)?.pattern).toBe(
        "/items/:id",
      );
      expect(matchDynamicRoute("/other/sku-1", initialDisc.dynamicPatterns)).toBeNull();

      recordDiscoveredRoutes(
        paths,
        [
          { route: "/items/sku-1", pattern: "/items/:id", fromRoute: "/", label: "Item 1" },
          { route: "/items/sku-2", pattern: "/items/:id", fromRoute: "/", label: "Item 2" },
          { route: "/items/sku-3", pattern: "/items/:id", fromRoute: "/", label: "Item 3" },
        ],
        { maxPerPattern: 2 },
      );
      expect(readDiscoveredRoutes(paths).map((r) => r.route)).toEqual([
        "/items/sku-1",
        "/items/sku-2",
      ]);

      const plan = buildSyncPlan(dir, {
        appId: "shop",
        targets: ["web-desktop"],
        themes: ["dark"],
        discoveredRoutes: readDiscoveredRoutes(paths),
      });
      const dynScreen = plan.screens.find((s) => s.route === "/items/sku-1");
      expect(dynScreen).toBeDefined();
      expect(dynScreen?.dynamicPattern).toBe("/items/:id");
      expect(dynScreen?.discoveredFrom).toBe("/");

      // Server-side fs.watch detects newly added route file cleanly
      let watchEvents = 0;
      const srv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watchDebounceMs: 60,
        onWatchChange: () => {
          watchEvents++;
        },
      });
      try {
        const before = await (await fetch(`${srv.url}/api/state`)).json();
        expect(before.watcher.active).toBe(true);
        expect(before.manifest.screens.map((s: { route: string }) => s.route)).not.toContain(
          "/settings",
        );

        writeFileSync(join(dir, "routes", "settings.tsx"), "export default function Settings() {}");
        const deadline = Date.now() + 2500;
        while (watchEvents === 0 && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 40));
        }
        expect(watchEvents).toBeGreaterThan(0);

        const after = await (await fetch(`${srv.url}/api/state`)).json();
        expect(after.watcher.changeCount).toBeGreaterThan(0);
        expect(after.manifest.screens.map((s: { route: string }) => s.route)).toContain(
          "/settings",
        );
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("emits dev UI state markers, filters destructive triggers, and hydrates probed sub-states", () => {
    expect(canvasTriggerProps("dialog")).toEqual({ "data-canvas-trigger": "dialog" });
    expect(canvasTriggerProps("sheet")).toEqual({ "data-canvas-trigger": "sheet" });
    expect(canvasTriggerProps("tab")).toEqual({ "data-canvas-trigger": "tab" });
    expect(canvasTriggerProps("menu")).toEqual({ "data-canvas-trigger": "menu" });

    // Destructive / side-effect trigger filtering
    expect(isDestructiveTrigger({ kind: "dialog", label: "Feedback", destructive: false })).toBe(
      false,
    );
    expect(isDestructiveTrigger({ kind: "tab", label: "Billing", destructive: false })).toBe(false);
    expect(
      isDestructiveTrigger({ kind: "dialog", label: "Delete account", destructive: false }),
    ).toBe(true);
    expect(isDestructiveTrigger({ kind: "menu", label: "Sign out", destructive: false })).toBe(
      true,
    );
    expect(isDestructiveTrigger({ kind: "dialog", label: "Open", destructive: true })).toBe(true);
    expect(isDestructiveTrigger({ kind: "dialog", label: "Save", type: "submit" })).toBe(true);
    expect(isDestructiveTrigger({ kind: "dialog", label: "Link", isLink: true })).toBe(true);
    expect(isDestructiveTrigger({ kind: "dialog", label: "Disabled", disabled: true })).toBe(true);

    // Hydrates cached probed sub-states into live snapshot
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-probed-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "App", platforms: ["web"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      const paths = resolveCanvasPaths("app", dir);
      const plan = buildSyncPlan(dir, { appId: "app", targets: ["web-desktop"], themes: ["dark"] });
      const job = plan.jobs[0];

      const tinyPng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );
      const defBlob = writeObjectBlob(paths, tinyPng, "png");
      const dlgBlob = writeObjectBlob(paths, Buffer.concat([tinyPng, Buffer.from("dlg")]), "png");
      const nodesBlob = writeObjectBlob(paths, Buffer.from("[]", "utf8"), "json");

      writeCacheEntry(paths, job.inputHash, {
        frameHash: defBlob.hash,
        frameFile: defBlob.fileName,
        nodesFile: nodesBlob.fileName,
        viewportWidth: 1440,
        viewportHeight: 900,
        contentWidth: 1440,
        contentHeight: 900,
        scrollable: false,
        bytes: defBlob.bytes,
        probedStates: [
          {
            id: "dialog-feedback",
            label: "Dialog: Feedback",
            kind: "dialog",
            triggerLabel: "Feedback",
            triggerRect: { x: 600, y: 400, w: 120, h: 44 },
            frameHash: dlgBlob.hash,
            frameFile: dlgBlob.fileName,
            nodesFile: nodesBlob.fileName,
            viewportWidth: 1440,
            viewportHeight: 900,
            contentWidth: 1440,
            contentHeight: 900,
            scrollable: false,
            bytes: dlgBlob.bytes,
          },
        ],
      });

      const snap = buildLiveSnapshot(paths, { targets: ["web-desktop"] });
      expect(snap.screens[0].states.map((s: { id: string }) => s.id)).toEqual([
        "default",
        "dialog-feedback",
      ]);
      expect(snap.screens[0].states[1].label).toBe("Dialog: Feedback");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("records E2E flows over HTTP and offline store and coordinates interactive live locks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-e2e-live-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "FlowApp", platforms: ["web", "ios"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      const paths = resolveCanvasPaths("flow-app", dir);
      const tinyPng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );

      const srv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        devPort: 4355,
      });
      try {
        const recorder = createCanvasFlowRecorder({
          flowId: "onboarding-journey",
          flowName: "Onboarding Journey",
          canvasUrl: srv.url,
          appId: "flow-app",
          cwd: dir,
          bestEffort: false,
        });
        const r1 = await recorder.captureBuffer(tinyPng, {
          label: "Empty Form",
          stateLabel: "Empty",
          route: "/get-started",
          viewportWidth: 1440,
          viewportHeight: 900,
        });
        expect(r1.ok).toBe(true);
        if (r1.ok) expect(r1.transport).toBe("http");

        const r2 = await recorder.captureBuffer(tinyPng, {
          label: "Validation Error",
          stateLabel: "Error",
          route: "/get-started",
          viewportWidth: 1440,
          viewportHeight: 900,
        });
        expect(r2.ok).toBe(true);

        const flowsResp = await (await fetch(`${srv.url}/api/flows`)).json();
        expect(flowsResp.flows.length).toBe(1);
        expect(flowsResp.flows[0].steps.map((s: { label: string }) => s.label)).toEqual([
          "Empty Form",
          "Validation Error",
        ]);

        // Interactive live lock lifecycle
        const enterRes = await fetch(`${srv.url}/api/interactive`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "enter",
            cardKey: "home|default|web-desktop:dark:landscape",
            screenId: "home",
            route: "/",
            target: "web-desktop",
          }),
        });
        expect(enterRes.status).toBe(200);
        const st = await (await fetch(`${srv.url}/api/state`)).json();
        expect(st.devUrl).toBe("http://127.0.0.1:4355");
        expect(st.interactive.activeCards.length).toBe(1);

        const exitRes = await fetch(`${srv.url}/api/interactive`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "exit",
            cardKey: "home|default|web-desktop:dark:landscape",
          }),
        });
        expect(exitRes.status).toBe(200);
        const stAfter = await (await fetch(`${srv.url}/api/state`)).json();
        expect(stAfter.interactive.activeCards.length).toBe(0);

        // Delete flow cleanly
        const delRes = await fetch(`${srv.url}/api/flows/onboarding-journey`, { method: "DELETE" });
        expect(delRes.status).toBe(200);
        expect(readFlows(paths)).toEqual([]);

        // Board HTML has Refresh label, live preview support, Inspect & Comment, dock Copy Comments, agent bridge, and valid inline JS
        const html = renderBoardHtml({ appId: "flow-app", appName: "FlowApp", branch: "main" });
        expect(html).toContain("sync-label");
        expect(html).toContain("Code updated · Apply");
        expect(html).toContain("Double-click to interact");
        expect(html).toContain("inspect-box");
        expect(html).toContain("app-brand");
        expect(html).toContain("data-tip");
        expect(html).toContain("dock-copy-btn");
        expect(html).toContain("window.__disposablCanvas");
        expect(html).toContain("flows-btn");
        const scriptMatch = html.match(/<script>([\s\S]*)<\/script>/);
        expect(scriptMatch).toBeTruthy();
        expect(() => new Function(scriptMatch![1])).not.toThrow();

        // Agent full comment lifecycle (add as agent -> edit -> resolve with note -> delete)
        const agRes = await fetch(`${srv.url}/api/comments`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            screenId: "home",
            route: "/",
            target: "web-desktop",
            theme: "dark",
            orientation: "landscape",
            author: "agent",
            body: "Button contrast below 4.5:1",
          }),
        });
        expect(agRes.status).toBe(201);
        const agCreated = (await agRes.json()).comment;
        expect(agCreated.author).toBe("agent");

        const editRes = await fetch(`${srv.url}/api/comments/${agCreated.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: "Increase CTA contrast to 7:1" }),
        });
        expect(editRes.status).toBe(200);
        expect((await editRes.json()).comment.body).toBe("Increase CTA contrast to 7:1");

        const resolveRes = await fetch(`${srv.url}/api/comments/${agCreated.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "resolved", resolutionNote: "Updated token" }),
        });
        expect(resolveRes.status).toBe(200);
        expect((await resolveRes.json()).comment.resolutionNote).toBe("Updated token");

        expect(
          (await fetch(`${srv.url}/api/comments/${agCreated.id}`, { method: "DELETE" })).status,
        ).toBe(200);
      } finally {
        await srv.close();
      }

      // Offline store fallback works when server is stopped
      const offlineRec = createCanvasFlowRecorder({
        flowId: "offline-flow",
        flowName: "Offline Flow",
        appId: "flow-app",
        cwd: dir,
        bestEffort: false,
      });
      const offRes = await offlineRec.captureBuffer(tinyPng, { label: "Offline Step", route: "/" });
      expect(offRes.ok).toBe(true);
      if (offRes.ok) expect(offRes.transport).toBe("store");
      expect(readFlows(paths).map((f) => f.id)).toEqual(["offline-flow"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("warm capture runtime reclaims idle resources without permanently closing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-idle-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "IdleApp", platforms: ["web"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      const paths = resolveCanvasPaths("idle-app", dir);
      const srv = await startCanvasBoardServer(paths, { port: 0, noSync: true, watch: false });
      try {
        const runtime = createWarmCaptureRuntime({ idleMs: 40 });
        try {
          const first = await runtime.acquire(dir, dir, { devUrl: srv.url, needBrowser: false });
          expect(first.dev.url).toBe(srv.url);
          // Wait past idle timeout so idle reclamation fires
          await new Promise((r) => setTimeout(r, 90));
          expect(runtime.getDevPort()).toBeNull();
          // Re-acquiring after idle timeout must still succeed (not throw "Capture runtime closed.")
          const second = await runtime.acquire(dir, dir, { devUrl: srv.url, needBrowser: false });
          expect(second.dev.url).toBe(srv.url);
        } finally {
          await runtime.close();
        }
        // Explicit close() must reject future acquires
        await expect(
          runtime.acquire(dir, dir, { devUrl: srv.url, needBrowser: false }),
        ).rejects.toThrow(/Capture runtime closed/i);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enforces dev-only security guards on decoupled Convex session minting and handles mobile sandbox disconnect/resume", async () => {
    // Server-side non-prod site guard
    expect(isNonProdCanvasSite("https://tremendous-frog-61.convex.site")).toBe(true);
    expect(isNonProdCanvasSite("http://127.0.0.1:4355")).toBe(true);
    expect(isNonProdCanvasSite("http://localhost:3000")).toBe(true);
    expect(isNonProdCanvasSite("https://www.disposabl.dev")).toBe(false);
    expect(isNonProdCanvasSite("https://myapp.com")).toBe(false);

    // Synthetic email namespace prevents impersonating real user emails
    expect(buildSyntheticCanvasEmail("signed-in-a1b2c3d4")).toBe(
      "canvas-signed-in-a1b2c3d4@canvas.disposabl.local",
    );
    expect(() => buildSyntheticCanvasEmail("alice@gmail.com")).toThrow(
      /Invalid canvas session key/i,
    );

    // Client-side dev deployment guard refuses prod: and preview:
    expect(isDevConvexDeployment("dev:tremendous-frog-61 # team: yast-ai")).toBe(true);
    expect(isDevConvexDeployment("local:demo")).toBe(true);
    expect(isDevConvexDeployment("prod:patient-giraffe-483")).toBe(false);
    expect(isDevConvexDeployment("preview:branch-1")).toBe(false);
    expect(isDevConvexDeployment("")).toBe(false);

    // Builds exact @convex-dev/auth NamespacedStorage localStorage entries
    const st = buildConvexAuthStorageState(
      "http://127.0.0.1:4355",
      "https://tremendous-frog-61.convex.cloud",
      { accessToken: "jwt-123", refreshToken: "ref-456" },
    );
    expect(st.origins[0].origin).toBe("http://127.0.0.1:4355");
    expect(st.origins[0].localStorage).toEqual([
      { name: "__convexAuthJWT_httpstremendousfrog61convexcloud", value: "jwt-123" },
      { name: "__convexAuthRefreshToken_httpstremendousfrog61convexcloud", value: "ref-456" },
    ]);

    // Refuses to mint when worktree points to prod deployment
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-prod-guard-"));
    try {
      mkdirSync(join(dir, "packages", "backend"), { recursive: true });
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      writeFileSync(
        join(dir, "packages", "backend", ".env.local"),
        "CONVEX_DEPLOYMENT=prod:patient-giraffe-483\nCONVEX_URL=https://patient-giraffe-483.convex.cloud\n",
      );
      const paths = resolveCanvasPaths("demo", dir);
      const res = await ensureAutoSignedInSession(paths, "http://127.0.0.1:4355", null, {
        env: {},
      });
      expect(res.ok).toBe(false);
      expect(res.reason).toContain("Refusing to mint Canvas session against non-dev");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // Mobile sandbox disconnect marks wasConnected & disconnectedReason while Web stays unaffected
    const mgr = createSandboxManager({} as NodeJS.ProcessEnv);
    mgr.markDisconnected("timeout", "Mobile sandbox stopped after timeout.");
    expect(mgr.getStatus().connected).toBe(false);
    expect(mgr.getStatus().wasConnected).toBe(true);
    expect(mgr.getStatus().disconnectedReason).toBe("timeout");

    mgr.markDisconnected("credits", "Out of credits");
    expect(mgr.getStatus().disconnectedReason).toBe("credits");

    const html = renderBoardHtml({ appId: "demo", appName: "Demo", branch: "main" });
    expect(html).toContain("Resume Mobile Sandbox");
    expect(html).toContain("Go to Billing & Add Credits");
    expect(html).toContain("↻ Resume Mobile");
  });

  test("discovers Next.js src/app routes, hashes tsconfig path aliases, quotes Windows .cmd binaries, and isolates fallback frames by session fingerprint", () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-canvas-p1-fixes-"));
    try {
      mkdirSync(join(dir, "src", "app", "billing"), { recursive: true });
      mkdirSync(join(dir, "src", "components"), { recursive: true });
      writeFileSync(
        join(dir, "tsconfig.json"),
        `{\n  // path alias\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"], }, },\n}\n`,
      );
      writeFileSync(
        join(dir, "src", "components", "Header.tsx"),
        "export const Header = () => 'v1';",
      );
      writeFileSync(
        join(dir, "src", "app", "page.tsx"),
        `import { Header } from "@/components/Header";\nexport default function Home() { return Header(); }\n`,
      );
      writeFileSync(
        join(dir, "src", "app", "billing", "page.tsx"),
        "export default function Billing() { return 'billing'; }",
      );

      const disc = discoverScreens(dir);
      expect(disc.screens.map((s) => s.route)).toEqual(["/", "/billing"]);

      const plan1 = buildSyncPlan(dir, { appId: "next-app", targets: ["web-desktop"] });
      const hash1 = plan1.screens.find((s) => s.route === "/")!.baseHash;
      writeFileSync(
        join(dir, "src", "components", "Header.tsx"),
        "export const Header = () => 'v2';",
      );
      const plan2 = buildSyncPlan(dir, { appId: "next-app", targets: ["web-desktop"] });
      const hash2 = plan2.screens.find((s) => s.route === "/")!.baseHash;
      expect(hash2).not.toBe(hash1);

      // Windows .cmd quoting preserves paths with spaces and JSON args
      const inv = prepareCommandInvocation(
        "C:\\Users\\Jane Doe\\app\\node_modules\\.bin\\convex.cmd",
        ["run", "auth:mintCanvasSession", '{"sessionKey":"a"}'],
        "win32",
      );
      expect(inv.command).toMatch(/cmd\.exe$/i);
      expect(inv.args[0]).toBe("/d");
      expect(inv.args[3]).toContain('"C:\\Users\\Jane Doe\\app\\node_modules\\.bin\\convex.cmd"');
      expect(inv.extraOpts.windowsVerbatimArguments).toBe(true);

      // Fallback frames are isolated by session fingerprint when login changes under the same ID
      const paths = resolveCanvasPaths("next-app", dir);
      const fallbackVariants = new Map();
      upsertSession(paths, {
        id: "signed-in",
        label: "Signed in",
        storageState: { cookies: [{ name: "sid", value: "acct-A" }], origins: [] },
      });
      const planA = buildSyncPlan(dir, {
        appId: "next-app",
        targets: ["web-desktop"],
        sessions: readSessions(paths),
      });
      const jobA = planA.jobs.find(
        (j) => j.route === "/" && j.variantKey === "web-desktop:light:landscape@signed-in",
      )!;
      const blob = writeObjectBlob(paths, Buffer.from("fake-png"), "png");
      writeCacheEntry(paths, jobA.inputHash, {
        frameHash: blob.hash,
        frameFile: blob.fileName,
        viewportWidth: 1440,
        viewportHeight: 900,
        contentWidth: 1440,
        contentHeight: 900,
        scrollable: false,
      });
      const snapA = buildLiveSnapshot(paths, { targets: ["web-desktop"], fallbackVariants });
      expect(
        snapA.screens[0].states[0].variants["web-desktop:light:landscape@signed-in"],
      ).toBeTruthy();

      // Rotate saved login under the same session ID -> old account's fallback must NOT leak
      upsertSession(paths, {
        id: "signed-in",
        label: "Signed in",
        storageState: { cookies: [{ name: "sid", value: "acct-B" }], origins: [] },
      });
      const snapB = buildLiveSnapshot(paths, { targets: ["web-desktop"], fallbackVariants });
      expect(
        snapB.screens[0].states[0].variants["web-desktop:light:landscape@signed-in"],
      ).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
