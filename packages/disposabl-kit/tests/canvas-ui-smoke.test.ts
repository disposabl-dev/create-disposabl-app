import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBrowserArgs, loadWorktreeDevEnv, resolveSourceKey } from "../canvas/capture.mjs";
import { findChromiumBinary, launchCdpBrowser } from "../canvas/cdp.mjs";
import { buildSyncPlan } from "../canvas/planner.mjs";
import { createSandboxManager } from "../canvas/sandbox.mjs";
import { startCanvasBoardServer } from "../canvas/server.mjs";
import {
  addComment,
  DEFAULT_SESSION_ID,
  inferDefaultAppId,
  readSessionSnapshot,
  resolveCanvasPaths,
  saveSignedInSession,
  SIGNED_IN_SESSION_ID,
  writeCacheEntry,
  writeObjectBlob,
} from "../canvas/store.mjs";

// Valid 1x1 transparent PNG so seeded screen cards render cleanly in Chromium without image errors
const ONE_PX_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

describe("@disposabl/kit canvas UI smoke (headless Chromium)", () => {
  test("renders Canvas board UI in real headless Chromium with zero runtime/console errors and handles interactive transitions", async () => {
    const discovered = findChromiumBinary({ headless: true });
    if (!discovered) {
      // Skip live Chromium render smoke only on environments without any Chromium installed
      return;
    }

    const dir = mkdtempSync(join(tmpdir(), "canvas-ui-smoke-"));
    let fixtureSrv: http.Server | null = null;
    let srv: Awaited<ReturnType<typeof startCanvasBoardServer>> | null = null;
    let browser: Awaited<ReturnType<typeof launchCdpBrowser>> | null = null;

    try {
      fixtureSrv = http.createServer((req, res) => {
        const route = (req.url || "/").split("?")[0];
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><body><main><h1>${route}</h1></main></body></html>`);
      });
      await new Promise<void>((resolveListen) => fixtureSrv!.listen(0, "127.0.0.1", resolveListen));
      const fixturePort = (fixtureSrv.address() as net.AddressInfo).port;
      const fixtureUrl = `http://127.0.0.1:${fixturePort}`;

      mkdirSync(join(dir, "routes"), { recursive: true });
      mkdirSync(join(dir, "styles"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "Smoke Canvas App", platforms: ["web"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      writeFileSync(join(dir, "routes", "pricing.tsx"), "export default function Pricing() {}");
      writeFileSync(
        join(dir, "styles", "globals.css"),
        `:root { --background: #ffffff; --foreground: #111111; --primary: #2563eb; }\n.dark { --background: #0a0a0a; --foreground: #fafafa; }\n`,
      );

      const paths = resolveCanvasPaths(inferDefaultAppId(dir, dir), dir);
      const devEnv = loadWorktreeDevEnv(paths.worktreeRoot, paths.invocationDir);
      const convexUrl = devEnv.VITE_CONVEX_URL || devEnv.CONVEX_URL || null;
      saveSignedInSession(
        paths,
        {
          cookies: [],
          origins: [
            {
              origin: fixtureUrl,
              localStorage: [{ name: "__convexAuthJWT_smoke", value: "smoke-token" }],
            },
          ],
        },
        { email: "smoke@disposabl.dev", ...(convexUrl ? { convexUrl } : {}) },
      );

      // Seed cached frames for all enabled web targets/themes/sessions so initial load stays self-contained
      const pngBlob = writeObjectBlob(paths, ONE_PX_PNG, "png");
      const sourceKey = resolveSourceKey({ devPort: fixturePort, devUrl: fixtureUrl }, devEnv);
      const signedInSnap = readSessionSnapshot(paths, SIGNED_IN_SESSION_ID, { convexUrl });
      for (const sess of [
        { id: DEFAULT_SESSION_ID, fingerprint: DEFAULT_SESSION_ID },
        { id: SIGNED_IN_SESSION_ID, fingerprint: signedInSnap.fingerprint },
      ]) {
        const plan = buildSyncPlan(dir, {
          targets: ["web-desktop", "web-mobile"],
          themes: ["light", "dark"],
          sourceKey,
          sessionId: sess.id,
          sessionFingerprint: sess.fingerprint,
        });
        for (const job of plan.jobs) {
          writeCacheEntry(paths, job.inputHash, {
            frameHash: pngBlob.hash,
            frameFile: pngBlob.fileName,
            nodesFile: null,
            viewportWidth: job.viewport.width,
            viewportHeight: job.viewport.height,
            contentWidth: job.viewport.width,
            contentHeight: job.viewport.height,
            scrollable: false,
          });
        }
      }

      addComment(paths, {
        route: "/pricing",
        target: "web-desktop",
        theme: "light",
        orientation: "landscape",
        sessionId: SIGNED_IN_SESSION_ID,
        body: "Verify pricing card contrast in signed-in state",
        author: "user",
      });

      srv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        devPort: fixturePort,
        devUrl: fixtureUrl,
        sandboxManager: createSandboxManager({ localSandbox: false }),
      });

      browser = await launchCdpBrowser({
        headless: true,
        extraArgs: buildBrowserArgs(process.platform),
      });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();

      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      page.on("pageerror", (err: Error) => {
        pageErrors.push(err?.message || String(err));
      });
      page.on("console", (msg: { type: () => string; text: () => string }) => {
        if (msg.type() === "error") {
          consoleErrors.push(msg.text());
        }
      });

      await page.goto(srv.url, { waitUntil: "load", timeout: 15_000 });
      expect(pageErrors).toEqual([]);

      // Wait for React root to mount visible toolbar controls and hydrate /api/state
      await page.getByText("Comments").first().waitFor({ state: "visible", timeout: 10_000 });
      await page.getByText("Screens").first().waitFor({ state: "visible", timeout: 10_000 });

      const mountInfo = await page.evaluate(() => {
        const root = document.getElementById("root");
        const canvasBridge = (window as unknown as { __disposablCanvas?: Record<string, unknown> })
          .__disposablCanvas;
        return {
          childCount: root ? root.childElementCount : 0,
          textLength: root ? (root.textContent || "").trim().length : 0,
          hasBridge: Boolean(canvasBridge && typeof canvasBridge.getState === "function"),
        };
      });
      expect(mountInfo.childCount).toBeGreaterThan(0);
      expect(mountInfo.textLength).toBeGreaterThan(0);
      expect(mountInfo.hasBridge).toBe(true);

      // Wait for initial /api/state hydration so seeded comments and sessions are present
      await page.getByText("Signed out").first().waitFor({ state: "visible", timeout: 10_000 });

      // 1. Open ⌘K Jump to screen palette, filter for "/pricing", and select it
      await page.locator('button[aria-label="Jump to screen (⌘K)"]').first().click({
        timeout: 5000,
      });
      const jumpInput = page.locator('input[aria-label="Filter screens by route or name"]').first();
      await jumpInput.waitFor({ state: "visible", timeout: 5000 });
      await jumpInput.fill("pricing");
      const pricingOption = page.locator('[role="option"]').first();
      await pricingOption.waitFor({ state: "visible", timeout: 5000 });
      await pricingOption.click({ timeout: 5000 });
      await jumpInput.waitFor({ state: "hidden", timeout: 5000 });

      // 2. Open Comments drawer and click the seeded signed-in comment (exercises handleJumpToComment)
      await page.getByText("Comments").first().click({ timeout: 5000 });
      const seededComment = page
        .getByText("Verify pricing card contrast in signed-in state")
        .first();
      await seededComment.waitFor({ state: "visible", timeout: 5000 });
      await seededComment.click({ timeout: 5000 });

      // Jumping to a signed-in comment switches session state to Signed in
      await page.getByText("Signed in").first().waitFor({ state: "visible", timeout: 5000 });

      // Close Comments drawer
      await page.locator("aside").first().waitFor({ state: "visible", timeout: 5000 });
      await page.getByText("Close").first().click({ timeout: 5000 });
      await page.locator("aside").first().waitFor({ state: "hidden", timeout: 5000 });

      // 3. Toggle Signed in -> Signed out -> Signed in cleanly
      await page.getByText("Signed in").first().click({ timeout: 5000 });
      await page.getByText("Signed out").first().waitFor({ state: "visible", timeout: 5000 });
      await page.getByText("Signed out").first().click({ timeout: 5000 });
      await page.getByText("Signed in").first().waitFor({ state: "visible", timeout: 5000 });

      // Verify seeded frames satisfied auto-sync without launching background captures
      const finalState = await page.evaluate(async () => {
        const bridge = (
          window as unknown as {
            __disposablCanvas: { getState: () => Promise<{ syncing?: boolean }> };
          }
        ).__disposablCanvas;
        return await bridge.getState();
      });
      expect(finalState.syncing).toBe(false);

      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);

      // Verify initial "All" view exposes all enabled platforms in viewport with zero per-platform/per-card spinners
      await page.getByText("All", { exact: true }).first().click({ timeout: 5000 });
      await page.waitForTimeout(150);
      const overview = await page.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const sections = [...document.querySelectorAll("[data-platform-section]")].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            id: el.getAttribute("data-platform-section"),
            visible: r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw,
          };
        });
        const sectionSpinners = document.querySelectorAll(
          "[data-platform-section] [role='status'], [data-platform-section] .animate-spin",
        ).length;
        return {
          sections,
          sectionSpinners,
          initialTheme: (window as unknown as { __CANVAS_INITIAL_THEME__?: string })
            .__CANVAS_INITIAL_THEME__,
        };
      });
      expect(overview.sections.map((s) => s.id)).toEqual(["web-desktop", "web-mobile"]);
      expect(overview.sections.every((s) => s.visible)).toBe(true);
      expect(overview.sectionSpinners).toBe(0);
      expect(["light", "dark"]).toContain(overview.initialTheme ?? "");

      await ctx.close();
    } finally {
      if (browser) {
        await browser.close().catch(() => {});
      }
      if (srv) {
        await srv.close().catch(() => {});
      }
      if (fixtureSrv?.listening) {
        fixtureSrv.closeAllConnections?.();
        await new Promise<void>((resolveClose) => fixtureSrv!.close(() => resolveClose()));
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("keeps all 6 platforms visible on desktop with many routes and stacks compact mobile cleanly without over-zooming focusScreen", async () => {
    const discovered = findChromiumBinary({ headless: true });
    if (!discovered) return;

    const dir = mkdtempSync(join(tmpdir(), "canvas-ui-layout-"));
    let srv: Awaited<ReturnType<typeof startCanvasBoardServer>> | null = null;
    let browser: Awaited<ReturnType<typeof launchCdpBrowser>> | null = null;

    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({
          name: "Large Multi-Platform App",
          platforms: ["web", "macos", "ios", "android"],
        }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      for (let i = 1; i <= 11; i += 1) {
        writeFileSync(
          join(dir, "routes", `screen-${i}.tsx`),
          `export default function Screen${i}() {}`,
        );
      }

      const paths = resolveCanvasPaths(inferDefaultAppId(dir, dir), dir);
      srv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        platform: "darwin",
        arch: "arm64",
        initialTheme: "dark",
        sandboxManager: createSandboxManager({ localSandbox: true }),
      });

      browser = await launchCdpBrowser({
        headless: true,
        extraArgs: buildBrowserArgs(process.platform),
      });

      // 1. Desktop 1280x800 with 12 routes across all 6 platforms: every platform's header/first card must sit inside the viewport.
      const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const desktopPage = await desktopCtx.newPage();
      await desktopPage.goto(srv.url, { waitUntil: "load", timeout: 15_000 });
      await desktopPage
        .getByText("Comments")
        .first()
        .waitFor({ state: "visible", timeout: 10_000 });
      await desktopPage.waitForTimeout(250);

      const desktopLayout = await desktopPage.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        return [...document.querySelectorAll("[data-platform-section]")].map((el) => {
          const r = el.getBoundingClientRect();
          const firstCard = el.querySelector("[data-screen-route]")?.getBoundingClientRect();
          return {
            id: el.getAttribute("data-platform-section"),
            headerInView: r.left >= 0 && r.left < vw && r.top >= 0 && r.top < vh,
            firstCardVisible: firstCard
              ? firstCard.left >= 0 &&
                firstCard.right <= vw + 2 &&
                firstCard.bottom > 0 &&
                firstCard.top < vh
              : r.left >= 0 && r.right <= vw + 2 && r.bottom > 0 && r.top < vh,
          };
        });
      });
      expect(desktopLayout.map((s) => s.id)).toEqual([
        "web-desktop",
        "macos",
        "ios",
        "android",
        "ios-duo",
        "web-mobile",
      ]);
      expect(desktopLayout.every((s) => s.headerInView && s.firstCardVisible)).toBe(true);

      // 1b. Resizing across desktop wrap thresholds and compact breakpoint must:
      //  - keep every section DOM node mounted (no remounting live previews)
      //  - automatically re-fit the overview so all 6 platforms stay visible on narrower/shorter desktops
      await desktopPage.evaluate(() => {
        for (const el of document.querySelectorAll("[data-platform-section]")) {
          (el as unknown as { __stableSection?: string }).__stableSection =
            el.getAttribute("data-platform-section") || "yes";
        }
      });

      await desktopPage.setViewportSize({ width: 1024, height: 700 });
      await desktopPage.waitForTimeout(200);
      const resizedDesktop = await desktopPage.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        return [...document.querySelectorAll("[data-platform-section]")].map((el) => {
          const r = el.getBoundingClientRect();
          const firstCard = el.querySelector("[data-screen-route]")?.getBoundingClientRect();
          return {
            id: el.getAttribute("data-platform-section"),
            preservedDom:
              (el as unknown as { __stableSection?: string }).__stableSection ===
              el.getAttribute("data-platform-section"),
            headerInView: r.left >= 0 && r.left < vw && r.top >= 0 && r.top < vh,
            firstCardVisible: firstCard
              ? firstCard.left >= 0 &&
                firstCard.right <= vw + 2 &&
                firstCard.bottom > 0 &&
                firstCard.top < vh
              : r.left >= 0 && r.right <= vw + 2 && r.bottom > 0 && r.top < vh,
          };
        });
      });
      expect(resizedDesktop.every((s) => s.preservedDom)).toBe(true);
      expect(resizedDesktop.every((s) => s.headerInView && s.firstCardVisible)).toBe(true);

      await desktopPage.setViewportSize({ width: 390, height: 844 });
      let resizedCompact: Array<{ id: string | null; preservedDom: boolean; left: number }> = [];
      const compactDeadline = Date.now() + 2000;
      while (Date.now() < compactDeadline) {
        resizedCompact = await desktopPage.evaluate(() => {
          return [...document.querySelectorAll("[data-platform-section]")].map((el) => {
            const r = el.getBoundingClientRect();
            return {
              id: el.getAttribute("data-platform-section"),
              preservedDom:
                (el as unknown as { __stableSection?: string }).__stableSection ===
                el.getAttribute("data-platform-section"),
              left: Math.round(r.left),
            };
          });
        });
        if (
          resizedCompact.length > 0 &&
          resizedCompact.every((s) => s.preservedDom && s.left >= 0 && s.left < 80)
        ) {
          break;
        }
        await desktopPage.waitForTimeout(50);
      }
      expect(resizedCompact.length).toBeGreaterThan(0);
      expect(resizedCompact.every((s) => s.preservedDom)).toBe(true);
      expect(resizedCompact.every((s) => s.left >= 0 && s.left < 80)).toBe(true);
      await desktopCtx.close();

      // 2. Compact 390x844 mobile viewport: all platforms stack vertically (none pushed offscreen right)
      // and focusing a 1440px Web screen stays within the 390px viewport width.
      const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const mobilePage = await mobileCtx.newPage();
      await mobilePage.goto(srv.url, { waitUntil: "load", timeout: 15_000 });
      await mobilePage.locator('[data-platform-section="web-desktop"]').waitFor({
        state: "visible",
        timeout: 10_000,
      });
      await mobilePage.waitForTimeout(250);

      const compactSections = await mobilePage.evaluate(() => {
        return [...document.querySelectorAll("[data-platform-section]")].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            id: el.getAttribute("data-platform-section"),
            left: Math.round(r.left),
            top: Math.round(r.top),
          };
        });
      });
      // Every platform starts aligned on the left column (stacked vertically, not offscreen right)
      expect(compactSections.every((s) => s.left >= 0 && s.left < 80)).toBe(true);
      for (let i = 1; i < compactSections.length; i += 1) {
        expect(compactSections[i]!.top).toBeGreaterThan(compactSections[i - 1]!.top);
      }

      // Open Jump palette on compact viewport and select screen-1 (1440px Web card) -> must not clip past 390px
      await mobilePage.locator('button[aria-label="Jump to screen"]').first().click({
        timeout: 5000,
      });
      const mobileJumpInput = mobilePage
        .locator('input[aria-label="Filter screens by route or name"]')
        .first();
      await mobileJumpInput.waitFor({ state: "visible", timeout: 5000 });
      await mobileJumpInput.fill("screen-1");
      await mobilePage.locator('[role="option"]').first().click({ timeout: 5000 });
      await mobilePage.waitForTimeout(150);

      const focusedCardWidth = await mobilePage.evaluate(() => {
        const card = document.querySelector(
          '[data-screen-target="web-desktop"][data-screen-route="/screen-1"]',
        );
        return card ? Math.round(card.getBoundingClientRect().width) : 0;
      });
      expect(focusedCardWidth).toBeGreaterThan(0);
      expect(focusedCardWidth).toBeLessThanOrEqual(390);
      await mobileCtx.close();
    } finally {
      if (browser) {
        await browser.close().catch(() => {});
      }
      if (srv) {
        await srv.close().catch(() => {});
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
