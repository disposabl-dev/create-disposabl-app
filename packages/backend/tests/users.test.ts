import { registerAppleOauth } from "@convex-dev/auth/components/apple/test";
import { registerGoogleOauth } from "@convex-dev/auth/components/google/test";
import { registerPassword } from "@convex-dev/auth/components/password/test";
import { registerUsername } from "@convex-dev/auth/components/username/test";
import { registerCore, sessionIdentity } from "@convex-dev/auth/test";
import { register as registerMcp } from "@convex-dev/mcp/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import filesSchema from "@disposabl/kit/server/files/schema.js";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, components, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { authenticationEnabled } from "../convex/features";
import schema from "../convex/schema";

process.env.CONVEX_CLOUD_URL ??= "https://example.convex.cloud";

const modules = import.meta.glob("../convex/**/*.{ts,js}");
const filesModules = import.meta.glob([
  "../node_modules/@disposabl/kit/server/files/*.ts",
  "../node_modules/@disposabl/kit/server/files/_generated/*.ts",
]);

const DEFAULT_TTL = {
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
    ...DEFAULT_TTL,
  });
}

describe.runIf(authenticationEnabled)("GDPR account deletion (users.deleteAccount / purgeAccount)", () => {
  test("rejects unauthenticated deleteAccount calls", async () => {
    const t = setupTest();
    await expect(t.mutation(api.users.deleteAccount, {})).rejects.toThrow("Sign in required");
  });

  test("revokes sessions, releases username, deletes files, MCP grants, desktop approvals, and user doc while isolating other users", async () => {
    const t = setupTest();

    const aliceUserId = await t.run((ctx) => ctx.db.insert("users", {}));
    const aliceSet = await t.mutation(components.authUsername.public.setUsername, {
      userId: aliceUserId,
      username: "alice",
    });
    expect(aliceSet.success).toBe(true);
    const aliceSession1 = await createSession(t, aliceUserId);
    const aliceSession2 = await createSession(t, aliceUserId);
    const alice = t.withIdentity(sessionIdentity(aliceSession1));

    // Create a second user Bob who must remain untouched
    const bobUserId = await t.run((ctx) => ctx.db.insert("users", {}));
    const bobSet = await t.mutation(components.authUsername.public.setUsername, {
      userId: bobUserId,
      username: "bob",
    });
    expect(bobSet.success).toBe(true);
    const bobSession = await createSession(t, bobUserId);
    const bob = t.withIdentity(sessionIdentity(bobSession));

    // Seed MCP API key grants, a file upload, and an approved desktop sign-in request
    await t.mutation(components.mcp.grants.createApiKey, {
      userId: aliceUserId,
      name: "Alice CLI",
      hash: "alice_hash_1",
      resource: "https://example.convex.site",
      scopes: ["read"],
    });
    await t.mutation(components.mcp.grants.createApiKey, {
      userId: bobUserId,
      name: "Bob CLI",
      hash: "bob_hash_1",
      resource: "https://example.convex.site",
      scopes: ["read"],
    });
    const upload = await alice.mutation(api.files.generateUploadUrl, { contentType: "text/plain" });
    const aliceStorageId = await t.runInComponent("files", async (ctx) =>
      ctx.storage.store(new Blob(["alice-private-file"], { type: upload.contentType })),
    );
    await alice.action(api.files.getFile, { fileId: upload.fileId, storageId: aliceStorageId });
    const bobUpload = await bob.mutation(api.files.generateUploadUrl, { contentType: "text/plain" });
    const bobStorageId = await t.runInComponent("files", async (ctx) =>
      ctx.storage.store(new Blob(["bob-private-file"], { type: bobUpload.contentType })),
    );
    await bob.action(api.files.getFile, { fileId: bobUpload.fileId, storageId: bobStorageId });

    // Confirm Alice's file is readable before deletion
    const aliceFileBefore = await t.query(components.files.lib.fileInfo, {
      userId: aliceUserId,
      fileId: upload.fileId,
    });
    expect(aliceFileBefore.contentType).toBe("text/plain");
    await t.run(async (ctx) => {
      await ctx.db.insert("desktopRequests", {
        publicKey: new Uint8Array([1, 2, 3]).buffer,
        proofHash: "proof_alice",
        codeHash: "code_alice",
        state: {
          kind: "approved",
          userId: aliceUserId,
          sealed: new Uint8Array([4, 5, 6]).buffer,
          expiresAt: Date.now() + 60_000,
        },
      });
    });

    expect(await alice.query(api.auth.isAuthenticated, {})).toBe(true);

    await t.runInComponent("authPassword", async (ctx) => {
      for (const userId of [aliceUserId, bobUserId]) {
        await ctx.db.insert("passwords", { userId, passwordHashPHC: "fixture" });
      }
    });
    const aliceToken = await t.mutation(internal.payments.storeAccount, { userId: aliceUserId });
    const bobToken = await t.mutation(internal.payments.storeAccount, { userId: bobUserId });
    expect(await t.mutation(internal.payments.storeAccount, { userId: aliceUserId })).toBe(aliceToken);
    expect(await t.query(internal.payments.owner, { token: aliceToken })).toBe(aliceUserId);
    expect(await t.query(internal.payments.owner, { token: aliceToken.toUpperCase() })).toBe(aliceUserId);
    expect(await t.query(internal.payments.owner, { token: "   " })).toBeNull();

    // Delete Alice's account via the public authenticated mutation
    expect(await alice.mutation(api.users.deleteAccount, {})).toBeNull();

    expect(await t.query(internal.payments.owner, { token: aliceToken })).toBeNull();
    expect(await t.query(internal.payments.owner, { token: bobToken })).toBe(bobUserId);
    expect((await t.run((ctx) => ctx.db.get("users", bobUserId)))?.storeToken).toBe(bobToken);
    await expect(t.mutation(internal.payments.storeAccount, { userId: aliceUserId })).rejects.toThrow("Account unavailable");

    const credentials = await t.runInComponent("authPassword", (ctx) => ctx.db.query("passwords").collect());
    expect(credentials.map((row) => row.userId)).toEqual([bobUserId]);

    // All of Alice's sessions are revoked and refresh tokens are invalid
    expect(await alice.query(api.auth.isAuthenticated, {})).toBe(false);
    expect(
      await t.mutation(api.auth.refreshSession, { refreshToken: aliceSession1.refreshToken }),
    ).toEqual({ kind: "noSession" });
    expect(
      await t.mutation(api.auth.refreshSession, { refreshToken: aliceSession2.refreshToken }),
    ).toEqual({ kind: "noSession" });

    // User doc, desktop approval, username, files, and MCP grants are erased
    expect(await t.run((ctx) => ctx.db.get("users", aliceUserId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("desktopRequests").collect())).toHaveLength(0);
    expect(
      await t.query(components.authUsername.public.getUsername, { userId: aliceUserId }),
    ).toBeNull();
    expect(await t.query(components.mcp.grants.list, { userId: aliceUserId })).toHaveLength(0);
    await expect(
      t.query(components.files.lib.fileInfo, { userId: aliceUserId, fileId: upload.fileId }),
    ).rejects.toThrow();

    // Username "alice" can be claimed by a fresh account
    const newAliceUserId = await t.run((ctx) => ctx.db.insert("users", {}));
    const reclaimed = await t.mutation(components.authUsername.public.setUsername, {
      userId: newAliceUserId,
      username: "alice",
    });
    expect(reclaimed.success).toBe(true);

    // Bob is completely untouched (including his uploaded file)
    expect(await bob.query(api.auth.isAuthenticated, {})).toBe(true);
    expect(await t.query(components.authUsername.public.getUsername, { userId: bobUserId })).toBe(
      "bob",
    );
    expect(await t.query(components.mcp.grants.list, { userId: bobUserId })).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.get("users", bobUserId))).not.toBeNull();
    const bobFileAfter = await t.query(components.files.lib.fileInfo, {
      userId: bobUserId,
      fileId: bobUpload.fileId,
    });
    expect(bobFileAfter.contentType).toBe("text/plain");

    // purgeAccount is idempotent when called again on an already-deleted user
    const secondPurge = await t.mutation(internal.users.purgeAccount, {
      userId: aliceUserId,
    });
    expect(secondPurge).toEqual({ deleted: true, revokedSessions: 0, revokedGrants: 0 });
  });
});
