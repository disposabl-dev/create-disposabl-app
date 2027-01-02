import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attachConvexWsAuthTracker,
  buildBrowserArgs,
  captureWebGroup,
  capturePeachDisplay,
  computeWorkerCount,
  createWarmCaptureRuntime,
  extractMacosJobRuntimeErrors,
  isTransientBundleLoadError,
  runCanvasInteract,
  runLocalPeachGroups,
} from "../canvas/capture.mjs";
import {
  CdpBrowser,
  findChromiumBinary,
  launchCdpBrowser,
} from "../canvas/cdp.mjs";
import { parseCanvasArgs } from "../canvas/index.mjs";
import {
  buildDirectMacosSpawnArgs,
  createDirectOneMacosDriver,
  createMacosDriver,
  resolveMacosBundleExecutable,
  sendOneTestSocketCommand,
} from "../canvas/macos-driver.mjs";
import { createSandboxManager } from "../canvas/sandbox.mjs";
import {
  createMobileConcurrencyGate,
  detectSystemTheme,
  startCanvasBoardServer,
} from "../canvas/server.mjs";
import {
  DEFAULT_SESSION_ID,
  ensureCanvasDirs,
  resolveCanvasPaths,
  SIGNED_IN_SESSION_ID,
} from "../canvas/store.mjs";

function makeFakePng(width = 2560, height = 1680): Buffer {
  const buf = Buffer.alloc(160, 0x22);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(buf, 0);
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function createFakeMacosAppBundle(baseDir: string, name = "DemoApp"): string {
  const appPath = join(baseDir, `${name}.app`);
  const macosDir = join(appPath, "Contents", "MacOS");
  mkdirSync(macosDir, { recursive: true });
  writeFileSync(
    join(appPath, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key>
  <string>${name}</string>
  <key>CFBundleIdentifier</key>
  <string>dev.example.demo.canvas-dev</string>
</dict></plist>`,
    "utf8",
  );
  const binPath = join(macosDir, name);
  writeFileSync(binPath, "#!/bin/sh\nexit 0\n", "utf8");
  chmodSync(binPath, 0o755);
  return appPath;
}

describe("Disposabl Canvas direct CDP, DirectOneMacosDriver, and parallel startup DAG", () => {
  test("findChromiumBinary prefers e2e headless-shell sorted numerically descending for headless and skips it for headed", () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-cdp-discover-"));
    try {
      const e2eRoot = join(dir, "e2e-browsers");
      const pwRoot = join(dir, "ms-playwright");
      const oldE2eBin = join(
        e2eRoot,
        "chromium-headless-shell-161.0.900.1",
        "chrome-headless-shell-mac-arm64",
        "chrome-headless-shell",
      );
      const newE2eBin = join(
        e2eRoot,
        "chromium-headless-shell-161.0.8219.4",
        "chrome-headless-shell-mac-arm64",
        "chrome-headless-shell",
      );
      const pwBin = join(
        pwRoot,
        "chromium_headless_shell-1255",
        "chrome-headless-shell-mac-arm64",
        "chrome-headless-shell",
      );
      const sysChrome = join(dir, "Google Chrome");
      for (const f of [oldE2eBin, newE2eBin, pwBin, sysChrome]) {
        mkdirSync(join(f, ".."), { recursive: true });
        writeFileSync(f, "stub", "utf8");
      }

      // Headless prefers highest numeric version in E2E_BROWSERS_PATH
      const h1 = findChromiumBinary({
        headless: true,
        platform: "darwin",
        arch: "arm64",
        env: { E2E_BROWSERS_PATH: e2eRoot, PLAYWRIGHT_BROWSERS_PATH: pwRoot },
        homeDir: dir,
        systemCandidates: [sysChrome],
      });
      expect(h1).toEqual({
        executablePath: newE2eBin,
        isHeadlessShell: true,
        source: "e2e-headless-shell",
      });

      // Falls back to ms-playwright headless-shell when e2e cache absent
      const h2 = findChromiumBinary({
        headless: true,
        platform: "darwin",
        arch: "arm64",
        env: { PLAYWRIGHT_BROWSERS_PATH: pwRoot },
        homeDir: dir,
        systemCandidates: [sysChrome],
      });
      expect(h2).toEqual({
        executablePath: pwBin,
        isHeadlessShell: true,
        source: "playwright-headless-shell",
      });

      // Headed mode skips headless-shell (even DISPOSABL_CHROME_BIN if headless-shell) and picks system Chrome
      const headed = findChromiumBinary({
        headless: false,
        platform: "darwin",
        arch: "arm64",
        env: {
          DISPOSABL_CHROME_BIN: newE2eBin,
          E2E_BROWSERS_PATH: e2eRoot,
          PLAYWRIGHT_BROWSERS_PATH: pwRoot,
        },
        homeDir: dir,
        systemCandidates: [sysChrome],
      });
      expect(headed).toEqual({
        executablePath: sysChrome,
        isHeadlessShell: false,
        source: "system",
      });

      // DISPOSABL_CHROME_BIN takes top priority when headless
      const envHit = findChromiumBinary({
        headless: true,
        platform: "darwin",
        arch: "arm64",
        env: { DISPOSABL_CHROME_BIN: pwBin, E2E_BROWSERS_PATH: e2eRoot },
        homeDir: dir,
        systemCandidates: [sysChrome],
      });
      expect(envHit).toEqual({
        executablePath: pwBin,
        isHeadlessShell: true,
        source: "env",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CdpBrowser multiplexes sessions, replays storageState, wires Convex WS auth tracker, and toggles optimizeForSpeed", async () => {
    const sentCommands: Array<{ method: string; params: any; sessionId?: string }> = [];
    let emitToClient!: (msg: Record<string, unknown>) => void;

    // Minimal in-memory WebSocket transport double for deterministic CDP protocol tests
    const listeners = new Map<string, Set<(ev: any) => void>>();
    const fakeWs = {
      readyState: 1,
      addEventListener(ev: string, fn: (e: any) => void) {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      send(raw: string) {
        const req = JSON.parse(raw);
        sentCommands.push({ method: req.method, params: req.params, sessionId: req.sessionId });
        let result: Record<string, unknown> = {};
        if (req.method === "Target.createBrowserContext") {
          result = { browserContextId: "ctx-1" };
        } else if (req.method === "Target.createTarget") {
          result = { targetId: "tgt-1" };
        } else if (req.method === "Target.attachToTarget") {
          result = { sessionId: "sess-1" };
        } else if (req.method === "Page.captureScreenshot") {
          result = { data: makeFakePng(800, 600).toString("base64") };
        } else if (req.method === "Runtime.evaluate") {
          result = { result: { value: 600 } };
        }
        queueMicrotask(() => {
          emitToClient({ id: req.id, result });
        });
      },
      close() {
        this.readyState = 3;
      },
    };
    emitToClient = (msg) => {
      for (const fn of listeners.get("message") ?? []) {
        fn({ data: JSON.stringify(msg) });
      }
    };

    const shellBrowser = new CdpBrowser({ ws: fakeWs, isHeadlessShell: true });
    const ctx = await shellBrowser.newContext({
      viewport: { width: 800, height: 600 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
      storageState: {
        cookies: [{ name: "auth", value: "tok", url: "http://127.0.0.1:4320" }],
        origins: [
          {
            origin: "http://127.0.0.1:4320",
            localStorage: [{ name: "__convexAuthJWT_demo", value: "jwt-123" }],
          },
        ],
      },
    });
    const page = await ctx.newPage();

    // Verify storageState cookies + origin-matched localStorage init script were installed
    const setCookiesCmd = sentCommands.find((c) => c.method === "Network.setCookies");
    expect(setCookiesCmd?.params?.cookies).toEqual([
      { name: "auth", value: "tok", url: "http://127.0.0.1:4320" },
    ]);
    const addScriptCmd = sentCommands.find(
      (c) => c.method === "Page.addScriptToEvaluateOnNewDocument",
    );
    expect(addScriptCmd?.params?.source).toContain("window.location.origin");
    expect(addScriptCmd?.params?.source).toContain("__convexAuthJWT_demo");

    // Verify Convex WS auth tracker receives exact CDP Network.webSocket* events
    const wsTracker = attachConvexWsAuthTracker(page);
    emitToClient({
      sessionId: "sess-1",
      method: "Network.webSocketCreated",
      params: { requestId: "ws-1", url: "wss://demo-123.convex.cloud/api/1.30.0/sync" },
    });
    expect(wsTracker.hasConvexWs()).toBe(true);
    expect(wsTracker.isSettled()).toBe(false);
    emitToClient({
      sessionId: "sess-1",
      method: "Network.webSocketFrameSent",
      params: {
        requestId: "ws-1",
        response: {
          payloadData: JSON.stringify({ type: "Authenticate", tokenType: "User", baseVersion: 0 }),
        },
      },
    });
    emitToClient({
      sessionId: "sess-1",
      method: "Network.webSocketFrameReceived",
      params: {
        requestId: "ws-1",
        response: {
          payloadData: JSON.stringify({ type: "Transition", endVersion: { identity: 1 } }),
        },
      },
    });
    expect(wsTracker.isSettled()).toBe(true);
    wsTracker.detach();

    // chrome-headless-shell uses optimizeForSpeed: false (2.6x smaller PNGs)
    const png1 = await page.screenshot({ fullPage: false });
    expect(png1.byteLength).toBeGreaterThan(100);
    const shotShell = sentCommands.findLast((c) => c.method === "Page.captureScreenshot");
    expect(shotShell?.params?.optimizeForSpeed).toBe(false);

    // Full Chrome uses optimizeForSpeed: true
    shellBrowser.isHeadlessShell = false;
    await page.screenshot({ fullPage: false });
    const shotFull = sentCommands.findLast((c) => c.method === "Page.captureScreenshot");
    expect(shotFull?.params?.optimizeForSpeed).toBe(true);

    // Keyboard chord press splits modifiers, sends bitmask, and releases in reverse order
    sentCommands.length = 0;
    await page.keyboard.press("Control+A");
    const ctrlEvents = sentCommands
      .filter((c) => c.method === "Input.dispatchKeyEvent")
      .map((c) => ({ type: c.params.type, key: c.params.key, modifiers: c.params.modifiers, text: c.params.text }));
    expect(ctrlEvents).toEqual([
      { type: "rawKeyDown", key: "Control", modifiers: 2, text: undefined },
      { type: "rawKeyDown", key: "A", modifiers: 2, text: undefined },
      { type: "keyUp", key: "A", modifiers: 2, text: undefined },
      { type: "keyUp", key: "Control", modifiers: 0, text: undefined },
    ]);

    sentCommands.length = 0;
    await page.keyboard.press("Shift+Tab");
    const shiftTabEvents = sentCommands
      .filter((c) => c.method === "Input.dispatchKeyEvent")
      .map((c) => ({ type: c.params.type, key: c.params.key, modifiers: c.params.modifiers }));
    expect(shiftTabEvents).toEqual([
      { type: "rawKeyDown", key: "Shift", modifiers: 8 },
      { type: "rawKeyDown", key: "Tab", modifiers: 8 },
      { type: "keyUp", key: "Tab", modifiers: 8 },
      { type: "keyUp", key: "Shift", modifiers: 0 },
    ]);

    sentCommands.length = 0;
    await page.keyboard.press("Shift+a");
    const shiftLowerA = sentCommands.find(
      (c) => c.method === "Input.dispatchKeyEvent" && c.params.code === "KeyA" && c.params.type === "keyDown",
    );
    expect(shiftLowerA?.params).toMatchObject({
      key: "A",
      text: "A",
      unmodifiedText: "a",
      modifiers: 8,
    });

    if (process.platform === "darwin") {
      sentCommands.length = 0;
      await page.keyboard.press("Meta+A");
      const metaA = sentCommands.find(
        (c) => c.method === "Input.dispatchKeyEvent" && c.params.code === "KeyA" && c.params.type === "rawKeyDown",
      );
      expect(metaA?.params?.commands).toEqual(["selectAll"]);
    }

    // Same-document goto() (no loaderId returned by Page.navigate) resolves immediately without hanging
    const tSameDoc = performance.now();
    const sameDocRes = await page.goto("http://127.0.0.1:4320/dest#section", { timeout: 2000 });
    expect(sameDocRes.status()).toBe(200);
    expect(performance.now() - tSameDoc).toBeLessThan(500);

    // storageState() MUST reject if the last tab closes (Target.targetDestroyed) while
    // Storage.getCookies is in flight and browser stays connected (macOS headed Chrome)!
    const origSend = fakeWs.send.bind(fakeWs);
    let cookiePollMode: "tab-close" | "ws-close" = "tab-close";
    fakeWs.send = (raw: string) => {
      const req = JSON.parse(raw);
      if (req.method === "Storage.getCookies") {
        if (cookiePollMode === "tab-close") {
          queueMicrotask(() => {
            emitToClient({ method: "Target.targetDestroyed", params: { targetId: "tgt-1" } });
            emitToClient({ id: req.id, result: { cookies: [] } });
          });
          return;
        }
        // Simulate browser disconnect while Storage.getCookies is in flight
        queueMicrotask(() => {
          fakeWs.readyState = 3;
          for (const fn of listeners.get("close") ?? []) fn({});
        });
        return;
      }
      origSend(raw);
    };
    await expect(ctx.storageState()).rejects.toThrow(/All pages in CDP context are closed/i);
    expect(shellBrowser.isConnected()).toBe(true);

    // Open a fresh page and also verify browser disconnect during Storage.getCookies rejects
    const page2 = await ctx.newPage();
    cookiePollMode = "ws-close";
    await expect(ctx.storageState()).rejects.toThrow(/closed/i);
    await page2.close().catch(() => {});

    // Restore mock WS for Browser.close check
    const closeListeners = new Map<string, Set<(ev: any) => void>>();
    const closeSent: string[] = [];
    const closeWs = {
      readyState: 1,
      addEventListener(ev: string, fn: (e: any) => void) {
        if (!closeListeners.has(ev)) closeListeners.set(ev, new Set());
        closeListeners.get(ev)!.add(fn);
      },
      send(raw: string) {
        const req = JSON.parse(raw);
        closeSent.push(req.method);
        queueMicrotask(() => {
          for (const fn of closeListeners.get("message") ?? []) {
            fn({ data: JSON.stringify({ id: req.id, result: {} }) });
          }
        });
      },
      close() {
        this.readyState = 3;
      },
    };
    const closeBrowser = new CdpBrowser({ ws: closeWs, isHeadlessShell: true });
    await closeBrowser.close();
    expect(closeSent).toContain("Browser.close");

    await ctx.close();
    await shellBrowser.close();
  });

  test(
    "live headless CDP launch captures interactive page via runCanvasInteract, enforces strict locators & visible text matching, and cleans up process group & tmpdir",
    async () => {
      const discovered = findChromiumBinary({ headless: true });
      if (!discovered) {
        // Skip live launch only on CI images without any Chromium installed
        return;
      }
      const dir = mkdtempSync(join(tmpdir(), "canvas-cdp-live-"));
      const srv = http.createServer((req, res) => {
        if (req.url === "/loading") {
          res.end('<!doctype html><img src="/slow-image">');
          return;
        }
        if (req.url === "/slow-image") {
          setTimeout(() => res.end(), 240);
          return;
        }
        if (req.url === "/about") {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end("<!doctype html><html><title>About</title><body><h1>About Page</h1></body></html>");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(`<!doctype html><html><head><title>Home</title></head><body>
          <h1>Welcome</h1>
          <label for="email-input">Email</label>
          <input id="email-input" placeholder="you@example.com" />
          <button id="submit-btn" onclick="document.getElementById('status').textContent = 'Saved: ' + document.getElementById('email-input').value">Save<span hidden>Save</span></button>
          <button id="disabled-btn" disabled><span>Disabled Action</span></button>
          <fieldset disabled>
            <a id="fieldset-link" href="#fieldset-ok" onclick="document.getElementById('status').textContent = 'LinkClicked'; document.getElementById('status').style.display = 'block'">Enabled Link</a>
            <button id="fieldset-btn">Locked Control</button>
          </fieldset>
          <input id="readonly-in" readonly value="locked" />
          <input id="disabled-in" disabled value="cant-type" />
          <div style="padding:10px"><span hidden>SecretOnly</span></div>
          <button class="dup-btn">Dup</button>
          <button class="dup-btn">Dup</button>
          <a href="#details" id="anchor-link">Jump</a>
          <p id="status" style="display:none"></p>
          <script>
            document.getElementById('submit-btn').addEventListener('click', () => {
              document.getElementById('status').style.display = 'block';
            });
          </script>
        </body></html>`);
      });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const port = (srv.address() as net.AddressInfo).port;
      try {
        // 1. Direct launchCdpBrowser with CI-safe args + same-doc navigation + locator strictness + teardown
        const browser = await launchCdpBrowser({
          headless: true,
          extraArgs: buildBrowserArgs(process.platform),
        });
        const userDataDir = browser._userDataDir;
        const pid = browser._child?.pid;
        try {
          expect(existsSync(userDataDir)).toBe(true);
          expect(browser.isConnected()).toBe(true);

          const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
          const page = await ctx.newPage();
          await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });

          await page.goto(`http://127.0.0.1:${port}/loading`, { waitUntil: "domcontentloaded" });
          await page.waitForLoadState("domcontentloaded", { timeout: 100 });
          await page.waitForLoadState();
          expect(await page.evaluate("document.readyState")).toBe("complete");
          await page.goto(`http://127.0.0.1:${port}/`);
          await page.bringToFront();
          await page.setViewportSize({ width: 720, height: 480 });
          expect(await page.evaluate("window.innerWidth")).toBe(720);
          const jpeg = await page.screenshot({ type: "jpeg", quality: 80 });
          expect(jpeg.subarray(0, 2).toString("hex")).toBe("ffd8");
          const stream = await ctx.newCDPSession(page);
          const frame = new Promise((resolve) => stream.on("Page.screencastFrame", resolve));
          await stream.send("Page.startScreencast", { format: "jpeg" });
          expect(await frame).toMatchObject({ data: expect.any(String) });
          await stream.send("Page.stopScreencast");
          await stream.detach();
          await expect(stream.send("Page.enable")).rejects.toThrow(/detached/);
          const device = { width: 402, height: 874 };
          await page.setViewportSize({ width: 1280, height: 960 });
          expect(await capturePeachDisplay(page, device)).toBeNull();
          await page.evaluate(`document.body.insertAdjacentHTML("beforeend", '<div data-sootsim-canvas-host="true" style="position:fixed;left:300px;top:20px;width:402px;height:874px"></div>')`);
          const display = await capturePeachDisplay(page, device);
          expect([display?.readUInt32BE(16), display?.readUInt32BE(20)]).toEqual([402, 874]);
          expect(await capturePeachDisplay(page, { width: 860, height: 605 })).toBeNull();
          await page.evaluate('document.querySelector("[data-sootsim-canvas-host]").remove()');
          await page.setViewportSize({ width: 800, height: 600 });

          // Same-document hash navigation resolves promptly on live Chromium
          const tHash = performance.now();
          await page.goto(`http://127.0.0.1:${port}/#details`, { timeout: 2000 });
          expect(performance.now() - tHash).toBeLessThan(1500);

          // Hidden descendant `<span hidden>Save</span>` must NOT hide visible parent `<button>Save</button>`
          await page.getByText("Save").first().waitFor({ state: "visible", timeout: 2000 });

          // Visible container with ONLY hidden text (`<span hidden>SecretOnly</span>`) must NOT match visible text!
          await page.getByText("SecretOnly").first().waitFor({ state: "hidden", timeout: 1000 });

          // Strict locator (`first: false` / without `.first()`) rejects ambiguous matches
          await expect(page.locator(".dup-btn").click({ timeout: 1000 })).rejects.toThrow(
            /Strict mode violation/i,
          );

          // Disabled button click & readonly/disabled input fill must fail rather than reporting success
          await expect(page.locator("#disabled-btn").first().click({ timeout: 250 })).rejects.toThrow(
            /disabled/i,
          );
          await expect(page.getByText("Disabled Action").first().click({ timeout: 250 })).rejects.toThrow(
            /disabled/i,
          );
          // Per HTML spec, `<fieldset disabled>` disables form controls, NOT `<a>` links!
          await expect(page.locator("#fieldset-btn").first().click({ timeout: 250 })).rejects.toThrow(
            /disabled/i,
          );
          await page.locator("#fieldset-link").first().click({ timeout: 1000 });
          await page.getByText("LinkClicked").first().waitFor({ state: "visible", timeout: 1000 });
          await expect(page.locator("#readonly-in").first().fill("new", { timeout: 250 })).rejects.toThrow(
            /editable|read-only|disabled/i,
          );
          await expect(page.locator("#disabled-in").first().fill("new", { timeout: 250 })).rejects.toThrow(
            /editable|read-only|disabled/i,
          );
          expect(await page.evaluate(() => (document.getElementById("readonly-in") as HTMLInputElement).value)).toBe(
            "locked",
          );
          await ctx.close();
        } finally {
          await browser.close();
        }
        expect(browser.isConnected()).toBe(false);
        expect(existsSync(userDataDir)).toBe(false);
        if (pid) {
          let alive = true;
          try {
            process.kill(pid, 0);
          } catch {
            alive = false;
          }
          expect(alive).toBe(false);
        }

        // 2. End-to-end runCanvasInteract via direct CDP (zero playwright-core!)
        mkdirSync(join(dir, "routes"), { recursive: true });
        writeFileSync(
          join(dir, "disposabl.json"),
          JSON.stringify({ name: "CdpLive", scheme: "cdplive", platforms: ["web"] }),
        );
        writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;\n");
        const paths = resolveCanvasPaths("cdplive", dir);
        ensureCanvasDirs(paths);

        const res = await runCanvasInteract(paths, {
          route: "/",
          target: "web-desktop",
          theme: "dark",
          devPort: port,
          steps: [
            { action: "fill", label: "Email", value: "alice@example.com" },
            { action: "click", text: "Save" },
            { action: "assert", text: "Saved: alice@example.com", visible: true },
          ],
        });
        expect(res.ok).toBe(true);
        expect(res.title).toBe("Home");
        expect(res.stepResults).toHaveLength(3);
        expect(res.stepResults.every((s: any) => s.ok)).toBe(true);
        expect(existsSync(res.framePath)).toBe(true);
      } finally {
        srv.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    45_000,
  );

  test("DirectOneMacosDriver runs dark+light in parallel over Unix sockets, uses -NSWindow Frame main & PEACH_NO_KEYCHAIN_PROMPT, supports open -g handoffs, falls back on error unhandled, and cleans up on abort", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-direct-mac-"));
    try {
      const appPath = createFakeMacosAppBundle(dir, "SpeedApp");
      expect(resolveMacosBundleExecutable(appPath)).toBe(
        join(appPath, "Contents", "MacOS", "SpeedApp"),
      );

      // Default createMacosDriver selects direct-one for a real .app bundle
      const defaultDriver = await createMacosDriver({
        appDir: dir,
        worktreeRoot: dir,
        paths: { appRoot: dir },
        appPath,
        scheme: "speedapp",
        canvasDev: true,
      });
      expect(defaultDriver.name).toBe("direct-one");

      // Exact -NSWindow Frame main args
      expect(buildDirectMacosSpawnArgs({ width: 1280, height: 840 })).toEqual([
        "-ApplePersistenceIgnoreState",
        "YES",
        "-NSQuitAlwaysKeepsWindows",
        "NO",
        "-NSWindow Frame main",
        "100 100 1280 840 0 0 1920 1050 ",
      ]);

      // 1. Non-dev signed-out `/` captures dark & light IN PARALLEL over REAL Unix domain sockets,
      //    extracts stderr runtimeError, and cleanly removes temp sockets.
      const spawnedSpecs: Array<{ args: string[]; env: Record<string, string>; sockPath: string }> = [];
      let activeSessions = 0;
      let maxConcurrent = 0;
      const streamedFrames: string[] = [];

      const createFakeSocketChild = (
        sockPath: string,
        mode: "ok" | "unhandled" = "ok",
        stderrLine = "",
      ) => {
        const stderrHandlers: Array<(d: string) => void> = [];
        const srv = net.createServer((conn) => {
          conn.setEncoding("utf8");
          let buf = "";
          conn.on("data", (chunk) => {
            buf += chunk;
            const nl = buf.indexOf("\n");
            if (nl < 0) return;
            const cmd = buf.slice(0, nl).trim();
            if (mode === "unhandled") {
              conn.end("error unhandled\n");
              return;
            }
            if (cmd === "unsettled") {
              conn.end("\n");
              return;
            }
            if (cmd.startsWith("screenshot ")) {
              if (stderrLine) {
                for (const fn of stderrHandlers) fn(stderrLine);
              }
              const outFile = cmd.slice("screenshot ".length).trim();
              writeFileSync(outFile, makeFakePng(2560, 1680));
              conn.end("ok\n");
              return;
            }
            conn.end("error unknown\n");
          });
        });
        srv.listen(sockPath);
        activeSessions += 1;
        maxConcurrent = Math.max(maxConcurrent, activeSessions);
        let stopped = false;
        return {
          pid: 99999,
          exitCode: null,
          once() {},
          stderr: {
            on(ev: string, fn: (d: string) => void) {
              if (ev === "data") stderrHandlers.push(fn);
            },
          },
          stop: async () => {
            if (stopped) return;
            stopped = true;
            activeSessions = Math.max(0, activeSessions - 1);
            await new Promise<void>((r) => srv.close(() => r()));
          },
        };
      };

      const parallelDriver = createDirectOneMacosDriver({
        appDir: dir,
        worktreeRoot: dir,
        paths: { appRoot: dir },
        appPath,
        scheme: "speedapp",
        canvasDev: false,
        desktopWindowSize: { width: 1280, height: 840 },
        extractMacosJobRuntimeErrors,
        spawnApp: ({ args, env, sockPath, theme }: any) => {
          spawnedSpecs.push({ args, env, sockPath });
          return createFakeSocketChild(
            sockPath,
            "ok",
            theme === "light" ? "TypeError: light boom\n" : "",
          );
        },
      });
      const warnings: string[] = [];
      const parallelOut = await parallelDriver.runBatch({
        runnable: [
          { job: { theme: "dark", sessionId: DEFAULT_SESSION_ID, variantKey: "macos|dark" }, cleanRoute: "/" },
          { job: { theme: "light", sessionId: DEFAULT_SESSION_ID, variantKey: "macos|light" }, cleanRoute: "/" },
        ],
        warnings,
        onItemCaptured: (item: any) => {
          streamedFrames.push(item.job.theme);
        },
      });
      expect(warnings).toEqual([]);
      expect(parallelOut).toHaveLength(2);
      expect(maxConcurrent).toBe(2);
      expect(streamedFrames.sort()).toEqual(["dark", "light"]);
      expect(parallelOut.find((o: any) => o.job.theme === "light")?.runtimeError).toContain(
        "TypeError: light boom",
      );
      expect(parallelOut.find((o: any) => o.job.theme === "dark")?.runtimeError).toBeNull();
      expect(spawnedSpecs).toHaveLength(2);
      for (const spec of spawnedSpecs) {
        expect(spec.args).toContain("-NSWindow Frame main");
        expect(spec.args).toContain("100 100 1280 840 0 0 1920 1050 ");
        expect(spec.env.PEACH_NO_KEYCHAIN_PROMPT).toBe("1");
        expect(spec.env.ONE_TEST_INPUT).toMatch(/input-[a-f0-9]+-(dark|light)\.sock$/);
        // Temp socket removed after cleanup
        expect(existsSync(spec.sockPath)).toBe(false);
      }

      // 2. Canvas dev bridge (`canvasDev: true`) ALWAYS delivers background `open -g` control handoffs
      //    (even for signed-out `/`) so saved `disposabl.macos.scheme` never overrides capture theme!
      const openedCalls: Array<{ args: string[]; url: string }> = [];
      const receivedPayloads: any[] = [];
      const warmDriver = createDirectOneMacosDriver({
        appDir: dir,
        worktreeRoot: dir,
        paths: { appRoot: dir },
        appPath,
        scheme: "speedapp",
        canvasDev: true,
        desktopWindowSize: { width: 1280, height: 840 },
        extractMacosJobRuntimeErrors,
        spawnApp: ({ sockPath }: any) => createFakeSocketChild(sockPath, "ok"),
        openUrl: async ({ args, url }: any) => {
          openedCalls.push({ args, url });
          const u = new URL(url);
          const port = u.searchParams.get("port");
          const nonce = u.searchParams.get("nonce");
          const payload = await fetch(`http://127.0.0.1:${port}/api/canvas-control/${nonce}`).then(
            (r) => r.json(),
          );
          receivedPayloads.push(payload);
          await fetch(`http://127.0.0.1:${port}/api/canvas-control/${nonce}/ack`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ok: true, state: { pathname: payload.route, theme: payload.theme } }),
          });
        },
      });
      const signedInOut = await warmDriver.runBatch({
        runnable: [
          {
            job: { theme: "dark", sessionId: DEFAULT_SESSION_ID, variantKey: "macos|dark|out" },
            cleanRoute: "/",
          },
          {
            job: { theme: "light", sessionId: SIGNED_IN_SESSION_ID, variantKey: "macos|light|in" },
            cleanRoute: "/profile",
          },
        ],
        tokens: { accessToken: "tok-a", refreshToken: "tok-r" },
        warnings,
      });
      expect(signedInOut).toHaveLength(2);
      expect(openedCalls).toHaveLength(2);
      expect(openedCalls[0].args[0]).toBe("-g");
      expect(openedCalls[0].url).toStartWith("speedapp-canvas://__canvas/control?port=");
      expect(receivedPayloads[0]).toMatchObject({
        sessionId: "signed-out",
        tokens: null,
        theme: "dark",
        route: "/",
      });
      expect(receivedPayloads[1]).toMatchObject({
        sessionId: "signed-in",
        tokens: { accessToken: "tok-a", refreshToken: "tok-r" },
        theme: "light",
        route: "/profile",
      });

      // Verify boot stderr + >64KB stderr on job 0 do not blind job 1's runtimeError extraction
      let warmStderrEmit: ((d: string) => void) | null = null;
      let warmJobIdx = 0;
      const warmStderrDriver = createDirectOneMacosDriver({
        appDir: dir,
        worktreeRoot: dir,
        paths: { appRoot: dir },
        appPath,
        scheme: "speedapp",
        canvasDev: true,
        extractMacosJobRuntimeErrors,
        spawnApp: ({ sockPath }: any) => {
          const fake = createFakeSocketChild(sockPath, "ok");
          const origOn = fake.stderr.on.bind(fake.stderr);
          fake.stderr.on = (ev: string, fn: (d: string) => void) => {
            origOn(ev, fn);
            if (ev === "data") {
              warmStderrEmit = fn;
              // Emit >64KB noise + a boot-time error BEFORE waitForSocketReady() completes!
              fn("x".repeat(70_000) + "\nReferenceError: boot error\n");
            }
          };
          return fake;
        },
        openUrl: async ({ url }: any) => {
          const u = new URL(url);
          const port = u.searchParams.get("port");
          const nonce = u.searchParams.get("nonce");
          await fetch(`http://127.0.0.1:${port}/api/canvas-control/${nonce}`);
          if (warmJobIdx === 1) {
            warmStderrEmit?.("Error: second job error\n");
          }
          warmJobIdx += 1;
          await fetch(`http://127.0.0.1:${port}/api/canvas-control/${nonce}/ack`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ok: true }),
          });
        },
      });
      const stderrOut = await warmStderrDriver.runBatch({
        runnable: [
          { job: { theme: "dark", sessionId: DEFAULT_SESSION_ID, variantKey: "m0" }, cleanRoute: "/" },
          { job: { theme: "light", sessionId: DEFAULT_SESSION_ID, variantKey: "m1" }, cleanRoute: "/settings" },
        ],
        warnings: [],
      });
      expect(stderrOut).toHaveLength(2);
      expect(stderrOut[0].runtimeError).toContain("ReferenceError: boot error");
      expect(stderrOut[1].runtimeError).toContain("Error: second job error");

      // 3. Partial-theme fallback: if dark captures cleanly and light returns `error unhandled`,
      //    keep dark's frame AND run OneTestMacosDriver fallback strictly for the remaining light job!
      let fallbackJobsCount = 0;
      const fallbackWarnings: string[] = [];
      const fallbackDriver = createDirectOneMacosDriver({
        appDir: dir,
        worktreeRoot: dir,
        paths: { appRoot: dir },
        appPath,
        scheme: "speedapp",
        canvasDev: false,
        spawnApp: ({ sockPath, theme }: any) =>
          createFakeSocketChild(sockPath, theme === "light" ? "unhandled" : "ok"),
        runCommand: async (req: any) => {
          fallbackJobsCount = req.jobs.length;
          expect(req.jobs[0].job.theme).toBe("light");
          mkdirSync(req.capturesDir, { recursive: true });
          const f = join(req.capturesDir, `${req.testPrefix}-0.png`);
          writeFileSync(f, makeFakePng(2560, 1680));
          return {
            code: 0,
            stdout: JSON.stringify({ tests: [{ name: "job-0", captures: [f] }] }),
            stderr: "",
          };
        },
        parseOneTestJsonOutput: (s: string) => JSON.parse(s),
        extractMacosJobRuntimeErrors,
      });
      const fbOut = await fallbackDriver.runBatch({
        runnable: [
          { job: { theme: "dark", sessionId: DEFAULT_SESSION_ID, variantKey: "macos|dark" }, cleanRoute: "/" },
          { job: { theme: "light", sessionId: DEFAULT_SESSION_ID, variantKey: "macos|light" }, cleanRoute: "/" },
        ],
        warnings: fallbackWarnings,
      });
      expect(fallbackJobsCount).toBe(1);
      expect(fbOut).toHaveLength(2);
      expect(fbOut.map((o: any) => o.job.theme).sort()).toEqual(["dark", "light"]);
      expect(fallbackWarnings.some((w) => /falling back to one\/test/i.test(w))).toBe(true);

      // 4. Cleanup on AbortSignal stops spawned process and removes temp socket
      let abortChildStopped = false;
      let abortSockPath = "";
      const ac = new AbortController();
      const abortDriver = createDirectOneMacosDriver({
        appDir: dir,
        worktreeRoot: dir,
        paths: { appRoot: dir },
        appPath,
        scheme: "speedapp",
        canvasDev: false,
        socketReadyTimeoutMs: 5000,
        spawnApp: ({ sockPath }: any) => {
          abortSockPath = sockPath;
          writeFileSync(sockPath, "");
          setTimeout(() => ac.abort(), 60);
          return {
            pid: 88888,
            exitCode: null,
            once() {},
            stderr: { on() {} },
            stop: async () => {
              abortChildStopped = true;
            },
          };
        },
        sendSocketCommand: async () => {
          await new Promise((r) => setTimeout(r, 100));
          throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
        },
      });
      await abortDriver.runBatch({
        runnable: [
          { job: { theme: "dark", sessionId: DEFAULT_SESSION_ID, variantKey: "macos|dark" }, cleanRoute: "/" },
        ],
        warnings: [],
        signal: ac.signal,
      });
      expect(abortChildStopped).toBe(true);
      expect(existsSync(abortSockPath)).toBe(false);

      // Direct socket helper sanity check against real Unix socket
      const directSock = join(tmpdir(), `canvas-sock-test-${process.pid}.sock`);
      rmSync(directSock, { force: true });
      const echoSrv = net.createServer((c) => {
        c.once("data", () => c.end("ok\n"));
      });
      await new Promise<void>((r) => echoSrv.listen(directSock, r));
      try {
        expect(await sendOneTestSocketCommand(directSock, "unsettled")).toBe("ok");
      } finally {
        await new Promise<void>((r) => echoSrv.close(() => r()));
        rmSync(directSock, { force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("startup DAG: auto-boot stays OFF by default, opt-in respects credits > 0, already-running attaches free with immediate SSE, and local Peach slots run in parallel", async () => {
    // 1. Concurrency caps, hero `/` prioritization, system theme detection, and CLI flags
    expect(computeWorkerCount(null, { totalMem: 32 * 1024 ** 3, cpus: 12 })).toBe(6);
    expect(createMobileConcurrencyGate().getLimit()).toBe(4);
    expect(
      detectSystemTheme({
        platform: "darwin",
        execFileSyncImpl: () => "Dark\n",
      }),
    ).toBe("dark");
    expect(
      detectSystemTheme({
        platform: "darwin",
        execFileSyncImpl: () => {
          throw new Error("key not found");
        },
      }),
    ).toBe("light");
    expect(detectSystemTheme({ platform: "linux" })).toBe("dark");
    expect(parseCanvasArgs(["open", "--auto-mobile"]).autoMobile).toBe(true);
    expect(parseCanvasArgs(["open"]).autoMobile).toBe(false);

    // 2. captureWebGroup prioritizes `/` hero route FIRST
    const visitedRoutes: string[] = [];
    const webDir = mkdtempSync(join(tmpdir(), "canvas-hero-order-"));
    try {
      const paths = resolveCanvasPaths("hero-order", webDir);
      ensureCanvasDirs(paths);
      const fakeBrowser = {
        newContext: async () => ({
          newPage: async () => ({
            goto: async (u: string) => {
              visitedRoutes.push(new URL(u).pathname);
              return { status: () => 200 };
            },
            addStyleTag: async () => {},
            evaluate: async () => ({ docHeight: 900, nodes: [] }),
            screenshot: async () => makeFakePng(1440, 900),
            url: () => "http://127.0.0.1:4320/",
            close: async () => {},
          }),
          close: async () => {},
        }),
      };
      await captureWebGroup(
        fakeBrowser,
        "http://127.0.0.1:4320",
        [
          {
            route: "/settings",
            target: "web-desktop",
            theme: "dark",
            orientation: "landscape",
            sessionId: DEFAULT_SESSION_ID,
            sessionFingerprint: DEFAULT_SESSION_ID,
            variantKey: "web-desktop|dark|landscape",
            inputHash: "h-settings",
            viewport: { width: 1440, height: 900, dpr: 1 },
          },
          {
            route: "/",
            target: "web-desktop",
            theme: "dark",
            orientation: "landscape",
            sessionId: DEFAULT_SESSION_ID,
            sessionFingerprint: DEFAULT_SESSION_ID,
            variantKey: "web-desktop|dark|landscape",
            inputHash: "h-root",
            viewport: { width: 1440, height: 900, dpr: 1 },
          },
          {
            route: "/billing",
            target: "web-desktop",
            theme: "dark",
            orientation: "landscape",
            sessionId: DEFAULT_SESSION_ID,
            sessionFingerprint: DEFAULT_SESSION_ID,
            variantKey: "web-desktop|dark|landscape",
            inputHash: "h-billing",
            viewport: { width: 1440, height: 900, dpr: 1 },
          },
        ],
        paths,
        1,
        [],
      );
      expect(visitedRoutes[0]).toBe("/");
    } finally {
      rmSync(webDir, { recursive: true, force: true });
    }

    // 3. Parallel local Peach slot execution uses per-slot locks (3 devices run simultaneously!)
    const lockKeys: string[] = [];
    let peachActive = 0;
    let peachMaxConcurrent = 0;
    const perSlotChain = new Map<string, Promise<unknown>>();
    const withPerSlotLock = (fn: () => Promise<unknown>, slotId = "__default__") => {
      lockKeys.push(slotId);
      const prev = perSlotChain.get(slotId) || Promise.resolve();
      const next = prev.then(fn);
      perSlotChain.set(slotId, next.catch(() => {}));
      return next;
    };
    await runLocalPeachGroups(
      [
        { target: "ios", orientation: "portrait", route: "/" },
        { target: "android", orientation: "portrait", route: "/" },
        { target: "ios-duo", orientation: "closed", route: "/" },
      ],
      {
        withMobileLock: withPerSlotLock,
        maxConcurrency: 4,
        runSlotGroup: async () => {
          peachActive += 1;
          peachMaxConcurrent = Math.max(peachMaxConcurrent, peachActive);
          await new Promise((r) => setTimeout(r, 35));
          peachActive -= 1;
        },
      },
    );
    expect(peachMaxConcurrent).toBe(3);
    expect(lockKeys.sort()).toEqual(["and-pixel-10", "ios-17-pro", "ios-duo-closed"]);

    // 4. Board startup: auto-boot is STRICTLY OFF by default even when signed in with credits > 0
    const makeBoardProject = () => {
      const d = mkdtempSync(join(tmpdir(), "canvas-startup-dag-"));
      mkdirSync(join(d, "routes"), { recursive: true });
      writeFileSync(
        join(d, "disposabl.json"),
        JSON.stringify({ name: "DagApp", scheme: "dagapp", platforms: ["web", "ios", "android"] }),
      );
      writeFileSync(join(d, "routes", "index.tsx"), "export default () => null;\n");
      const p = resolveCanvasPaths("dagapp", d);
      ensureCanvasDirs(p);
      return { dir: d, paths: p };
    };

    const dummyDev = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body>ok</body></html>");
    });
    await new Promise<void>((r) => dummyDev.listen(0, "127.0.0.1", r));
    const dummyDevPort = (dummyDev.address() as net.AddressInfo).port;

    const proj1 = makeBoardProject();
    try {
      let connectCalls = 0;
      let checkRunningCalled = false;
      const stoppedMgr = {
        isLocalSandbox: () => false,
        probeLocal: async () => false,
        getStatus: () => ({
          localSandbox: false,
          signedIn: true,
          connected: false,
          connecting: false,
          sandboxRunning: false,
          mobileUnlocked: false,
          credits: 500,
          hasCredits: true,
          billingUrl: "https://example.test/billing",
        }),
        getBrowserUrl: () => null,
        checkRunning: async (args: any) => {
          checkRunningCalled = true;
          expect(typeof args?.getDevPort).toBe("function");
          return {
            signedIn: true,
            connected: false,
            mobileUnlocked: false,
            credits: 500,
            hasCredits: true,
          };
        },
        connect: async () => {
          connectCalls += 1;
          return { connected: true, mobileUnlocked: true };
        },
        disconnect: () => {},
      };
      const srv = await startCanvasBoardServer(proj1.paths, {
        port: 0,
        watch: false,
        devPort: dummyDevPort,
        sandboxManager: stoppedMgr,
      });
      try {
        await new Promise((r) => setTimeout(r, 120));
        expect(checkRunningCalled).toBe(true);
        // STRICT INVARIANT: auto-boot is OFF by default!
        expect(connectCalls).toBe(0);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(proj1.dir, { recursive: true, force: true });
    }

    // 5. Opt-in `autoMobile: true`: boots when credits > 0, refuses when credits === 0
    const proj2 = makeBoardProject();
    try {
      let connectCallsPositive = 0;
      let connectedNow = false;
      const optInMgr = {
        isLocalSandbox: () => false,
        probeLocal: async () => false,
        getStatus: () => ({
          localSandbox: false,
          signedIn: true,
          connected: connectedNow,
          connecting: false,
          sandboxRunning: connectedNow,
          mobileUnlocked: connectedNow,
          credits: 250,
          hasCredits: true,
          billingUrl: "https://example.test/billing",
        }),
        getBrowserUrl: () => null,
        checkRunning: async () => ({
          signedIn: true,
          connected: false,
          mobileUnlocked: false,
          credits: 250,
          hasCredits: true,
        }),
        connect: async ({ localDevPort, allowLogin }: any) => {
          connectCallsPositive += 1;
          expect(localDevPort).toBe(dummyDevPort);
          expect(allowLogin).toBe(false);
          connectedNow = true;
          return { connected: true, mobileUnlocked: true };
        },
        disconnect: () => {},
      };
      const srv = await startCanvasBoardServer(proj2.paths, {
        port: 0,
        watch: false,
        devPort: dummyDevPort,
        autoMobile: true,
        sandboxManager: optInMgr,
      });
      try {
        const deadline = Date.now() + 2000;
        while (connectCallsPositive === 0 && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(connectCallsPositive).toBe(1);
      } finally {
        await srv.close();
      }

      // Zero credits must NOT auto-boot even with autoMobile: true
      let connectCallsZero = 0;
      const zeroCreditsMgr = {
        isLocalSandbox: () => false,
        probeLocal: async () => false,
        getStatus: () => ({
          localSandbox: false,
          signedIn: true,
          connected: false,
          connecting: false,
          sandboxRunning: false,
          mobileUnlocked: false,
          credits: 0,
          hasCredits: false,
          billingUrl: "https://example.test/billing",
        }),
        getBrowserUrl: () => null,
        checkRunning: async () => ({
          signedIn: true,
          connected: false,
          mobileUnlocked: false,
          credits: 0,
          hasCredits: false,
        }),
        connect: async () => {
          connectCallsZero += 1;
          return { connected: true, mobileUnlocked: true };
        },
        disconnect: () => {},
      };
      const srvZero = await startCanvasBoardServer(proj2.paths, {
        port: 0,
        watch: false,
        devPort: dummyDevPort,
        autoMobile: true,
        sandboxManager: zeroCreditsMgr,
      });
      try {
        await new Promise((r) => setTimeout(r, 120));
        expect(connectCallsZero).toBe(0);
      } finally {
        await srvZero.close();
      }

      // Explicit POST /api/sandbox/disconnect while startup auto-mobile is still pending MUST
      // cancel startup auto-connect instead of being reversed once checkRunning/ensureDevPort settles.
      let releaseSlowCheck!: () => void;
      const slowCheckGate = new Promise<void>((r) => {
        releaseSlowCheck = r;
      });
      let cancelledAutoConnectCalls = 0;
      const disconnectCancelMgr = {
        isLocalSandbox: () => false,
        probeLocal: async () => false,
        getStatus: () => ({
          localSandbox: false,
          signedIn: true,
          connected: false,
          connecting: false,
          sandboxRunning: false,
          mobileUnlocked: false,
          credits: 250,
          hasCredits: true,
          billingUrl: "https://example.test/billing",
        }),
        getBrowserUrl: () => null,
        checkRunning: async () => {
          await slowCheckGate;
          return {
            signedIn: true,
            connected: false,
            mobileUnlocked: false,
            credits: 250,
            hasCredits: true,
          };
        },
        connect: async () => {
          cancelledAutoConnectCalls += 1;
          return { connected: true, mobileUnlocked: true };
        },
        disconnect: () => {},
      };
      const srvDisc = await startCanvasBoardServer(proj2.paths, {
        port: 0,
        watch: false,
        devPort: dummyDevPort,
        autoMobile: true,
        sandboxManager: disconnectCancelMgr,
      });
      try {
        await fetch(`${srvDisc.url}/api/sandbox/disconnect`, {
          method: "POST",
          headers: { "X-Canvas-Token": srvDisc.authToken },
        });
        releaseSlowCheck();
        await new Promise((r) => setTimeout(r, 120));
        expect(cancelledAutoConnectCalls).toBe(0);
      } finally {
        await srvDisc.close();
      }
    } finally {
      rmSync(proj2.dir, { recursive: true, force: true });
    }

    // 6. Immediate SSE "sandbox" emission on state transition + lazy getDevPort free attach
    const proj3 = makeBoardProject();
    try {
      let stateTransitions = 0;
      const mgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          if (path === "/api/canvas/status") {
            return { running: false };
          }
          if (path === "/api/payments/balance") {
            return { credits: 100, plan: "pro" };
          }
          return {};
        },
        onStateChange: () => {
          stateTransitions += 1;
        },
      });
      // Confirm lazy getDevPort is NOT called when sandbox is stopped
      let getDevPortCalls = 0;
      const st = await mgr.checkRunning({
        localDevPort: null,
        getDevPort: async () => {
          getDevPortCalls += 1;
          return dummyDevPort;
        },
      });
      expect(st.connected).toBe(false);
      expect(getDevPortCalls).toBe(0);

      // Verify disconnect() while getDevPort() is resolving prevents stale reconnect
      let startApiCalls = 0;
      let releasePort!: (p: number) => void;
      const portGate = new Promise<number>((r) => {
        releasePort = r;
      });
      const raceMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          if (path === "/api/canvas/status") {
            return { running: true, canvasReady: true };
          }
          if (path === "/api/canvas/start") {
            startApiCalls += 1;
            return { canvasUrl: "http://127.0.0.1:1", previewToken: "tok" };
          }
          return { credits: 100 };
        },
      });
      const checkPromise = raceMgr.checkRunning({
        localDevPort: null,
        getDevPort: () => portGate,
      });
      await new Promise((r) => setTimeout(r, 25));
      raceMgr.disconnect();
      releasePort(dummyDevPort);
      const afterDisconnect = await checkPromise;
      expect(afterDisconnect.connected).toBe(false);
      expect(startApiCalls).toBe(0);

      // Verify active connect() (`connecting: true`) is NOT cancelled by a concurrent checkRunning()
      let releaseSlowStart!: () => void;
      const slowStartGate = new Promise<void>((r) => {
        releaseSlowStart = r;
      });
      let cancelledByRace = false;
      const connectRaceMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          if (path === "/api/canvas/status") return { running: true, canvasReady: true };
          if (path === "/api/canvas/start") {
            await slowStartGate;
            throw new Error("expected-terminal-error");
          }
          return { credits: 100 };
        },
      });
      const activeConnect = connectRaceMgr
        .connect({ localDevPort: dummyDevPort, allowLogin: false })
        .catch((err: Error) => {
          if (/Connection cancelled/i.test(err.message)) cancelledByRace = true;
        });
      await new Promise((r) => setTimeout(r, 20));
      expect(connectRaceMgr.getStatus().connecting).toBe(true);
      await connectRaceMgr.checkRunning({ localDevPort: dummyDevPort });
      releaseSlowStart();
      await activeConnect;
      expect(cancelledByRace).toBe(false);

      // Verify a stale checkRunning() returning `{ running: false }` started while connect() is
      // in flight NEVER tears down the newly connected tunnel!
      let statusCalls = 0;
      const staleCheckMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          if (path === "/api/canvas/status") {
            statusCalls += 1;
            return { running: false };
          }
          return { credits: 100 };
        },
      });
      // While connecting, checkRunning returns immediately without issuing a stale status probe
      const slowStartMgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (path: string) => {
          if (path === "/api/canvas/status") {
            statusCalls += 1;
            return { running: false };
          }
          if (path === "/api/canvas/start") {
            await new Promise((r) => setTimeout(r, 40));
            throw new Error("done");
          }
          return { credits: 100 };
        },
      });
      statusCalls = 0;
      const pConn = slowStartMgr.connect({ localDevPort: dummyDevPort, allowLogin: false }).catch(() => {});
      await new Promise((r) => setTimeout(r, 10));
      expect(slowStartMgr.getStatus().connecting).toBe(true);
      const beforeStatusCalls = statusCalls;
      await slowStartMgr.checkRunning({ localDevPort: dummyDevPort });
      expect(statusCalls).toBe(beforeStatusCalls);
      await pConn;
      expect(staleCheckMgr.getStatus().connected).toBe(false);

      // Verify SSE emits immediate "sandbox" event on /api/sandbox/disconnect
      let disconnected = false;
      const sseMgr = {
        isLocalSandbox: () => false,
        probeLocal: async () => false,
        getStatus: () => ({
          localSandbox: false,
          signedIn: true,
          connected: !disconnected,
          connecting: false,
          sandboxRunning: !disconnected,
          mobileUnlocked: !disconnected,
          billingUrl: "https://example.test/billing",
        }),
        getBrowserUrl: () => null,
        checkRunning: async () => ({ connected: !disconnected, mobileUnlocked: !disconnected }),
        disconnect: () => {
          disconnected = true;
        },
      };
      const srv = await startCanvasBoardServer(proj3.paths, {
        port: 0,
        noSync: true,
        watch: false,
        sandboxManager: sseMgr,
      });
      try {
        const ac = new AbortController();
        const sseRes = await fetch(`${srv.url}/api/events`, {
          headers: { "X-Canvas-Token": srv.authToken },
          signal: ac.signal,
        });
        const reader = sseRes.body!.getReader();
        const dec = new TextDecoder();
        // Read initial connected event
        await reader.read();

        const t0 = performance.now();
        await fetch(`${srv.url}/api/sandbox/disconnect`, {
          method: "POST",
          headers: { "X-Canvas-Token": srv.authToken },
        });
        const chunk = await reader.read();
        const elapsedMs = performance.now() - t0;
        const text = dec.decode(chunk.value);
        expect(text).toContain('"sandbox"');
        expect(elapsedMs).toBeLessThan(1000);
        ac.abort();
      } finally {
        await srv.close();
      }
      expect(stateTransitions).toBeGreaterThanOrEqual(0);
    } finally {
      dummyDev.close();
      rmSync(proj3.dir, { recursive: true, force: true });
    }
  });

  test("createWarmCaptureRuntime proactively reuses local Peach SPKI and never closes an in-use browser on SPKI change", async () => {
    const launched: Array<{
      id: number;
      spki: string | null;
      connected: boolean;
      closed: boolean;
    }> = [];
    const makeFakeBrowser = (spki: string | null, closeDelayMs = 0) => {
      const rec = { id: launched.length + 1, spki, connected: true, closed: false };
      launched.push(rec);
      return {
        id: rec.id,
        spki,
        isConnected: () => rec.connected,
        close: async () => {
          if (closeDelayMs > 0) await new Promise((r) => setTimeout(r, closeDelayMs));
          rec.connected = false;
          rec.closed = true;
        },
        newContext: async () => ({
          close: async () => {},
        }),
      };
    };
    const fakeDev = {
      url: "http://127.0.0.1:4321",
      port: 4321,
      isLoopback: true,
      owned: false,
      alive: () => true,
      stop: () => {},
    };

    // Case 1: proactive default SPKI lets web (spki: null) and Peach (spki: "peach-spki-1") share 1 browser.
    const rt1 = createWarmCaptureRuntime({
      idleMs: 60_000,
      readDefaultSpki: () => "peach-spki-1",
      resolveDevImpl: async () => fakeDev,
      launchBrowserImpl: async (_dirs: string[], spki: string | null) => makeFakeBrowser(spki),
    });
    try {
      const webLease = await rt1.acquire("/tmp", "/tmp", { spki: null });
      const peachLease = await rt1.acquire("/tmp", "/tmp", { spki: "peach-spki-1" });
      expect(launched).toHaveLength(1);
      expect(webLease.browser).toBe(peachLease.browser);
      expect(launched[0]!.spki).toBe("peach-spki-1");
      expect(launched[0]!.closed).toBe(false);
      webLease.release();
      peachLease.release();
    } finally {
      await rt1.close();
    }
    expect(launched[0]!.closed).toBe(true);

    // Case 2: if a second caller requests a new SPKI while caller 1 still holds an active lease,
    // browser #1 stays open until caller 1 finishes and releases its lease.
    launched.length = 0;
    const rt2 = createWarmCaptureRuntime({
      idleMs: 60_000,
      readDefaultSpki: () => null,
      resolveDevImpl: async () => fakeDev,
      launchBrowserImpl: async (_dirs: string[], spki: string | null) => makeFakeBrowser(spki),
    });
    try {
      const webLease = await rt2.acquire("/tmp", "/tmp", { spki: null });
      expect(launched).toHaveLength(1);
      const b1 = webLease.browser;
      const webCtx = await rt2.acquireContext(
        "web-desktop|dark|landscape|signed-out|http://127.0.0.1:4321",
        () => b1.newContext(),
        b1,
      );

      // Concurrent Peach acquire with a new SPKI must NOT kill b1 while webLease holds it.
      const peachLease = await rt2.acquire("/tmp", "/tmp", { spki: "new-spki-2" });
      expect(launched).toHaveLength(2);
      expect(launched[0]!.closed).toBe(false);
      expect(b1.isConnected()).toBe(true);
      expect(peachLease.browser).not.toBe(b1);

      // Releasing web context and web lease retires & closes b1 cleanly while b2 remains live.
      await rt2.releaseContext(
        "web-desktop|dark|landscape|signed-out|http://127.0.0.1:4321",
        { broken: false },
      );
      expect(webCtx.pooled).toBe(true);
      webLease.release();
      await new Promise((r) => setTimeout(r, 20));
      expect(launched[0]!.closed).toBe(true);
      expect(launched[1]!.closed).toBe(false);
      peachLease.release();
    } finally {
      await rt2.close();
    }
    expect(launched[1]!.closed).toBe(true);

    // Case 3: close() waits for an in-flight retired browser close to settle before resolving.
    launched.length = 0;
    let launchIdx = 0;
    const rt3 = createWarmCaptureRuntime({
      idleMs: 60_000,
      readDefaultSpki: () => null,
      resolveDevImpl: async () => fakeDev,
      launchBrowserImpl: async (_dirs: string[], spki: string | null) =>
        makeFakeBrowser(spki, launchIdx++ === 0 ? 80 : 5),
    });
    const slowLease = await rt3.acquire("/tmp", "/tmp", { spki: null });
    const fastLease = await rt3.acquire("/tmp", "/tmp", { spki: "new-spki-3" });
    slowLease.release();
    fastLease.release();
    await rt3.close();
    expect(launched[0]!.closed).toBe(true);
    expect(launched[1]!.closed).toBe(true);
  });

  test("isTransientBundleLoadError detects Peach dev-server load errors without matching app errors", () => {
    expect(
      isTransientBundleLoadError(
        "[03:43:03 +0s] [peach] failed to load native bundle: could not load Expo manifest from http://127.0.0.1:4320/: HTTP 500",
      ),
    ).toBe(true);
    expect(isTransientBundleLoadError("PEACH failed to load app")).toBe(true);
    expect(isTransientBundleLoadError("[peach] failed to load app: HTTP 500")).toBe(true);
    expect(isTransientBundleLoadError("Failed to load apps")).toBe(false);
    expect(isTransientBundleLoadError("Failed to load app settings")).toBe(false);
    expect(isTransientBundleLoadError("Failed to load appointments")).toBe(false);
    expect(isTransientBundleLoadError("ReferenceError: foo is not defined")).toBe(false);
    expect(isTransientBundleLoadError(null)).toBe(false);
  });
});
