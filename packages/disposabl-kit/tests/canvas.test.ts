import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  attachConvexWsAuthTracker,
  buildConvexAuthStorageState,
  buildLiveSnapshot,
  captureSandboxBatch,
  captureWebGroup,
  computeMacosCardDimensions,
  createSemaphore,
  createWarmCaptureRuntime,
  ensureAutoSignedInSession,
  ensureLocalSlotReady,
  extractMacosJobRuntimeErrors,
  extractMacosRuntimeError,
  isDevConvexDeployment,
  isPeachBridgeAlive,
  parseOneTestJsonOutput,
  prepareCommandInvocation,
  readPeachBridgeMeta,
  remapLoopbackStorageState,
  resolveInteractiveTargetUrl,
  runCanvasInteract,
  runCanvasSync,
  runLocalCanvasServiceInteract,
  spawnCommandWithCapture,
  validateWebInteractSteps,
  waitForSignedInPageSettle,
} from "../canvas/capture.mjs";
import {
  canReuseBoard,
  canReuseOpenBoard,
  parseCanvasArgs,
  runCanvasCommand,
} from "../canvas/index.mjs";
import {
  buildSyncPlan,
  discoverScreens,
  extractAppThemeCss,
  findAppDir,
  isMacosHostSupported,
  matchesCanvasExclude,
  normalizeRoutePath,
  readDesktopWindowSize,
  resolveEnabledTargets,
  routeToScreenId,
} from "../canvas/planner.mjs";
import {
  buildRemotePreviewAuth,
  createSandboxManager,
  createSimulatorClient,
  formatUrlHost,
  isSandboxEnvironment,
  mapMobileSimStep,
  probeLocalPeachRuntime,
  readLocalPeachDaemon,
  resolveSandboxTunnelPort,
} from "../canvas/sandbox.mjs";
import { openHttpUrl } from "../cli/auth.mjs";
import {
  createLiveWebAuthProxy,
  createMobileConcurrencyGate,
  startCanvasBoardServer,
} from "../canvas/server.mjs";
import {
  addComment,
  clearSignedInSession,
  deleteComment,
  ensureCanvasDirs,
  formatCommentsPrompt,
  inferDefaultAppId,
  pickAvailablePort,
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
      expect(builtHtml).toContain("w-max flex-nowrap");
      expect(builtHtml).toContain("Expand all pages");
      expect(builtHtml).toContain("Live interactive state");
      expect(builtHtml).toContain("Creating Canvas dev user");
      expect(builtHtml).toContain("duo-hero");
      expect(builtHtml).toContain("duoRightFold");
      expect(builtHtml).toContain("iPhone · iPhone Duo (Folded → Book) · Android");
      expect(builtHtml).toContain("credits available");
      expect(builtHtml).toContain("Refresh credit balance");
      expect(builtHtml).toContain("Type into simulator");
      expect(builtHtml).toContain("Copy prompt (");
      expect(builtHtml).toContain("drawer-copy-prompt-btn");
      expect(builtHtml).toContain("Jump to screen");
      expect(builtHtml).toContain("Copy prompt for ");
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
        `@layer base {
  :root {
    --ds-bg: #f8f5ef;
    --ds-primary: #ff5500;
    --ds-border: #d9d2c5;
    --ds-unused: #999999;
    --background: var(--ds-bg);
    --border: var(--ds-border);
    --primary: var(--ds-primary, var(--unused-missing-fallback));
    --secondary: var(--missing-primary, var(--ds-primary));
    --success: #16a34a;
    --radius: 0.875rem;
    --accent: var(--missing-without-fallback);
    --muted: var(--missing-a, var(--missing-b));
    --ring: var(--missing-with-fallback, #111111);
    --ignored: url(evil);
    @media (prefers-contrast: more) {
      --ds-border: #111111;
    }
    @supports (--primary: oklch(0.6 0.2 30)) {
      --ds-primary: #333333;
    }
    @container style(--surface: dark) {
      --surface: #444444;
    }
    &.dark {
      --ds-bg: #222222;
    }
  }
  .dark {
    --ds-bg: #090d16;
    --background: var(--ds-bg);
  }
}
@media (prefers-contrast: more) {
  :root { --ds-border: #000000; }
}
.quote-brace { content: "}"; }
@theme inline { --font-display: "Geist", sans-serif; }\n`,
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

        // Explicit .web.tsx routes (including with nested options), extra prefixed dir entries,
        // explicit native routes, and web helper arrays in routes.ts are classified accurately
        mkdirSync(join(mono, "apps", "app", "routes", "(tabs)"), { recursive: true });
        mkdirSync(join(mono, "apps", "app", "extra-screens"), { recursive: true });
        writeFileSync(
          join(mono, "apps", "app", "routes", "(tabs)", "apps.tsx"),
          "export default () => null;",
        );
        writeFileSync(
          join(mono, "apps", "app", "routes", "(tabs)", "guides.tsx"),
          "export default () => null;",
        );
        writeFileSync(
          join(mono, "apps", "app", "extra-screens", "board.tsx"),
          "export default () => null;",
        );
        writeFileSync(
          join(mono, "apps", "app", "routes", "paywall.ios.tsx"),
          "export default () => null;",
        );
        writeFileSync(
          join(mono, "apps", "app", "routes.ts"),
          `import { emailFlowPaths, getAccountPaths } from '@disposabl/kit/routes'
const accountPaths: readonly string[] = getAccountPaths(
  features,
  [...emailFlowPaths, '/download'],
)
if (features.enabled) console.log('/should-stay-native')
export default [
  { kind: 'layout', file: './layout.tsx', children: [
    { kind: 'dir', prefix: '', directory: './routes' },
    { kind: 'dir', prefix: 'workspace', directory: './extra-screens' },
    { kind: 'route', path: 'custom-native', file: './screens/Custom.tsx', options: { mode: 'spa' } },
    { kind: 'route', path: 'checkout', file: './web/checkout.web.tsx' },
    { kind: 'route', path: 'checkout', file: './native/checkout.native.tsx' },
    { kind: 'route', path: 'paywall', file: './web/paywall.web.tsx' },
    { kind: 'route', path: 'pricing', file: './web/pricing.web.tsx', options: { mode: 'spa' } },
    { kind: 'route', path: 'showcase', file: './web/showcase.web.tsx' },
    route('promo', './web/promo.web.tsx'),
    { kind: 'api', path: 'health', file: './api/health.ts' },
    ...webRoutes(accountPaths, './web/account.web.tsx'),
  ] },
]\n`,
        );
        writeFileSync(
          join(mono, "apps", "app", "routes.d.ts"),
          `declare module 'one' {\n  export namespace OneRouter {\n    export interface __routes {\n      StaticRoutes:\n        | \`/\`\n        | \`/apps\`\n        | \`/guides\`\n        | \`/workspace/board\`\n        | \`/custom-native\`\n        | \`/checkout\`\n        | \`/paywall\`\n        | \`/should-stay-native\`\n        | \`/pricing\`\n        | \`/showcase\`\n        | \`/promo\`\n        | \`/download\`\n        | \`/confirm-email-change\`\n      DynamicRoutes: never\n    }\n  }\n}\n`,
        );
        const filteredScreens = discoverScreens(mono, join(mono, "apps", "app"), {});
        const nativeOnly = filteredScreens.filter((s) => s.native).map((s) => s.route);
        expect(nativeOnly).toEqual([
          "/",
          "/apps",
          "/checkout",
          "/custom-native",
          "/guides",
          "/paywall",
          "/should-stay-native",
          "/workspace/board",
        ]);
        expect(filteredScreens.find((s) => s.route === "/paywall")).toMatchObject({
          web: true,
          native: true,
        });
        expect(filteredScreens.find((s) => s.route === "/checkout")).toMatchObject({
          web: true,
          native: true,
        });
        expect(filteredScreens.find((s) => s.route === "/pricing")).toMatchObject({
          web: true,
          native: false,
        });
        expect(filteredScreens.find((s) => s.route === "/promo")).toMatchObject({
          web: true,
          native: false,
        });
        expect(filteredScreens.find((s) => s.route === "/download")).toMatchObject({
          web: true,
          native: false,
        });
        expect(filteredScreens.find((s) => s.route === "/confirm-email-change")).toMatchObject({
          web: true,
          native: false,
        });
        // Extra configured dir files participate in appFingerprint
        const fp1 = buildSyncPlan(mono, { invocationDir: mono, targets: ["web-desktop"] }).appFingerprint;
        writeFileSync(
          join(mono, "apps", "app", "extra-screens", "board.tsx"),
          "export default () => 'v2';",
        );
        const fp2 = buildSyncPlan(mono, { invocationDir: mono, targets: ["web-desktop"] }).appFingerprint;
        expect(fp2).not.toBe(fp1);
      } finally {
        rmSync(mono, { recursive: true, force: true });
      }

      const css = extractAppThemeCss(dir, dir);
      expect(css).toContain("--ds-bg: #f8f5ef;");
      expect(css).toContain("--ds-primary: #ff5500;");
      expect(css).toContain("--background: var(--ds-bg);");
      expect(css).toContain("--ds-border: #d9d2c5;");
      expect(css).not.toContain("#000000");
      expect(css).not.toContain("#111111;\n");
      expect(css).not.toContain("#222222");
      expect(css).not.toContain("#333333");
      expect(css).not.toContain("oklch(0.6 0.2 30)");
      expect(css).not.toContain("--surface: dark");
      expect(css).not.toContain("--ds-unused");
      expect(css).not.toContain("--accent");
      expect(css).not.toContain("--muted");
      expect(css).toContain("--primary: var(--ds-primary, var(--unused-missing-fallback));");
      expect(css).toContain("--secondary: var(--missing-primary, var(--ds-primary));");
      expect(css).toContain("--ring: var(--missing-with-fallback, #111111);");
      expect(css).toContain("--success: #16a34a;");
      expect(css).toContain('--font-display: "Geist", sans-serif;');
      expect(css).toContain("--ds-bg: #090d16;");
      expect(css).not.toContain("--ignored");

      const paths = resolveCanvasPaths(inferDefaultAppId(dir, dir), dir);
      const srv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        devPort: 4355,
        sandboxManager: createSandboxManager({ localSandbox: false }),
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
        expect(html).toContain("--ds-primary: #ff5500;");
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
          interactionState: "Dropdown open",
          body: "Increase contrast",
          author: "user",
        });
        expect(c1.interactionState).toBe("Dropdown open");
        expect(
          parseCanvasArgs(["comments", "add", "--state", "Menu open", "--body", "Clipped"])
            .interactionState,
        ).toBe("Menu open");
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
        expect(prompt).toContain("State: Dropdown open");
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
      expect(snap.objectsDir).toBe(paths.objectsDir);
      const desktopVar = snap.screens[0].variants["web-desktop:dark:landscape"];
      expect(desktopVar).toBeTruthy();
      expect(desktopVar.framePath).toBe(join(paths.objectsDir, blob.fileName));
      expect(desktopVar.nodesPath).toBeNull();

      // Ad-hoc & query-string route scoping, distinct screen IDs, and authority override rejection
      expect(normalizeRoutePath("/items/demo-1/")).toBe("/items/demo-1");
      expect(normalizeRoutePath("/pricing/?plan=annual#top")).toBe("/pricing?plan=annual");
      expect(() => normalizeRoutePath("//evil.example/phish")).toThrow();
      expect(() => normalizeRoutePath("/\\evil.example")).toThrow();
      expect(() => normalizeRoutePath("/\t/evil.example")).toThrow();
      expect(routeToScreenId("/pricing")).toBe("pricing");
      expect(routeToScreenId("/pricing?plan=annual")).not.toBe("pricing");
      expect(routeToScreenId("/pricing?plan=annual")).toBe(routeToScreenId("/pricing?plan=annual"));
      expect(routeToScreenId("/pricing?plan=annual")).not.toBe(
        routeToScreenId("/pricing?plan=monthly"),
      );
      const qBase = addComment(paths, { route: "/pricing", body: "Base route" });
      const qAnnual = addComment(paths, { route: "/pricing?plan=annual", body: "Annual query" });
      expect(qBase.screenId).not.toBe(qAnnual.screenId);
      deleteComment(paths, qBase.id);
      deleteComment(paths, qAnnual.id);

      const scopedPlan = buildSyncPlan(dir, {
        routes: ["/items/demo-1", "/pricing?plan=annual"],
        targets: ["web-desktop"],
        themes: ["dark"],
      });
      expect(scopedPlan.screens.map((s) => s.route)).toEqual([
        "/items/demo-1",
        "/pricing?plan=annual",
      ]);
      expect(scopedPlan.screens[0].id).not.toBe(scopedPlan.screens[1].id);
      expect(scopedPlan.jobs).toHaveLength(2);

      // Scoped mobile plan preserves requested routes (multi-screen mobile support)
      const scopedMobilePlan = buildSyncPlan(dir, {
        routes: ["/pricing"],
        targets: ["ios"],
        themes: ["dark"],
      });
      expect(scopedMobilePlan.jobs.map((j) => j.route)).toEqual(["/pricing"]);

      // Unscoped mobile plan includes all native routes, excludes nested web-only routes,
      // and preserves file-based .web.tsx restrictions even when routes.d.ts lists the route
      writeFileSync(join(dir, "routes", "pricing.tsx"), "export default () => null;");
      writeFileSync(join(dir, "routes", "marketing.web.tsx"), "export default () => null;");
      writeFileSync(
        join(dir, "routes.d.ts"),
        `declare module 'one' {\n  export namespace OneRouter {\n    export interface __routes {\n      StaticRoutes:\n        | \`/\`\n        | \`/pricing\`\n        | \`/marketing\`\n        | \`/legal/privacy\`\n        | \`/docs/getting-started\`\n        | \`/blog/launch\`\n    }\n  }\n}\n`,
      );
      try {
        const multiMobilePlan = buildSyncPlan(dir, {
          targets: ["ios", "web-desktop"],
          themes: ["dark"],
        });
        const iosRoutes = multiMobilePlan.jobs
          .filter((j) => j.target === "ios")
          .map((j) => j.route);
        const webRoutes = multiMobilePlan.jobs
          .filter((j) => j.target === "web-desktop")
          .map((j) => j.route);
        expect(iosRoutes).toContain("/");
        expect(iosRoutes).toContain("/pricing");
        expect(iosRoutes).not.toContain("/marketing");
        expect(iosRoutes).not.toContain("/legal/privacy");
        expect(iosRoutes).not.toContain("/docs/getting-started");
        expect(iosRoutes).not.toContain("/blog/launch");
        expect(webRoutes).toContain("/marketing");
        expect(webRoutes).toContain("/legal/privacy");
      } finally {
        rmSync(join(dir, "routes", "pricing.tsx"), { force: true });
        rmSync(join(dir, "routes", "marketing.web.tsx"), { force: true });
        rmSync(join(dir, "routes.d.ts"), { force: true });
      }

      // Saved extraRoutes stay included in unscoped refreshes
      const unscopedWithExtra = buildSyncPlan(dir, {
        extraRoutes: ["/items/demo-1"],
        targets: ["web-desktop"],
        themes: ["dark"],
      });
      expect(unscopedWithExtra.screens.map((s) => s.route)).toContain("/items/demo-1");

      // Board reuse honors explicit --dev-port when board has no saved devPort
      expect(canReuseBoard({ devPort: null }, { devPort: 4500 })).toBe(false);
      expect(canReuseBoard({ devPort: 4500 }, { devPort: 4500 })).toBe(true);
      expect(canReuseBoard({ devPort: null }, {})).toBe(true);
      expect(canReuseBoard({ devPort: 4500 }, { devUrl: "http://127.0.0.1:4500" })).toBe(false);
      expect(canReuseOpenBoard({ port: 8400, devPort: 4500, devUrl: null }, { port: 8401 })).toBe(
        false,
      );
      expect(canReuseOpenBoard({ port: 8400, devPort: 4500, devUrl: null }, { port: 8400 })).toBe(
        true,
      );
      expect(
        canReuseOpenBoard(
          { port: 8400, devPort: null, devUrl: "http://127.0.0.1:4500" },
          { devUrl: "http://127.0.0.1:4500" },
        ),
      ).toBe(true);
      expect(
        canReuseOpenBoard(
          { port: 8400, devPort: null, devUrl: "http://127.0.0.1:4500" },
          { devUrl: "http://127.0.0.1:4501" },
        ),
      ).toBe(false);
      expect(
        canReuseOpenBoard(
          { port: 8400, devPort: null, devUrl: "http://127.0.0.1:4500" },
          { devPort: 4500 },
        ),
      ).toBe(false);

      // Mobile step whitelist blocks shell execution & validates wire protocol
      expect(mapMobileSimStep({ action: "tap-text", text: "Settings" })).toEqual([
        "do",
        "tap-text",
        "Settings",
        "--first",
      ]);
      expect(mapMobileSimStep({ action: "posture", posture: "open" })).toEqual([
        "device",
        "posture",
        "open",
      ]);
      expect(mapMobileSimStep({ action: "goto", route: "/rooms?code=ABC" })).toEqual([
        "canvas-route",
        "/rooms?code=ABC",
      ]);
      expect(() => mapMobileSimStep({ action: "goto", route: "//evil.example" })).toThrow();
      expect(() => mapMobileSimStep({ action: "orientation", orientation: "landscape" })).toThrow();
      expect(() => mapMobileSimStep({ action: "shell", cmd: "id" })).toThrow();
      expect(() => validateWebInteractSteps([{ action: "eval", code: "1" }])).toThrow();
      expect(() =>
        validateWebInteractSteps([{ action: "goto", route: "//evil.example" }]),
      ).toThrow();

      // Remote preview auth parses previewToken (Cubicle) and boat_cookie cleanly
      const cubicleAuth = buildRemotePreviewAuth({
        canvasUrl: "https://preview.example.com",
        previewToken: "tok_123",
        authMode: "cubicle_token",
      });
      expect(cubicleAuth.token).toBe("tok_123");
      expect(cubicleAuth.authMode).toBe("cubicle_token");
      expect(cubicleAuth.browserUrl).toContain("token=tok_123");
      const boatAuth = buildRemotePreviewAuth({
        canvasUrl: "https://boat.example.com/?k=abc",
        authMode: "boat_cookie",
      });
      expect(boatAuth.authMode).toBe("boat_cookie");
      expect(boatAuth.query).toBe("?k=abc");

      // CLI arg parsing for scoped sync, view, interact, and pinned comments
      const syncOpts = parseCanvasArgs([
        "sync",
        "--route=/,/pricing",
        "--route",
        "/apps/demo",
        "--target=web-desktop,web-mobile",
        "--theme",
        "light,dark",
        "--fresh",
        "--json",
      ]);
      expect(syncOpts.command).toBe("sync");
      expect(syncOpts.routes).toEqual(["/", "/pricing", "/apps/demo"]);
      expect(syncOpts.targets).toEqual(["web-desktop", "web-mobile"]);
      expect(syncOpts.themes).toEqual(["light", "dark"]);
      const commentOpts = parseCanvasArgs([
        "comments",
        "add",
        "--route=/pricing",
        "--x=0.25",
        "--y",
        "0.75",
        "--session=signed-in",
        "--body",
        "Fix contrast",
      ]);
      expect(commentOpts.xPct).toBe(0.25);
      expect(commentOpts.yPct).toBe(0.75);
      expect(commentOpts.sessionId).toBe("signed-in");
      expect(() => parseCanvasArgs(["comments", "add", "--x", "1.5"])).toThrow();
      expect(() => parseCanvasArgs(["open", "--port", "nope"])).toThrow();

      // View control, validation, and CLI status/view/comments round-trip against live board
      const ctlSrv = await startCanvasBoardServer(paths, { port: 0, noSync: true, watch: false });
      try {
        const authHdr = { "X-Canvas-Token": ctlSrv.authToken, "Content-Type": "application/json" };
        expect(
          (
            await fetch(`${ctlSrv.url}/api/sync`, {
              method: "POST",
              headers: authHdr,
              body: JSON.stringify({ routes: ["//evil.example"] }),
            })
          ).status,
        ).toBe(400);
        expect(
          (
            await fetch(`${ctlSrv.url}/api/interact`, {
              method: "POST",
              headers: authHdr,
              body: JSON.stringify({ route: "//evil.example", steps: [] }),
            })
          ).status,
        ).toBe(400);
        expect(
          (
            await fetch(`${ctlSrv.url}/api/interact`, {
              method: "POST",
              headers: authHdr,
              body: JSON.stringify({ target: "ios", steps: [{ action: "shell" }] }),
            })
          ).status,
        ).toBe(400);
        // Reject malformed non-array steps and invalid mobile routes
        expect(
          (
            await fetch(`${ctlSrv.url}/api/interact`, {
              method: "POST",
              headers: authHdr,
              body: JSON.stringify({ route: "/", steps: { action: "click", selector: "button" } }),
            })
          ).status,
        ).toBe(400);
        expect(
          (
            await fetch(`${ctlSrv.url}/api/interact`, {
              method: "POST",
              headers: authHdr,
              body: JSON.stringify({ target: "ios", route: "//evil.example", steps: [] }),
            })
          ).status,
        ).toBe(400);
        // Reject unsupported landscape orientation on portrait-only phone simulator slots
        expect(
          (
            await fetch(`${ctlSrv.url}/api/interact`, {
              method: "POST",
              headers: authHdr,
              body: JSON.stringify({ target: "ios", orientation: "landscape", steps: [] }),
            })
          ).status,
        ).toBe(400);

        const viewRes = await fetch(`${ctlSrv.url}/api/view`, {
          method: "POST",
          headers: authHdr,
          body: JSON.stringify({
            target: "web-mobile",
            theme: "light",
            route: "/pricing",
            live: true,
          }),
        });
        expect(viewRes.status).toBe(200);
        const viewData = await viewRes.json();
        expect(viewData.view.seq).toBe(1);
        expect(viewData.view.target).toBe("web-mobile");
        expect(viewData.view.orientation).toBe("portrait");
        expect(viewData.view.route).toBe("/pricing");
        expect(viewData.view.live).toBe(true);

        // Subsequent single-field view update only carries explicitly provided fields (never clobbers UI)
        const viewRes2 = await fetch(`${ctlSrv.url}/api/view`, {
          method: "POST",
          headers: authHdr,
          body: JSON.stringify({ theme: "dark" }),
        });
        const viewData2 = await viewRes2.json();
        expect(viewData2.view.seq).toBe(2);
        expect(viewData2.view.target).toBeNull();
        expect(viewData2.view.orientation).toBeNull();
        expect(viewData2.view.theme).toBe("dark");
        expect(viewData2.view.route).toBeNull();
        expect(viewData2.view.live).toBeNull();

        // Rejected 400 /api/view does not partially mutate viewState or extraRoutes
        const badViewRes = await fetch(`${ctlSrv.url}/api/view`, {
          method: "POST",
          headers: authHdr,
          body: JSON.stringify({
            theme: "light",
            route: "/should-not-persist",
            live: "not-a-bool",
          }),
        });
        expect(badViewRes.status).toBe(400);
        const stateAfterBad = await (
          await fetch(`${ctlSrv.url}/api/state`, { headers: authHdr })
        ).json();
        expect(stateAfterBad.view.seq).toBe(2);
        expect(stateAfterBad.view.theme).toBe("dark");
        // Consecutive /api/view commands are preserved in viewEvents so polls never drop earlier changes
        expect(stateAfterBad.viewEvents).toHaveLength(2);
        expect(stateAfterBad.viewEvents[0]).toMatchObject({
          seq: 1,
          target: "web-mobile",
          orientation: "portrait",
        });
        expect(stateAfterBad.viewEvents[1]).toMatchObject({
          seq: 2,
          target: null,
          theme: "dark",
        });

        const viewAllRes = await fetch(`${ctlSrv.url}/api/view`, {
          method: "POST",
          headers: authHdr,
          body: JSON.stringify({ target: "all" }),
        });
        expect(viewAllRes.status).toBe(200);
        const viewAllData = await viewAllRes.json();
        expect(viewAllData.view.seq).toBe(3);
        expect(viewAllData.view.target).toBe("all");
        const stateWithTheme = await (
          await fetch(`${ctlSrv.url}/api/state?theme=light`, { headers: authHdr })
        ).json();
        expect(Array.isArray(stateWithTheme.syncingTargets)).toBe(true);
        // GET /api/state must stay read-only and never kick off background syncs
        expect(stateWithTheme.syncing).toBe(false);
        expect(stateWithTheme.syncingTargets).toEqual([]);
        expect(
          stateAfterBad.snapshot.screens.some(
            (s: { route: string }) => s.route === "/should-not-persist",
          ),
        ).toBe(false);

        // CLI commands round-trip against running board
        const origLog = console.log;
        const cliLines: string[] = [];
        console.log = (...a: unknown[]) => cliLines.push(a.map(String).join(" "));
        try {
          expect(
            await runCanvasCommand(["status", "--app", "sec-app", "--json"], { cwd: dir }),
          ).toBe(0);
          const statusJson = JSON.parse(cliLines.at(-1) || "{}");
          expect(statusJson.running).toBe(true);
          expect(statusJson.sandbox.token).toBeUndefined();
          expect(statusJson.sandbox.cookie).toBeUndefined();
          expect(
            await runCanvasCommand(
              [
                "view",
                "--app",
                "sec-app",
                "--route",
                "/",
                "--theme",
                "light",
                "--no-live",
                "--json",
              ],
              { cwd: dir },
            ),
          ).toBe(0);
          expect(
            await runCanvasCommand(
              [
                "comments",
                "add",
                "--app",
                "sec-app",
                "--route",
                "/",
                "--x",
                "0.3",
                "--y",
                "0.8",
                "--session",
                "signed-in",
                "--body",
                "Pinned from CLI",
              ],
              { cwd: dir },
            ),
          ).toBe(0);
        } finally {
          console.log = origLog;
        }
        const savedComments = readComments(paths);
        const pinned = savedComments.find((c) => c.body === "Pinned from CLI");
        expect(pinned?.xPct).toBe(0.3);
        expect(pinned?.yPct).toBe(0.8);
        expect(pinned?.sessionId).toBe("signed-in");
      } finally {
        await ctlSrv.close();
      }

      // Remote mobile sandbox producer -> consumer wire protocol round-trip
      const localApp = Bun.serve({
        port: 0,
        fetch(req) {
          return req.text().then((txt) => new Response(`echo:${req.method}:${txt}`));
        },
      });
      const seenReqs: Array<{ path: string; token: string | null; body: unknown }> = [];
      let tunnelEcho = "";
      let lastLoadedTarget: string | null = null;
      const fakePngB64 = Buffer.from("fake-png-bytes").toString("base64");
      const mockSandbox = Bun.serve({
        port: 0,
        async fetch(req, server) {
          const u = new URL(req.url);
          const tok = req.headers.get("x-cubicle-preview-token");
          if (u.pathname === "/tunnel") {
            if (tok !== "cubicle-tok-42") return new Response("unauthorized", { status: 401 });
            return server.upgrade(req)
              ? undefined
              : new Response("upgrade failed", { status: 400 });
          }
          if (tok !== "cubicle-tok-42") return new Response("unauthorized", { status: 401 });
          if (u.pathname === "/health") {
            return Response.json({
              ok: true,
              items: lastLoadedTarget
                ? [
                    {
                      id: "and-pixel-10",
                      status: "ready",
                      simId: "sim-and-1",
                      appTarget: lastLoadedTarget,
                      posture: null,
                    },
                  ]
                : [],
            });
          }
          const body = await req.json().catch(() => ({}));
          seenReqs.push({ path: u.pathname, token: tok, body });
          if (u.pathname === "/api/load") {
            lastLoadedTarget = String((body as Record<string, unknown>)?.target ?? "");
            return Response.json({ ok: true });
          }
          if (u.pathname === "/api/sim") {
            const simArgs = Array.isArray((body as Record<string, unknown>)?.args)
              ? ((body as Record<string, unknown>).args as string[])
              : [];
            if (simArgs[0] === "do" && simArgs[1] === "tap-text" && simArgs[2] === "MissingTab") {
              return Response.json({ ok: false, output: "No element matching MissingTab" });
            }
            return Response.json({ ok: true, output: "no errors captured" });
          }
          if (u.pathname === "/api/capture") {
            return Response.json({
              ok: true,
              files: [{ id: "and-pixel-10", dataBase64: fakePngB64 }],
            });
          }
          return new Response("not found", { status: 404 });
        },
        websocket: {
          open(ws) {
            ws.send(JSON.stringify({ type: "ready" }));
            ws.send(
              JSON.stringify({
                type: "req",
                id: "r1",
                method: "POST",
                path: "/ping",
                headers: { "content-type": "text/plain" },
                bodyBase64: Buffer.from("hello").toString("base64"),
              }),
            );
          },
          message(_ws, raw) {
            const msg = JSON.parse(String(raw));
            if (msg.type === "res" && msg.id === "r1" && typeof msg.bodyBase64 === "string") {
              tunnelEcho = Buffer.from(msg.bodyBase64, "base64").toString("utf8");
            }
          },
        },
      });
      try {
        const remoteMgr = createSandboxManager({
          localSandbox: false,
          hasSession: () => true,
          callApi: async (p: string) => {
            if (p === "/api/canvas/status") return { running: true, canvasReady: true };
            if (p === "/api/canvas/start") {
              return {
                canvasUrl: `http://127.0.0.1:${mockSandbox.port}`,
                previewToken: "cubicle-tok-42",
                authMode: "cubicle_token",
              };
            }
            throw new Error(`unexpected ${p}`);
          },
        });
        try {
          const st = await remoteMgr.checkRunning({ localDevPort: localApp.port });
          expect(st.connected).toBe(true);
          expect((st as Record<string, unknown>).token).toBeUndefined();
          expect((st as Record<string, unknown>).browserUrl).toBeUndefined();
          expect(remoteMgr.getBrowserUrl()).toContain("token=cubicle-tok-42");

          const out = await remoteMgr.interactRemote({
            slotId: "and-pixel-10",
            theme: "dark",
            appName: "SecApp",
            steps: [{ action: "tap-text", text: "Settings" }],
          });
          expect(out.png.toString("utf8")).toBe("fake-png-bytes");
          expect(out.stepResults).toHaveLength(1);
          expect(out.stepResults[0].ok).toBe(true);
          expect(out.errors).toBe("no errors captured");
          expect(tunnelEcho).toBe("echo:POST:hello");
          const loadCall = seenReqs.find((r) => r.path === "/api/load");
          expect((loadCall?.body as Record<string, unknown>)?.target).toBe(String(st.tunnelPort));
          const simCalls = seenReqs.filter((r) => r.path === "/api/sim");
          expect(
            simCalls.every((r) => (r.body as Record<string, unknown>)?.id === "and-pixel-10"),
          ).toBe(true);
          // Never sends unsupported `device orientation` command to Peach
          expect(
            simCalls.some(
              (r) =>
                Array.isArray((r.body as Record<string, unknown>)?.args) &&
                ((r.body as Record<string, unknown>).args as string[])[1] === "orientation",
            ),
          ).toBe(false);
          expect(
            simCalls.some((r) =>
              JSON.stringify((r.body as Record<string, unknown>)?.args).includes("tap-text"),
            ),
          ).toBe(true);

          // preserveSession skips /api/load when /health reports slot is already ready on tunnelPort,
          // while still applying the requested theme so theme switches never capture under the wrong appearance.
          const loadsBeforePreserve = seenReqs.filter((r) => r.path === "/api/load").length;
          const preserved = await remoteMgr.interactRemote({
            slotId: "and-pixel-10",
            theme: "light",
            appName: "SecApp",
            preserveSession: true,
            steps: [{ action: "tap", x: 100, y: 200 }],
          });
          expect(preserved.png.toString("utf8")).toBe("fake-png-bytes");
          expect(seenReqs.filter((r) => r.path === "/api/load").length).toBe(loadsBeforePreserve);
          expect(
            seenReqs.some(
              (r) =>
                r.path === "/api/sim" &&
                JSON.stringify((r.body as Record<string, unknown>)?.args) ===
                  JSON.stringify(["settings", "--theme", "light"]),
            ),
          ).toBe(true);

          // Failed mobile step records ok:false, stops subsequent steps, and still captures frame & errors
          const softFail = await remoteMgr.interactRemote({
            slotId: "and-pixel-10",
            theme: "dark",
            appName: "SecApp",
            steps: [
              { action: "tap-text", text: "MissingTab" },
              { action: "tap-text", text: "NeverReached" },
            ],
          });
          expect(softFail.stepResults).toEqual([
            { action: "tap-text", ok: false, output: "No element matching MissingTab" },
          ]);
          expect(softFail.png.toString("utf8")).toBe("fake-png-bytes");
          expect(softFail.errors).toBe("no errors captured");

          // Running board's disconnected sandboxManager still passively attaches during runCanvasSync
          writeFileSync(
            join(dir, "disposabl.json"),
            JSON.stringify({ name: "SecApp", platforms: ["web", "ios", "android"] }),
          );
          const passiveMgr = createSandboxManager({
            localSandbox: false,
            hasSession: () => true,
            callApi: async (p: string) => {
              if (p === "/api/canvas/status") return { running: true, canvasReady: true };
              if (p === "/api/canvas/start") {
                return {
                  canvasUrl: `http://127.0.0.1:${mockSandbox.port}`,
                  previewToken: "cubicle-tok-42",
                  authMode: "cubicle_token",
                };
              }
              throw new Error(`unexpected ${p}`);
            },
          });
          writeFileSync(join(dir, "routes", "rooms.tsx"), "export default () => null;");
          // Simulate a cold simulator slot before runCanvasSync so cold-load-once is verified
          lastLoadedTarget = null;
          const reqCountBeforeSync = seenReqs.length;
          try {
            const synced = await runCanvasSync(paths, {
              targets: ["android"],
              themes: ["dark"],
              orientations: ["portrait", "landscape"],
              fresh: true,
              attachSandbox: true,
              devPort: localApp.port,
              sandboxManager: passiveMgr,
            });
            expect(passiveMgr.getStatus().connected).toBe(true);
            // Multi-screen mobile capture renders ALL native screens, loading the simulator ONCE
            const syncedRoutes = synced.screens
              .filter((s) => Boolean(s.variants["android:dark:portrait"]?.framePath))
              .map((s) => s.route);
            expect(syncedRoutes).toContain("/");
            expect(syncedRoutes).toContain("/rooms");
            const syncReqs = seenReqs.slice(reqCountBeforeSync);
            const loadCallsForSync = syncReqs.filter(
              (r) =>
                r.path === "/api/load" &&
                Array.isArray((r.body as Record<string, unknown>)?.slots) &&
                ((r.body as Record<string, unknown>).slots as string[]).includes("and-pixel-10"),
            );
            const routeCallsForSync = syncReqs.filter(
              (r) =>
                r.path === "/api/sim" &&
                Array.isArray((r.body as Record<string, unknown>)?.args) &&
                ((r.body as Record<string, unknown>).args as string[])[0] === "canvas-route",
            );
            expect(
              routeCallsForSync.some(
                (r) => ((r.body as Record<string, unknown>).args as string[])[1] === "/rooms",
              ),
            ).toBe(true);
            // Cold load happens only once for the slot; second screen reuses session via canvas-route
            expect(loadCallsForSync).toHaveLength(1);
            // Portrait-only phone simulators never queue landscape jobs or spam capture warnings
            expect(synced.screens[0].variants["android:dark:landscape"]).toBeUndefined();
            expect(synced.warnings).toEqual([]);
          } finally {
            rmSync(join(dir, "routes", "rooms.tsx"), { force: true });
            passiveMgr.disconnect();
            expect(passiveMgr.getBrowserUrl()).toBeNull();
            writeFileSync(
              join(dir, "disposabl.json"),
              JSON.stringify({ name: "SecApp", platforms: ["web"] }),
            );
          }
          // Mobile lock serializes concurrent interact calls so steps/captures never interleave
          const events: string[] = [];
          let mobileLock = Promise.resolve();
          const withMobileLock = <T>(fn: () => Promise<T>) => {
            const p = mobileLock.then(fn);
            mobileLock = p.then(
              () => {},
              () => {},
            );
            return p;
          };
          const fakeMgr = {
            isLocalSandbox: () => false,
            getStatus: () => ({ connected: true }),
            interactRemote: async ({ theme }: { theme: string }) => {
              events.push(`start:${theme}`);
              await new Promise((r) => setTimeout(r, 25));
              events.push(`end:${theme}`);
              return { png: Buffer.from("png"), stepResults: [], errors: "" };
            },
          };
          const fakeWarm = {
            acquire: async () => ({
              dev: { url: `http://127.0.0.1:${localApp.port}`, port: localApp.port },
              release: () => {},
            }),
          };
          await Promise.all([
            runCanvasInteract(paths, {
              target: "ios",
              theme: "light",
              warmRuntime: fakeWarm,
              sandboxManager: fakeMgr,
              withMobileLock,
            }),
            runCanvasInteract(paths, {
              target: "ios",
              theme: "dark",
              warmRuntime: fakeWarm,
              sandboxManager: fakeMgr,
              withMobileLock,
            }),
          ]);
          expect(events).toEqual(["start:light", "end:light", "start:dark", "end:dark"]);

          // Verify authenticated WebSocket tunnel headers also succeed when executed under Node
          const sandboxMod = resolve(import.meta.dir, "../canvas/sandbox.mjs");
          const nodeProc = Bun.spawn(
            [
              "node",
              "--input-type=module",
              "-e",
              `import { createSandboxManager } from ${JSON.stringify(sandboxMod)};
const mgr = createSandboxManager({
  localSandbox: false,
  hasSession: () => true,
  callApi: async (p) => p === "/api/canvas/status"
    ? { running: true, canvasReady: true }
    : { canvasUrl: ${JSON.stringify(`http://127.0.0.1:${mockSandbox.port}`)}, previewToken: "cubicle-tok-42", authMode: "cubicle_token" },
});
const st = await mgr.checkRunning({ localDevPort: ${localApp.port} });
if (!st.connected) process.exit(2);
const out = await mgr.interactRemote({ slotId: "and-pixel-10", theme: "dark", appName: "NodeTest", steps: [] });
mgr.disconnect();
if (out.png.toString("utf8") !== "fake-png-bytes") process.exit(3);`,
            ],
            { stdout: "pipe", stderr: "pipe" },
          );
          const nodeExit = await nodeProc.exited;
          expect(nodeExit).toBe(0);
        } finally {
          remoteMgr.disconnect();
          expect(remoteMgr.getBrowserUrl()).toBeNull();
        }
      } finally {
        mockSandbox.stop(true);
        localApp.stop(true);
      }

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

      // Warm runtime lease test + stable per-worktree token persistence + auto Canvas user minting
      const firstSrv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
      });
      const persistedToken = firstSrv.authToken;
      expect(existsSync(paths.tokenPath)).toBe(true);
      if (process.platform !== "win32") {
        expect(statSync(paths.tokenPath).mode & 0o777).toBe(0o600);
      }
      await firstSrv.close();

      // Restarting the board in the same worktree preserves the token so open tabs never hit 401
      const srv = await startCanvasBoardServer(paths, { port: 0, noSync: true, watch: false });
      const warm = createWarmCaptureRuntime({ idleMs: 40 });
      try {
        expect(srv.authToken).toBe(persistedToken);

        // /api/session/login refuses cleanly when CONVEX_DEPLOYMENT is missing (zero browser popup)
        const noEnvRes = await fetch(`${srv.url}/api/session/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Canvas-Token": srv.authToken },
          body: JSON.stringify({}),
        });
        expect(noEnvRes.status).toBe(400);
        const noEnvJson = await noEnvRes.json();
        expect(noEnvJson.ok).toBe(false);
        expect(noEnvJson.code).toBe("missing-env");

        // Auto Canvas user minting unit checks
        expect(isDevConvexDeployment("dev:happy-otter-123")).toBe(true);
        expect(isDevConvexDeployment("local:default")).toBe(true);
        expect(isDevConvexDeployment("prod:happy-otter-123")).toBe(false);
        expect(isDevConvexDeployment("preview:branch-1")).toBe(false);

        const prodDenied = await ensureAutoSignedInSession(paths, "http://127.0.0.1:3000", {
          env: {
            CONVEX_DEPLOYMENT: "prod:live-app-999",
            CONVEX_URL: "https://live-app-999.convex.cloud",
          },
        });
        expect(prodDenied.ok).toBe(false);
        expect(prodDenied.code).toBe("non-dev");

        // Prod/preview deploy keys or opaque deployment tokens must also be refused even when CONVEX_DEPLOYMENT is dev:*
        for (const badEnv of [
          {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_DEPLOY_KEY: "prod:live-app-999|secret",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
          {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_DEPLOY_KEY: "preview:team:branch|secret",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
          {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_DEPLOYMENT_TOKEN: "opaque-token",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
          {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_DEPLOY_CONFIG: "prod-config",
            VERCEL_OIDC_TOKEN: "oidc-tok",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
          {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_SELF_HOSTED_URL: "https://self.example.com",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
        ]) {
          const denied = await ensureAutoSignedInSession(paths, "http://127.0.0.1:3000", {
            env: badEnv,
          });
          expect(denied.ok).toBe(false);
          expect(denied.code).toBe("non-dev");
        }

        // Backend `.env` prod deploy key must be caught even when shell shadows it with ""
        const backendDotEnvPath = join(dir, "packages", "backend", ".env");
        writeFileSync(backendDotEnvPath, "CONVEX_DEPLOY_KEY=prod:real-prod|secret\n");
        try {
          const diskKeyDenied = await ensureAutoSignedInSession(paths, "http://127.0.0.1:3000", {
            env: {
              CONVEX_DEPLOYMENT: "dev:happy-otter-123",
              CONVEX_DEPLOY_KEY: "",
              CONVEX_URL: "https://happy-otter-123.convex.cloud",
            },
          });
          expect(diskKeyDenied.ok).toBe(false);
          expect(diskKeyDenied.code).toBe("non-dev");
        } finally {
          rmSync(backendDotEnvPath, { force: true });
        }

        // Explicitly configured non-dev mode (e.g. DISPOSABL_ENV=staging) must NEVER be overwritten
        const stagingCalls: string[][] = [];
        const stagingRes = await ensureAutoSignedInSession(paths, "http://127.0.0.1:3000", {
          env: {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
          runCommand: async ({ args }) => {
            stagingCalls.push(args);
            const e: any = new Error("Command failed");
            e.stderr = "Canvas session minting is disabled when DISPOSABL_ENV=staging.";
            throw e;
          },
        });
        expect(stagingRes.ok).toBe(false);
        expect(stagingCalls).toHaveLength(1);

        // First run against a fresh dev deployment (DISPOSABL_ENV unset) auto-sets DISPOSABL_ENV=development and retries once
        const bootstrapCalls: Array<{ args: string[]; env: Record<string, string> }> = [];
        const bootstrapped = await ensureAutoSignedInSession(paths, "http://127.0.0.1:3000", {
          env: {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
            VERCEL_OIDC_TOKEN: "should-be-blanked",
          },
          runCommand: async ({ args, env }) => {
            bootstrapCalls.push({ args, env });
            if (bootstrapCalls.length === 1) {
              const e: any = new Error("Command failed");
              e.stderr =
                "Canvas session minting requires DISPOSABL_ENV=development on dev Convex deployments (DISPOSABL_ENV is unset).";
              throw e;
            }
            if (args[0] === "env" && args[1] === "set") {
              return { stdout: "Set DISPOSABL_ENV", stderr: "" };
            }
            return {
              stdout: JSON.stringify({
                userId: "user_canvas_boot",
                email: "canvas-signed-in-boot@canvas.disposabl.local",
                accessToken: "jwt-boot",
                refreshToken: "ref-boot",
                refreshTokenExpiresAt: Date.now() + 86_400_000,
              }),
              stderr: "",
            };
          },
        });
        expect(bootstrapped.ok).toBe(true);
        expect(bootstrapCalls.map((c) => c.args.slice(0, 2))).toEqual([
          ["run", "auth:mintCanvasSession"],
          ["env", "set"],
          ["run", "auth:mintCanvasSession"],
        ]);
        expect(bootstrapCalls[0].env.CONVEX_DEPLOY_KEY).toBe("");
        expect(bootstrapCalls[0].env.CONVEX_DEPLOYMENT_TOKEN).toBe("");
        expect(bootstrapCalls[0].env.CONVEX_DEPLOY_CONFIG).toBe("");
        expect(bootstrapCalls[0].env.VERCEL_OIDC_TOKEN).toBe("");
        expect("CONVEX_SELF_HOSTED_URL" in bootstrapCalls[0].env).toBe(false);
        clearSignedInSession(paths);

        const builtState = buildConvexAuthStorageState(
          "http://127.0.0.1:3000/dashboard",
          "https://happy-otter-123.convex.cloud",
          { accessToken: "jwt-abc", refreshToken: "ref-xyz" },
        );
        expect(builtState.origins[0].origin).toBe("http://127.0.0.1:3000");
        expect(builtState.origins[0].localStorage).toEqual([
          { name: "__convexAuthJWT_httpshappyotter123convexcloud", value: "jwt-abc" },
          { name: "__convexAuthRefreshToken_httpshappyotter123convexcloud", value: "ref-xyz" },
        ]);

        const seenCalls: Array<{ args: string[]; cwd: string }> = [];
        const minted = await ensureAutoSignedInSession(paths, "http://127.0.0.1:3000", {
          env: {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
          runCommand: async ({ args, cwd }) => {
            seenCalls.push({ args, cwd });
            return {
              stdout: JSON.stringify({
                userId: "user_canvas_1",
                email: "canvas-signed-in-deadbeef@canvas.disposabl.local",
                label: "canvas-signed-in-deadbeef@canvas.disposabl.local",
                accessToken: "jwt-1",
                refreshToken: "ref-1",
                refreshTokenExpiresAt: Date.now() + 86_400_000,
              }),
              stderr: "",
            };
          },
        });
        expect(minted.ok).toBe(true);
        expect(minted.provisioned).toBe(true);
        expect(seenCalls).toHaveLength(1);
        expect(seenCalls[0].args[0]).toBe("run");
        expect(seenCalls[0].args[1]).toBe("auth:mintCanvasSession");
        expect(
          readSessionSnapshot(paths, "signed-in", {
            convexUrl: "https://happy-otter-123.convex.cloud",
          }).hasSession,
        ).toBe(true);

        // Second call reuses valid cached session without re-running Convex CLI
        const reused = await ensureAutoSignedInSession(paths, "http://127.0.0.1:3000", {
          env: {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
          runCommand: async () => {
            throw new Error("should not invoke convex run when cached session is fresh");
          },
        });
        expect(reused.ok).toBe(true);
        expect(reused.provisioned).toBe(false);

        // Expired session invalidates hasSession and re-mints reusing the same existingUserId
        expect(
          readSessionSnapshot(paths, "signed-in", {
            convexUrl: "https://happy-otter-123.convex.cloud",
            now: Date.now() + 90_000_000,
          }).hasSession,
        ).toBe(false);
        expect(
          readSessionSnapshot(paths, "signed-in", {
            convexUrl: "https://other-deployment.convex.cloud",
          }).hasSession,
        ).toBe(false);

        const refreshed = await ensureAutoSignedInSession(paths, "http://127.0.0.1:3000", {
          force: true,
          env: {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
          runCommand: async ({ args }) => {
            seenCalls.push({ args, cwd: "" });
            return {
              stdout: JSON.stringify({
                userId: "user_canvas_1",
                email: "canvas-signed-in-deadbeef@canvas.disposabl.local",
                accessToken: "jwt-2",
                refreshToken: "ref-2",
                refreshTokenExpiresAt: Date.now() + 86_400_000,
              }),
              stderr: "",
            };
          },
        });
        expect(refreshed.ok).toBe(true);
        expect(JSON.parse(seenCalls[1].args[2]).existingUserId).toBe("user_canvas_1");

        // HTTP /api/session/login returns sanitized session info (no raw tokens/cookies)
        const autoLoginRes = await fetch(`${srv.url}/api/session/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Canvas-Token": srv.authToken },
          body: JSON.stringify({}),
        });
        expect(autoLoginRes.status).toBe(200);
        const autoLoginJson = await autoLoginRes.json();
        expect(autoLoginJson.ok).toBe(true);
        expect(autoLoginJson.method).toBe("auto");
        expect(autoLoginJson.session.hasSession).toBe(true);
        expect(autoLoginJson.session.email).toBe(
          "canvas-signed-in-deadbeef@canvas.disposabl.local",
        );
        expect(JSON.stringify(autoLoginJson)).not.toContain("jwt-2");
        expect(JSON.stringify(autoLoginJson)).not.toContain("ref-2");

        // Missing auth:mintCanvasSession returns actionable 422 error code
        const missingFn = await ensureAutoSignedInSession(paths, "http://127.0.0.1:3000", {
          force: true,
          env: {
            CONVEX_DEPLOYMENT: "dev:happy-otter-123",
            CONVEX_URL: "https://happy-otter-123.convex.cloud",
          },
          runCommand: async () => {
            const e: any = new Error("Command failed");
            e.stderr = "Could not find function for 'auth:mintCanvasSession'";
            throw e;
          },
        });
        expect(missingFn.ok).toBe(false);
        expect(missingFn.code).toBe("missing-function");
        clearSignedInSession(paths);

        // Stale capture redirect must never clear a newer saved session (fingerprint check under lock)
        const olderSnap = saveSignedInSession(
          paths,
          {
            cookies: [{ name: "sess", value: "older-tok", domain: "127.0.0.1", path: "/" }],
            origins: [],
          },
          { source: "convex-mint", convexUrl: "https://happy-otter-123.convex.cloud" },
        );
        const newerSnap = saveSignedInSession(
          paths,
          {
            cookies: [{ name: "sess", value: "newer-tok", domain: "127.0.0.1", path: "/" }],
            origins: [],
          },
          { source: "convex-mint", convexUrl: "https://happy-otter-123.convex.cloud" },
        );
        expect(newerSnap.fingerprint).not.toBe(olderSnap.fingerprint);
        expect(clearSignedInSession(paths, { expectedFingerprint: olderSnap.fingerprint })).toBe(
          false,
        );
        expect(readSessionSnapshot(paths, "signed-in").fingerprint).toBe(newerSnap.fingerprint);
        expect(clearSignedInSession(paths, { expectedFingerprint: newerSnap.fingerprint })).toBe(
          true,
        );
        expect(readSessionSnapshot(paths, "signed-in").hasSession).toBe(false);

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

  test("restores Disposabl credits balance checks, safe /api/app-icon serving, and mobile card aspect sizing", async () => {
    let balanceCalls = 0;
    let currentCredits = 420.8;
    const mgr = createSandboxManager({
      localSandbox: false,
      hasSession: () => true,
      callApi: async (p: string) => {
        if (p === "/api/payments/balance") {
          balanceCalls += 1;
          return { credits: currentCredits, plan: "pro" };
        }
        if (p === "/api/canvas/status") return { running: false };
        throw new Error(`unexpected ${p}`);
      },
    });
    const st1 = await mgr.checkBalance();
    expect(balanceCalls).toBe(1);
    expect(st1.credits).toBe(420.8);
    expect(st1.hasCredits).toBe(true);
    expect(st1.plan).toBe("pro");
    expect(st1.balanceChecked).toBe(true);

    // Cached within 15s unless forced
    await mgr.checkBalance();
    expect(balanceCalls).toBe(1);

    currentCredits = 0;
    const st2 = await mgr.checkBalance({ force: true });
    expect(balanceCalls).toBe(2);
    expect(st2.credits).toBe(0);
    expect(st2.hasCredits).toBe(false);
    mgr.markDisconnected("stopped", "Sandbox stopped");
    expect(mgr.getStatus().disconnectedReason).toBe("credits");

    // Recovers from "credits" lock once topped up (sandbox remains stopped until resumed)
    currentCredits = 250;
    const st3 = await mgr.checkBalance({ force: true });
    expect(st3.credits).toBe(250);
    expect(st3.hasCredits).toBe(true);
    expect(st3.disconnectedReason).toBe("stopped");

    // Explicit credits-only disconnect clears completely when balance is restored
    currentCredits = 0;
    await mgr.checkBalance({ force: true });
    mgr.markDisconnected("credits", "Out of credits");
    expect(mgr.getStatus().disconnectedReason).toBe("credits");
    currentCredits = 100;
    const st4 = await mgr.checkBalance({ force: true });
    expect(st4.disconnectedReason).toBeNull();

    // Slow disconnect 0-credit balance check must never clobber a newer disconnect + top-up balance
    let resolveSlowZero!: (v: { credits: number }) => void;
    let raceCalls = 0;
    const raceMgr = createSandboxManager({
      localSandbox: false,
      hasSession: () => true,
      callApi: async (p: string) => {
        if (p !== "/api/payments/balance") return { running: false };
        raceCalls += 1;
        if (raceCalls === 1) {
          return await new Promise<{ credits: number }>((res) => {
            resolveSlowZero = res;
          });
        }
        return { credits: 500, plan: "pro" };
      },
    });
    raceMgr.markDisconnected("stopped", "Sandbox stopped");
    raceMgr.disconnect();
    const freshAfterTopUp = await raceMgr.checkBalance({ force: true });
    expect(freshAfterTopUp.credits).toBe(500);
    resolveSlowZero({ credits: 0 });
    await new Promise((r) => setTimeout(r, 15));
    expect(raceMgr.getStatus().credits).toBe(500);
    expect(raceMgr.getStatus().disconnectedReason).toBeNull();

    // /api/app-icon serves light/dark icons inside repo, sets sandbox CSP, and blocks traversal/symlinks/dirs
    const parentDir = mkdtempSync(join(tmpdir(), "canvas-icon-root-"));
    const dir = join(parentDir, "repo");
    const outsidePng = join(parentDir, "secret.png");
    try {
      mkdirSync(join(dir, "public"), { recursive: true });
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");
      const lightPng = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
      const darkPng = Buffer.from("89504e470d0a1a0a0000000d49484452ff", "hex");
      writeFileSync(outsidePng, Buffer.from("89504e470d0a1a0a0000000d49484452aa", "hex"));
      writeFileSync(join(dir, "public", "icon.png"), lightPng);
      writeFileSync(join(dir, "public", "icon-dark.png"), darkPng);
      symlinkSync(outsidePng, join(dir, "public", "escape.png"));
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({
          name: "IconApp",
          platforms: ["web", "ios", "android"],
          icon: "./public/icon.png",
          iconDark: "./public/icon-dark.png",
        }),
      );
      const paths = resolveCanvasPaths("icon-app", dir);
      const srv = await startCanvasBoardServer(paths, { port: 0, noSync: true, watch: false });
      try {
        const hdrs = { "X-Canvas-Token": srv.authToken };
        const lightRes = await fetch(`${srv.url}/api/app-icon?theme=light`, { headers: hdrs });
        expect(lightRes.status).toBe(200);
        expect(lightRes.headers.get("content-type")).toBe("image/png");
        expect(lightRes.headers.get("content-security-policy")).toContain("sandbox");
        expect(Buffer.from(await lightRes.arrayBuffer())).toEqual(lightPng);

        const darkRes = await fetch(`${srv.url}/api/app-icon?theme=dark`, { headers: hdrs });
        expect(darkRes.status).toBe(200);
        expect(Buffer.from(await darkRes.arrayBuffer())).toEqual(darkPng);

        // Real .png traversal outside worktree is refused by boundary check
        writeFileSync(
          join(dir, "disposabl.json"),
          JSON.stringify({
            name: "IconApp",
            platforms: ["web"],
            icon: "../secret.png",
            iconDark: "../secret.png",
          }),
        );
        expect((await fetch(`${srv.url}/api/app-icon?theme=light`, { headers: hdrs })).status).toBe(
          404,
        );

        // Symlink inside repo escaping to outside .png is also refused
        writeFileSync(
          join(dir, "disposabl.json"),
          JSON.stringify({
            name: "IconApp",
            platforms: ["web"],
            icon: "./public/escape.png",
            iconDark: "./public/escape.png",
          }),
        );
        expect((await fetch(`${srv.url}/api/app-icon?theme=light`, { headers: hdrs })).status).toBe(
          404,
        );
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(parentDir, { recursive: true, force: true });
    }
  });

  test("canvas open --no-open --detach starts a background board without blocking, reuses it, and stops cleanly", async () => {
    expect(parseCanvasArgs(["open", "--no-open", "--detach"]).detach).toBe(true);
    expect(parseCanvasArgs(["open", "--no-open", "-d"]).detach).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), "canvas-detach-"));
    const indexPath = join(import.meta.dir, "..", "canvas", "index.mjs");
    const pids = new Set<number>();
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "DetachApp", platforms: ["web"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");

      const start = Bun.spawnSync(
        [process.execPath, indexPath, "open", "--no-open", "--detach", "--json"],
        { cwd: dir, stdout: "pipe", stderr: "pipe" },
      );
      expect(start.exitCode).toBe(0);
      const started = JSON.parse(start.stdout.toString("utf8").trim());
      expect(started.ok).toBe(true);
      expect(started.detached).toBe(true);
      expect(started.reused).toBe(false);
      expect(typeof started.pid).toBe("number");
      pids.add(started.pid);

      const health = await fetch(`${started.url}/api/health`);
      expect(health.status).toBe(200);

      // Re-invoking with --detach reuses the live background board immediately
      const reuse = Bun.spawnSync(
        [process.execPath, indexPath, "open", "--no-open", "-d", "--json"],
        { cwd: dir, stdout: "pipe", stderr: "pipe" },
      );
      expect(reuse.exitCode).toBe(0);
      const reused = JSON.parse(reuse.stdout.toString("utf8").trim());
      expect(reused.ok).toBe(true);
      expect(reused.reused).toBe(true);
      expect(reused.pid).toBe(started.pid);

      // Replacing a default-port board with a new --dev-port preserves the deterministic board port (no URL drift)
      const samePortSwap = Bun.spawnSync(
        [process.execPath, indexPath, "open", "--no-open", "--detach", "--dev-port", "4556", "--json"],
        { cwd: dir, stdout: "pipe", stderr: "pipe" },
      );
      expect(samePortSwap.exitCode).toBe(0);
      const swapped = JSON.parse(samePortSwap.stdout.toString("utf8").trim());
      expect(swapped.ok).toBe(true);
      expect(swapped.reused).toBe(false);
      expect(swapped.pid).not.toBe(started.pid);
      expect(swapped.url).toBe(started.url);
      pids.add(swapped.pid);

      // Replacing with an occupied --port fails cleanly without stopping the working board
      const blocker = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
      });
      try {
        const failedReplace = Bun.spawnSync(
          [
            process.execPath,
            indexPath,
            "open",
            "--no-open",
            "--detach",
            "--port",
            String(blocker.port),
            "--json",
          ],
          { cwd: dir, stdout: "pipe", stderr: "pipe" },
        );
        expect(failedReplace.exitCode).toBe(1);
        const stillHealthy = await fetch(`${swapped.url}/api/health`);
        expect(stillHealthy.status).toBe(200);
      } finally {
        blocker.stop(true);
      }

      // Replacing the board on a different --port stops the previous board cleanly (no orphan)
      const startedPort = Number(new URL(swapped.url).port);
      const altPort = await pickAvailablePort(startedPort === 9188 ? 9189 : 9188);
      const replaced = Bun.spawnSync(
        [
          process.execPath,
          indexPath,
          "open",
          "--no-open",
          "--detach",
          "--port",
          String(altPort),
          "--dev-url",
          "http://127.0.0.1:4555",
          "--json",
        ],
        { cwd: dir, stdout: "pipe", stderr: "pipe" },
      );
      expect(replaced.exitCode).toBe(0);
      const nextBoard = JSON.parse(replaced.stdout.toString("utf8").trim());
      expect(nextBoard.ok).toBe(true);
      expect(nextBoard.reused).toBe(false);
      expect(nextBoard.pid).not.toBe(swapped.pid);
      expect(new URL(nextBoard.url).port).toBe(String(altPort));
      pids.add(nextBoard.pid);

      // Verify old board is no longer reachable and new board is healthy
      const oldReachable = await fetch(`${swapped.url}/api/health`)
        .then((r) => r.ok)
        .catch(() => false);
      expect(oldReachable).toBe(false);
      const nextHealth = await fetch(`${nextBoard.url}/api/health`);
      expect(nextHealth.status).toBe(200);

      // Repeating open --detach with the same --dev-url reuses the healthy board without restarting
      const reuseDevUrl = Bun.spawnSync(
        [
          process.execPath,
          indexPath,
          "open",
          "--no-open",
          "--detach",
          "--dev-url",
          "http://127.0.0.1:4555",
          "--json",
        ],
        { cwd: dir, stdout: "pipe", stderr: "pipe" },
      );
      expect(reuseDevUrl.exitCode).toBe(0);
      const reusedDevUrl = JSON.parse(reuseDevUrl.stdout.toString("utf8").trim());
      expect(reusedDevUrl.reused).toBe(true);
      expect(reusedDevUrl.pid).toBe(nextBoard.pid);

      const stop = Bun.spawnSync([process.execPath, indexPath, "stop", "--json"], {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(stop.exitCode).toBe(0);
      pids.clear();

      // Stale instance.json pointing to a non-Canvas 200 /api/health server fails closed (never reused)
      const spoof = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
          new Response(JSON.stringify({ status: "ok" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      });
      try {
        const spoofPaths = resolveCanvasPaths(undefined, dir);
        mkdirSync(spoofPaths.appRoot, { recursive: true });
        writeFileSync(
          spoofPaths.instancePath,
          JSON.stringify({
            pid: 999999,
            port: spoof.port,
            url: `http://127.0.0.1:${spoof.port}`,
            appId: spoofPaths.appId,
          }),
        );
        const freshAfterSpoof = Bun.spawnSync(
          [process.execPath, indexPath, "open", "--no-open", "--detach", "--json"],
          { cwd: dir, stdout: "pipe", stderr: "pipe" },
        );
        expect(freshAfterSpoof.exitCode).toBe(0);
        const freshBoard = JSON.parse(freshAfterSpoof.stdout.toString("utf8").trim());
        expect(freshBoard.reused).toBe(false);
        expect(freshBoard.pid).not.toBe(999999);
        pids.add(freshBoard.pid);
        Bun.spawnSync([process.execPath, indexPath, "stop", "--json"], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
        });
        pids.clear();
      } finally {
        spoof.stop(true);
      }
    } finally {
      try {
        Bun.spawnSync([process.execPath, indexPath, "stop", "--json"], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
        });
      } catch {
        /* best-effort graceful stop of detached board and child browsers */
      }
      for (const p of pids) {
        try {
          process.kill(-p, "SIGTERM");
        } catch {
          try {
            process.kill(p, "SIGTERM");
          } catch {
            /* already stopped */
          }
        }
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  test("reused-slot / route fix, health-based skipping, parallel multi-slot order, SSE events, and live stream/input", async () => {
    const fakePng = Buffer.from("89504e470d0a1a0a0000000d4948445200000010000000100806000000", "hex");
    const fakePngB64 = fakePng.toString("base64");

    // 1. Remote interactRemote: reused-slot navigates back to "/", skips when /health matches,
    //    sends skipCapture: true on intermediate /api/sim calls, and supports /api/sim/batch + fallback.
    const seen: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];
    let healthItem: Record<string, unknown> = {
      id: "ios-duo-book",
      status: "ready",
      simId: "sim-duo-1",
      appTarget: "",
      posture: "open",
    };
    let batchStatus = 200;
    const mockDaemon = Bun.serve({
      port: 0,
      async fetch(req, server) {
        const u = new URL(req.url);
        if (u.pathname === "/tunnel") {
          return server.upgrade(req) ? undefined : new Response("bad", { status: 400 });
        }
        if (u.pathname === "/health") {
          return Response.json({
            ok: true,
            maxActive: 4,
            capabilities: { skipCapture: true, stream: false },
            items: [healthItem],
          });
        }
        const body = req.method === "POST" ? ((await req.json().catch(() => null)) as Record<string, unknown> | null) : null;
        seen.push({ method: req.method, path: u.pathname, body });
        if (u.pathname === "/api/sim/batch") {
          if (batchStatus !== 200) return new Response("not implemented", { status: batchStatus });
          const cmds = Array.isArray(body?.commands) ? body.commands : [];
          return Response.json({
            ok: true,
            results: cmds.map(() => ({ ok: true, output: "ok" })),
          });
        }
        if (u.pathname === "/api/sim") {
          return Response.json({ ok: true, output: "no errors captured" });
        }
        if (u.pathname === "/api/capture") {
          return Response.json({ ok: true, files: [{ id: "ios-duo-book", dataBase64: fakePngB64 }] });
        }
        if (u.pathname === "/api/load") {
          return Response.json({ ok: true });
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
    const dir = mkdtempSync(join(tmpdir(), "canvas-parallel-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(join(dir, "disposabl.json"), JSON.stringify({ name: "FastApp", platforms: ["web", "ios", "android"] }));
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");
      const paths = resolveCanvasPaths("fast-app", dir);

      const mgr = createSandboxManager({
        localSandbox: false,
        hasSession: () => true,
        callApi: async (p: string) =>
          p === "/api/canvas/status"
            ? { running: true, canvasReady: true }
            : {
                canvasUrl: `http://127.0.0.1:${mockDaemon.port}`,
                previewToken: "tok-fast",
                authMode: "cubicle_token",
              },
      });
      try {
        const st = await mgr.checkRunning({ localDevPort: localApp.port });
        expect(st.connected).toBe(true);
        healthItem = { ...healthItem, appTarget: String(st.tunnelPort) };

        // 1a. Reused slot on "/inbox" (or unknown currentRoute) with navigateRoute: true MUST navigate back to "/"
        seen.length = 0;
        healthItem = { ...healthItem, currentRoute: "/inbox" };
        await mgr.interactRemote({
          slotId: "ios-duo-book",
          theme: "dark",
          posture: "open",
          appName: "FastApp",
          route: "/",
          navigateRoute: true,
          preserveSession: true,
          steps: [{ action: "tap", x: 10, y: 20 }],
        });
        expect(seen.some((r) => r.path === "/api/load")).toBe(false);
        const simCalls1 = seen.filter((r) => r.path === "/api/sim");
        expect(simCalls1.some((r) => JSON.stringify(r.body?.args) === JSON.stringify(["canvas-route", "/"]))).toBe(true);
        expect(simCalls1.some((r) => JSON.stringify(r.body?.args) === JSON.stringify(["settings", "--theme", "dark"]))).toBe(true);
        expect(simCalls1.some((r) => JSON.stringify(r.body?.args) === JSON.stringify(["device", "posture", "open"]))).toBe(false);
        expect(simCalls1.every((r) => r.body?.skipCapture === true)).toBe(true);

        // 1a-ii. Reused slot with preserveSession: false and route "/" still does a fresh load/capture path
        seen.length = 0;
        await mgr.interactRemote({
          slotId: "ios-duo-book",
          theme: "dark",
          posture: "open",
          appName: "FastApp",
          route: "/",
          navigateRoute: true,
          preserveSession: false,
          steps: [],
        });
        expect(seen.some((r) => r.path === "/api/load")).toBe(true);
        expect(
          seen
            .filter((r) => r.path === "/api/sim")
            .some((r) => JSON.stringify(r.body?.args) === JSON.stringify(["canvas-route", "/"])),
        ).toBe(true);

        // 1a-iii. Ongoing interaction (preserveSession: true, navigateRoute: false) on an already-loaded slot
        //         MUST NOT reset back to "/" whether /health reports "/inbox" or omits currentRoute!
        for (const reportedRoute of ["/inbox", undefined]) {
          seen.length = 0;
          healthItem = {
            ...healthItem,
            currentRoute: reportedRoute,
            currentTheme: "dark",
            currentPosture: "open",
          };
          await mgr.interactRemote({
            slotId: "ios-duo-book",
            theme: "dark",
            posture: "open",
            appName: "FastApp",
            route: "/",
            navigateRoute: false,
            preserveSession: true,
            steps: [{ action: "tap", x: 10, y: 20 }],
          });
          const ongoingSims = seen.filter((r) => r.path === "/api/sim");
          expect(seen.some((r) => r.path === "/api/load")).toBe(false);
          expect(ongoingSims.some((r) => (r.body?.args as string[])?.[0] === "canvas-route")).toBe(false);
          expect(seen.find((r) => r.path === "/api/sim/batch")?.body?.commands).toEqual([["do", "tap", "10", "20"]]);
        }

        // 1b. When /health explicitly confirms currentRoute, currentTheme, and currentPosture match, skip all 3!
        seen.length = 0;
        healthItem = {
          ...healthItem,
          currentRoute: "/",
          currentTheme: "dark",
          currentPosture: "open",
        };
        await mgr.interactRemote({
          slotId: "ios-duo-book",
          theme: "dark",
          posture: "open",
          appName: "FastApp",
          route: "/",
          navigateRoute: true,
          preserveSession: true,
          steps: [{ action: "tap", x: 10, y: 20 }],
        });
        const simCalls2 = seen.filter((r) => r.path === "/api/sim");
        expect(simCalls2.some((r) => (r.body?.args as string[])?.[0] === "canvas-route")).toBe(false);
        expect(simCalls2.some((r) => (r.body?.args as string[])?.[0] === "settings")).toBe(false);
        expect(simCalls2.some((r) => (r.body?.args as string[])?.[0] === "device")).toBe(false);

        // Interactive batches require fail-fast support so a missed target cannot
        // cause the next command to run on the wrong screen on a legacy daemon.
        seen.length = 0;
        const multi = await mgr.interactRemote({
          slotId: "ios-duo-book",
          preserveSession: true,
          health: { items: [healthItem], batchStopsOnError: true },
          steps: [{ action: "tap", x: 10, y: 20 }, { action: "key", key: "return" }],
        });
        expect(multi.stepResults.map((r) => r.ok)).toEqual([true, true]);
        expect(seen.filter((r) => r.path === "/api/sim/batch")).toHaveLength(1);

        // 1c. Fast live input uses /api/sim/batch with skipCapture: true, capture: false, includeErrors: false
        seen.length = 0;
        const batchOut = await mgr.dispatchRemoteLiveInput({
          slotId: "ios-duo-book",
          steps: [
            { action: "tap", x: 50, y: 60 },
            { action: "key", key: "return" },
          ],
        });
        expect(batchOut.ok).toBe(true);
        expect(batchOut.mode).toBe("batch");
        expect(seen).toHaveLength(1);
        expect(seen[0].path).toBe("/api/sim/batch");
        expect(seen[0].body?.skipCapture).toBe(true);
        expect(seen[0].body?.capture).toBe(false);
        expect(seen[0].body?.includeErrors).toBe(false);

        // 1d. Fallback to sequential /api/sim when /api/sim/batch returns 404
        seen.length = 0;
        batchStatus = 404;
        const seqOut = await mgr.dispatchRemoteLiveInput({
          slotId: "ios-duo-book",
          steps: [
            { action: "tap", x: 12, y: 34 },
            { action: "type", text: "hi" },
          ],
        });
        expect(seqOut.ok).toBe(true);
        expect(seqOut.mode).toBe("sequential");
        expect(seen.filter((r) => r.path === "/api/sim")).toHaveLength(2);
        expect(seen.filter((r) => r.path === "/api/sim").every((r) => r.body?.skipCapture === true)).toBe(true);

        // 2. Local service interact: same reused-slot "/" fix + health-based skip (when :7670 unavailable, skip live port)
        expect(typeof runLocalCanvasServiceInteract).toBe("function");

        // 3. Parallel multi-slot capture order: closed -> open -> laptop, distinct slots run concurrently,
        //    and loadedSlots persists across batches for the same manager instance.
        const activeBySlot = new Set<string>();
        let maxConcurrent = 0;
        const postureSeq: string[] = [];
        const preserveFlags: Array<{ slotId: string; route: string; preserveSession: boolean }> = [];
        const capturedEvents: string[] = [];
        const fakeParallelMgr = {
          getStatus: () => ({ connected: true, tunnelPort: 4555 }),
          getTunnelPort: () => 4555,
          getHealth: async () => ({ maxActive: 4 }),
          captureRemoteFrameWithDiagnostics: async ({
            slotId,
            posture,
            route,
            preserveSession,
          }: {
            slotId: string;
            posture: string | null;
            route: string;
            preserveSession: boolean;
          }) => {
            preserveFlags.push({ slotId, route, preserveSession });
            if (posture) postureSeq.push(`${slotId}:${posture}:${route}`);
            activeBySlot.add(slotId);
            maxConcurrent = Math.max(maxConcurrent, activeBySlot.size);
            await new Promise((r) => setTimeout(r, 20));
            activeBySlot.delete(slotId);
            return { png: fakePng, errors: "" };
          },
        };
        const jobs = [
          {
            target: "ios-duo",
            orientation: "laptop",
            theme: "dark",
            route: "/",
            sessionId: "signed-out",
            variantKey: "ios-duo:dark:laptop",
            inputHash: "h-laptop",
            viewport: { width: 860, height: 605, dpr: 2 },
          },
          {
            target: "ios-duo",
            orientation: "open",
            theme: "dark",
            route: "/",
            sessionId: "signed-out",
            variantKey: "ios-duo:dark:open",
            inputHash: "h-open",
            viewport: { width: 860, height: 605, dpr: 2 },
          },
          {
            target: "ios-duo",
            orientation: "closed",
            theme: "dark",
            route: "/",
            sessionId: "signed-out",
            variantKey: "ios-duo:dark:closed",
            inputHash: "h-closed",
            viewport: { width: 420, height: 611, dpr: 2 },
          },
          {
            target: "ios",
            orientation: "portrait",
            theme: "dark",
            route: "/",
            sessionId: "signed-out",
            variantKey: "ios:dark:portrait",
            inputHash: "h-ios",
            viewport: { width: 402, height: 874, dpr: 2 },
          },
          {
            target: "android",
            orientation: "portrait",
            theme: "dark",
            route: "/",
            sessionId: "signed-out",
            variantKey: "android:dark:portrait",
            inputHash: "h-and",
            viewport: { width: 390, height: 875, dpr: 2 },
          },
        ];
        const warns: string[] = [];
        await captureSandboxBatch(fakeParallelMgr, jobs, paths, "FastApp", warns, null, {
          onFrameCaptured: ({ job }: { job: { variantKey: string } }) =>
            capturedEvents.push(job.variantKey),
        });
        expect(warns).toEqual([]);
        expect(maxConcurrent).toBeGreaterThanOrEqual(3);
        expect(postureSeq.indexOf("ios-duo-book:open:/")).toBeLessThan(
          postureSeq.indexOf("ios-duo-book:laptop:/"),
        );
        expect(capturedEvents).toHaveLength(5);

        // Second batch with SAME manager reuses loadedSlots (preserveSession: true on first job of each slot!)
        preserveFlags.length = 0;
        await captureSandboxBatch(
          fakeParallelMgr,
          [jobs[3]], // ios
          paths,
          "FastApp",
          warns,
          null,
        );
        expect(preserveFlags[0]).toMatchObject({ slotId: "ios-17-pro", preserveSession: true });

        // 4. GET /api/events SSE notifications + GET /api/live/stream auth & 404 fallback + POST /api/live/input
        const srv = await startCanvasBoardServer(paths, {
          port: 0,
          noSync: true,
          watch: false,
          devPort: localApp.port,
          sandboxManager: createSandboxManager({ localSandbox: false }),
        });
        try {
          const authHdr = { "X-Canvas-Token": srv.authToken, "Content-Type": "application/json" };
          // Auth enforced on SSE and live stream/input
          expect((await fetch(`${srv.url}/api/events`)).status).toBe(401);
          expect((await fetch(`${srv.url}/api/live/stream?target=ios&orientation=portrait`)).status).toBe(401);
          expect(
            (
              await fetch(`${srv.url}/api/live/input`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ target: "ios", steps: [] }),
              })
            ).status,
          ).toBe(401);

          // Cookie auth works on EventSource-compatible GET /api/events & receives update on comments mutation
          const cookieHdr = { Cookie: `canvas_token_${srv.port}=${srv.authToken}` };
          const sseRes = await fetch(`${srv.url}/api/events`, { headers: cookieHdr });
          expect(sseRes.status).toBe(200);
          expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
          const reader = sseRes.body!.getReader();
          const decoder = new TextDecoder();
          const firstChunk = decoder.decode((await reader.read()).value);
          expect(firstChunk).toContain("event: update");
          expect(firstChunk).toContain("connected");

          // Trigger a comment mutation -> SSE pushes update event
          const commentPost = fetch(`${srv.url}/api/comments`, {
            method: "POST",
            headers: authHdr,
            body: JSON.stringify({ route: "/", body: "SSE check" }),
          });
          let sawCommentsEvent = false;
          const deadline = Date.now() + 2000;
          while (!sawCommentsEvent && Date.now() < deadline) {
            const { value, done } = await reader.read();
            if (done) break;
            const txt = decoder.decode(value);
            if (txt.includes('"comments"')) sawCommentsEvent = true;
          }
          await commentPost;
          await reader.cancel();
          expect(sawCommentsEvent).toBe(true);

          // Live stream returns 404 cleanly when sandbox isn't connected / has no stream capability
          expect(
            (
              await fetch(`${srv.url}/api/live/stream?target=ios&orientation=portrait&route=/&theme=dark`, {
                headers: cookieHdr,
              })
            ).status,
          ).toBe(404);
          // Live input validates steps strictly (blocks shell)
          expect(
            (
              await fetch(`${srv.url}/api/live/input`, {
                method: "POST",
                headers: authHdr,
                body: JSON.stringify({ target: "ios", steps: [{ action: "shell" }] }),
              })
            ).status,
          ).toBe(400);
          // Live input returns 404 cleanly when disconnected
          expect(
            (
              await fetch(`${srv.url}/api/live/input`, {
                method: "POST",
                headers: authHdr,
                body: JSON.stringify({ target: "ios", steps: [{ action: "tap", x: 1, y: 2 }] }),
              })
            ).status,
          ).toBe(404);
        } finally {
          await srv.close();
        }
      } finally {
        mgr.disconnect();
      }
    } finally {
      mockDaemon.stop(true);
      localApp.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("createSemaphore(1) never over-subscribes under interleaved acquire/release", async () => {
    const sem = createSemaphore(1);
    let inFlight = 0;
    let maxInFlight = 0;
    const events: string[] = [];

    const flushMicrotasks = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };

    // Task 1 acquires immediately
    await sem.acquire();
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    events.push("t1:acquired");

    // Task 2 queues waiting for the permit
    const t2 = sem.acquire().then(() => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      events.push("t2:acquired");
    });

    await flushMicrotasks();
    expect(inFlight).toBe(1);
    expect(events).toEqual(["t1:acquired"]);

    // Task 1 releases (must transfer permit directly to Task 2 without dropping active to 0)
    inFlight -= 1;
    sem.release();

    // Immediately after Task 1's release, BEFORE Task 2's `.then()` runs, Task 3 calls acquire().
    // With the old bug, active was 0 here so Task 3 acquired concurrently with Task 2!
    const t3 = sem.acquire().then(() => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      events.push("t3:acquired");
    });

    await flushMicrotasks();
    expect(inFlight).toBe(1);
    expect(maxInFlight).toBe(1);
    expect(events).toEqual(["t1:acquired", "t2:acquired"]);

    // Task 2 releases -> Task 3 acquires next
    inFlight -= 1;
    sem.release();
    await Promise.all([t2, t3]);
    expect(inFlight).toBe(1);
    expect(maxInFlight).toBe(1);
    expect(events).toEqual(["t1:acquired", "t2:acquired", "t3:acquired"]);

    // Task 3 releases -> permit returns cleanly so Task 4 can acquire immediately
    inFlight -= 1;
    sem.release();
    await sem.acquire();
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    expect(inFlight).toBe(1);
    expect(maxInFlight).toBe(1);
    inFlight -= 1;
    sem.release();
    expect(inFlight).toBe(0);
  });

  test("ensureLocalSlotReady preserves current screen during ongoing interaction and resets on navigateRoute", async () => {
    const origFetch = globalThis.fetch;
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    let reportedRoute: string | undefined = "/inbox";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "http://127.0.0.1:7670/health") {
        return Response.json({
          ok: true,
          items: [
            {
              id: "ios-17-pro",
              status: "ready",
              simId: "sim-local-1",
              appTarget: "3000",
              currentTheme: "dark",
              ...(reportedRoute ? { currentRoute: reportedRoute } : {}),
            },
          ],
        });
      }
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ url, body });
      return Response.json({ ok: true });
    }) as typeof fetch;
    try {
      // Ongoing interaction on already-loaded slot on /inbox -> MUST NOT send canvas-route
      calls.length = 0;
      await ensureLocalSlotReady({
        port: 3000,
        slotId: "ios-17-pro",
        theme: "dark",
        posture: null,
        appName: "TestApp",
        route: "/",
        navigateRoute: false,
        preserveSession: true,
      });
      expect(calls).toHaveLength(0);

      // Ongoing interaction when /health omits currentRoute -> MUST NOT send canvas-route
      reportedRoute = undefined;
      calls.length = 0;
      await ensureLocalSlotReady({
        port: 3000,
        slotId: "ios-17-pro",
        theme: "dark",
        posture: null,
        appName: "TestApp",
        route: "/",
        navigateRoute: false,
        preserveSession: true,
      });
      expect(calls).toHaveLength(0);

      // Capture/open with navigateRoute: true on reused slot on /inbox -> MUST navigate back to "/"
      reportedRoute = "/inbox";
      calls.length = 0;
      await ensureLocalSlotReady({
        port: 3000,
        slotId: "ios-17-pro",
        theme: "dark",
        posture: null,
        appName: "TestApp",
        route: "/",
        navigateRoute: true,
        preserveSession: true,
      });
      expect(calls).toHaveLength(1);
      expect(calls[0].body?.args).toEqual(["canvas-route", "/"]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("createMobileConcurrencyGate enforces daemon maxActive: 1 across concurrent mobile lanes", async () => {
    let healthCalls = 0;
    let active = 0;
    let maxConcurrent = 0;
    let advertisedMaxActive = 1;
    const gate = createMobileConcurrencyGate({
      defaultLimit: 2,
      ttlMs: 10_000,
      getMaxActive: async () => {
        healthCalls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return { value: advertisedMaxActive, cacheable: true };
      },
    });

    const lanes = ["ios-17-pro", "and-pixel-10", "ios-duo-closed"];
    await Promise.all(
      lanes.map(() =>
        gate.run(async () => {
          active += 1;
          maxConcurrent = Math.max(maxConcurrent, active);
          await new Promise((r) => setTimeout(r, 20));
          active -= 1;
        }),
      ),
    );
    expect(healthCalls).toBe(1);
    expect(maxConcurrent).toBe(1);
    expect(gate.getActive()).toBe(0);

    // Abort while waiting cleans up without leaking permits
    await gate.acquire();
    const ac = new AbortController();
    const waiter = gate.acquire(ac.signal);
    ac.abort(new Error("cancelled"));
    await expect(waiter).rejects.toThrow("cancelled");
    gate.release();
    expect(gate.getActive()).toBe(0);

    // Reset re-queries daemon maxActive
    advertisedMaxActive = 3;
    maxConcurrent = 0;
    gate.reset();
    await Promise.all(
      lanes.map(() =>
        gate.run(async () => {
          active += 1;
          maxConcurrent = Math.max(maxConcurrent, active);
          await new Promise((r) => setTimeout(r, 20));
          active -= 1;
        }),
      ),
    );
    expect(healthCalls).toBe(2);
    expect(maxConcurrent).toBe(3);

    // Stale in-flight refresh() settling after reset() must not overwrite limit/resolvedAt
    let resolveStale!: (v: { value: number; cacheable: boolean }) => void;
    let calls = 0;
    const staleGate = createMobileConcurrencyGate({
      defaultLimit: 2,
      ttlMs: 10_000,
      getMaxActive: () => {
        calls += 1;
        if (calls === 1) {
          return new Promise((r) => {
            resolveStale = r;
          });
        }
        return Promise.resolve({ value: 1, cacheable: true });
      },
    });
    const staleRefresh = staleGate.refresh();
    staleGate.reset();
    resolveStale({ value: 4, cacheable: true });
    await staleRefresh;
    expect(staleGate.getLimit()).toBe(2);
    await staleGate.acquire();
    expect(calls).toBe(2);
    expect(staleGate.getLimit()).toBe(1);
    staleGate.release();

    // Transient /health failure returning { value: 1, cacheable: false } caps at 1 and retries next acquire
    let retryCalls = 0;
    const retryGate = createMobileConcurrencyGate({
      defaultLimit: 2,
      ttlMs: 10_000,
      getMaxActive: async () => {
        retryCalls += 1;
        return retryCalls === 1
          ? { value: 1, cacheable: false }
          : { value: 4, cacheable: true };
      },
    });
    await retryGate.acquire();
    expect(retryGate.getLimit()).toBe(1);
    retryGate.release();
    await retryGate.acquire();
    expect(retryCalls).toBe(2);
    expect(retryGate.getLimit()).toBe(4);
    retryGate.release();
  });

  test("captureWebGroup never exceeds shared semaphore budget for open Playwright pages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-web-budget-"));
    try {
      const paths = resolveCanvasPaths("web-budget", dir);
      ensureCanvasDirs(paths);
      const fakePng = Buffer.from("89504e470d0a1a0a0000000d4948445200000010000000100806000000", "hex");

      let openPages = 0;
      let maxOpenPages = 0;
      const fakeBrowser = {
        newContext: async () => ({
          newPage: async () => {
            openPages += 1;
            maxOpenPages = Math.max(maxOpenPages, openPages);
            await new Promise((r) => setTimeout(r, 5));
            return {
              goto: async () => ({ status: () => 200 }),
              addStyleTag: async () => {},
              evaluate: async () => ({ docHeight: 800, nodes: [] }),
              url: () => "http://127.0.0.1:3000/",
              screenshot: async () => fakePng,
              close: async () => {
                openPages -= 1;
              },
            };
          },
          close: async () => {},
        }),
      };

      const makeJobs = (groupKey: string) =>
        ["/", "/about"].map((route, i) => ({
          target: "web-desktop",
          theme: "dark",
          orientation: "portrait",
          route,
          sessionId: "signed-out",
          sessionFingerprint: "signed-out",
          variantKey: `${groupKey}:${i}`,
          inputHash: `${groupKey}-${i}`,
          viewport: { width: 1280, height: 800, dpr: 1 },
        }));

      const sem = createSemaphore(2);
      const warns: string[] = [];
      await Promise.all(
        ["g1", "g2", "g3", "g4"].map((g) =>
          captureWebGroup(
            fakeBrowser,
            "http://127.0.0.1:3000",
            makeJobs(g),
            paths,
            3,
            warns,
            null,
            null,
            { semaphore: sem },
          ),
        ),
      );
      expect(warns).toEqual([]);
      expect(openPages).toBe(0);
      expect(maxOpenPages).toBeLessThanOrEqual(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("macOS target gating, desktop window sizing, and platform-specific route discovery", () => {
    expect(isMacosHostSupported("darwin", "arm64")).toBe(true);
    expect(isMacosHostSupported("linux", "x64")).toBe(false);
    expect(isMacosHostSupported("linux", "arm64")).toBe(false);
    expect(isMacosHostSupported("win32", "x64")).toBe(false);
    expect(isMacosHostSupported("darwin", "x64")).toBe(false);

    const cfgWithMac = { platforms: ["web", "macos", "ios", "android"] };
    expect(resolveEnabledTargets(cfgWithMac, { platform: "darwin", arch: "arm64" })).toEqual([
      "web-desktop",
      "web-mobile",
      "macos",
      "ios",
      "ios-duo",
      "android",
    ]);
    expect(resolveEnabledTargets(cfgWithMac, { platform: "linux", arch: "x64" })).toEqual([
      "web-desktop",
      "web-mobile",
      "ios",
      "ios-duo",
      "android",
    ]);
    expect(
      resolveEnabledTargets({ platforms: ["web", "ios"] }, { platform: "darwin", arch: "arm64" }),
    ).toEqual(["web-desktop", "web-mobile", "ios", "ios-duo"]);

    const dir = mkdtempSync(join(tmpdir(), "canvas-macos-plan-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({
          name: "MacApp",
          scheme: "MacApp",
          platforms: ["web", "macos", "ios"],
        }),
      );
      writeFileSync(
        join(dir, "routes", "_desktop.ts"),
        `import { defineDesktop } from 'one/desktop'\nexport default defineDesktop({ windows: { main: { route: '/', title: 'MacApp', size: [1280, 840] } } })\n`,
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      writeFileSync(
        join(dir, "routes", "inspector.macos.tsx"),
        "export default function Inspector() {}",
      );
      writeFileSync(
        join(dir, "routes", "prefs.desktop.tsx"),
        "export default function Prefs() {}",
      );
      writeFileSync(join(dir, "routes", "pricing.web.tsx"), "export default function Pricing() {}");
      writeFileSync(join(dir, "routes", "camera.ios.tsx"), "export default function Camera() {}");
      writeFileSync(
        join(dir, "routes", "offline.native.tsx"),
        "export default function Offline() {}",
      );

      expect(readDesktopWindowSize(dir)).toEqual({ width: 1280, height: 840 });

      const screens = discoverScreens(dir, dir, { platforms: ["web", "macos", "ios"] });
      const byRoute = new Map(screens.map((s) => [s.route, s]));
      expect(byRoute.get("/")).toMatchObject({ web: true, native: true, macos: true });
      expect(byRoute.get("/inspector")).toMatchObject({ web: false, native: false, macos: true });
      expect(byRoute.get("/prefs")).toMatchObject({ web: false, native: false, macos: true });
      expect(byRoute.get("/pricing")).toMatchObject({ web: true, native: false, macos: false });
      expect(byRoute.get("/camera")).toMatchObject({ web: false, native: true, macos: false });
      expect(byRoute.get("/offline")).toMatchObject({ web: false, native: true, macos: true });

      const macPlan = buildSyncPlan(dir, {
        platform: "darwin",
        arch: "arm64",
        targets: ["macos"],
        themes: ["dark"],
      });
      // Generated routes/routes.d.ts written during `one build` / `one dev` must not invalidate appFingerprint
      const fpBefore = macPlan.appFingerprint;
      writeFileSync(join(dir, "routes", "routes.d.ts"), "export type StaticRoutes = '/';\n");
      mkdirSync(join(dir, "lib"), { recursive: true });
      writeFileSync(join(dir, "lib", "Helper.d.swift.ts"), "export declare const Helper: {};\n");
      writeFileSync(join(dir, "lib", "Helper.d.kt.ts"), "export declare const Helper: {};\n");
      const fpAfter = buildSyncPlan(dir, {
        platform: "darwin",
        arch: "arm64",
        targets: ["macos"],
        themes: ["dark"],
      }).appFingerprint;
      expect(fpAfter).toBe(fpBefore);
      expect(macPlan.scheme).toBe("macapp");
      expect(macPlan.desktopWindowSize).toEqual({ width: 1280, height: 840 });
      expect(macPlan.jobs.map((j) => j.route)).toEqual(["/", "/inspector", "/offline", "/prefs"]);
      expect(macPlan.jobs[0].viewport).toMatchObject({ width: 1280, height: 840 });

      const ubuntuPlan = buildSyncPlan(dir, { platform: "linux", arch: "x64" });
      expect(ubuntuPlan.targets).not.toContain("macos");
      expect(ubuntuPlan.jobs.some((j) => j.target === "macos")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("parseOneTestJsonOutput handles macOS OSLog prefix noise and computeMacosCardDimensions scales Retina PNGs", () => {
    const noisyStdout = [
      "sandbox_extension_issue_file_to_process failed for /tmp/App.app: 1 (Operation not permitted)",
      "2027-01-01 15:03:35.520 One[123:456] ApplePersistenceIgnoreState: ...",
      JSON.stringify(
        {
          target: "macos",
          passed: false,
          tests: [
            { name: "job-0", captures: ["/tmp/a.png"] },
            { name: "job-1", error: "Route timed out" },
          ],
        },
        null,
        2,
      ),
    ].join("\n");
    const parsed = parseOneTestJsonOutput(noisyStdout);
    expect(parsed).toMatchObject({ target: "macos", passed: false });
    expect(parsed.tests).toHaveLength(2);
    expect(parsed.tests[0].captures).toEqual(["/tmp/a.png"]);

    const makePng = (w: number, h: number) => {
      const b = Buffer.alloc(128);
      Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(b, 0);
      b.writeUInt32BE(w, 16);
      b.writeUInt32BE(h, 20);
      return b;
    };
    expect(
      computeMacosCardDimensions(
        makePng(2560, 1664),
        { width: 1280, height: 840, dpr: 2 },
        { width: 1280, height: 840 },
      ),
    ).toEqual({
      viewportWidth: 1280,
      viewportHeight: 832,
      contentWidth: 1280,
      contentHeight: 832,
      pixelWidth: 2560,
      pixelHeight: 1664,
    });
    expect(
      computeMacosCardDimensions(
        makePng(1280, 832),
        { width: 1280, height: 840, dpr: 2 },
        { width: 1280, height: 840 },
      ),
    ).toEqual({
      viewportWidth: 1280,
      viewportHeight: 832,
      contentWidth: 1280,
      contentHeight: 832,
      pixelWidth: 1280,
      pixelHeight: 832,
    });
  });

  test("runCanvasSync skips macOS cleanly on Ubuntu/Linux and builds, caches, captures, and comments on macOS", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-macos-sync-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({
          name: "DeskStudio",
          scheme: "deskstudio",
          platforms: ["web", "macos"],
        }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      writeFileSync(join(dir, "routes", "settings.tsx"), "export default function Settings() {}");

      const paths = resolveCanvasPaths("deskstudio", dir);
      ensureCanvasDirs(paths);

      let linuxInvocations = 0;
      const linuxSnap = await runCanvasSync(paths, {
        targets: ["macos"],
        themes: ["dark"],
        platform: "linux",
        arch: "x64",
        runMacosCommand: async () => {
          linuxInvocations += 1;
          return { code: 0, stdout: "", stderr: "" };
        },
      });
      expect(linuxInvocations).toBe(0);
      expect(linuxSnap.targets.map((t) => t.id)).toEqual(["web-desktop", "web-mobile"]);
      expect(linuxSnap.warnings.some((w) => /Apple Silicon macOS host/i.test(w))).toBe(true);

      const makePng = (w: number, h: number, marker: number) => {
        const b = Buffer.alloc(160, marker);
        Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(b, 0);
        b.writeUInt32BE(w, 16);
        b.writeUInt32BE(h, 20);
        return b;
      };
      let buildCount = 0;
      let testCount = 0;
      let lastTestFile = "";
      let lastCapturedFiles: string[] = [];
      const mockRunner = async (req: Record<string, any>) => {
        if (req.kind === "build") {
          buildCount += 1;
          const outdir = req.args[req.args.indexOf("--outdir") + 1];
          const appBundle = join(outdir, "macos", "DeskStudio.app");
          mkdirSync(appBundle, { recursive: true });
          writeFileSync(join(outdir, "macos", "last-app"), "DeskStudio.app\n");
          return { code: 0, stdout: "Built macos", stderr: "", appPath: appBundle };
        }
        testCount += 1;
        lastTestFile = req.testFile;
        lastCapturedFiles = [];
        mkdirSync(req.capturesDir, { recursive: true });
        const tests = req.jobs.map((entry: any, idx: number) => {
          const outPng = join(req.capturesDir, `${req.testPrefix}-${idx}.png`);
          writeFileSync(outPng, makePng(1920, 1504, idx + testCount));
          lastCapturedFiles.push(outPng);
          return { name: `job-${idx}`, captures: [outPng] };
        });
        return {
          code: 0,
          stdout: `sandbox_extension noise\n${JSON.stringify({ target: "macos", passed: true, tests })}`,
          stderr: "",
        };
      };

      const darkSnap = await runCanvasSync(paths, {
        targets: ["macos"],
        themes: ["dark"],
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: mockRunner,
      });
      expect(buildCount).toBe(1);
      expect(testCount).toBe(1);
      expect(darkSnap.warnings).toEqual([]);
      expect(darkSnap.targets.find((t) => t.id === "macos")).toMatchObject({
        id: "macos",
        engine: "macos",
        interactive: false,
        locked: false,
      });
      const homeDark = darkSnap.screens.find((s) => s.route === "/")?.variants[
        "macos:dark:landscape"
      ];
      const settingsDark = darkSnap.screens.find((s) => s.route === "/settings")?.variants[
        "macos:dark:landscape"
      ];
      expect(homeDark?.viewportWidth).toBe(960);
      expect(homeDark?.viewportHeight).toBe(752);
      expect(homeDark?.pixelWidth).toBe(1920);
      expect(existsSync(homeDark.framePath)).toBe(true);
      expect(existsSync(settingsDark.framePath)).toBe(true);
      expect(existsSync(lastTestFile)).toBe(false);
      for (const f of lastCapturedFiles) expect(existsSync(f)).toBe(false);

      const lightSnap = await runCanvasSync(paths, {
        targets: ["macos"],
        themes: ["light"],
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: mockRunner,
      });
      expect(buildCount).toBe(1);
      expect(testCount).toBe(2);
      expect(
        lightSnap.screens.find((s) => s.route === "/")?.variants["macos:light:landscape"]
          ?.frameFile,
      ).toBeTruthy();

      const macComment = addComment(paths, {
        route: "/settings",
        target: "macos",
        theme: "dark",
        xPct: 0.42,
        yPct: 0.25,
        body: "Sidebar title clips inside macOS compact titlebar.",
        author: "user",
      });
      expect(macComment.orientation).toBe("landscape");
      expect(macComment.target).toBe("macos");
      const prompt = formatCommentsPrompt(readComments(paths), { appName: "DeskStudio" });
      expect(prompt).toContain("macos / dark / landscape");
      expect(prompt).toContain("Sidebar title clips inside macOS compact titlebar.");

      await expect(
        runCanvasInteract(paths, {
          target: "macos",
          route: "/",
          theme: "dark",
          steps: [{ action: "click", text: "Save" }],
          platform: "darwin",
          arch: "arm64",
          runMacosCommand: mockRunner,
        }),
      ).rejects.toThrow(/Unsupported interactive steps for macOS/i);

      expect(
        extractMacosRuntimeError(
          "2027-01-01 15:14:18.883 One[123:456] ApplePersistenceIgnoreState: ok",
        ),
      ).toBeNull();
      expect(
        extractMacosRuntimeError(
          "error: useWindow requires a desktop window\n      at useWindow (desktop.ts:1:10)\n2027-01-01 15:14:18.883 One[123:456] ApplePersistenceIgnoreState",
        ),
      ).toBe("error: useWindow requires a desktop window\nat useWindow (desktop.ts:1:10)");

      const interactRes = await runCanvasInteract(paths, {
        target: "macos",
        route: "/",
        theme: "dark",
        steps: [],
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: mockRunner,
      });
      expect(interactRes.ok).toBe(true);
      expect(interactRes.target).toBe("macos");
      expect(existsSync(interactRes.framePath)).toBe(true);

      const srv = await startCanvasBoardServer(paths, {
        noSync: true,
        watch: false,
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: mockRunner,
      });
      try {
        const hdrs = {
          "X-Canvas-Token": srv.authToken,
          "Content-Type": "application/json",
        };
        const stRes = await fetch(`${srv.url}/api/state`, { headers: hdrs });
        const stData = await stRes.json();
        expect(stData.snapshot.targets.some((t: any) => t.id === "macos")).toBe(true);

        const ensureRes = await fetch(`${srv.url}/api/dev-server/ensure`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ target: "macos" }),
        });
        expect(await ensureRes.json()).toMatchObject({
          ok: true,
          liveKind: "static",
          interactive: false,
          liveUrl: null,
        });

        const viewLiveRes = await fetch(`${srv.url}/api/view`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ target: "macos", live: true }),
        });
        expect(viewLiveRes.status).toBe(400);

        const viewSignedInRes = await fetch(`${srv.url}/api/view`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ target: "web-desktop", sessionId: "signed-in" }),
        });
        expect(viewSignedInRes.status).toBe(200);

        // Explicit signed-out macOS sync succeeds cleanly with zero warnings
        const boardDefaultMacRes = await fetch(`${srv.url}/api/sync`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({
            targets: ["macos"],
            themes: ["dark"],
            sessionId: "signed-out",
            fresh: true,
          }),
        });
        expect(boardDefaultMacRes.status).toBe(200);
        const boardDefaultMacData = await boardDefaultMacRes.json();
        expect(boardDefaultMacData.snapshot.warnings).toEqual([]);

        // Signed-in macOS sync now attempts the token broker (never skips with "Signed-out view only")
        const boardSignedInRes = await fetch(`${srv.url}/api/sync`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ targets: ["macos"], themes: ["dark"], sessionId: "signed-in" }),
        });
        expect(boardSignedInRes.status).toBe(200);
        const boardSignedInData = await boardSignedInRes.json();
        expect(
          boardSignedInData.snapshot.warnings.some((w: string) => /Signed-out view only/i.test(w)),
        ).toBe(false);

        const bgSyncRes = await fetch(`${srv.url}/api/sync`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ all: true, background: true }),
        });
        expect(bgSyncRes.status).toBe(202);
        expect(await bgSyncRes.json()).toMatchObject({ ok: true, queued: true });
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("board startup prewarms both macOS themes immediately without waiting on cloud sandbox probe", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-macos-startup-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "LiveMac", scheme: "livemac", platforms: ["web", "macos"] }),
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");

      const paths = resolveCanvasPaths("livemac", dir);
      ensureCanvasDirs(paths);

      const makePng = (w: number, h: number, bVal: number) => {
        const b = Buffer.alloc(160, bVal);
        Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(b, 0);
        b.writeUInt32BE(w, 16);
        b.writeUInt32BE(h, 20);
        return b;
      };

      let releaseSandboxProbe!: () => void;
      const sandboxProbeGate = new Promise<void>((r) => {
        releaseSandboxProbe = r;
      });
      const slowSandbox = {
        isLocalSandbox: () => false,
        getStatus: () => ({
          localSandbox: false,
          signedIn: false,
          connected: false,
          connecting: false,
          sandboxRunning: false,
          mobileUnlocked: false,
          disconnectedReason: null,
          error: null,
          billingUrl: "https://example.test/billing",
        }),
        getBrowserUrl: () => null,
        checkRunning: async () => {
          await sandboxProbeGate;
          return { connected: false, mobileUnlocked: false };
        },
        disconnect: () => {},
      };

      let resolveMacCaptured!: () => void;
      const macCapturedDone = new Promise<void>((r) => {
        resolveMacCaptured = r;
      });
      const seenThemes: string[] = [];
      const mockRunner = async (req: Record<string, any>) => {
        if (req.kind === "build") {
          const outdir = req.args[req.args.indexOf("--outdir") + 1];
          const appBundle = join(outdir, "macos", "LiveMac.app");
          mkdirSync(appBundle, { recursive: true });
          writeFileSync(join(outdir, "macos", "last-app"), "LiveMac.app\n");
          return { code: 0, stdout: "", stderr: "", appPath: appBundle };
        }
        mkdirSync(req.capturesDir, { recursive: true });
        const tests = req.jobs.map((entry: any, idx: number) => {
          seenThemes.push(entry.job.theme);
          const outPng = join(req.capturesDir, `${req.testPrefix}-${idx}.png`);
          writeFileSync(outPng, makePng(2560, 1680, idx + 1));
          return { name: `job-${idx}`, captures: [outPng] };
        });
        resolveMacCaptured();
        return {
          code: 0,
          stdout: JSON.stringify({ target: "macos", passed: true, tests }),
          stderr: "",
        };
      };

      const srv = await startCanvasBoardServer(paths, {
        noSync: false,
        watch: false,
        devUrl: "http://127.0.0.1:1",
        platform: "darwin",
        arch: "arm64",
        sandboxManager: slowSandbox,
        runMacosCommand: mockRunner,
      });
      try {
        await Promise.race([
          macCapturedDone,
          new Promise((_, rej) => setTimeout(() => rej(new Error("macOS prewarm stalled on sandbox probe")), 3000)),
        ]);
        expect(seenThemes).toEqual(["dark", "light"]);
        const hdrs = { "X-Canvas-Token": srv.authToken };
        let homeVariants: Record<string, unknown> = {};
        for (let i = 0; i < 20; i++) {
          const st = await (await fetch(`${srv.url}/api/state`, { headers: hdrs })).json();
          homeVariants = st.snapshot.screens.find((s: any) => s.route === "/")?.variants ?? {};
          if (homeVariants["macos:dark:landscape"] && homeVariants["macos:light:landscape"]) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(homeVariants["macos:dark:landscape"]).toBeTruthy();
        expect(homeVariants["macos:light:landscape"]).toBeTruthy();

        const runsBeforeEmptyBg = seenThemes.length;
        const emptyBgRes = await fetch(`${srv.url}/api/sync`, {
          method: "POST",
          headers: { ...hdrs, "Content-Type": "application/json" },
          body: JSON.stringify({ targets: [], themes: [], fresh: true, background: true }),
        });
        expect(emptyBgRes.status).toBe(202);
        for (let i = 0; i < 40 && seenThemes.length < runsBeforeEmptyBg + 2; i++) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(seenThemes.slice(runsBeforeEmptyBg)).toEqual(["dark", "light"]);
      } finally {
        releaseSandboxProbe();
        await srv.close();
      }

      // Atomic-rename saves to disposabl.json must survive across multiple edits without inode orphan
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "LiveMac", scheme: "livemac", platforms: ["web"] }),
      );
      let watchMacRuns = 0;
      const watchSrv = await startCanvasBoardServer(paths, {
        noSync: true,
        watch: true,
        devUrl: "http://127.0.0.1:1",
        platform: "darwin",
        arch: "arm64",
        sandboxManager: slowSandbox,
        runMacosCommand: async (req: Record<string, any>) => {
          if (req.kind === "test") watchMacRuns += 1;
          return mockRunner(req);
        },
      });
      try {
        const atomicWriteConfig = (cfg: Record<string, unknown>) => {
          const tmp = join(dir, `.disposabl.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
          writeFileSync(tmp, JSON.stringify(cfg));
          renameSync(tmp, join(dir, "disposabl.json"));
        };
        atomicWriteConfig({ name: "LiveMac Enabled", scheme: "livemac", platforms: ["web", "macos"] });
        for (let i = 0; i < 40 && watchMacRuns < 1; i++) {
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(watchMacRuns).toBeGreaterThanOrEqual(1);

        const prevRuns = watchMacRuns;
        atomicWriteConfig({ name: "LiveMac Renamed", scheme: "livemac", platforms: ["web", "macos"] });
        for (let i = 0; i < 40 && watchMacRuns <= prevRuns; i++) {
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(watchMacRuns).toBeGreaterThan(prevRuns);
      } finally {
        await watchSrv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  test("macOS capture edge cases: close-drain, leaked stdio timeout/abort, per-job stderr, build-meta invalidation, mixed-lane failures, root _desktop.ts", async () => {
    const bigJsonRes = await spawnCommandWithCapture(process.execPath, [
      "-e",
      `process.stdout.write("x".repeat(200000) + "\\n" + JSON.stringify({ target: "macos", passed: true, tests: [{ name: "job-0" }] }) + "\\n");`,
    ]);
    expect(bigJsonRes.code).toBe(0);
    expect(parseOneTestJsonOutput(bigJsonRes.stdout)).toMatchObject({
      target: "macos",
      passed: true,
    });

    // Direct child exits before timeout/abort while a background descendant keeps stdio open
    const leakChildCode =
      'require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 2500)"], { stdio: "inherit" }).unref(); process.stdout.write("done\\n");';
    const leakTimeoutRes = await spawnCommandWithCapture(process.execPath, ["-e", leakChildCode], {
      timeoutMs: 250,
    });
    expect(leakTimeoutRes.timedOut).toBe(true);
    expect(leakTimeoutRes.stdout).toContain("done");

    const leakAc = new AbortController();
    setTimeout(() => leakAc.abort(), 150);
    const leakAbortRes = await spawnCommandWithCapture(process.execPath, ["-e", leakChildCode], {
      timeoutMs: 5000,
      signal: leakAc.signal,
    });
    expect(leakAbortRes.aborted).toBe(true);

    const marker = "__CANVAS_MACOS_JOB_abcd_";
    const multiStderr = [
      `${marker}0__`,
      "2027-01-01 12:00:00.000 One[1:2] ApplePersistenceIgnoreState: ok",
      `${marker}1__`,
      "error: Route /broken crashed",
      "    at BrokenView (broken.tsx:12:4)",
      `${marker}2__`,
      "2027-01-01 12:00:01.000 One[1:2] ApplePersistenceIgnoreState: ok",
    ].join("\n");
    expect(extractMacosJobRuntimeErrors(multiStderr, 3, marker)).toEqual([
      null,
      "error: Route /broken crashed\nat BrokenView (broken.tsx:12:4)",
      null,
    ]);
    expect(extractMacosJobRuntimeErrors("error: global boom", 2, marker)).toEqual([null, null]);
    expect(extractMacosJobRuntimeErrors("error: solo boom", 1, marker)).toEqual([
      "error: solo boom",
    ]);

    const dir = mkdtempSync(join(tmpdir(), "canvas-macos-reg-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "RegApp", scheme: "regapp", platforms: ["web", "macos"] }),
      );
      writeFileSync(
        join(dir, "_desktop.ts"),
        `export default defineDesktop({ windows: { main: { route: '/', size: [1360, 880] } } })\n`,
      );
      writeFileSync(join(dir, "_commands.ts"), `export default defineCommands({})\n`);
      writeFileSync(
        join(dir, "routes.ts"),
        [
          `export default [`,
          `  { path: '/', file: './routes/index.tsx' },`,
          `  { path: '/ok', file: './routes/ok.tsx' },`,
          `  { path: '/tray', file: './routes/tray.windows.tsx' },`,
          `  { path: '/dbus', file: './routes/dbus.linux.tsx' },`,
          `]`,
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "routes.d.ts"),
        `export interface OneRoutes { StaticRoutes: \`/\` | \`/ok\` | \`/tray\` | \`/dbus\`; DynamicRoutes: never; }\n`,
      );
      writeFileSync(join(dir, "routes", "index.tsx"), "export default function Home() {}");
      writeFileSync(join(dir, "routes", "ok.tsx"), "export default function Ok() {}");

      expect(readDesktopWindowSize(dir)).toEqual({ width: 1360, height: 880 });
      const fp1 = buildSyncPlan(dir, { platform: "darwin", arch: "arm64", targets: ["macos"] }).appFingerprint;
      writeFileSync(
        join(dir, "_desktop.ts"),
        `export default defineDesktop({ windows: { main: { route: '/', size: [1400, 900] } } })\n`,
      );
      const fp2 = buildSyncPlan(dir, { platform: "darwin", arch: "arm64", targets: ["macos"] }).appFingerprint;
      expect(fp2).not.toBe(fp1);

      const screens = discoverScreens(dir, dir, { platforms: ["web", "macos"] });
      expect(screens.map((s) => s.route)).toEqual(["/", "/ok"]);

      const paths = resolveCanvasPaths("regapp", dir);
      ensureCanvasDirs(paths);
      const makePng = (w: number, h: number, bVal: number) => {
        const b = Buffer.alloc(160, bVal);
        Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(b, 0);
        b.writeUInt32BE(w, 16);
        b.writeUInt32BE(h, 20);
        return b;
      };

      let builds = 0;
      let failNextBuild = false;
      const runner = async (req: Record<string, any>) => {
        if (req.kind === "build") {
          builds += 1;
          if (failNextBuild) {
            return { code: 1, stdout: "", stderr: "compiler boom" };
          }
          const outdir = req.args[req.args.indexOf("--outdir") + 1];
          const appBundle = join(outdir, "macos", "RegApp.app");
          mkdirSync(appBundle, { recursive: true });
          writeFileSync(join(outdir, "macos", "last-app"), "RegApp.app\n");
          return { code: 0, stdout: "", stderr: "", appPath: appBundle };
        }
        mkdirSync(req.capturesDir, { recursive: true });
        const stderrParts: string[] = [];
        const tests = req.jobs.map((entry: any, idx: number) => {
          const outPng = join(req.capturesDir, `${req.testPrefix}-${idx}.png`);
          writeFileSync(outPng, makePng(2800, 1800, idx + 1));
          stderrParts.push(`${req.stderrMarkerPrefix}${idx}__`);
          if (entry.cleanRoute === "/ok") {
            stderrParts.push("error: boom on /ok\n    at Ok (ok.tsx:1:1)");
          }
          return { name: `job-${idx}`, captures: [outPng] };
        });
        return {
          code: 0,
          stdout: JSON.stringify({ target: "macos", passed: true, tests }),
          stderr: stderrParts.join("\n"),
        };
      };

      const failingWarmRuntime = {
        acquire: async () => {
          throw new Error("Simulated Chromium missing");
        },
      };
      const mixedSnap = await runCanvasSync(paths, {
        targets: ["web-desktop", "macos"],
        themes: ["dark"],
        platform: "darwin",
        arch: "arm64",
        warmRuntime: failingWarmRuntime,
        runMacosCommand: runner,
      });
      expect(builds).toBe(1);
      expect(mixedSnap.warnings.some((w: string) => /Simulated Chromium missing/.test(w))).toBe(true);
      const rootVar = mixedSnap.screens.find((s) => s.route === "/")?.variants["macos:dark:landscape"];
      const okVar = mixedSnap.screens.find((s) => s.route === "/ok")?.variants["macos:dark:landscape"];
      expect(rootVar?.frameFile).toBeTruthy();
      expect(rootVar?.runtimeError).toBeNull();
      expect(okVar?.frameFile).toBeTruthy();
      expect(okVar?.runtimeError).toContain("error: boom on /ok");

      // Both web startup and macOS explicit --rebuild failing must still reject rather than exiting 0 with zero frames
      failNextBuild = true;
      await expect(
        runCanvasSync(paths, {
          targets: ["web-desktop", "macos"],
          themes: ["light"],
          fresh: true,
          rebuild: true,
          platform: "darwin",
          arch: "arm64",
          warmRuntime: failingWarmRuntime,
          runMacosCommand: runner,
        }),
      ).rejects.toThrow(/Simulated Chromium missing/);
      expect(builds).toBe(2);

      failNextBuild = false;
      const recovered = await runCanvasSync(paths, {
        targets: ["macos"],
        themes: ["light"],
        fresh: false,
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: runner,
      });
      expect(builds).toBe(3);
      expect(
        recovered.screens.find((s) => s.route === "/")?.variants["macos:light:landscape"]?.frameFile,
      ).toBeTruthy();

      // Signed-in macOS capture uses the token broker rather than rejecting as "Signed-out view only"
      saveSignedInSession(
        paths,
        {
          cookies: [],
          origins: [
            {
              origin: "http://127.0.0.1:3000",
              localStorage: [
                { name: "__convexAuthJWT_local", value: "jwt-mac-signed-in" },
                { name: "__convexAuthRefreshToken_local", value: "ref-mac-signed-in" },
              ],
            },
          ],
        },
        { source: "convex-mint", userId: "u_mac", email: "canvas-mac@canvas.disposabl.local" },
      );
      const directSignedIn = await runCanvasSync(paths, {
        targets: ["macos"],
        themes: ["dark"],
        sessionId: "signed-in",
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: runner,
      });
      expect(directSignedIn.warnings.some((w: string) => /Signed-out view only/i.test(w))).toBe(
        false,
      );
      expect(
        directSignedIn.screens.find((s) => s.route === "/")?.variants[
          "macos:dark:landscape@signed-in"
        ]?.frameFile,
      ).toBeTruthy();
      const macSignedInInteract = await runCanvasInteract(paths, {
        target: "macos",
        route: "/",
        theme: "dark",
        sessionId: "signed-in",
        steps: [],
        platform: "darwin",
        arch: "arm64",
        runMacosCommand: runner,
      });
      expect(macSignedInInteract.ok).toBe(true);
      expect(macSignedInInteract.sessionId).toBe("signed-in");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("signed-in capture waits for Convex WebSocket auth settle without slowing signed-out captures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-signed-in-settle-"));
    try {
      const paths = resolveCanvasPaths("signed-in-settle", dir);
      ensureCanvasDirs(paths);
      const fakePng = Buffer.from(
        "89504e470d0a1a0a0000000d4948445200000010000000100806000000",
        "hex",
      );
      const saved = saveSignedInSession(
        paths,
        buildConvexAuthStorageState("http://127.0.0.1:4320", "https://dev-app.convex.cloud", {
          accessToken: "jwt-token-123",
          refreshToken: "refresh-token-456",
        }),
        { source: "convex-mint", userId: "u_1", convexUrl: "https://dev-app.convex.cloud" },
      );

      // Build a minimal EventEmitter-like fake page that emits a Vite HMR WS (must be ignored)
      // and a Convex sync WS that authenticates after 60ms.
      const makeEventTarget = () => {
        const map = new Map<string, Set<(...args: unknown[]) => void>>();
        return {
          on(ev: string, fn: (...args: unknown[]) => void) {
            if (!map.has(ev)) map.set(ev, new Set());
            map.get(ev)!.add(fn);
          },
          off(ev: string, fn: (...args: unknown[]) => void) {
            map.get(ev)?.delete(fn);
          },
          emit(ev: string, ...args: unknown[]) {
            for (const fn of [...(map.get(ev) || [])]) fn(...args);
          },
        };
      };

      let wsAuthCompletedBeforeScreenshot = false;
      let signedInAuthDone = false;
      let signedOutEvalCalls = 0;
      const fakeBrowser = {
        newContext: async () => ({
          newPage: async () => {
            const pageEvents = makeEventTarget();
            return {
              on: pageEvents.on,
              off: pageEvents.off,
              goto: async (url: string) => {
                if (url.endsWith("/dashboard")) {
                  signedInAuthDone = false;
                  // Emit non-Convex Vite HMR WS (should be ignored)
                  const hmrWs = Object.assign(makeEventTarget(), {
                    url: () => "ws://127.0.0.1:4320/",
                  });
                  pageEvents.emit("websocket", hmrWs);
                  // Emit a second unrelated Convex WS whose Transition must NOT settle socket 1's auth
                  const otherWs = Object.assign(makeEventTarget(), {
                    url: () => "wss://other.convex.cloud/api/1.52.0/sync",
                  });
                  pageEvents.emit("websocket", otherWs);
                  // Emit Convex sync WS whose pre-auth Transition (identity 0) arrives BEFORE
                  // the authenticated Transition (identity 1) at 90ms after load.
                  const convexWs = Object.assign(makeEventTarget(), {
                    url: () => "wss://dev-app.convex.cloud/api/1.52.0/sync",
                  });
                  pageEvents.emit("websocket", convexWs);
                  setTimeout(() => {
                    convexWs.emit("framesent", {
                      payload: JSON.stringify({
                        type: "Authenticate",
                        tokenType: "User",
                        baseVersion: 0,
                      }),
                    });
                    // Pre-auth transition (identity 0 < 1) must NOT settle early
                    convexWs.emit("framereceived", {
                      payload: JSON.stringify({
                        type: "Transition",
                        startVersion: { identity: 0 },
                        endVersion: { identity: 0 },
                        modifications: [],
                      }),
                    });
                    // Transition on unauthenticated sibling socket must NOT settle early
                    otherWs.emit("framereceived", {
                      payload: JSON.stringify({
                        type: "Transition",
                        startVersion: { identity: 0 },
                        endVersion: { identity: 1 },
                        modifications: [],
                      }),
                    });
                  }, 20);
                  setTimeout(() => {
                    signedInAuthDone = true;
                    const fullTransition = JSON.stringify({
                      type: "Transition",
                      startVersion: { identity: 0 },
                      endVersion: { identity: 1 },
                      modifications: [],
                    });
                    const mid = Math.floor(fullTransition.length / 2);
                    convexWs.emit("framereceived", {
                      payload: JSON.stringify({
                        type: "TransitionChunk",
                        transitionId: "tx-1",
                        partNumber: 0,
                        totalParts: 2,
                        chunk: fullTransition.slice(0, mid),
                      }),
                    });
                    convexWs.emit("framereceived", {
                      payload: JSON.stringify({
                        type: "TransitionChunk",
                        transitionId: "tx-1",
                        partNumber: 1,
                        totalParts: 2,
                        chunk: fullTransition.slice(mid),
                      }),
                    });
                  }, 90);
                }
                return { status: () => 200 };
              },
              waitForLoadState: async () => {},
              addStyleTag: async () => {},
              evaluate: async (fnOrSrc: unknown, arg?: { wsDone?: boolean }) => {
                if (typeof fnOrSrc === "string") return { docHeight: 900, nodes: [] };
                if (arg && typeof arg === "object" && "wsDone" in arg) {
                  // Signed-in settle evaluate call should observe wsDone: true after Convex Transition
                  expect(arg.wsDone).toBe(true);
                  return undefined;
                }
                signedOutEvalCalls += 1;
                return undefined;
              },
              url: () => "http://127.0.0.1:4320/dashboard",
              screenshot: async () => {
                wsAuthCompletedBeforeScreenshot = signedInAuthDone;
                return fakePng;
              },
              close: async () => {},
            };
          },
          close: async () => {},
        }),
      };

      const warns: string[] = [];
      const signedInRes = await captureWebGroup(
        fakeBrowser,
        "http://127.0.0.1:4320",
        [
          {
            target: "web-desktop",
            theme: "dark",
            orientation: "landscape",
            route: "/dashboard",
            sessionId: "signed-in",
            sessionFingerprint: saved.fingerprint,
            variantKey: "web-desktop:dark:landscape@signed-in",
            inputHash: "signed-in-hash-1",
            viewport: { width: 1440, height: 900, dpr: 1 },
          },
        ],
        paths,
        1,
        warns,
        null,
        "https://dev-app.convex.cloud",
        { signedInSettleMs: 1200, signedInQuietMs: 60 },
      );
      expect(warns).toEqual([]);
      expect(signedInRes).toHaveLength(1);
      expect(wsAuthCompletedBeforeScreenshot).toBe(true);

      // Signed-out capture uses the fast path without invoking signed-in settle wait
      const signedOutRes = await captureWebGroup(
        fakeBrowser,
        "http://127.0.0.1:4320",
        [
          {
            target: "web-desktop",
            theme: "dark",
            orientation: "landscape",
            route: "/",
            sessionId: "signed-out",
            sessionFingerprint: "signed-out",
            variantKey: "web-desktop:dark:landscape",
            inputHash: "signed-out-hash-1",
            viewport: { width: 1440, height: 900, dpr: 1 },
          },
        ],
        paths,
        1,
        warns,
        null,
        "https://dev-app.convex.cloud",
      );
      expect(signedOutRes).toHaveLength(1);
      expect(signedOutEvalCalls).toBe(1);

      // AbortSignal cancels waitForSignedInPageSettle promptly
      const abortCtrl = new AbortController();
      const fakePage = {
        evaluate: () => new Promise(() => {}),
        waitForLoadState: () => new Promise(() => {}),
      };
      const tracker = attachConvexWsAuthTracker(fakePage);
      setTimeout(() => abortCtrl.abort(), 30);
      const t0 = Date.now();
      await waitForSignedInPageSettle(fakePage, {
        signal: abortCtrl.signal,
        wsTracker: tracker,
        maxWaitMs: 2500,
        quietMs: 200,
      });
      tracker.detach();
      expect(Date.now() - t0).toBeLessThan(800);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("live web iframe auth bootstrap proxy hydrates signed-in localStorage and isolates cookies server-side", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-live-auth-proxy-"));
    const upstreamCookiesSeen: string[] = [];
    const upstream = http.createServer((req, res) => {
      upstreamCookiesSeen.push(String(req.headers.cookie || ""));
      if (req.url === "/redirect-me") {
        res.writeHead(302, { Location: `http://${req.headers.host}/dashboard` });
        res.end();
        return;
      }
      if (req.url === "/set-extra-cookie") {
        res.writeHead(200, {
          "Content-Type": "text/plain",
          "Set-Cookie": "extra_sid=xyz; Path=/; HttpOnly",
        });
        res.end("cookie-set");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "X-Frame-Options": "SAMEORIGIN",
      });
      res.end(`<h1>Rendered ${req.url}</h1>`);
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
    const upAddr = upstream.address();
    const upPort = typeof upAddr === "object" && upAddr ? upAddr.port : 0;

    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(join(dir, "disposabl.json"), JSON.stringify({ name: "LiveAuthApp", platforms: ["web"] }));
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");
      const paths = resolveCanvasPaths("live-auth-app", dir);
      ensureCanvasDirs(paths);

      saveSignedInSession(paths, {
        cookies: [
          { name: "session_id", value: "abc123", domain: "127.0.0.1", path: "/", httpOnly: true },
          { name: "third_party", value: "secret", domain: "evil.example", path: "/" },
        ],
        origins: [
          {
            origin: `http://127.0.0.1:${upPort}`,
            localStorage: [
              { name: "__convexAuthJWT_devapp", value: "jwt-live-1" },
              { name: "__convexAuthRefreshToken_devapp", value: "ref-live-1" },
            ],
          },
        ],
      });

      const srv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        devPort: upPort,
        sandboxManager: createSandboxManager({ localSandbox: false }),
      });
      try {
        const authHeaders = {
          "Content-Type": "application/json",
          "X-Canvas-Token": srv.authToken,
        };
        const ensureRes = await fetch(`${srv.url}/api/dev-server/ensure`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            target: "web-desktop",
            orientation: "landscape",
            sessionId: "signed-in",
            route: "/dashboard",
          }),
        });
        expect(ensureRes.status).toBe(200);
        const ensureData = await ensureRes.json();
        expect(ensureData.liveKind).toBe("web-auth-bootstrap");
        expect(ensureData.interactive).toBe(true);
        expect(ensureData.liveUrl).toContain("/__canvas_auth_bootstrap?token=");

        // First fetch consumes the single-use bootstrap token, keeps cookies server-side
        // (NEVER writing host-wide Set-Cookie onto 127.0.0.1), and injects minted localStorage.
        const bootRes = await fetch(ensureData.liveUrl);
        expect(bootRes.status).toBe(200);
        expect(bootRes.headers.get("cache-control")).toBe("no-store");
        expect(bootRes.headers.get("set-cookie")).toBeNull();
        const bootHtml = await bootRes.text();
        expect(bootHtml).toContain("window.localStorage.clear()");
        expect(bootHtml).toContain("__convexAuthJWT_devapp");
        expect(bootHtml).toContain("jwt-live-1");
        expect(bootHtml).toContain('window.location.replace("/dashboard")');

        // Reusing the same bootstrap URL is rejected (single-use)
        const replayRes = await fetch(ensureData.liveUrl);
        expect(replayRes.status).toBe(401);

        // Proxied requests inject only the server-side cookie jar (isolating browser 127.0.0.1
        // cookies like canvas_token_* from upstream) and strip upstream Set-Cookie from browser.
        const proxyOrigin = new URL(ensureData.liveUrl).origin;
        const pageRes = await fetch(`${proxyOrigin}/dashboard`, {
          headers: { Cookie: `canvas_token_${srv.port}=secret-canvas-tok` },
        });
        expect(pageRes.status).toBe(200);
        expect(pageRes.headers.get("x-frame-options")).toBeNull();
        expect(await pageRes.text()).toContain("Rendered /dashboard");
        expect(upstreamCookiesSeen.at(-1)).toBe("session_id=abc123");

        const setExtraRes = await fetch(`${proxyOrigin}/set-extra-cookie`);
        expect(setExtraRes.status).toBe(200);
        expect(setExtraRes.headers.get("set-cookie")).toBeNull();
        await fetch(`${proxyOrigin}/dashboard`);
        expect(upstreamCookiesSeen.at(-1)).toContain("session_id=abc123");
        expect(upstreamCookiesSeen.at(-1)).toContain("extra_sid=xyz");

        const redirRes = await fetch(`${proxyOrigin}/redirect-me`, { redirect: "manual" });
        expect(redirRes.status).toBe(302);
        expect(redirRes.headers.get("location")).toBe(`${proxyOrigin}/dashboard`);

        // Clearing the Canvas session tears down the active signed-in proxy immediately
        const delRes = await fetch(`${srv.url}/api/session`, {
          method: "DELETE",
          headers: { "X-Canvas-Token": srv.authToken },
        });
        expect(delRes.status).toBe(200);
        await expect(fetch(`${proxyOrigin}/dashboard`)).rejects.toThrow();

        // Signed-out live request returns direct devUrl without auth bootstrap
        const outRes = await fetch(`${srv.url}/api/dev-server/ensure`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            target: "web-desktop",
            orientation: "landscape",
            sessionId: "signed-out",
            route: "/dashboard",
          }),
        });
        const outData = await outRes.json();
        expect(outData.liveKind).toBe("web");
        expect(outData.liveUrl).toBe(`http://127.0.0.1:${upPort}`);

        // Refuses non-loopback devUrl and proxies IPv6 [::1] cleanly
        const proxy = createLiveWebAuthProxy();
        const ipv6Upstream = http.createServer((req, res) => {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end(`ipv6:${req.headers.host}:${req.url}`);
        });
        let ipv6Listening = false;
        try {
          await expect(
            proxy.createBootstrapUrl({
              devUrl: "https://preview.example.com",
              route: "/dashboard",
              storageState: { cookies: [], origins: [] },
            }),
          ).rejects.toThrow(/non-loopback/i);
          await new Promise<void>((resolveListen, rejectListen) => {
            ipv6Upstream.once("error", rejectListen);
            ipv6Upstream.listen(0, "::1", () => {
              ipv6Listening = true;
              resolveListen();
            });
          }).catch(() => {});
          if (ipv6Listening) {
            const v6Port = (ipv6Upstream.address() as { port: number }).port;
            const v6Boot = await proxy.createBootstrapUrl({
              devUrl: `http://[::1]:${v6Port}`,
              route: "/hello",
              storageState: { cookies: [], origins: [] },
            });
            expect((await fetch(v6Boot)).status).toBe(200);
            const v6ProxyOrigin = new URL(v6Boot).origin;
            const v6Res = await fetch(`${v6ProxyOrigin}/hello`);
            expect(v6Res.status).toBe(200);
            expect(await v6Res.text()).toBe(`ipv6:[::1]:${v6Port}:/hello`);
          }
        } finally {
          await proxy.close();
          if (ipv6Listening) await new Promise<void>((r) => ipv6Upstream.close(() => r()));
        }
      } finally {
        await srv.close();
      }
    } finally {
      await new Promise<void>((r) => upstream.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("detects local macOS ~/.peach/daemon.json cleanly, verifies reachability, and preserves cloud fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-local-peach-"));
    const seenAuthHeaders: string[] = [];
    const mockPeach = http.createServer((req, res) => {
      seenAuthHeaders.push(String(req.headers.authorization || ""));
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>peach-ok</html>");
    });
    const mockCanvasSvc = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, apiSim: true, maxActive: 3 }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await Promise.all([
      new Promise<void>((r) => mockPeach.listen(0, "127.0.0.1", () => r())),
      new Promise<void>((r) => mockCanvasSvc.listen(0, "127.0.0.1", () => r())),
    ]);
    const peachPort = (mockPeach.address() as { port: number }).port;
    const canvasSvcPort = (mockCanvasSvc.address() as { port: number }).port;

    try {
      const daemonPath = join(dir, "daemon.json");
      const transportDir = join(dir, "fetch-transport");
      mkdirSync(transportDir, { recursive: true });
      writeFileSync(
        daemonPath,
        JSON.stringify({
          schema: 1,
          pid: process.pid,
          platform: "darwin",
          host: "127.0.0.1",
          bridgePort: peachPort,
          activeRuntime: "0.1.4191",
          token: "local-peach-secret",
        }),
      );
      writeFileSync(
        join(transportDir, `${peachPort}.json`),
        JSON.stringify({ port: 9876, spki: "abcSPKI==" }),
      );

      // Synchronous daemon parsing & isSandboxEnvironment
      const daemon = readLocalPeachDaemon({ daemonPaths: [daemonPath] });
      expect(daemon).not.toBeNull();
      expect(daemon?.source).toBe("local-peach");
      expect(daemon?.host).toBe("127.0.0.1");
      expect(daemon?.port).toBe(peachPort);
      expect(daemon?.token).toBe("local-peach-secret");
      expect(isSandboxEnvironment({ daemonPaths: [daemonPath] })).toBe(true);

      // readPeachBridgeMeta + isPeachBridgeAlive respect host, port, token & fetch-transport
      const meta = readPeachBridgeMeta({ daemonPaths: [daemonPath], peachHome: dir });
      expect(meta?.bridgePort).toBe(peachPort);
      expect(meta?.token).toBe("local-peach-secret");
      expect(meta?.fetchProxyOrigin).toBe("https://127.0.0.1:9876");
      expect(meta?.spki).toBe("abcSPKI==");
      expect(await isPeachBridgeAlive(meta)).toBe(true);
      expect(seenAuthHeaders.at(-1)).toBe("Bearer local-peach-secret");

      // probeLocalPeachRuntime verifies healthy local Peach daemon (with canvas service disabled)
      const peachProbe = await probeLocalPeachRuntime({
        daemonPaths: [daemonPath],
        checkCanvasService: false,
      });
      expect(peachProbe.available).toBe(true);
      expect(peachProbe.mode).toBe("peach-daemon");
      expect(peachProbe.port).toBe(peachPort);

      // probeLocalPeachRuntime prefers healthy local Canvas runtime (:7670) when running
      const svcProbe = await probeLocalPeachRuntime({
        daemonPaths: [daemonPath],
        canvasServiceUrl: `http://127.0.0.1:${canvasSvcPort}`,
      });
      expect(svcProbe.available).toBe(true);
      expect(svcProbe.mode).toBe("canvas-service");
      expect(svcProbe.port).toBe(canvasSvcPort);

      // Stale daemon.json (dead PID) and non-loopback host are ignored cleanly
      const stalePath = join(dir, "stale-daemon.json");
      writeFileSync(
        stalePath,
        JSON.stringify({ pid: 99999999, bridgePort: peachPort, host: "127.0.0.1" }),
      );
      expect(readLocalPeachDaemon({ daemonPaths: [stalePath] })).toBeNull();
      expect(isSandboxEnvironment({ daemonPaths: [stalePath] })).toBe(false);

      const remoteHostPath = join(dir, "remote-host-daemon.json");
      writeFileSync(
        remoteHostPath,
        JSON.stringify({ pid: process.pid, bridgePort: peachPort, host: "192.168.1.44" }),
      );
      expect(readLocalPeachDaemon({ daemonPaths: [remoteHostPath] })).toBeNull();

      // Unreachable port returns available: false even if pid check is skipped
      const deadPortPath = join(dir, "dead-port-daemon.json");
      writeFileSync(deadPortPath, JSON.stringify({ bridgePort: 1, host: "127.0.0.1" }));
      const deadProbe = await probeLocalPeachRuntime({
        daemonPaths: [deadPortPath],
        checkCanvasService: false,
        timeoutMs: 300,
      });
      expect(deadProbe.available).toBe(false);

      // Unbracketed IPv6 "::1" in daemon.json formats cleanly with brackets in URLs
      expect(formatUrlHost("::1")).toBe("[::1]");
      expect(formatUrlHost("[::1]")).toBe("[::1]");
      expect(formatUrlHost("127.0.0.1")).toBe("127.0.0.1");
      const v6DaemonPath = join(dir, "v6-daemon.json");
      writeFileSync(
        v6DaemonPath,
        JSON.stringify({ pid: process.pid, host: "::1", bridgePort: peachPort }),
      );
      const v6Meta = readPeachBridgeMeta({ daemonPaths: [v6DaemonPath], peachHome: dir });
      expect(v6Meta?.runtimeHost).toBe(`http://[::1]:${peachPort}`);
      let capturedUrl = "";
      const v6Probe = await probeLocalPeachRuntime({
        daemonPaths: [v6DaemonPath],
        checkCanvasService: false,
        fetchImpl: async (u: string) => {
          capturedUrl = u;
          return new Response("ok", { status: 200 });
        },
      });
      expect(v6Probe.available).toBe(true);
      expect(capturedUrl).toBe(`http://[::1]:${peachPort}/`);

      // createSandboxManager unlocks mobile locally when local Peach is reachable without calling cloud API,
      // fires onDisconnect when local Peach drops, and falls back to cloud sandbox API cleanly.
      let cloudCalls = 0;
      let localAvailable = true;
      const disconnectReasons: string[] = [];
      const mgr = createSandboxManager({
        hasSession: () => true,
        onDisconnect: (reason: string) => disconnectReasons.push(reason),
        probeLocal: async () =>
          localAvailable
            ? { available: true, mode: "peach-daemon", host: "127.0.0.1", port: peachPort }
            : { available: false, mode: null },
        callApi: async (path: string) => {
          cloudCalls += 1;
          if (path === "/api/canvas/status") return { running: false };
          return { credits: 50, plan: "pro" };
        },
      });
      const localSt = await mgr.checkRunning({ localDevPort: 4320 });
      expect(localSt.localSandbox).toBe(true);
      expect(localSt.localMode).toBe("peach-daemon");
      expect(localSt.mobileUnlocked).toBe(true);
      expect(cloudCalls).toBe(0);

      // When local Peach stops, checkRunning fires onDisconnect and falls back to cloud sandbox API
      localAvailable = false;
      const cloudSt = await mgr.checkRunning({ localDevPort: 4320 });
      expect(cloudSt.localSandbox).toBe(false);
      expect(cloudSt.mobileUnlocked).toBe(false);
      expect(disconnectReasons).toContain("stopped");
      expect(cloudCalls).toBeGreaterThan(0);
    } finally {
      await Promise.all([
        new Promise<void>((r) => mockPeach.close(() => r())),
        new Promise<void>((r) => mockCanvasSvc.close(() => r())),
      ]);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("formatCommentsPrompt includes Position coordinates when selector/sourceLocation is missing and appends resolve footer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-prompt-coords-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(join(dir, "disposabl.json"), JSON.stringify({ name: "PromptApp", platforms: ["web", "ios"] }));
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");
      const paths = resolveCanvasPaths("prompt-app", dir);
      ensureCanvasDirs(paths);

      const cIos = addComment(paths, {
        route: "/",
        target: "ios",
        theme: "dark",
        orientation: "portrait",
        xPct: 0.42,
        yPct: 0.78,
        body: "Bottom tab bar overlaps safe area",
        author: "user",
      });
      const cLiveWeb = addComment(paths, {
        route: "/settings",
        target: "web-desktop",
        theme: "light",
        sessionId: "signed-in",
        sourceLocation: "apps/app/routes/settings.tsx",
        selector: null,
        interactionState: "Menu open",
        xPct: 0.3,
        yPct: 0.6,
        body: "Dropdown clips right edge",
        author: "user",
      });
      const cSelectorOnly = addComment(paths, {
        route: "/pricing",
        target: "web-mobile",
        theme: "dark",
        sourceLocation: null,
        selector: "button.upgrade",
        xPct: 0.25,
        yPct: 0.8,
        body: "Increase tap target",
        author: "user",
      });
      const cFull = addComment(paths, {
        route: "/",
        target: "web-desktop",
        theme: "dark",
        sourceLocation: "apps/app/routes/index.tsx:18",
        selector: "h1.hero",
        label: "Welcome",
        xPct: 0.5,
        yPct: 0.2,
        body: "Tighten letter spacing",
        author: "user",
      });

      const prompt = formatCommentsPrompt([cIos, cLiveWeb, cSelectorOnly, cFull], {
        appName: "PromptApp",
      });
      expect(prompt).toContain("Position: (42%, 78%)");
      expect(prompt).toContain("Position: (30%, 60%)");
      expect(prompt).toContain("Position: (25%, 80%)");
      // Comment with both sourceLocation and selector omits redundant Position
      const fullLine = prompt.split("\n").find((l) => l.includes("apps/app/routes/index.tsx:18"));
      expect(fullLine).toBeDefined();
      expect(fullLine).not.toContain("Position:");
      // Concise 1-line resolve footer always appended
      expect(prompt).toContain('bunx disposabl-kit canvas comments resolve <id> --note "..."');

      // Single-comment prompt endpoint works via /api/comments/prompt?id=<id>
      const srv = await startCanvasBoardServer(paths, {
        port: 0,
        noSync: true,
        watch: false,
        sandboxManager: createSandboxManager({ localSandbox: false }),
      });
      try {
        const singleRes = await fetch(`${srv.url}/api/comments/prompt?id=${cIos.id}`, {
          headers: { "X-Canvas-Token": srv.authToken },
        });
        expect(singleRes.status).toBe(200);
        const singleData = await singleRes.json();
        expect(singleData.prompt).toContain(cIos.id);
        expect(singleData.prompt).toContain("Position: (42%, 78%)");
        expect(singleData.prompt).not.toContain(cFull.id);

        const missingRes = await fetch(`${srv.url}/api/comments/prompt?id=c_nonexistent`, {
          headers: { "X-Canvas-Token": srv.authToken },
        });
        expect(missingRes.status).toBe(404);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("planner discovers /connect and /device routes and filters canvas.exclude glob/prefix patterns cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "canvas-planner-exclude-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;");
      writeFileSync(
        join(dir, "routes.d.ts"),
        `declare module 'one' {
  export namespace OneRouter {
    export interface __routes {
      StaticRoutes:
        | \`/\`
        | \`/connect\`
        | \`/device\`
        | \`/login\`
        | \`/privacy\`
        | \`/download\`
        | \`/download/mac\`
        | \`/downloads\`
        | \`/docs/getting-started\`
        | \`/docs/agent\`
        | \`/docs/agent/intro\`
        | \`/docs/agent/guides/setup\`
        | \`/legal/privacy\`
        | \`/legal/terms-of-use\`
      DynamicRoutes: never
    }
  }
}
`,
      );

      // Without exclusions: /connect and /device are discovered (not treated as aliases)
      // and classified as web-only (never scheduled on native mobile or macOS),
      // while real redirect aliases (/login, /privacy) remain filtered.
      const unfilteredScreens = discoverScreens(dir, dir, {});
      const unfiltered = unfilteredScreens.map((s) => s.route);
      expect(unfiltered).toContain("/connect");
      expect(unfiltered).toContain("/device");
      expect(unfilteredScreens.find((s) => s.route === "/connect")).toMatchObject({
        web: true,
        native: false,
        macos: false,
      });
      expect(unfilteredScreens.find((s) => s.route === "/device")).toMatchObject({
        web: true,
        native: false,
        macos: false,
      });
      expect(unfiltered).not.toContain("/login");
      expect(unfiltered).not.toContain("/privacy");

      // matchesCanvasExclude handles glob and segment-prefix patterns without inverse collisions
      const patterns = ["/docs/agent/*", "/download", "/legal/**"];
      expect(matchesCanvasExclude("/docs/agent/intro", patterns)).toBe(true);
      expect(matchesCanvasExclude("/docs/agent/guides/setup", patterns)).toBe(true);
      expect(matchesCanvasExclude("/docs/agent", patterns)).toBe(false);
      expect(matchesCanvasExclude("/download", patterns)).toBe(true);
      expect(matchesCanvasExclude("/download/mac", patterns)).toBe(true);
      expect(matchesCanvasExclude("/downloads", patterns)).toBe(false);
      expect(matchesCanvasExclude("/legal/privacy", patterns)).toBe(true);
      expect(matchesCanvasExclude("/docs/getting-started", patterns)).toBe(false);

      // discoverScreens applies canvas.exclude while preserving explicit canvas.routes
      const filtered = discoverScreens(dir, dir, {
        canvas: {
          exclude: patterns,
          routes: ["/docs/agent/pinned"],
        },
      }).map((s) => s.route);
      expect(filtered).toContain("/");
      expect(filtered).toContain("/connect");
      expect(filtered).toContain("/device");
      expect(filtered).toContain("/downloads");
      expect(filtered).toContain("/docs/getting-started");
      expect(filtered).toContain("/docs/agent");
      expect(filtered).toContain("/docs/agent/pinned");
      expect(filtered).not.toContain("/download");
      expect(filtered).not.toContain("/download/mac");
      expect(filtered).not.toContain("/docs/agent/intro");
      expect(filtered).not.toContain("/docs/agent/guides/setup");
      expect(filtered).not.toContain("/legal/privacy");
      expect(filtered).not.toContain("/legal/terms-of-use");

      // Explicit buildSyncPlan --route still works even when excluded in disposabl.json
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "ExcludeApp", platforms: ["web"], canvas: { exclude: patterns } }),
      );
      const explicitPlan = buildSyncPlan(dir, {
        invocationDir: dir,
        targets: ["web-desktop"],
        routes: ["/download"],
      });
      expect(explicitPlan.screens.map((s) => s.route)).toEqual(["/download"]);

      // Excluding everything still falls back safely to ["/"]
      const allExcluded = discoverScreens(dir, dir, {
        canvas: { exclude: ["/", "/*"] },
      }).map((s) => s.route);
      expect(allExcluded).toEqual(["/"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("legacy simulator interactions retain their full timeout after batch fallback", async () => {
  const timeouts: number[] = [];
  const client = createSimulatorClient({
    getPort: () => 3000,
    getHealth: async () => ({ batchStopsOnError: true }),
    post: async (path, body, timeout) => {
      if (path === "/api/sim/batch") throw Object.assign(new Error("legacy"), { status: 404 });
      if (body.args?.[0] === "do") timeouts.push(timeout);
      if (path === "/api/capture") return { files: [{ id: "ios", dataBase64: "YQ==" }] };
      return { ok: true };
    },
  });
  const opts = { slotId: "ios", steps: [{ action: "tap", x: 1, y: 2 }] };
  await client.interact(opts);
  await client.dispatchLiveInput(opts);
  expect(timeouts).toEqual([25_000, 15_000]);
});

test("simulator batches budget timeout per command group, split below daemon idle limits, and preserve diagnostics timeouts", async () => {
  const batches: Array<{ commands: string[][]; timeout: number }> = [];
  const errorTimeouts: number[] = [];
  let failBatchCall = -1;
  let batchCall = 0;

  const client = createSimulatorClient({
    getPort: () => 3000,
    getHealth: async () => ({ batchStopsOnError: true }),
    post: async (path, body, timeout) => {
      if (path === "/api/sim/batch") {
        const idx = batchCall++;
        const commands = (body.commands ?? []) as string[][];
        batches.push({ commands, timeout });
        if (idx === failBatchCall) {
          return { ok: false, results: [{ ok: false, output: "step failed" }] };
        }
        return { ok: true, results: commands.map(() => ({ ok: true, output: "ok" })) };
      }
      if (path === "/api/sim" && body.args?.[0] === "get" && body.args?.[1] === "errors") {
        errorTimeouts.push(timeout);
        return { ok: true, output: "no errors" };
      }
      if (path === "/api/capture") return { files: [{ id: "ios", dataBase64: "YQ==" }] };
      return { ok: true };
    },
  });

  // 1. Two separate command groups (goto + tap) share one batch with 2 * 25s + 5s = 55s timeout
  await client.interact({
    slotId: "ios",
    steps: [
      { action: "goto", route: "/pricing" },
      { action: "tap", x: 10, y: 20 },
    ],
  });
  expect(batches).toEqual([
    {
      commands: [
        ["canvas-route", "/pricing"],
        ["do", "tap", "10", "20"],
      ],
      timeout: 55_000,
    },
  ]);

  // 2. Three command groups (goto, posture, coalesced tap+swipe) split cleanly into <= 55s batches
  batches.length = 0;
  await client.interact({
    slotId: "ios",
    steps: [
      { action: "goto", route: "/start" },
      { action: "posture", posture: "open" },
      { action: "tap", x: 10, y: 20 },
      { action: "key", key: "return" },
    ],
  });
  expect(batches).toEqual([
    {
      commands: [
        ["canvas-route", "/start"],
        ["device", "posture", "open"],
      ],
      timeout: 55_000,
    },
    {
      commands: [
        ["do", "tap", "10", "20"],
        ["do", "key", "return"],
      ],
      timeout: 30_000,
    },
  ]);

  // 3. 17 consecutive `do` steps coalesce in groups of 8 (daemon groupSimCommands) and split at the 16-step boundary
  batches.length = 0;
  await client.interact({
    slotId: "ios",
    steps: Array.from({ length: 17 }, (_, i) => ({ action: "tap", x: i, y: i })),
  });
  expect(batches.map((b) => [b.commands.length, b.timeout])).toEqual([
    [16, 55_000],
    [1, 30_000],
  ]);

  // 4. Failure in sub-batch 1 stops immediately without dispatching sub-batch 2
  batches.length = 0;
  failBatchCall = batchCall;
  const failed = await client.interact({
    slotId: "ios",
    steps: [
      { action: "goto", route: "/start" },
      { action: "posture", posture: "open" },
      { action: "tap", x: 10, y: 20 },
    ],
  });
  expect(batches).toHaveLength(1);
  expect(failed.stepResults).toEqual([{ action: "goto", ok: false, output: "step failed" }]);

  // 5. Diagnostics timeout: 15s for interact, 12s default for captureFrameWithDiagnostics
  failBatchCall = -1;
  await client.captureFrameWithDiagnostics({ slotId: "ios" });
  expect(errorTimeouts).toEqual([15_000, 15_000, 15_000, 15_000, 12_000]);
});

test("live input serializes multi-batch dispatches under the slot lock and returns partial results instead of replaying after dispatch", async () => {
  // 1. Unit: partial results on mid-dispatch timeout/error & uncertain first-batch timeout, while pre-dispatch errors still throw
  let batchIndex = 0;
  const partialClient = createSimulatorClient({
    getPort: () => 3000,
    getHealth: async () => ({ batchStopsOnError: true }),
    post: async (path, body) => {
      if (path === "/api/sim/batch") {
        const idx = batchIndex++;
        const cmds = (body.commands ?? []) as string[][];
        if (idx === 0) return { ok: true, results: cmds.map(() => ({ ok: true, output: "ok" })) };
        throw Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
      }
      return { ok: true };
    },
  });
  const partial = await partialClient.dispatchLiveInput({
    slotId: "ios-17-pro",
    steps: [
      { action: "tap", x: 1, y: 1 },
      { action: "tap", x: 2, y: 2 },
      { action: "tap", x: 3, y: 3 },
      { action: "tap", x: 4, y: 4 },
    ],
  });
  expect(partial.ok).toBe(false);
  expect(partial.error).toContain("timed out");
  expect(partial.stepResults).toEqual([
    { action: "tap", ok: true, output: "ok" },
    { action: "tap", ok: true, output: "ok" },
    { action: "tap", ok: true, output: "ok" },
    { action: "tap", ok: false, output: "The operation timed out." },
  ]);

  // First-batch timeout (uncertain outcome) also returns ok: false without throwing
  const uncertainClient = createSimulatorClient({
    getPort: () => 3000,
    getHealth: async () => ({ batchStopsOnError: true }),
    post: async () => {
      throw Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
    },
  });
  const uncertain = await uncertainClient.dispatchLiveInput({
    slotId: "ios-17-pro",
    steps: [{ action: "tap", x: 10, y: 20 }],
  });
  expect(uncertain.ok).toBe(false);
  expect(uncertain.stepResults).toEqual([
    { action: "tap", ok: false, output: "The operation timed out." },
  ]);

  // Pre-dispatch connection refusal before any step runs (even after a client-side wait!) still throws so the UI can fall back cleanly
  const refusedClient = createSimulatorClient({
    getPort: () => 3000,
    getHealth: async () => ({ batchStopsOnError: true }),
    post: async () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    },
  });
  await expect(
    refusedClient.dispatchLiveInput({
      slotId: "ios-17-pro",
      steps: [
        { action: "wait", ms: 5 },
        { action: "tap", x: 10, y: 20 },
      ],
    }),
  ).rejects.toThrow(/ECONNREFUSED/);

  // Same after batch->sequential 404 fallback when no daemon command has executed yet
  const refusedLegacyClient = createSimulatorClient({
    getPort: () => 3000,
    getHealth: async () => ({ batchStopsOnError: false }),
    post: async (path) => {
      if (path === "/api/sim/batch") throw Object.assign(new Error("no batch"), { status: 404 });
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    },
  });
  await expect(
    refusedLegacyClient.dispatchLiveInput({
      slotId: "ios-17-pro",
      steps: [
        { action: "wait", ms: 5 },
        { action: "tap", x: 10, y: 20 },
      ],
    }),
  ).rejects.toThrow(/ECONNREFUSED/);

  // 2. End-to-end board server: concurrent /api/live/input on the same slot holds the slot lock across sub-batches (1,2,3,4 -> 9, never 1,2,3 -> 9 -> 4),
  //    returns HTTP 200 with ok:false + partial stepResults when sub-batch 2 times out (no 502 replay),
  //    and aborts long wait steps promptly on srv.close() so shutdown never hangs.
  const dir = mkdtempSync(join(tmpdir(), "canvas-live-lock-"));
  const executedOrder: string[] = [];
  let failSecondSubBatch = false;
  let subBatchCount = 0;
  try {
    mkdirSync(join(dir, "routes"), { recursive: true });
    writeFileSync(
      join(dir, "disposabl.json"),
      JSON.stringify({ name: "LockApp", scheme: "lockapp", platforms: ["web", "ios"] }),
    );
    writeFileSync(join(dir, "routes", "index.tsx"), "export default () => null;\n");
    const paths = resolveCanvasPaths("lockapp", dir);
    ensureCanvasDirs(paths);

    const mockClient = createSimulatorClient({
      getPort: () => 3000,
      getHealth: async () => ({ batchStopsOnError: true }),
      post: async (path, body, _timeout, opts) => {
        opts?.signal?.throwIfAborted();
        if (path === "/api/sim/batch") {
          const cmds = (body.commands ?? []) as string[][];
          const callNo = ++subBatchCount;
          if (failSecondSubBatch && callNo === 2) {
            throw Object.assign(new Error("sub-batch 2 timed out"), { name: "TimeoutError" });
          }
          await new Promise((r) => setTimeout(r, 25));
          for (const cmd of cmds) executedOrder.push(cmd[2] ?? "");
          return { ok: true, results: cmds.map(() => ({ ok: true, output: "ok" })) };
        }
        return { ok: true };
      },
    });
    const fakeSandbox = {
      isLocalSandbox: () => false,
      getStatus: () => ({ connected: true, localSandbox: false, mobileUnlocked: true }),
      getHealth: async () => ({ ok: true, batchStopsOnError: true, capabilities: { stream: true } }),
      dispatchRemoteLiveInput: mockClient.dispatchLiveInput,
      disconnect: () => {},
    };
    const srv = await startCanvasBoardServer(paths, {
      port: 0,
      noSync: true,
      watch: false,
      sandboxManager: fakeSandbox,
    });
    try {
      const authHdr = { "X-Canvas-Token": srv.authToken, "Content-Type": "application/json" };
      const req1 = fetch(`${srv.url}/api/live/input`, {
        method: "POST",
        headers: authHdr,
        body: JSON.stringify({
          target: "ios",
          steps: [
            { action: "tap", x: 1, y: 1 },
            { action: "tap", x: 2, y: 2 },
            { action: "tap", x: 3, y: 3 },
            { action: "tap", x: 4, y: 4 },
          ],
        }),
      });
      await new Promise((r) => setTimeout(r, 5));
      const req2 = fetch(`${srv.url}/api/live/input`, {
        method: "POST",
        headers: authHdr,
        body: JSON.stringify({
          target: "ios",
          steps: [{ action: "tap", x: 9, y: 9 }],
        }),
      });
      const [res1, res2] = await Promise.all([req1, req2]);
      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);
      expect(executedOrder).toEqual(["1", "2", "3", "4", "9"]);

      // Mid-dispatch sub-batch timeout returns HTTP 200 with ok:false + partial stepResults (never 502 replay)
      subBatchCount = 0;
      failSecondSubBatch = true;
      const partialRes = await fetch(`${srv.url}/api/live/input`, {
        method: "POST",
        headers: authHdr,
        body: JSON.stringify({
          target: "ios",
          steps: [
            { action: "tap", x: 1, y: 1 },
            { action: "tap", x: 2, y: 2 },
            { action: "tap", x: 3, y: 3 },
            { action: "tap", x: 4, y: 4 },
          ],
        }),
      });
      expect(partialRes.status).toBe(200);
      const body = (await partialRes.json()) as {
        ok: boolean;
        error?: string;
        stepResults?: Array<{ ok: boolean; output?: string }>;
      };
      expect(body.ok).toBe(false);
      expect(body.error).toContain("sub-batch 2 timed out");
      expect(body.stepResults?.map((r) => r.ok)).toEqual([true, true, true, false]);

      // Shutdown aborts an in-flight long wait inside /api/live/input so close() drains promptly
      const slowWaitReq = fetch(`${srv.url}/api/live/input`, {
        method: "POST",
        headers: authHdr,
        body: JSON.stringify({
          target: "ios",
          steps: [{ action: "wait", ms: 10_000 }],
        }),
      }).catch(() => null);
      await new Promise((r) => setTimeout(r, 30));
      const tClose = performance.now();
      await srv.close();
      expect(performance.now() - tClose).toBeLessThan(1500);
      await slowWaitReq;
    } finally {
      await srv.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
