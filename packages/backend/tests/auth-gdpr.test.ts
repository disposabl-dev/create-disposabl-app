import { registerAppleOauth } from "@convex-dev/auth/components/apple/test";
import { registerGoogleOauth } from "@convex-dev/auth/components/google/test";
import { registerPassword } from "@convex-dev/auth/components/password/test";
import { registerUsername } from "@convex-dev/auth/components/username/test";
import { registerCore, sessionIdentity } from "@convex-dev/auth/test";
import { register as registerMcp } from "@convex-dev/mcp/test";
import { advanceTime, register as registerStateMachines } from "@convex-dev/state-machines/test";
import { DESKTOP_REQUEST_LIFETIME_MS } from "@disposabl/kit/server/auth/desktop";
import filesSchema from "@disposabl/kit/server/files/schema.js";
import { relayUrl } from "@disposabl/kit/server/notifications/schema";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { authenticationEnabled, features } from "../convex/features";
import schema from "../convex/schema";

process.env.CONVEX_CLOUD_URL ??= "https://example.convex.cloud";

const modules = import.meta.glob("../convex/**/*.{ts,js}");
const filesModules = import.meta.glob([
  "../node_modules/@disposabl/kit/server/files/*.ts",
  "../node_modules/@disposabl/kit/server/files/_generated/*.ts",
]);

const TTL = {
  accessTokenTtlSeconds: 1800,
  refreshInactivityTimeoutSeconds: 60 * 60 * 24 * 30,
  sessionMaxLifetimeSeconds: 60 * 60 * 24 * 90,
};

function setupTest() {
  const t = convexTest(schema, modules);
  registerCore(t);
  registerUsername(t);
  registerPassword(t);
  registerGoogleOauth(t);
  registerAppleOauth(t);
  registerMcp(t);
  registerStateMachines(t);
  t.registerComponent("files", filesSchema, filesModules);
  return t;
}

async function createSession(t: ReturnType<typeof setupTest>, userId: Id<"users">) {
  return t.mutation(components.auth.public._internal_dangerous_signIn, {
    userId,
    componentPath: "authPassword",
    claims: { method: "usernamePassword", profile: {} },
    ...TTL,
  });
}

function fakeBytes(length: number, fill = 7) {
  return new Uint8Array(length).fill(fill).buffer;
}

describe.runIf(authenticationEnabled)("auth, GDPR deletion, desktop auth, and push revocation", () => {
  test("rejects unauthenticated deleteAccount and isolates account purge", async () => {
    const t = setupTest();
    await expect(t.mutation(api.users.deleteAccount, {})).rejects.toThrow("Sign in required");

    const aliceId = await t.run((ctx) => ctx.db.insert("users", {}));
    const bobId = await t.run((ctx) => ctx.db.insert("users", {}));
    await t.mutation(components.authUsername.public.setUsername, { userId: aliceId, username: "alice" });
    await t.mutation(components.authUsername.public.setUsername, { userId: bobId, username: "bob" });
    const aliceSession = await createSession(t, aliceId);
    const bobSession = await createSession(t, bobId);
    const alice = t.withIdentity(sessionIdentity(aliceSession));
    const bob = t.withIdentity(sessionIdentity(bobSession));

    await t.mutation(components.mcp.grants.createApiKey, {
      userId: aliceId,
      name: "Alice CLI",
      hash: "alice_hash_1",
      resource: "https://example.convex.site",
      scopes: ["read"],
    });
    const upload = await alice.mutation(api.files.generateUploadUrl, { contentType: "text/plain" });
    const storageId = await t.runInComponent("files", (ctx) =>
      ctx.storage.store(new Blob(["alice"], { type: upload.contentType })),
    );
    await alice.action(api.files.getFile, { fileId: upload.fileId, storageId });
    await t.runInComponent("authPassword", async (ctx) => {
      await ctx.db.insert("passwords", { userId: aliceId, passwordHashPHC: "fixture" });
      await ctx.db.insert("passwords", { userId: bobId, passwordHashPHC: "fixture" });
    });
    const aliceToken = await t.mutation(internal.payments.storeAccount, { userId: aliceId });
    const bobToken = await t.mutation(internal.payments.storeAccount, { userId: bobId });

    expect(await alice.mutation(api.users.deleteAccount, {})).toBeNull();
    expect(await alice.query(api.auth.isAuthenticated, {})).toBe(false);
    expect(await t.query(internal.payments.owner, { token: aliceToken })).toBeNull();
    expect(await t.query(internal.payments.owner, { token: bobToken })).toBe(bobId);
    expect(await t.run((ctx) => ctx.db.get("users", aliceId))).toBeNull();
    expect(await t.query(components.mcp.grants.list, { userId: aliceId })).toHaveLength(0);
    await expect(t.query(components.files.lib.fileInfo, { userId: aliceId, fileId: upload.fileId })).rejects.toThrow();
    const passwords = await t.runInComponent("authPassword", (ctx) => ctx.db.query("passwords").collect());
    expect(passwords.map((row) => row.userId)).toEqual([bobId]);
    expect(await bob.query(api.auth.isAuthenticated, {})).toBe(true);
    expect(await t.mutation(internal.users.purgeAccount, { userId: aliceId })).toEqual({
      deleted: true,
      revokedSessions: 0,
      revokedGrants: 0,
    });
  });

  describe("desktopRequest state machine", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    });
    afterEach(() => vi.useRealTimers());

    test("keeps viewer internal, locks after 5 bad codes, cancels, and expires", async () => {
      const t = setupTest();
      expect("viewer" in api).toBe(false);
      const overview = await t.query(internal.viewer.getOverview, {});
      expect(overview?.machines.map((m) => m.name)).toContain("desktopRequest");

      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const session = await createSession(t, userId);
      const authed = t.withIdentity(sessionIdentity(session));

      const s1 = await t.mutation(api.auth.startDesktop, { publicKey: fakeBytes(294, 1) });
      const wrong = s1.code === "00000000" ? "FFFFFFFF" : "00000000";
      for (let i = 0; i < 4; i++) {
        expect(await authed.mutation(api.auth.approveDesktop, { id: s1.id, code: wrong, sealed: fakeBytes(256, 3) })).toBe("incorrect");
      }
      expect(await authed.mutation(api.auth.approveDesktop, { id: s1.id, code: wrong, sealed: fakeBytes(256, 3) })).toBe("expired");
      expect((await t.run((ctx) => ctx.db.get("desktopRequests", s1.id)))?.state).toEqual({ kind: "locked" });

      const s2 = await t.mutation(api.auth.startDesktop, { publicKey: fakeBytes(294, 2) });
      await t.mutation(api.auth.takeDesktop, { id: s2.id, proof: s2.proof, cancel: true });
      expect((await t.run((ctx) => ctx.db.get("desktopRequests", s2.id)))?.state).toEqual({ kind: "cancelled" });

      const s3 = await t.mutation(api.auth.startDesktop, { publicKey: fakeBytes(294, 3) });
      await advanceTime(t, DESKTOP_REQUEST_LIFETIME_MS + 1_000);
      expect((await t.run((ctx) => ctx.db.get("desktopRequests", s3.id)))?.state).toEqual({ kind: "expired" });
    });
  });

  describe("notifications security and revocation", () => {
    const prevEnabled = features.notificationsEnabled;
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
      vi.useFakeTimers();
      features.notificationsEnabled = true;
    });
    afterEach(() => {
      vi.useRealTimers();
      features.notificationsEnabled = prevEnabled;
      globalThis.fetch = originalFetch;
    });

    test("blocks arbitrary web push endpoints and cancels scheduled pushes on session revocation", async () => {
      const t = setupTest();
      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const session = await createSession(t, userId);
      const authed = t.withIdentity(sessionIdentity(session));

      await expect(
        authed.mutation(api.notifications.register, {
          installation: "a".repeat(48),
          endpoint: {
            platform: "web",
            endpoint: "https://attacker.example/push",
            keys: {
              p256dh: "B".repeat(87),
              auth: "A".repeat(22),
            },
          },
        }),
      ).rejects.toThrow("Unsupported Web Push subscription");

      let calls = 0;
      globalThis.fetch = (async (url) => {
        if (String(url) === relayUrl) calls += 1;
        return Response.json({ status: "accepted", code: "fcm", providerId: "ok" });
      }) as typeof fetch;

      await authed.mutation(api.notifications.register, {
        installation: "c".repeat(48),
        endpoint: { platform: "android", token: "token".repeat(24) },
      });
      await t.mutation(internal.notifications.send, {
        to: { userId },
        content: { title: "Hi", body: "Msg" },
        dedupeKey: "session-revoke-1",
        sendAt: Date.now() + 5_000,
      });
      await t.mutation(components.auth.public.signOut, { refreshToken: session.refreshToken });
      await advanceTime(t, 6_000);
      expect(calls).toBe(0);

      const summary = await t.query(internal.notifications.insights, {});
      expect(summary.sampledNotifications).toBe(1);
      expect(summary.deliveries.failed).toBe(1);
      expect(summary.failureCodes).toEqual([{ code: "signed_out", count: 1 }]);
    });
  });
});
