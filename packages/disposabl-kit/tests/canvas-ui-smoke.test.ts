import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBrowserArgs } from "../canvas/capture.mjs";
import { findChromiumBinary, launchCdpBrowser } from "../canvas/cdp.mjs";
import { createSandboxManager } from "../canvas/sandbox.mjs";
import { startCanvasBoardServer } from "../canvas/server.mjs";
import {
  addComment,
  inferDefaultAppId,
  resolveCanvasPaths,
  saveSignedInSession,
  SIGNED_IN_SESSION_ID,
} from "../canvas/store.mjs";

describe("@disposabl/kit canvas UI smoke (headless Chromium)", () => {
  test("renders Canvas board UI in real headless Chromium with zero runtime/console errors and handles interactive transitions", async () => {
    const discovered = findChromiumBinary({ headless: true });
    if (!discovered) {
      // Skip live Chromium render smoke only on environments without any Chromium installed
      return;
    }

    const dir = mkdtempSync(join(tmpdir(), "canvas-ui-smoke-"));
    let srv: Awaited<ReturnType<typeof startCanvasBoardServer>> | null = null;
    let browser: Awaited<ReturnType<typeof launchCdpBrowser>> | null = null;

    try {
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
      saveSignedInSession(
        paths,
        {
          cookies: [],
          origins: [
            {
              origin: "http://127.0.0.1:4355",
              localStorage: [{ name: "__convexAuthJWT_smoke", value: "smoke-token" }],
            },
          ],
        },
        { email: "smoke@disposabl.dev" },
      );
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
        devPort: 4355,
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

      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);

      await ctx.close();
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
