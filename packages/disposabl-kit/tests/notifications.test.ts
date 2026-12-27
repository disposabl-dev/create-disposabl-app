import { ConvexError } from "convex/values";
import { test, expect } from "bun:test";
import {
  validateContent,
  validateEndpoint,
  validateReceipt,
  payload,
  classify,
} from "../server/notifications/message";
import { sendNative } from "../server/notifications/native";
import { deliver } from "../server/notifications/transport";
import { detectNativeChanges } from "../scripts/plan-release";
import { resolveApp } from "../one";

const c = {
  title: "Hello",
  body: "A new message",
  image: "https://example.org/1.jpg",
  url: "/chat/1",
  badge: 2,
  sound: "default",
  data: { id: "1" },
};
const android = { platform: "android" as const, token: "test".repeat(10) };
test("rich alerts retain image and tap data across providers", () => {
  const ios = JSON.parse(
    payload(
      "abc",
      c,
      { platform: "ios", environment: "production", token: "ab".repeat(32) },
      30,
    ),
  );
  expect(ios).toMatchObject({
    ...{ url: c.url, image: c.image },
    aps: {
      "mutable-content": 1,
      alert: { title: c.title, body: c.body },
      badge: 2,
    },
  });
  const fcm = JSON.parse(payload("abc", c, android, 30)).message;
  expect(fcm.notification.image).toBe(c.image);
  expect(fcm.android.ttl).toBe("30s");
  expect(fcm.data.url).toBe("/chat/1");
  expect(
    Object.values(fcm.data).every((value) => typeof value === "string"),
  ).toBe(true);
  const web = JSON.parse(
    payload(
      "abc",
      c,
      { platform: "web", endpoint: "", keys: { auth: "", p256dh: "" } },
      30,
    ),
  );
  expect(web).toMatchObject({
    image: c.image,
    notificationId: "abc",
    url: c.url,
  });

  // Receipt fields set iOS mutable-content even without an image and carry deliveryId across platforms.
  const iosNoImage = JSON.parse(
    payload(
      "abc",
      { title: "Ping", body: "Hello" },
      { platform: "ios", environment: "production", token: "ab".repeat(32) },
      30,
      undefined,
      {
        deliveryId: "del-1",
        receiptToken: "tok_1234567890abcdef",
        receiptUrl: "https://app.convex.site/notifications/receipt",
      },
    ),
  );
  expect(iosNoImage).toMatchObject({
    deliveryId: "del-1",
    receiptToken: "tok_1234567890abcdef",
    receiptUrl: "https://app.convex.site/notifications/receipt",
    aps: { "mutable-content": 1 },
  });
  const fcmWithDelivery = JSON.parse(
    payload("abc", c, android, 30, "dev.mobile", { deliveryId: "del-2" }),
  ).message;
  expect(fcmWithDelivery.data.deliveryId).toBe("del-2");
  expect(() =>
    validateReceipt("bad", "https://app.convex.site/notifications/receipt"),
  ).toThrow(ConvexError);
  expect(() =>
    validateReceipt(
      "tok_1234567890abcdef",
      "https://app.convex.site/wrong-path",
    ),
  ).toThrow(ConvexError);
  expect(() =>
    validateReceipt(
      "tok_1234567890abcdef",
      "http://app.convex.site/notifications/receipt",
    ),
  ).toThrow(ConvexError);
});
test("rejects unsafe routes, oversized UTF-8 payloads and invalid media", () => {
  for (const url of [
    "//example.org",
    "/\\evil",
    "https://example.org",
    "javascript:alert(1)",
  ])
    expect(() => validateContent({ ...c, url })).toThrow();
  expect(() => validateContent({ ...c, body: "🏖".repeat(900) })).toThrow();
  expect(() =>
    validateContent({ ...c, image: "http://example.org" }),
  ).toThrow(ConvexError);
  expect(() =>
    validateContent({ ...c, image: "not a url" }),
  ).toThrow(ConvexError);
  expect(() =>
    validateEndpoint({
      platform: "web",
      endpoint: "not a url",
      keys: { auth: "a".repeat(22), p256dh: "b".repeat(87) },
    }),
  ).toThrow(ConvexError);
  expect(classify(429, "quota", "120")).toMatchObject({
    status: "retry",
    retryAfterMs: 120000,
  });
  expect(classify(403, "invalid_credentials").status).toBe("failed");
  expect(classify(410, "Unregistered").status).toBe("expired");
});

test("malformed direct self-hosted credentials fail cleanly without retrying", async () => {
  const opts = {
    bundleId: "dev.example",
    packageName: "dev.example",
    origin: "https://example.convex.site",
    webKeys: async () => null,
    sign: async () => "unused",
  };
  const apnsOut = await deliver(
    {
      endpoint: { platform: "ios", environment: "production", token: "ab".repeat(32) },
      content: c,
      expiresAt: Date.now() + 60000,
      deliveryId: "d1",
      notificationId: "n1",
      attempt: 1,
    },
    {
      PUSH_APNS_TEAM_ID: "TEAM123456",
      PUSH_APNS_KEY_ID: "KEY1234567",
      PUSH_APNS_PRIVATE_KEY: "not-a-valid-pem",
      PUSH_APNS_ENVIRONMENT: "production",
    },
    opts,
  );
  expect(apnsOut).toEqual({ status: "failed", code: "invalid_apns_credentials" });
  const fcmOut = await deliver(
    {
      endpoint: android,
      content: c,
      expiresAt: Date.now() + 60000,
      deliveryId: "d2",
      notificationId: "n2",
      attempt: 1,
    },
    { PUSH_FCM_SERVICE_ACCOUNT: "{not-json" },
    opts,
  );
  expect(fcmOut).toEqual({ status: "failed", code: "invalid_fcm_credentials" });
});
test("FCM v1 targets the configured project and only retires confirmed unregistrations", async () => {
  const old = globalThis.fetch;
  const calls: string[] = [];
  try {
    globalThis.fetch = (async (url, init) => {
      calls.push(String(url));
      expect(
        JSON.parse(String(init?.body)).message.android.restricted_package_name,
      ).toBe("dev.mobile");
      expect(JSON.parse(String(init?.body)).message.token).toBe(android.token);
      return Response.json(
        { error: { details: [{ errorCode: "UNREGISTERED" }] } },
        { status: 404 },
      );
    }) as typeof fetch;
    const out = await sendNative(
      {
        endpoint: android,
        content: c,
        expiresAt: Date.now() + 60000,
        deliveryId: "123",
        notificationId: "xyz",
        attempt: 1,
      },
      {
        platform: "android",
        projectId: "mobile",
        packageName: "dev.mobile",
        accessToken: "token",
      },
    );
    expect(out.status).toBe("expired");
    expect(calls).toEqual([
      "https://fcm.googleapis.com/v1/projects/mobile/messages:send",
    ]);
  } finally {
    globalThis.fetch = old;
  }
});
test("enabling or disabling push requires iOS and Android builds", () => {
  const base = {
    name: "Test",
    scheme: "test",
    id: "dev.example",
    platforms: ["web", "ios", "android"],
    features: [] as string[],
  };
  const next = { ...base, features: ["notifications"] };
  for (const platform of ["ios", "android"] as const) {
    for (const [before, headProject] of [
      [base, next],
      [next, base],
    ]) {
      expect(
        detectNativeChanges({
          platform,
          changedFiles: ["disposabl.json"],
          headProject,
          baseManifestText: JSON.stringify(before),
        }),
      ).toContain("disposabl.json (features.notifications)");
    }
  }
  expect(resolveApp(next).options.native).toMatchObject({
    app: { notifications: { push: true } },
  });
});
