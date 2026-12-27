import { test, expect } from "bun:test";
import {
  validateContent,
  payload,
  classify,
} from "../server/notifications/message";
import { sendNative } from "../server/notifications/native";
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
  ).toThrow();
  expect(classify(429, "quota", "120")).toMatchObject({
    status: "retry",
    retryAfterMs: 120000,
  });
  expect(classify(403, "invalid_credentials").status).toBe("failed");
  expect(classify(410, "Unregistered").status).toBe("expired");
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
