import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildLiveSnapshot,
  captureWebGroup,
  createWarmCaptureRuntime,
  prepareCommandInvocation,
  remapLoopbackStorageState,
  resolveInteractiveTargetUrl,
} from "../canvas/capture.mjs";
import { parseCanvasArgs } from "../canvas/index.mjs";
import {
  buildSyncPlan,
  discoverScreens,
  extractAppThemeCss,
  findAppDir,
  resolveEnabledTargets,
} from "../canvas/planner.mjs";
import {
  createSandboxManager,
  isSandboxEnvironment,
  resolveSandboxTunnelPort,
} from "../canvas/sandbox.mjs";
import { openHttpUrl } from "../cli/auth.mjs";
import { startCanvasBoardServer } from "../canvas/server.mjs";
import {
  addComment,
  clearSignedInSession,
  deleteComment,
  formatCommentsPrompt,
  inferDefaultAppId,
  readComments,
  readSessionSnapshot,
  resolveCanvasPaths,
  saveSignedInSession,
  updateComment,
  writeCacheEntry,
  writeObjectBlob,
} from "../canvas/store.mjs";
import { buildCanvasUi } from "../scripts/build-canvas-ui";

describe("@disposabl/kit slim canvas", () => {
  test("compiles Canvas React UI reusing @disposabl/kit/client/ui and injects app theme tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-slim-theme-"));
    try {
      const built = await buildCanvasUi({ outFile: join(dir, "canvas-ui.html") });
      expect(existsSync(built.outFile)).toBe(true);
      expect(built.bytes).toBeGreaterThan(20_000);
      const builtHtml = await Bun.file(built.outFile).text();
      expect(builtHtml).not.toContain('@import "tailwindcss"');
      expect(builtHtml).toContain("canvas-dot-grid");
      mkdirSync(join(dir, "routes"), { recursive: true });
      mkdirSync(join(dir, "styles"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "Orbit Studio", platforms: ["web", "ios", "android"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      writeFileSync(join(dir, "routes", "pricing.tsx"), "export default function Pricing() {}");
      writeFileSync(
        join(dir, "styles", "globals.css"),
        `:root { --primary: #ff5500; --success: #16a34a; --radius: 0.875rem; --ignored: url(evil); }\n@theme inline { --font-display: "Geist", sans-serif; }\n.dark { --background: #090d16; }\n`,
      );

      expect(inferDefaultAppId(dir, dir)).toBe("Orbit-Studio");
      expect(resolveEnabledTargets({ platforms: ["web", "ios", "android"] })).toEqual([
        "web-desktop",
        "web-mobile",
        "ios",
        "ios-duo",
        "android",
      ]);

      const screens = discoverScreens(dir, dir, { canvas: { routes: ["/items/demo-1"] } });
      expect(screens.map((s) => s.route)).toEqual(["/", "/items/demo-1", "/pricing"]);

      // Monorepo layout: findAppDir prefers apps/app routes over root disposabl.json & discovers kit routes.ts helpers
      const mono = mkdtempSync(join(tmpdir(), "canvas-slim-mono-"));
      try {
        mkdirSync(join(mono, "apps", "app", "routes"), { recursive: true });
        writeFileSync(
          join(mono, "disposabl.json"),
          JSON.stringify({ name: "Mono", platforms: ["web"], features: ["authentication", "api"] }),
        );
        writeFileSync(
          join(mono, "apps", "app", "routes", "index.tsx"),
          "export default () => null;",
        );
        writeFileSync(
          join(mono, "apps", "app", "routes.ts"),
          `import { getWebPaths } from "@disposabl/kit/routes";\nexport default getWebPaths;\n`,
        );
        expect(findAppDir(mono, mono)).toBe(join(mono, "apps", "app"));
        const monoPlan = buildSyncPlan(mono, { invocationDir: mono, targets: ["web-desktop"] });
        const monoRoutes = monoPlan.screens.map((s) => s.route);
        expect(monoRoutes).toContain("/changelog");
        expect(monoRoutes).toContain("/legal/privacy");
        expect(monoRoutes).toContain("/sign-in");
        expect(monoRoutes).toContain("/openapi");

        // routes.d.ts StaticRoutes union (skips route groups like /(tabs) and redirect aliases like /login)
        writeFileSync(
          join(mono, "apps", "app", "routes.d.ts"),
          `declare module 'one' {\n  export namespace OneRouter {\n    export interface __routes {\n      StaticRoutes:\n        | \`/\`\n        | \`/(tabs)\`\n        | \`/(tabs)/apps\`\n        | \`/apps\`\n        | \`/docs/getting-started\`\n        | \`/login\`\n      DynamicRoutes: never\n    }\n  }\n}\n`,
        );
        const dtsRoutes = buildSyncPlan(mono, {
          invocationDir: mono,
          targets: ["web-desktop"],
        }).screens.map((s) => s.route);
        expect(dtsRoutes).toContain("/apps");
        expect(dtsRoutes).toContain("/docs/getting-started");
        expect(dtsRoutes).not.toContain("/(tabs)");
        expect(dtsRoutes).not.toContain("/(tabs)/apps");
        expect(dtsRoutes).not.toContain("/login");
      } finally {
        rmSync(mono, { recursive: true, force: true });
      }

      const css = extractAppThemeCss(dir, dir);
      expect(css).toContain("--primary: #ff5500;");
      expect(css).toContain("--success: #16a34a;");
      expect(css).toContain('--font-display: "Geist", sans-serif;');
      expect(css).toContain("--background: #090d16;");
      expect(css).not.toContain("--ignored");

      const paths = resolveCanvasPaths(inferDefaultAppId(dir, dir), dir);
      const srv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        devPort: 4355,
      });
      try {
        // Loopback instance always mints a per-instance token and protects instance.json with 0o600
        expect(srv.authToken).toBeTruthy();
        if (process.platform !== "win32") {
          expect(statSync(paths.instancePath).mode & 0o777).toBe(0o600);
        }

        const htmlRes = await fetch(srv.url);
        expect(htmlRes.headers.get("x-frame-options")).toBe("DENY");
        expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");
        const setCookie = htmlRes.headers.get("set-cookie") || "";
        expect(setCookie).toContain(`canvas_token_${srv.port}=`);
        expect(setCookie).toContain("HttpOnly");
        expect(setCookie).toContain("SameSite=Strict");
        const html = await htmlRes.text();
        expect(html).toContain("Orbit Studio · Disposabl Canvas");
        expect(html).toContain("--primary: #ff5500;");
        expect(html).toContain('id="canvas-app-theme"');

        const authHeaders = { "X-Canvas-Token": srv.authToken };

        // Unauthenticated API read on loopback is blocked
        expect((await fetch(`${srv.url}/api/state`)).status).toBe(401);

        // Health & state APIs
        expect((await fetch(`${srv.url}/api/health`)).status).toBe(200);
        const stateRes = await (
          await fetch(`${srv.url}/api/state`, { headers: authHeaders })
        ).json();
        expect(stateRes.snapshot.appName).toBe("Orbit Studio");
        expect(stateRes.devUrl).toBe("http://127.0.0.1:4355");
        expect(stateRes.sandbox.mobileUnlocked).toBe(false);

        // User + Agent comment CRUD + AI prompt with exact sourceLocation & derived screenId
        const c1 = addComment(paths, {
          route: "/",
          sourceLocation: "apps/app/routes/index.tsx:42",
          label: "Get started",
          selector: "button.cta",
          body: "Increase contrast",
          author: "user",
        });
        const c2 = addComment(paths, {
          route: "/pricing",
          body: "Verified padding on mobile",
          author: "agent",
        });
        expect(c2.screenId).toBe("pricing");
        const cMobile = addComment(paths, {
          route: "/pricing",
          target: "web-mobile",
          body: "Check mobile spacing",
          author: "agent",
        });
        expect(cMobile.orientation).toBe("portrait");
        expect(deleteComment(paths, cMobile.id)).toBe(true);
        expect(
          parseCanvasArgs(["comments", "add", "--target", "ios", "--orientation", "landscape"])
            .orientation,
        ).toBe("landscape");
        expect(readComments(paths)).toHaveLength(2);
        const prompt = formatCommentsPrompt(readComments(paths), { appName: "Orbit Studio" });
        expect(prompt).toContain("apps/app/routes/index.tsx:42");
        expect(prompt).toContain("by agent");

        // HTTP comment edit / resolve / delete
        const patchRes = await fetch(`${srv.url}/api/comments/${c1.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...authHeaders },
          body: JSON.stringify({
            body: "Make CTA bold",
            status: "resolved",
            resolutionNote: "Fixed",
          }),
        });
        expect(patchRes.status).toBe(200);
        expect(updateComment(paths, c2.id, { body: "Updated by agent" })?.body).toBe(
          "Updated by agent",
        );
        expect(deleteComment(paths, c2.id)).toBe(true);
        expect(readComments(paths)).toHaveLength(1);

        // Cross-origin & cross-port loopback CSRF protection + Content-Type enforcement
        const csrfRes = await fetch(`${srv.url}/api/comments`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://evil.example",
            ...authHeaders,
          },
          body: JSON.stringify({ route: "/", body: "xss" }),
        });
        expect(csrfRes.status).toBe(403);
        const crossPortRes = await fetch(`${srv.url}/api/comments`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://127.0.0.1:3000",
            ...authHeaders,
          },
          body: JSON.stringify({ route: "/", body: "cross-port" }),
        });
        expect(crossPortRes.status).toBe(403);
        const plainCtRes = await fetch(`${srv.url}/api/comments`, {
          method: "POST",
          headers: { "Content-Type": "text/plain", ...authHeaders },
          body: JSON.stringify({ route: "/", body: "form" }),
        });
        expect(plainCtRes.status).toBe(415);
        // Authority override rejected on /api/session/login
        const badLoginRes = await fetch(`${srv.url}/api/session/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders },
          body: JSON.stringify({ loginPath: "//evil.example/phish" }),
        });
        expect(badLoginRes.status).toBe(400);
        // Non-http(s) URL schemes refused by openHttpUrl
        expect(openHttpUrl("javascript:alert(1)")).toBe(false);
        expect(openHttpUrl("file:///etc/passwd")).toBe(false);
        // Malformed percent-encoding returns 400 (never 500)
        expect(
          (await fetch(`${srv.url}/api/objects/%E0%A4%A`, { headers: authHeaders })).status,
        ).toBe(400);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enforces security invariants: tunnel ports, loopback binding, warm leases, red disconnect state, and auth guards", async () => {
    // Tunnel port mapping keeps 3000..9999 1:1 (except 7668/7670) and remaps others
    expect(resolveSandboxTunnelPort(4355)).toBe(4355);
    expect(resolveSandboxTunnelPort(7668)).not.toBe(7668);
    expect(resolveSandboxTunnelPort(7670)).not.toBe(7670);
    expect(resolveSandboxTunnelPort(10000)).toBeGreaterThanOrEqual(4320);
    expect(resolveSandboxTunnelPort(10000)).toBeLessThan(4820);

    // Zero-env sandbox detection (never reads DISPOSABL_SANDBOX / DISPOSABL_CANVAS_LOCAL_PEACH)
    expect(typeof isSandboxEnvironment()).toBe("boolean");

    // Red disconnect / out-of-credits status (never auto-restarts idle sandbox)
    const mgr = createSandboxManager({ localSandbox: false });
    expect(mgr.getStatus().disconnectedReason).toBeNull();
    mgr.markDisconnected("stopped", "Sandbox stopped");
    expect(mgr.getStatus().disconnectedReason).toBe("stopped");
    expect(mgr.getStatus().mobileUnlocked).toBe(false);
    mgr.markDisconnected("credits", "Out of credits");
    expect(mgr.getStatus().disconnectedReason).toBe("credits");

    // Interactive native targets never fall back to web iframes
    const remote = await resolveInteractiveTargetUrl({
      target: "ios",
      orientation: "portrait",
      devUrl: "http://127.0.0.1:4355",
      devPort: null,
      sandboxStatus: { connected: true, browserUrl: "https://sandbox.example/live" },
    });
    expect(remote).toEqual({
      kind: "remote-sandbox",
      interactive: false,
      url: "https://sandbox.example/live",
    });

    // CLI arg parser & Windows .cmd quoting
    expect(parseCanvasArgs(["comments", "--open", "--prompt"]).command).toBe("comments");
    const inv = prepareCommandInvocation("C:\\My Dir\\one.cmd", ["dev", "--port", "4355"], "win32");
    expect(inv.command).toMatch(/cmd\.exe$/i);
    expect(inv.extraOpts.windowsVerbatimArguments).toBe(true);

    // Warm runtime leases prevent idle eviction while held and allow re-acquire after idle release
    const dir = mkdtempSync(join(tmpdir(), "canvas-slim-sec-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      mkdirSync(join(dir, "packages", "backend", "convex"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "SecApp", platforms: ["web"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      writeFileSync(join(dir, "packages", "backend", "convex", "items.ts"), "export const v = 1;");
      const paths = resolveCanvasPaths("sec-app", dir);

      // Backend edits invalidate appFingerprint
      const p1 = buildSyncPlan(dir, { targets: ["web-desktop"] });
      writeFileSync(join(dir, "packages", "backend", "convex", "items.ts"), "export const v = 2;");
      const p2 = buildSyncPlan(dir, { targets: ["web-desktop"] });
      expect(p2.appFingerprint).not.toBe(p1.appFingerprint);

      // Local signed-in storage state is refused for non-loopback URLs
      const saved = saveSignedInSession(paths, {
        cookies: [{ name: "sid", value: "tok" }],
        origins: [],
      });
      expect(saved.hasSession).toBe(true);
      const warns: string[] = [];
      const res = await captureWebGroup(
        {} as any,
        "https://untrusted.example",
        [
          {
            route: "/",
            target: "web-desktop",
            theme: "light",
            orientation: "landscape",
            sessionId: "signed-in",
            sessionFingerprint: saved.fingerprint,
            variantKey: "web-desktop:light:landscape@signed-in",
            viewport: { width: 1440, height: 900, dpr: 1 },
            inputHash: "h1",
          },
        ],
        paths,
        1,
        warns,
      );
      expect(res).toEqual([]);
      expect(warns.join("\n")).toContain("non-loopback");

      // Remap loopback localStorage across dev ports & cache hydration
      const remapped = remapLoopbackStorageState(
        {
          cookies: [],
          origins: [{ origin: "http://127.0.0.1:3000", localStorage: [{ name: "a", value: "1" }] }],
        },
        "http://127.0.0.1:4355",
      );
      expect(
        remapped.origins.some((o: { origin: string }) => o.origin === "http://127.0.0.1:4355"),
      ).toBe(true);

      const blob = writeObjectBlob(paths, Buffer.from("png-bytes"), "png");
      const plan = buildSyncPlan(dir, { targets: ["web-desktop"], themes: ["dark"] });
      writeCacheEntry(paths, plan.jobs[0].inputHash, {
        frameHash: blob.hash,
        frameFile: blob.fileName,
        nodesFile: null,
        viewportWidth: 1440,
        viewportHeight: 900,
        contentWidth: 1440,
        contentHeight: 900,
        scrollable: false,
      });
      const snap = buildLiveSnapshot(paths);
      expect(snap.screens[0].variants["web-desktop:dark:landscape"]).toBeTruthy();

      clearSignedInSession(paths);
      expect(readSessionSnapshot(paths, "signed-in").hasSession).toBe(false);

      // Non-loopback bind requires a per-instance bearer token on BOTH `/` and `/api/*`
      const netSrv = await startCanvasBoardServer(paths, {
        host: "0.0.0.0",
        port: 0,
        noSync: true,
        watch: false,
      });
      try {
        expect(netSrv.authToken).toBeTruthy();
        expect((await fetch(netSrv.url)).status).toBe(401);
        expect((await fetch(`${netSrv.url}/api/state`)).status).toBe(401);
        const authedHtml = await fetch(`${netSrv.url}/?token=${netSrv.authToken}`);
        expect(authedHtml.status).toBe(200);
        expect(authedHtml.headers.get("set-cookie")).toContain(`canvas_token_${netSrv.port}=`);
        const authed = await fetch(`${netSrv.url}/api/state`, {
          headers: { Authorization: `Bearer ${netSrv.authToken}` },
        });
        expect(authed.status).toBe(200);
      } finally {
        await netSrv.close();
      }

      // Warm runtime lease test
      const srv = await startCanvasBoardServer(paths, { port: 0, noSync: true, watch: false });
      const warm = createWarmCaptureRuntime({ idleMs: 40 });
      try {
        const first = await warm.acquire(dir, dir, { devUrl: srv.url, needBrowser: false });
        await new Promise((r) => setTimeout(r, 80));
        expect(warm.getDevPort()).not.toBeNull();
        first.release();
        await new Promise((r) => setTimeout(r, 80));
        expect(warm.getDevPort()).toBeNull();
        const second = await warm.acquire(dir, dir, { devUrl: srv.url, needBrowser: false });
        expect(second.dev.url).toBe(srv.url);
        second.release();
      } finally {
        await warm.close();
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
