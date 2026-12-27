import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { ConvexError } from "convex/values";
import { test, expect } from "bun:test";
import { transport as webTransport } from "../../../apps/app/lib/push.web";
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

test("web push service worker retains opens until acknowledged and deduplicates replays", async () => {
  const swPath = resolve(
    import.meta.dir,
    "../../../apps/app/public/notifications.web.js",
  );
  const swCode = readFileSync(swPath, "utf8");
  const origin = "https://app.example.test";
  const cacheData = new Map<string, Map<string, Response>>();
  const cachesMock = {
    async open(name: string) {
      let store = cacheData.get(name);
      if (!store) {
        store = new Map();
        cacheData.set(name, store);
      }
      return {
        async keys() {
          return Array.from(store!.keys()).map((url) => ({ url }));
        },
        async match(req: string | { url: string }) {
          const url = typeof req === "string" ? req : req.url;
          return store!.get(url)?.clone();
        },
        async put(req: string | { url: string }, res: Response) {
          const url = typeof req === "string" ? req : req.url;
          store!.set(url, res);
        },
        async delete(req: string | { url: string }) {
          const url = typeof req === "string" ? req : req.url;
          return store!.delete(url);
        },
      };
    },
  };

  const swListeners = new Map<string, Array<(event: any) => void>>();
  const pendingWaitUntils: Promise<unknown>[] = [];
  const flushWaitUntils = async () => {
    while (pendingWaitUntils.length) {
      const batch = pendingWaitUntils.splice(0);
      await Promise.all(batch);
    }
  };

  const pageListeners = new Set<(event: MessageEvent) => void>();
  let existingWindows: Array<{
    url: string;
    focus: () => Promise<any>;
    postMessage: (data: unknown) => void;
  }> = [];
  const openedWindows: string[] = [];
  const receiptRequests: string[] = [];
  const showCalls: string[] = [];
  let failShow = false;

  const deliverToPage = (data: unknown, source: unknown) => {
    const event = { data, source } as MessageEvent;
    for (const listener of Array.from(pageListeners)) listener(event);
  };

  const swTarget = {
    postMessage(data: unknown) {
      const handlers = swListeners.get("message") ?? [];
      for (const handler of handlers) {
        handler({
          data,
          source: {
            postMessage(reply: unknown) {
              deliverToPage(reply, swTarget);
            },
          },
          waitUntil(promise: Promise<unknown>) {
            pendingWaitUntils.push(Promise.resolve(promise));
          },
        });
      }
    },
  };

  const swGlobal: Record<string, unknown> = {
    URL,
    Response,
    AbortController,
    setTimeout,
    clearTimeout,
    crypto,
    Date,
    caches: cachesMock,
    fetch: async (url: URL | string) => {
      receiptRequests.push(String(url));
      return new Response(null, { status: 204 });
    },
    location: { origin },
    registration: {
      async showNotification(title: string) {
        showCalls.push(title);
        if (failShow) throw new Error("blocked");
      },
    },
    clients: {
      async matchAll() {
        return existingWindows;
      },
      async openWindow(url: string) {
        openedWindows.push(url);
        return null;
      },
    },
    skipWaiting: () => Promise.resolve(),
    addEventListener(type: string, fn: (event: any) => void) {
      const list = swListeners.get(type) ?? [];
      list.push(fn);
      swListeners.set(type, list);
    },
  };
  swGlobal.self = swGlobal;
  vm.runInNewContext(swCode, swGlobal, { filename: swPath });

  const dispatchSw = async (type: string, event: Record<string, unknown>) => {
    const handlers = swListeners.get(type) ?? [];
    for (const handler of handlers) {
      handler({
        ...event,
        waitUntil(promise: Promise<unknown>) {
          pendingWaitUntils.push(Promise.resolve(promise));
        },
      });
    }
    await flushWaitUntils();
  };

  const prevNavigator = globalThis.navigator;
  const prevLocation = globalThis.location;
  const prevServiceWorker = (globalThis as Record<string, unknown>).ServiceWorker;
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { origin },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      serviceWorker: {
        addEventListener(_type: string, fn: (event: MessageEvent) => void) {
          pageListeners.add(fn);
        },
        removeEventListener(_type: string, fn: (event: MessageEvent) => void) {
          pageListeners.delete(fn);
        },
        async getRegistration(scope: string) {
          if (scope !== "/_notifications/") return undefined;
          return {
            scope: `${origin}/_notifications/`,
            active: swTarget,
          };
        },
      },
    },
  });
  Object.defineProperty(globalThis, "ServiceWorker", {
    configurable: true,
    value: undefined,
  });

  try {
    const push = webTransport({
      key: async () => "",
      save: async () => {},
      remove: async () => {},
    });

    // 1. Existing tab still loading/restoring auth misses the direct postMessage;
    //    the queued open survives until the page mounts push.listen() and acks it.
    let closed = false;
    const focusedWindow = {
      url: `${origin}/chat/1`,
      async focus() {
        return focusedWindow;
      },
      postMessage(data: unknown) {
        deliverToPage(data, swTarget);
      },
    };
    existingWindows = [focusedWindow];
    await dispatchSw("notificationclick", {
      action: "",
      notification: {
        close() {
          closed = true;
        },
        data: {
          url: "/chat/1",
          notificationId: "notif-loading",
          deliveryId: "del-loading",
        },
      },
    });
    expect(closed).toBe(true);
    expect(openedWindows).toEqual([]);
    expect(cacheData.get("disposabl-push-opens")?.size).toBe(1);

    const opens: Array<{ id: unknown; action: string; deliveryId?: unknown }> =
      [];
    const stop1 = push.listen(
      (id, _path, action, deliveryId) => opens.push({ id, action, deliveryId }),
      () => {},
    );
    await new Promise((r) => setTimeout(r, 0));
    await flushWaitUntils();
    expect(opens).toEqual([
      { id: "notif-loading", action: "", deliveryId: "del-loading" },
    ]);
    expect(cacheData.get("disposabl-push-opens")?.size).toBe(0);

    // 2. Existing tab already listening receives direct push-open, acks it,
    //    and deduplicates a concurrent replay with the same nonce.
    let capturedNonce = "";
    const origPost = focusedWindow.postMessage;
    focusedWindow.postMessage = (data: unknown) => {
      capturedNonce = (data as { nonce?: string }).nonce ?? "";
      origPost(data);
    };
    await dispatchSw("notificationclick", {
      action: "0",
      notification: {
        close() {},
        data: {
          url: "/chat/1",
          notificationId: "notif-live",
          deliveryId: "del-live",
          actions: [{ title: "Reply", url: "/chat/1" }],
        },
      },
    });
    await new Promise((r) => setTimeout(r, 0));
    await flushWaitUntils();
    expect(capturedNonce).not.toBe("");
    deliverToPage(
      {
        type: "push-open",
        nonce: capturedNonce,
        id: "notif-live",
        deliveryId: "del-live",
        action: "0",
      },
      swTarget,
    );
    await flushWaitUntils();
    expect(opens).toEqual([
      { id: "notif-loading", action: "", deliveryId: "del-loading" },
      { id: "notif-live", action: "0", deliveryId: "del-live" },
    ]);
    expect(cacheData.get("disposabl-push-opens")?.size).toBe(0);
    stop1();

    // 3. Cold open queues pending open and delivers it once the new tab sends push-ready.
    existingWindows = [];
    await dispatchSw("notificationclick", {
      action: "",
      notification: {
        close() {},
        data: {
          url: "/chat/2",
          notificationId: "notif-cold",
          deliveryId: "del-cold",
        },
      },
    });
    expect(openedWindows).toEqual([`${origin}/chat/2`]);
    expect(cacheData.get("disposabl-push-opens")?.size).toBe(1);
    const stop2 = push.listen(
      (id, _path, action, deliveryId) => opens.push({ id, action, deliveryId }),
      () => {},
    );
    await new Promise((r) => setTimeout(r, 0));
    await flushWaitUntils();
    expect(opens.at(-1)).toEqual({
      id: "notif-cold",
      action: "",
      deliveryId: "del-cold",
    });
    expect(cacheData.get("disposabl-push-opens")?.size).toBe(0);
    stop2();

    // 4. Push event awaits showNotification before posting delivery receipt, and skips receipt on error.
    await dispatchSw("push", {
      data: {
        json: () => ({
          title: "Delivered",
          body: "Ping",
          notificationId: "n1",
          deliveryId: "d1",
          receiptToken: "tok_1234567890abcdef",
        }),
      },
    });
    expect(showCalls).toEqual(["Delivered"]);
    expect(receiptRequests).toEqual([`${origin}/notifications/receipt`]);

    failShow = true;
    await expect(
      dispatchSw("push", {
        data: {
          json: () => ({
            title: "Blocked",
            body: "Ping",
            notificationId: "n2",
            deliveryId: "d2",
            receiptToken: "tok_1234567890abcdef",
          }),
        },
      }),
    ).rejects.toThrow("blocked");
    expect(receiptRequests).toEqual([`${origin}/notifications/receipt`]);
  } finally {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: prevNavigator,
    });
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: prevLocation,
    });
    Object.defineProperty(globalThis, "ServiceWorker", {
      configurable: true,
      value: prevServiceWorker,
    });
  }
});
