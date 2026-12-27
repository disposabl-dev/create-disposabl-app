import { registerCore, sessionIdentity } from "@convex-dev/auth/test";
import { advanceTime, register } from "@convex-dev/state-machines/test";
import { verifyFeedbackJwt } from "@disposabl/kit/server/feedback";
import { relayUrl } from "@disposabl/kit/server/notifications/schema";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, components, internal } from "../convex/_generated/api";
import { features } from "../convex/features";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");
const installation = "a".repeat(48);
const endpoint = { platform: "android" as const, token: "token".repeat(24) };
const content = {
  title: "Ready",
  body: "Open your build",
  image: "https://example.org/test.png",
  url: "/build/123",
};
const enabled = features.notificationsEnabled;
const original = globalThis.fetch;
const cloud = process.env.CONVEX_CLOUD_URL;
beforeEach(() => {
  vi.useFakeTimers();
  globalThis.fetch = (async () => {
    throw Error("Unexpected external request");
  }) as typeof fetch;
  features.notificationsEnabled = true;
  process.env.CONVEX_CLOUD_URL = "https://example.convex.cloud";
});
afterEach(() => {
  vi.useRealTimers();
  features.notificationsEnabled = enabled;
  globalThis.fetch = original;
  if (cloud === undefined) delete process.env.CONVEX_CLOUD_URL;
  else process.env.CONVEX_CLOUD_URL = cloud;
});
async function setup() {
  const t = convexTest(schema, modules);
  register(t);
  const deviceId = await t.mutation(api.notifications.register, {
    installation,
    endpoint,
  });
  const message = {
    to: { deviceId },
    content,
    dedupeKey: "build-123",
    sendAt: Date.now() + 5000,
  };
  const rows = () =>
    t.run((ctx) => ctx.db.query("notificationDeliveries").collect());
  return { t, message, rows };
}
test("a scheduled rich push signs the body, retries once and rejects stale completion", async () => {
  const { t, message, rows } = await setup();
  const seen: { token: string; body: string }[] = [];
  globalThis.fetch = (async (url, init) => {
    if (String(url) !== relayUrl) throw Error("wrong relay");
    seen.push({
      token: new Headers(init?.headers).get("authorization")!.slice(7),
      body: String(init?.body),
    });
    return seen.length === 1
      ? new Response(null, { status: 503 })
      : Response.json({
          status: "accepted",
          code: "fcm",
          providerId: "receipt",
        });
  }) as typeof fetch;
  const id = await t.mutation(internal.notifications.send, message);
  expect(await t.mutation(internal.notifications.send, message)).toBe(id);
  expect(await t.query(api.notifications.inbox, { installation })).toEqual([]);
  expect(await rows()).toHaveLength(1);
  await advanceTime(t, 6000);
  expect(seen).toHaveLength(1);
  expect(
    (
      await verifyFeedbackJwt(seen[0].token, {
        issuer: "https://example.convex.cloud",
        expectedAudiences: [relayUrl],
        rawBody: seen[0].body,
        jwks: await t.jwks(),
      })
    ).reportId,
  ).toBe((await rows())[0]._id);
  expect(JSON.parse(seen[0].body).content).toEqual(content);
  expect((await rows())[0].state).toMatchObject({ kind: "queued", attempt: 1 });
  await advanceTime(t, 6000);
  expect(seen).toHaveLength(2);
  const row = (await rows())[0];
  expect(row.state).toMatchObject({
    kind: "accepted",
    attempt: 2,
    providerId: "receipt",
  });
  await t.mutation(internal.notifications.finish, {
    id: row._id,
    attempt: 1,
    result: { status: "expired", code: "UNREGISTERED" },
  });
  expect(
    await t.run((ctx) =>
      ctx.db.get("notificationDevices", message.to.deviceId),
    ),
  ).not.toBeNull();
  expect(
    await t.query(api.notifications.inbox, { installation: "b".repeat(48) }),
  ).toEqual([]);
  expect((await t.query(api.notifications.inbox, { installation }))[0].id).toBe(
    id,
  );
});
for (const reason of ["cancelled", "opted_out", "signed_out", "ttl_expired"])
  test("rechecks " + reason + " before dispatch", async () => {
    const { t, message, rows } = await setup();
    const id = await t.mutation(internal.notifications.send, {
      ...message,
      sendAt: reason === "ttl_expired" ? Date.now() - 5000 : message.sendAt,
      ttlSeconds: reason === "ttl_expired" ? 1 : 600,
    });
    if (reason === "cancelled")
      await t.mutation(internal.notifications.cancel, { notificationId: id });
    if (reason === "opted_out")
      await t.mutation(api.notifications.preference, {
        installation,
        category: "default",
        enabled: false,
      });
    if (reason === "signed_out")
      await t.mutation(api.notifications.unregister, { installation });
    await advanceTime(t, 9000);
    expect((await rows())[0].state).toMatchObject({
      kind: "failed",
      code: reason,
    });
  });

test("expired tokens are removed and never reused", async () => {
  const { t, message, rows } = await setup();
  globalThis.fetch = (async () =>
    Response.json({ status: "expired", code: "UNREGISTERED" })) as typeof fetch;
  await t.mutation(internal.notifications.send, message);
  await advanceTime(t, 6000);
  expect((await rows())[0].state).toMatchObject({
    kind: "failed",
    code: "UNREGISTERED",
  });
  expect(await t.query(api.notifications.registered, { installation })).toBe(
    false,
  );
});

test("Web Push keys are stable and clients cannot register arbitrary URLs", async () => {
  const { t } = await setup();
  const key = await t.action(api.pushWorker.webKey, {});
  expect(key.length).toBe(87);
  expect(await t.action(api.pushWorker.webKey, {})).toEqual(key);
  await expect(
    t.mutation(api.notifications.register, {
      installation,
      endpoint: {
        platform: "web",
        endpoint: "https://example.org",
        keys: { auth: "a".repeat(22), p256dh: key },
      },
    }),
  ).rejects.toThrow("Unsupported Web Push");
});

test("a rotated registration wins over an in-flight rejection", async () => {
  const { t, message } = await setup();
  globalThis.fetch = (async () => {
    await t.mutation(api.notifications.register, {
      installation,
      endpoint: { ...endpoint, token: "new".repeat(24) },
    });
    return Response.json({ status: "expired", code: "UNREGISTERED" });
  }) as typeof fetch;
  await t.mutation(internal.notifications.send, message);
  await advanceTime(t, 6000);
  expect(await t.query(api.notifications.registered, { installation })).toBe(
    true,
  );
});

test("permanent errors stop and interrupted requests exhaust a finite budget", async () => {
  const { t, message, rows } = await setup();
  let count = 0;
  globalThis.fetch = (async () => {
    count++;
    throw Error("connection lost");
  }) as typeof fetch;
  await t.mutation(internal.notifications.send, message);
  await advanceTime(t, 300000);
  expect(count).toBe(6);
  expect((await rows())[0].state).toMatchObject({
    kind: "failed",
    code: "transport_error",
    attempt: 6,
  });
});
test("a token refresh cannot re-enable a removed subscription", async () => {
  const { t } = await setup();
  await t.mutation(api.notifications.unregister, { installation });
  await expect(
    t.mutation(api.notifications.register, {
      installation,
      endpoint,
      refreshOnly: true,
    }),
  ).rejects.toThrow("Subscription changed");
  expect(await t.query(api.notifications.registered, { installation })).toBe(
    false,
  );
});

test("revoking a real session stops a scheduled user notification", async () => {
  const { t, message, rows } = await setup();
  registerCore(t);
  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  const session = await t.mutation(
    components.auth.public._internal_dangerous_signIn,
    {
      userId,
      componentPath: "authPassword",
      claims: { method: "usernamePassword", profile: {} },
      accessTokenTtlSeconds: 1800,
      refreshInactivityTimeoutSeconds: 86400,
      sessionMaxLifetimeSeconds: 86400,
    },
  );
  const identity = sessionIdentity(session);
  const user = t.withIdentity(identity);
  await user.mutation(api.notifications.register, { installation, endpoint });
  expect(await user.query(api.notifications.registered, { installation })).toBe(
    true,
  );
  for (let i = 0; i < 32; i++) {
    vi.advanceTimersByTime(1);
    await user.mutation(api.notifications.register, {
      installation: installation + i,
      endpoint: { ...endpoint, token: endpoint.token + i },
    });
  }
  expect(await user.query(api.notifications.registered, { installation })).toBe(
    false,
  );
  expect(
    (await t.run((ctx) => ctx.db.query("notificationDevices").collect()))
      .length,
  ).toBe(32);
  await t.mutation(internal.notifications.send, { ...message, to: { userId } });
  globalThis.fetch = (async () =>
    Response.json({ status: "accepted", code: "fcm" })) as typeof fetch;
  await advanceTime(t, 6000);
  expect((await rows())[0].state.kind).toBe("accepted");
  await t.mutation(internal.notifications.send, {
    ...message,
    dedupeKey: "post-revocation",
    sendAt: Date.now() + 5000,
    to: { userId },
  });
  await t.mutation(components.auth.public.revokeSessions, {
    sessionIds: [identity.subject],
  });
  await advanceTime(t, 6000);
  expect((await rows()).at(-1)!.state).toMatchObject({
    kind: "failed",
    code: "signed_out",
  });
});

test("sendMany honors the platforms filter", async () => {
  const { t, rows } = await setup();
  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  await t.run(async (ctx) => {
    await ctx.db.insert("notificationDevices", {
      owner: userId,
      installation: "inst-android",
      fingerprint: "fp-android",
      endpoint: { platform: "android", token: "a".repeat(64) },
      updatedAt: Date.now(),
    });
    await ctx.db.insert("notificationDevices", {
      owner: userId,
      installation: "inst-ios",
      fingerprint: "fp-ios",
      endpoint: {
        platform: "ios",
        environment: "production",
        token: "b".repeat(64),
      },
      updatedAt: Date.now(),
    });
  });
  const ids = await t.mutation(internal.notifications.sendMany, {
    users: [userId],
    dedupeKey: "ios-only",
    content,
    platforms: ["ios"],
  });
  expect(ids).toHaveLength(1);
  const deliveries = await rows();
  expect(deliveries).toHaveLength(1);
  const targetDevice = await t.run((ctx) =>
    ctx.db.get("notificationDevices", deliveries[0].deviceId),
  );
  expect(targetDevice?.endpoint.platform).toBe("ios");
});
