import { describe, expect, test } from "bun:test";
import { anyApi, getFunctionName } from "convex/server";
import { v } from "convex/values";
import {
  extractEmailCode,
  mobileAuthDeepLink,
  parseMobileAuthDeepLink,
} from "../client/auth/client";
import { buildNotificationsApi } from "../client/notifications/api";
import { resolveFeatures } from "../features";
import { resolveApp } from "../one";
import {
  buildPlatformSpec,
  detectBreakingChanges,
  extractExposedOperations,
  type ExposedDefinition,
} from "../scripts/platform-contract";
import {
  buildSyntheticCanvasEmail,
  isNonProdCanvasSite,
  setupEmailPasswordAuth,
} from "../server/auth/setup";
import { computeFeedbackFingerprint, scrubSecrets } from "../server/feedback";
import { notificationsApi } from "../server/notifications/api";

const baseProject = { name: "Focus Tasks", id: "dev.example.focustasks", scheme: "focus-tasks" };

describe("kit core contracts", () => {
  test("resolveApp and resolveFeatures enforce platforms and orientation", () => {
    const webOnly = resolveApp({ ...baseProject, platforms: ["web"] });
    expect(webOnly.targets).toEqual(["web"]);
    expect(webOnly.options.native).toBe(false);

    const mobile = resolveApp({
      ...baseProject,
      platforms: ["web", "ios", "android"],
      orientation: "portrait",
    });
    expect(mobile.targets).toEqual(["web", "android", "ios"]);
    expect(mobile.options.native && mobile.options.native.app.orientation).toBe("portrait");
    expect(() =>
      resolveApp({ ...baseProject, platforms: ["web", "ios"], orientation: "invalid" }),
    ).toThrow();

    const f = resolveFeatures({
      ...baseProject,
      platforms: ["web", "api"],
      features: ["payments"],
    });
    expect(f.paymentsEnabled).toBe(true);
    expect(f.authenticationEnabled).toBe(true);
    expect(f.apiEnabled).toBe(true);
  });

  test("platform spec extracts exposed operations and flags breaking changes", () => {
    const map = new WeakMap<object, ExposedDefinition>();
    const listOp = { _fn: "list" };
    const delOp = { _fn: "del" };
    map.set(listOp, {
      kind: "query",
      platforms: true,
      description: "List.",
      args: { userId: v.id("users"), limit: v.optional(v.number()) },
      returns: v.array(v.string()),
    });
    map.set(delOp, {
      kind: "mutation",
      platforms: { api: true, mcp: false },
      destructive: true,
      description: "Delete.",
      args: { userId: v.id("users"), id: v.string() },
      returns: v.null(),
    });
    const ops = extractExposedOperations(
      { "items/internal": { list: listOp, delete: delOp } },
      map,
    );
    expect(ops.map((o) => `${o.method} ${o.path}`)).toEqual([
      "DELETE items/delete",
      "GET items/list",
    ]);
    expect(ops[1].inputSchema.properties).not.toHaveProperty("userId");

    const base = buildPlatformSpec({ operations: ops, project: baseProject, hasCli: false });
    const removed = buildPlatformSpec({
      operations: [ops[1]],
      project: baseProject,
      hasCli: false,
    });
    expect(detectBreakingChanges(base, removed).length).toBeGreaterThan(0);
  });

  test("gates disabled email auth and round-trips mobile deep links", async () => {
    const link = mobileAuthDeepLink("reset-password", "tok_42", "focus-tasks");
    expect(parseMobileAuthDeepLink(link, "focus-tasks")).toEqual({
      flow: "reset-password",
      code: "tok_42",
    });
    expect(extractEmailCode(link)).toBe("tok_42");
    expect(parseMobileAuthDeepLink(link, "other")).toBeNull();

    const proxy: any = new Proxy(
      {},
      { get: (_t, p) => (typeof p === "symbol" ? undefined : proxy) },
    );
    const auth = setupEmailPasswordAuth(
      proxy,
      proxy,
      { CONVEX_SITE_URL: "https://example.convex.site" },
      { enabled: false },
    );
    expect(() =>
      (auth.signInWithEmailPassword as any)._handler(
        {},
        { email: "a@b.com", password: "password123" },
      ),
    ).toThrow(/unavailable/i);

    expect(isNonProdCanvasSite("http://127.0.0.1:3000")).toBe(true);
    expect(isNonProdCanvasSite("https://demo-123.convex.site")).toBe(true);
    expect(isNonProdCanvasSite("https://www.disposabl.dev")).toBe(false);
    expect(buildSyntheticCanvasEmail("signed-in-abcd1234")).toBe(
      "canvas-signed-in-abcd1234@canvas.disposabl.local",
    );
    expect(() => buildSyntheticCanvasEmail("../bad")).toThrow(/Invalid canvas session key/i);

    // mintCanvasSession refuses when auth is disabled
    await expect(
      (auth.mintCanvasSession as any)._handler({}, { sessionKey: "signed-in-1" }),
    ).rejects.toThrow(/disabled/i);

    // mintCanvasSession refuses in production and mints/reuses a dev user cleanly in non-prod
    const enabledAuth = setupEmailPasswordAuth(
      proxy,
      proxy,
      { CONVEX_SITE_URL: "https://demo-123.convex.site" },
      { enabled: true },
    );
    const prevDisposablEnv = process.env.DISPOSABL_ENV;
    const prevSiteUrl = process.env.DISPOSABL_SITE_URL;
    try {
      // Unset DISPOSABL_ENV must fail closed on *.convex.site (which production also uses)
      delete process.env.DISPOSABL_ENV;
      delete process.env.DISPOSABL_SITE_URL;
      await expect(
        (enabledAuth.mintCanvasSession as any)._handler({}, { sessionKey: "signed-in-1" }),
      ).rejects.toThrow(/DISPOSABL_ENV is unset/i);

      process.env.DISPOSABL_ENV = "staging";
      await expect(
        (enabledAuth.mintCanvasSession as any)._handler({}, { sessionKey: "signed-in-1" }),
      ).rejects.toThrow(/DISPOSABL_ENV=staging/i);

      process.env.DISPOSABL_ENV = "production";
      await expect(
        (enabledAuth.mintCanvasSession as any)._handler({}, { sessionKey: "signed-in-1" }),
      ).rejects.toThrow(/DISPOSABL_ENV=production/i);

      process.env.DISPOSABL_ENV = "development";
      process.env.DISPOSABL_SITE_URL = "https://www.disposabl.dev";
      await expect(
        (enabledAuth.mintCanvasSession as any)._handler({}, { sessionKey: "signed-in-1" }),
      ).rejects.toThrow(/production/i);
      delete process.env.DISPOSABL_SITE_URL;

      const inserted: any[] = [];
      const mockCtx = {
        db: {
          get: async () => null,
          query: () => ({
            withIndex: () => ({ first: async () => null }),
          }),
          insert: async (_table: string, doc: any) => {
            inserted.push(doc);
            return "user_dev_1";
          },
        },
        runMutation: async () => ({
          accessToken: "jwt-dev-1",
          refreshToken: "ref-dev-1",
          refreshTokenExpiresAt: 9_999_999_999_999,
        }),
      };
      const res = await (enabledAuth.mintCanvasSession as any)._handler(mockCtx, {
        sessionKey: "signed-in-abcd1234",
        role: "Default user",
      });
      expect(inserted).toEqual([
        {
          provider: "google",
          verifiedEmail: "canvas-signed-in-abcd1234@canvas.disposabl.local",
        },
      ]);
      expect(res.userId).toBe("user_dev_1");
      expect(res.email).toBe("canvas-signed-in-abcd1234@canvas.disposabl.local");
      expect(res.accessToken).toBe("jwt-dev-1");

      // Localhost Convex backend works even without DISPOSABL_ENV=development
      delete process.env.DISPOSABL_ENV;
      const localAuth = setupEmailPasswordAuth(
        proxy,
        proxy,
        { CONVEX_SITE_URL: "http://127.0.0.1:3211" },
        { enabled: true },
      );
      const localRes = await (localAuth.mintCanvasSession as any)._handler(mockCtx, {
        sessionKey: "signed-in-local1",
      });
      expect(localRes.userId).toBe("user_dev_1");
    } finally {
      if (prevDisposablEnv === undefined) delete process.env.DISPOSABL_ENV;
      else process.env.DISPOSABL_ENV = prevDisposablEnv;
      if (prevSiteUrl === undefined) delete process.env.DISPOSABL_SITE_URL;
      else process.env.DISPOSABL_SITE_URL = prevSiteUrl;
    }
  });

  test("scrubs secrets and produces stable feedback dedup fingerprints", async () => {
    const cleaned = scrubSecrets(
      "Bearer secret_token_1234567890 in /Users/alice/app.ts?key=supersecret",
    );
    expect(cleaned).not.toContain("secret_token_1234567890");
    expect(cleaned).not.toContain("alice");
    expect(cleaned).not.toContain("supersecret");

    const fp1 = await computeFeedbackFingerprint({
      kind: "bug",
      platform: "ios",
      message: "Crash 550e8400-e29b-41d4-a716-446655440000 at app.js:42:19",
    });
    const fp2 = await computeFeedbackFingerprint({
      kind: "bug",
      platform: "ios",
      message: "Crash 11111111-2222-3333-4444-555555555555 at app.js:99:4",
    });
    expect(fp1).toBe(fp2);
  });

  test("buildNotificationsApi preserves Convex anyApi Proxy references and notificationsApi exposes insights", () => {
    const built = buildNotificationsApi(
      anyApi.notifications as any,
      anyApi.pushWorker.webKey as any,
    );
    expect(getFunctionName(built.register)).toBe("notifications:register");
    expect(getFunctionName(built.unregister)).toBe("notifications:unregister");
    expect(getFunctionName(built.registered)).toBe("notifications:registered");
    expect(getFunctionName(built.markRead)).toBe("notifications:markRead");
    expect(getFunctionName(built.confirmDelivery)).toBe("notifications:confirmDelivery");
    expect(getFunctionName(built.webKey)).toBe("pushWorker:webKey");

    const stub = (def: unknown) => def as any;
    const api = notificationsApi({
      builders: { mutation: stub, internalMutation: stub, query: stub, internalQuery: stub },
      features: { notificationsEnabled: true },
    });
    expect(typeof (api.insights as any).handler).toBe("function");
    expect(typeof (api.status as any).handler).toBe("function");
  });
});
