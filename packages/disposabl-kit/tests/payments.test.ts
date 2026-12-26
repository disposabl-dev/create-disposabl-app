import { paymentsApi, storeWebhook } from "../server/payments/api";
import { describe, expect, it } from "bun:test";
import { creditsFromUsage, definePaymentsCatalog, isSubscription } from "../payments";
import { exposed } from "../server/lib/functions";
import { migrateStoreAccounts, owner as resolveStoreOwner, paymentTables, storeAccount } from "../server/payments/accounts";
import { autumnPlanId, billing } from "../server/payments/autumn";
import { autumnConfigured, autumnKey, storeReady } from "../server/payments/config";
import { applePurchase, googlePurchase, notification, verify, type StoreConfig } from "../server/payments/stores";

const catalog = definePaymentsCatalog({
  creditFeature: "app_credits",
  plans: [
    {
      id: "credits_500_monthly",
      kind: "subscription",
      name: "Lite",
      tagline: "750 credits every month",
      dollars: 5,
      credits: 750,
      autumnPlanId: "app_monthly",
      sandboxAutumnPlanId: "app_legacy_monthly",
    },
    {
      id: "app_factory",
      kind: "subscription",
      name: "Factory",
      tagline: "10,000 credits every month",
      dollars: 49,
      credits: 10_000,
    },
    {
      id: "app_factory_yearly",
      kind: "subscription",
      name: "Factory Annual",
      tagline: "10,000 credits every month · billed yearly",
      dollars: 468,
      credits: 10_000,
      interval: "year",
    },
  ],
  topups: [
    {
      id: "credits_500_topup",
      kind: "topup",
      name: "Credit Pack",
      tagline: "500 non-expiring credits",
      dollars: 5,
      credits: 500,
      autumnPlanId: "app_topup",
    },
  ],
});

const storeConfig: StoreConfig = {
  catalog,
  iosBundleId: "dev.example.mobile",
  androidApplicationId: "com.example.app",
};

const liveCatalog: Record<string, Record<string, unknown>> = {
  app_monthly: {
    id: "app_monthly",
    active: true,
    archived: false,
    add_on: false,
    price: { amount: 5, interval: "month" },
    items: [{ feature_id: "app_credits", included: 750, reset: { interval: "month" } }],
  },
  app_legacy_monthly: {
    id: "app_legacy_monthly",
    active: true,
    archived: false,
    add_on: false,
    price: { amount: 5, interval: "month" },
    items: [{ feature_id: "app_credits", included: 750, reset: { interval: "month" } }],
  },
  app_factory: {
    id: "app_factory",
    active: true,
    archived: false,
    add_on: false,
    price: { amount: 49, interval: "month" },
    items: [{ feature_id: "app_credits", included: 10_000, reset: { interval: "month" } }],
  },
  app_factory_yearly: {
    id: "app_factory_yearly",
    active: true,
    archived: false,
    add_on: false,
    price: { amount: 468, interval: "year" },
    items: [{ feature_id: "app_credits", included: 10_000, reset: { interval: "month" } }],
  },
  app_topup: {
    id: "app_topup",
    active: true,
    archived: false,
    add_on: true,
    price: null,
    items: [
      {
        feature_id: "app_credits",
        included: 0,
        reset: { interval: "one_off" },
        price: { amount: 5, interval: "one_off", billing_units: 500, billing_method: "prepaid" },
      },
    ],
  },
};

function mockAutumn(state: {
  subscriptions: Array<{ id: string; plan_id: string; status: string; past_due: boolean; expires_at: number | null }>;
  credits: number;
  calls?: Array<{ endpoint: string; body: Record<string, unknown> }>;
  failAttach?: (body: Record<string, unknown>) => boolean;
}) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const reqMethod = init?.method ?? (input instanceof Request ? input.method : "POST");
    const rawBody =
      init?.body !== undefined
        ? String(init.body)
        : input instanceof Request
          ? await input.clone().text()
          : "";
    const endpoint = reqUrl.replace("https://api.useautumn.com/v1/", "");
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    state.calls?.push({ endpoint, body });

    if (endpoint === "customers.get_or_create") {
      return Response.json({
        id: String(body.customer_id ?? "user_1"),
        created_at: Date.now(),
        env: "sandbox",
        name: null,
        email: null,
        fingerprint: null,
        metadata: {},
        send_email_receipts: false,
        billing_controls: {},
        licenses: [],
        subscriptions: state.subscriptions.map((s) => ({
          id: s.id,
          plan_id: s.plan_id,
          status: s.status,
          past_due: s.past_due,
          expires_at: s.expires_at,
          canceled_at: null,
          started_at: Date.now(),
          current_period_start: Date.now(),
          current_period_end: s.expires_at ?? Date.now() + 86_400_000,
          trial_ends_at: null,
          quantity: 1,
          auto_enable: true,
          add_on: false,
          default: false,
        })),
        purchases: [],
        balances: {
          app_credits: {
            feature_id: "app_credits",
            granted: state.credits,
            remaining: state.credits,
            usage: 0,
            unlimited: false,
            overage_allowed: false,
            max_purchase: null,
            next_reset_at: null,
            breakdown: [],
          },
        },
        flags: {},
      });
    }
    if (endpoint === "plans.get") {
      const plan = liveCatalog[String(body.plan_id)];
      if (!plan) return new Response(JSON.stringify({ message: "Not found" }), { status: 404 });
      const items = (plan.items as Array<Record<string, unknown>>).map((it) => ({
        unlimited: false,
        pooled: false,
        price: null,
        ...it,
        ...(it.price && typeof it.price === "object"
          ? { price: { max_purchase: null, ...(it.price as Record<string, unknown>) } }
          : {}),
      }));
      return Response.json({
        name: String(plan.id),
        description: null,
        group: null,
        version: 1,
        default: false,
        auto_enable: false,
        env: "sandbox",
        created_at: Date.now(),
        free_trial: null,
        config: {},
        metadata: {},
        ...plan,
        items,
      });
    }
    if (endpoint === "billing.attach") {
      if (state.failAttach?.(body)) {
        return new Response(JSON.stringify({ message: "Simulated attach failure" }), { status: 500 });
      }
      if (body.redirect_mode === "always") {
        return Response.json({
          customer_id: String(body.customer_id ?? "user_1"),
          payment_url: "https://checkout.stripe.com/pay/cs_test_123",
        });
      }
      const planId = String(body.plan_id);
      if (planId === "app_topup") {
        state.credits += 500;
      } else {
        state.subscriptions.push({
          id: String(body.subscription_id ?? "web_sub"),
          plan_id: planId,
          status: "active",
          past_due: false,
          expires_at: typeof body.ends_at === "number" ? body.ends_at : null,
        });
        if (!(body.carry_over_balances as { enabled?: boolean } | undefined)?.enabled) {
          state.credits += planId === "app_factory" ? 10_000 : 750;
        }
      }
      return Response.json({ customer_id: String(body.customer_id ?? "user_1") });
    }
    if (endpoint === "billing.update") {
      state.subscriptions = state.subscriptions.filter((s) => s.id !== body.subscription_id);
      return Response.json({ customer_id: String(body.customer_id ?? "user_1") });
    }
    if (endpoint === "billing.open_customer_portal") {
      return Response.json({
        customer_id: String(body.customer_id ?? "user_1"),
        url: "https://billing.stripe.com/p/session/test",
      });
    }
    if (endpoint === "balances.check") {
      const req = Number(body.required_balance ?? 1);
      return Response.json({
        allowed: state.credits >= req,
        customer_id: String(body.customer_id ?? "user_1"),
        entity_id: null,
        required_balance: req,
        balance: {
          feature_id: "app_credits",
          granted: state.credits,
          remaining: state.credits,
          usage: 0,
          unlimited: false,
          overage_allowed: false,
          max_purchase: null,
          next_reset_at: null,
          breakdown: [],
        },
        flag: null,
      });
    }
    if (endpoint === "balances.track" || endpoint === "track") {
      state.credits = Math.max(0, state.credits - Number(body.value ?? 0));
      return Response.json({
        customer_id: String(body.customer_id ?? "user_1"),
        entity_id: null,
        value: Number(body.value ?? 0),
        balance: {
          feature_id: "app_credits",
          granted: state.credits,
          remaining: state.credits,
          usage: 0,
          unlimited: false,
          overage_allowed: false,
          max_purchase: null,
          next_reset_at: null,
          breakdown: [],
        },
      });
    }
    return new Response(`Unhandled ${reqMethod} ${endpoint}`, { status: 500 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

describe("Configurable billing catalog and Autumn billing client", () => {
  it("resolves plans, topups, annual intervals, sandbox overrides, and usage credits cleanly", () => {
    expect(catalog.plans).toHaveLength(3);
    expect(catalog.topups).toHaveLength(1);
    expect(catalog.products).toHaveLength(4);

    const lite = catalog.productFor("credits_500_monthly")!;
    expect(isSubscription(lite)).toBe(true);
    expect(autumnPlanId(lite, false)).toBe("app_monthly");
    expect(autumnPlanId(lite, true)).toBe("app_legacy_monthly");

    const factory = catalog.productFor("app_factory")!;
    expect(autumnPlanId(factory, false)).toBe("app_factory");

    const topup = catalog.productFor("credits_500_topup")!;
    expect(isSubscription(topup)).toBe(false);
    expect(autumnPlanId(topup, false)).toBe("app_topup");

    expect(creditsFromUsage({})).toBe(0);
    expect(creditsFromUsage({ costUsd: 0.01 })).toBe(1);
    expect(creditsFromUsage({ costUsd: 0.125 })).toBe(13);
    expect(creditsFromUsage({ inputTokens: 100_000, cachedInputTokens: 50_000, outputTokens: 10_000 })).toBe(15);
  });

  it("supports top-ups, subscriptions, upgrades, and idempotent credit tracking", async () => {
    const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
    const state = { subscriptions: [], credits: 0, calls };
    const restore = mockAutumn(state);
    try {
      const customer = billing("am_sk_live_testkey", "user_1", { catalog });
      const topupUrl = await customer.checkout("credits_500_topup", "https://example.com");
      expect(topupUrl).toStartWith("https://");

      const yearlyUrl = await customer.checkout("app_factory_yearly", "https://example.com");
      expect(yearlyUrl).toStartWith("https://");

      await customer.sync({
        store: "apple",
        account: "acct-uuid",
        product: catalog.productFor("credits_500_topup")!,
        order: "tx_topup_1",
        revoked: false,
      });
      expect(state.credits).toBe(500);

      const expires = Date.now() + 30 * 86_400_000;
      await customer.sync({
        store: "apple",
        account: "acct-uuid",
        product: catalog.productFor("credits_500_monthly")!,
        order: "tx_sub_1",
        expires,
        revoked: false,
      });
      expect(state.credits).toBe(1250);

      await customer.sync({
        store: "apple",
        account: "acct-uuid",
        product: catalog.productFor("app_factory")!,
        order: "tx_sub_2",
        expires: expires + 86_400_000,
        revoked: false,
      });
      expect(state.credits).toBe(11_250);

      await customer.trackCredits(25, {
        idempotencyKey: "thread1:1:s0",
        properties: { kind: "ai", description: "AI usage (test-model)" },
      });
      expect(state.credits).toBe(11_225);
      const trackCall = calls.find((c) => c.endpoint === "balances.track");
      expect(trackCall?.body.idempotency_key).toBe("thread1:1:s0");
      expect(trackCall?.body.overage_behavior).toBe("cap");

      await customer.trackCredits(0.25, {
        idempotencyKey: "thread1:1:s1",
        properties: { kind: "ai" },
      });
      expect(state.credits).toBe(11_224.75);

      const check = await customer.checkCredits(0.01);
      expect(check.allowed).toBe(true);
      expect(check.balance).toBe(11_224.75);
    } finally {
      restore();
    }
  });

  it("maps sandbox fallback Autumn plan IDs back to catalog product IDs", async () => {
    const state = {
      subscriptions: [
        {
          id: "apple_123",
          plan_id: "app_monthly",
          status: "active",
          past_due: false,
          expires_at: Date.now() + 86_400_000,
        },
      ],
      credits: 750,
    };
    const restore = mockAutumn(state);
    try {
      const customer = billing("am_sk_test_sandboxkey", "user_sbx", { catalog });
      const current = await customer.status({});
      expect(current.sandbox).toBe(true);
      expect(current.plan).toBe("credits_500_monthly");
      expect(current.source).toBe("apple");
      expect(current.credits).toBe(750);
    } finally {
      restore();
    }
  });

  it("updates subscription end date when expiry changes on the same store order without double-granting credits", async () => {
    const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
    const initialExpiry = Date.now() + 7 * 86_400_000;
    const extendedExpiry = initialExpiry + 14 * 86_400_000;
    const state = { subscriptions: [] as Array<{ id: string; plan_id: string; status: string; past_due: boolean; expires_at: number | null }>, credits: 0, calls };
    const restore = mockAutumn(state);
    try {
      const customer = billing("am_sk_live_testkey", "user_defer", { catalog });
      const product = catalog.productFor("credits_500_monthly")!;
      await customer.sync({
        store: "google",
        account: "acct-uuid",
        product,
        order: "GPA.DEFER.1",
        expires: initialExpiry,
        revoked: false,
      });
      expect(state.credits).toBe(750);
      expect(state.subscriptions[0]?.expires_at).toBe(initialExpiry);

      await customer.sync({
        store: "google",
        account: "acct-uuid",
        product,
        order: "GPA.DEFER.1",
        expires: extendedExpiry,
        revoked: false,
      });
      expect(state.credits).toBe(750);
      expect(state.subscriptions).toHaveLength(1);
      expect(state.subscriptions[0]?.id).toBe("google_GPA.DEFER.1");
      expect(state.subscriptions[0]?.expires_at).toBe(extendedExpiry);
      const lastAttach = calls.filter((c) => c.endpoint === "billing.attach").at(-1);
      expect(lastAttach?.body.carry_over_balances).toEqual({ enabled: true });
      expect(lastAttach?.body.carry_over_usages).toEqual({ enabled: true });
    } finally {
      restore();
    }
  });

  it("restores the previous subscription if replacement attach fails during upgrade", async () => {
    const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
    const initialExpiry = Date.now() + 10 * 86_400_000;
    const state = {
      subscriptions: [
        {
          id: "apple_tx_old",
          plan_id: "app_monthly",
          status: "active",
          past_due: false,
          expires_at: initialExpiry,
        },
      ],
      credits: 750,
      calls,
      failAttach: (body: Record<string, unknown>) => body.subscription_id === "apple_tx_new",
    };
    const restore = mockAutumn(state);
    try {
      const customer = billing("am_sk_live_testkey", "user_upgrade_fail", { catalog });
      await expect(
        customer.sync({
          store: "apple",
          account: "acct-uuid",
          product: catalog.productFor("app_factory")!,
          order: "tx_new",
          expires: initialExpiry + 30 * 86_400_000,
          revoked: false,
        }),
      ).rejects.toThrow("Simulated attach failure");

      expect(state.subscriptions).toHaveLength(1);
      expect(state.subscriptions[0]).toMatchObject({
        id: "apple_tx_old",
        plan_id: "app_monthly",
        expires_at: initialExpiry,
      });
      expect(state.credits).toBe(750);
    } finally {
      restore();
    }
  });

  it("gates autumn keys and store readiness cleanly", () => {
    expect(() => autumnKey({ AUTUMN_SECRET_KEY: "am_sk_live_123" }, false)).toThrow("disabled");
    expect(autumnConfigured({ AUTUMN_SECRET_KEY: "am_sk_live_123" }, false)).toBeNull();
    expect(autumnConfigured({ AUTUMN_SECRET_KEY: "am_sk_live_123" }, true)).toBe("am_sk_live_123");
    expect(storeReady({}, "apple")).toBe(false);
    expect(
      storeReady(
        { APP_STORE_ISSUER_ID: "iss", APP_STORE_KEY_ID: "K1", APP_STORE_PRIVATE_KEY: "pem" },
        "apple",
      ),
    ).toBe(true);
    expect(storeReady({ GOOGLE_PLAY_SERVICE_ACCOUNT: "{}" }, "google")).toBe(true);
  });
});

describe("Native store receipt verification (Apple & Google Play)", () => {
  it("verifies Apple UUID-bound purchases and rejects unbound transactions", () => {
    const expires = Date.now() + 86_400_000;

    const modern = applePurchase(
      {
        productId: "credits_500_monthly",
        transactionId: "100001",
        originalTransactionId: "100000",
        bundleId: "dev.example.mobile",
        environment: "Production",
        quantity: 1,
        appAccountToken: "550e8400-e29b-41d4-a716-446655440000",
        type: "Auto-Renewable Subscription",
        expiresDate: expires,
      },
      "100001",
      false,
      storeConfig,
    );
    expect(modern.account).toBe("550e8400-e29b-41d4-a716-446655440000");

    expect(() =>
      applePurchase(
        {
          productId: "credits_500_monthly",
          transactionId: "100002",
          originalTransactionId: "99999",
          bundleId: "dev.example.mobile",
          environment: "Production",
          quantity: 1,
          inAppOwnershipType: "PURCHASED",
          type: "Auto-Renewable Subscription",
          expiresDate: expires,
        },
        "100002",
        false,
        storeConfig,
      ),
    ).toThrow();

    expect(() =>
      applePurchase(
        {
          productId: "credits_500_topup",
          transactionId: "100003",
          bundleId: "dev.other.app",
          environment: "Production",
          quantity: 1,
          appAccountToken: "550e8400-e29b-41d4-a716-446655440000",
          type: "Consumable",
        },
        "100003",
        false,
        storeConfig,
      ),
    ).toThrow();
  });

  it("verifies Google Play subscriptions, top-ups, and RTDN notifications", () => {
    const sub = googlePurchase(
      {
        externalAccountIdentifiers: { obfuscatedExternalAccountId: "acct-uuid" },
        subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
        lineItems: [
          {
            productId: "app_factory",
            expiryTime: new Date(Date.now() + 86_400_000).toISOString(),
            latestSuccessfulOrderId: "GPA.1234",
            offerDetails: { basePlanId: "monthly" },
          },
        ],
      },
      true,
      false,
      "hash1",
      storeConfig,
    );
    expect(sub.product.dollars).toBe(49);
    expect(sub.product.credits).toBe(10_000);

    const yearlySub = googlePurchase(
      {
        externalAccountIdentifiers: { obfuscatedExternalAccountId: "ACCT-UUID" },
        subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
        lineItems: [
          {
            productId: "app_factory_yearly",
            expiryTime: new Date(Date.now() + 365 * 86_400_000).toISOString(),
            latestSuccessfulOrderId: "GPA.YEARLY.1",
            offerDetails: { basePlanId: "yearly" },
          },
        ],
      },
      true,
      false,
      "hash-yearly",
      storeConfig,
    );
    expect(yearlySub.account).toBe("acct-uuid");
    expect(yearlySub.product.id).toBe("app_factory_yearly");

    const topup = googlePurchase(
      {
        obfuscatedExternalAccountId: "acct-uuid",
        purchaseStateContext: { purchaseState: "PURCHASED" },
        productLineItem: [
          {
            productId: "credits_500_topup",
            productOfferDetails: { quantity: 1, consumptionState: "CONSUMPTION_STATE_YET_TO_BE_CONSUMED" },
          },
        ],
      },
      false,
      false,
      "hash2",
      storeConfig,
    );
    expect(topup.product.credits).toBe(500);

    const playRtdn = notification(
      {
        message: {
          data: Buffer.from(
            JSON.stringify({
              packageName: "com.example.app",
              oneTimeProductNotification: { purchaseToken: "tok_1234567890123456" },
            }),
          ).toString("base64"),
        },
      },
      storeConfig,
    );
    expect(playRtdn).toEqual({
      store: "google",
      token: "tok_1234567890123456",
      subscription: false,
    });
  });

  it("falls back to Apple Sandbox on 404 in production and isolates sandbox subscription IDs", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();

    const expires = Date.now() + 5 * 60_000;
    const payloadB64 = Buffer.from(
      JSON.stringify({
        productId: "app_factory",
        transactionId: "2000000999",
        originalTransactionId: "2000000111",
        bundleId: "dev.example.mobile",
        environment: "Sandbox",
        quantity: 1,
        appAccountToken: "550e8400-e29b-41d4-a716-446655440000",
        type: "Auto-Renewable Subscription",
        expiresDate: expires,
      }),
    ).toString("base64url");
    const fakeJws = `${Buffer.from('{"alg":"ES256"}').toString("base64url")}.${payloadB64}.sig`;

    const requestedUrls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.startsWith("https://api.storekit.apple.com/")) {
        return new Response(JSON.stringify({ errorCode: 4040010 }), { status: 404 });
      }
      if (url.startsWith("https://api.storekit-sandbox.apple.com/")) {
        return Response.json({ signedTransactionInfo: fakeJws });
      }
      return new Response("Unexpected", { status: 500 });
    }) as typeof fetch;

    try {
      const { purchase } = await verify(
        {
          APP_STORE_ISSUER_ID: "issuer-uuid",
          APP_STORE_KEY_ID: "KEY1234567",
          APP_STORE_PRIVATE_KEY: pem,
        },
        { store: "apple", token: "2000000999", subscription: true, signedTransaction: fakeJws },
        false,
        storeConfig,
      );
      expect(requestedUrls).toEqual([
        "https://api.storekit.apple.com/inApps/v1/transactions/2000000999",
        "https://api.storekit-sandbox.apple.com/inApps/v1/transactions/2000000999",
      ]);
      expect(purchase.sandbox).toBe(true);
      expect(purchase.account).toBe("550e8400-e29b-41d4-a716-446655440000");

      const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
      const state = { subscriptions: [], credits: 0, calls };
      const restoreAutumn = mockAutumn(state);
      try {
        await billing("am_sk_live_testkey", "user_tf", { catalog }).sync(purchase);
        const attachCall = calls.find((c) => c.endpoint === "billing.attach");
        expect(attachCall?.body.subscription_id).toBe("apple_sandbox_2000000999");
        expect(state.credits).toBe(10_000);
      } finally {
        restoreAutumn();
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("allows Google Play license-tester purchases on production while rejecting live purchases on test deployments", () => {
    const expires = new Date(Date.now() + 86_400_000).toISOString();
    const licenseTesterSub = googlePurchase(
      {
        testPurchaseContext: {},
        externalAccountIdentifiers: { obfuscatedExternalAccountId: "acct-uuid" },
        subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
        lineItems: [
          {
            productId: "credits_500_monthly",
            expiryTime: expires,
            latestSuccessfulOrderId: "GPA.TEST.1",
            offerDetails: { basePlanId: "monthly" },
          },
        ],
      },
      true,
      false,
      "hash-test",
      storeConfig,
    );
    expect(licenseTesterSub.sandbox).toBe(true);
    expect(licenseTesterSub.product.id).toBe("credits_500_monthly");

    expect(() =>
      googlePurchase(
        {
          externalAccountIdentifiers: { obfuscatedExternalAccountId: "acct-uuid" },
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          lineItems: [
            {
              productId: "credits_500_monthly",
              expiryTime: expires,
              latestSuccessfulOrderId: "GPA.LIVE.1",
              offerDetails: { basePlanId: "monthly" },
            },
          ],
        },
        true,
        true,
        "hash-live",
        storeConfig,
      ),
    ).toThrow();
  });

  it("stores opaque UUID bindings directly on users and falls back to legacy storeAccounts during upgrade", async () => {
    expect(paymentTables).toHaveProperty("storeAccounts");
    const users = new Map<string, { _id: string; storeToken?: string }>([
      ["u1", { _id: "u1" }],
      ["u_legacy", { _id: "u_legacy" }],
    ]);
    const legacyRows = new Map<string, { _id: string; userId: string; token: string }>([
      ["sa_legacy", { _id: "sa_legacy", userId: "u_legacy", token: "550e8400-e29b-41d4-a716-446655440001" }],
    ]);
    const dbCtx = {
      db: {
        normalizeId: (_table: string, id: string) => id,
        get: async (_table: string, id: string) => users.get(id) ?? null,
        patch: async (_table: string, id: string, patch: { storeToken: string }) => {
          const row = users.get(id);
          if (row) users.set(id, { ...row, ...patch });
        },
        delete: async (_table: string, id: string) => {
          legacyRows.delete(id);
        },
        query: (table: string) => ({
          withIndex: (idx: string, fn: (q: { eq: (f: string, val: string) => string }) => string) => {
            const val = fn({ eq: (_f, v) => v });
            return {
              unique: async () => {
                if (table === "users") return [...users.values()].find((u) => u.storeToken === val) ?? null;
                if (idx === "by_user") return [...legacyRows.values()].find((r) => r.userId === val) ?? null;
                return [...legacyRows.values()].find((r) => r.token === val) ?? null;
              },
            };
          },
        }),
      },
    };
    const callStoreAccount = (userId: string) =>
      (storeAccount as unknown as { _handler: (c: unknown, a: { userId: string }) => Promise<string> })._handler(
        dbCtx,
        { userId },
      );
    const callOwner = (token: string) =>
      (resolveStoreOwner as unknown as { _handler: (c: unknown, a: { token: string }) => Promise<string | null> })._handler(
        dbCtx,
        { token },
      );

    // Existing subscriber in legacy storeAccounts still resolves via owner before migration,
    // and storeAccount preserves their original UUID onto users.storeToken rather than minting a new one.
    expect(await callOwner("550E8400-E29B-41D4-A716-446655440001")).toBe("u_legacy");
    expect(await callStoreAccount("u_legacy")).toBe("550e8400-e29b-41d4-a716-446655440001");
    expect(users.get("u_legacy")?.storeToken).toBe("550e8400-e29b-41d4-a716-446655440001");
    expect(legacyRows.size).toBe(0);

    // New user gets a fresh UUID on users.storeToken directly.
    const token = await callStoreAccount("u1");
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    expect(await callStoreAccount("u1")).toBe(token);
    expect(await callOwner(token.toUpperCase())).toBe("u1");
    expect(await callOwner("   ")).toBeNull();
    users.delete("u1");
    expect(await callOwner(token)).toBeNull();
  });

  it("migrates legacy storeAccounts rows with cursor pagination even when deleteMigrated is false", async () => {
    const users = new Map<string, { _id: string; storeToken?: string }>([
      ["u1", { _id: "u1" }],
      ["u2", { _id: "u2", storeToken: "existing-uuid" }],
      ["u3", { _id: "u3" }],
    ]);
    const legacyRows = [
      { _id: "sa1", userId: "u1", token: "550E8400-E29B-41D4-A716-446655440000" },
      { _id: "sa2", userId: "u2", token: "ignored-uuid" },
      { _id: "sa3", userId: "u3", token: "550e8400-e29b-41d4-a716-446655440003" },
    ];
    const deletedIds: string[] = [];
    const dbCtx = {
      db: {
        normalizeId: (_table: string, id: string) => id,
        get: async (_table: string, id: string) => users.get(id) ?? null,
        patch: async (_table: string, id: string, patch: { storeToken: string }) => {
          const row = users.get(id);
          if (row) users.set(id, { ...row, ...patch });
        },
        delete: async (_table: string, id: string) => {
          deletedIds.push(id);
        },
        query: () => ({
          paginate: async ({ numItems, cursor }: { numItems: number; cursor: string | null }) => {
            const offset = cursor ? Number(cursor) : 0;
            const page = legacyRows.slice(offset, offset + numItems);
            const nextOffset = offset + page.length;
            return {
              page,
              isDone: nextOffset >= legacyRows.length,
              continueCursor: String(nextOffset),
            };
          },
        }),
      },
    };
    const runMigrate = (args: Record<string, unknown>) =>
      (
        migrateStoreAccounts as unknown as {
          _handler: (
            c: unknown,
            a: Record<string, unknown>,
          ) => Promise<{
            migrated: number;
            skipped: number;
            deleted: number;
            hasMore: boolean;
            continueCursor: string;
          }>;
        }
      )._handler(dbCtx, args);

    const page1 = await runMigrate({ batchSize: 2, deleteMigrated: false });
    expect(page1).toEqual({ migrated: 1, skipped: 1, deleted: 0, hasMore: true, continueCursor: "2" });
    const page2 = await runMigrate({
      batchSize: 2,
      cursor: page1.continueCursor,
      deleteMigrated: false,
    });
    expect(page2).toEqual({ migrated: 1, skipped: 0, deleted: 0, hasMore: false, continueCursor: "3" });
    expect(users.get("u1")?.storeToken).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(users.get("u2")?.storeToken).toBe("existing-uuid");
    expect(users.get("u3")?.storeToken).toBe("550e8400-e29b-41d4-a716-446655440003");
    expect(deletedIds).toEqual([]);
  });

  it("prevents a sandbox subscription from replacing an active paid live subscription", async () => {
    const expires = Date.now() + 30 * 86_400_000;
    const state = {
      subscriptions: [
        {
          id: "apple_live_tx_1",
          plan_id: "app_monthly",
          status: "active",
          past_due: false,
          expires_at: expires,
        },
      ],
      credits: 750,
    };
    const restore = mockAutumn(state);
    try {
      const customer = billing("am_sk_live_testkey", "user_live", { catalog });
      await expect(
        customer.sync({
          store: "apple",
          account: "acct-uuid",
          sandbox: true,
          product: catalog.productFor("app_factory")!,
          order: "sbx_tx_9",
          expires: expires + 86_400_000,
          revoked: false,
        }),
      ).rejects.toThrow("sandbox purchase cannot replace an active live subscription");
      expect(state.subscriptions).toHaveLength(1);
      expect(state.subscriptions[0]?.id).toBe("apple_live_tx_1");
    } finally {
      restore();
    }
  });
});

describe("starter payment actions", () => {
  const features = { paymentsEnabled: true, iosBundleId: "dev.example", androidApplicationId: "dev.example" };
  const env = {
    AUTUMN_SECRET_KEY: "am_sk_test_example",
    CONVEX_SITE_URL: "https://example.convex.site",
    DISPOSABL_SITE_URL: "https://orbit.disposabl.xyz/",
  };
  const ctx = {
    auth: { getUserIdentity: async () => ({ subject: "session" }) },
    runQuery: async () => ({ userId: "customer" }),
  };
  const handler = (fn: unknown) => (fn as { _handler: (context: unknown, args: unknown) => Promise<unknown> })._handler;

  it("binds checkout and portal links to the session and configured site", async () => {
    const api = paymentsApi({ env, features, catalog });
    const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
    const restore = mockAutumn({
      subscriptions: [{ id: "web_01", plan_id: "app_factory", status: "active", past_due: false, expires_at: null }],
      credits: 42,
      calls,
    });
    try {
      expect(await handler(api.current)(ctx, {})).toMatchObject({ credits: 42, plan: "app_factory", sandbox: true });
      expect(await handler(api.open)(ctx, { productId: "credits_500_topup" })).toEqual({
        url: "https://checkout.stripe.com/pay/cs_test_123",
      });
      await handler(api.open)(ctx, {});
      expect(calls.find(c => c.endpoint === "billing.attach")?.body).toMatchObject({
        customer_id: "customer", success_url: "https://orbit.disposabl.xyz/?billing=success",
      });
      expect(calls.find(c => c.endpoint === "billing.open_customer_portal")?.body).toMatchObject({
        customer_id: "customer", return_url: "https://orbit.disposabl.xyz",
      });
      await expect(handler(api.open)(ctx, { productId: "unknown" })).rejects.toThrow("Unknown product");

      // Exposed CLI / HTTP API / MCP operations are auto-registered and functional
      expect(exposed.get(api.balance as object)?.platforms).toBe(true);
      expect(exposed.get(api.checkout as object)?.platforms).toBe(true);
      expect(exposed.get(api.portal as object)?.platforms).toBe(true);

      const bal = await handler(api.balance)(ctx, { userId: "customer" });
      expect(bal).toMatchObject({ credits: 42, plan: "app_factory", sandbox: true });
      expect((bal as { products: unknown[] }).products).toHaveLength(4);

      const defaultCheckout = await handler(api.checkout)(ctx, { userId: "customer" });
      expect(defaultCheckout).toEqual({
        url: "https://checkout.stripe.com/pay/cs_test_123",
        productId: "credits_500_monthly",
      });
      const portalRes = await handler(api.portal)(ctx, { userId: "customer" });
      expect(portalRes).toEqual({ url: "https://billing.stripe.com/p/session/test" });

      // V8 checkCredits and deductCredits helpers
      expect(await handler(api.checkCredits)(ctx, { userId: "customer", required: 10 })).toEqual({
        enabled: true,
        allowed: true,
        balance: 42,
        plan: null,
      });
      expect(
        await handler(api.deductCredits)(ctx, {
          userId: "customer",
          credits: 12,
          idempotencyKey: "k1",
        }),
      ).toEqual({ enabled: true, balance: 30, duplicate: false });
    } finally {
      restore();
    }
  });

  it("allows Apple TestFlight/App Review sandbox receipts on production deployments during reconcile", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const expires = Date.now() + 600_000;
    const payloadB64 = Buffer.from(
      JSON.stringify({
        productId: "app_factory",
        transactionId: "3000000111",
        originalTransactionId: "3000000111",
        bundleId: "dev.example",
        environment: "Sandbox",
        quantity: 1,
        appAccountToken: "550e8400-e29b-41d4-a716-446655440000",
        type: "Auto-Renewable Subscription",
        expiresDate: expires,
      }),
    ).toString("base64url");
    const fakeJws = `${Buffer.from('{"alg":"ES256"}').toString("base64url")}.${payloadB64}.sig`;

    const api = paymentsApi({
      env: {
        AUTUMN_SECRET_KEY: "am_sk_live_prod",
        CONVEX_SITE_URL: "https://example.convex.site",
        APP_STORE_ISSUER_ID: "issuer-uuid",
        APP_STORE_KEY_ID: "KEY1234567",
        APP_STORE_PRIVATE_KEY: pem,
      },
      features,
      catalog,
    });
    const state = { subscriptions: [] as Array<{ id: string; plan_id: string; status: string; past_due: boolean; expires_at: number | null }>, credits: 0 };
    const restoreAutumn = mockAutumn(state);
    const autumnFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (reqUrl.startsWith("https://api.storekit.apple.com/")) {
        return new Response(JSON.stringify({ errorCode: 4040010 }), { status: 404 });
      }
      if (reqUrl.startsWith("https://api.storekit-sandbox.apple.com/")) {
        return Response.json({ signedTransactionInfo: fakeJws });
      }
      return autumnFetch(input, init);
    }) as typeof fetch;

    try {
      await handler(api.reconcile)(
        { runQuery: async () => "user_tf" },
        {
          receipt: { store: "apple", token: "3000000111", subscription: true },
          userId: "user_tf",
        },
      );
      expect(state.credits).toBe(10_000);
      expect(state.subscriptions[0]?.id).toBe("apple_sandbox_3000000111");
    } finally {
      restoreAutumn();
    }
  });

  it("rejects unauthenticated, disabled and unconfigured actions before contacting providers", async () => {
    const api = paymentsApi({ env, features, catalog });
    const anon = { auth: { getUserIdentity: async () => null } };
    for (const action of [api.current, api.prepare, api.open, api.sync]) {
      await expect(handler(action)(anon, {})).rejects.toThrow("Sign in required");
    }
    const disabled = paymentsApi({ env, features: { ...features, paymentsEnabled: false }, catalog });
    await expect(handler(disabled.current)(ctx, {})).rejects.toThrow("Payments are disabled");
    const missing = paymentsApi({ env: {}, features, catalog });
    await expect(handler(missing.current)(ctx, {})).rejects.toThrow("AUTUMN_SECRET_KEY");
    await expect(handler(api.prepare)(ctx, { store: "google", productId: "app_factory" })).rejects.toThrow("unavailable");
  });
});

it("only reconciles authenticated store notifications for this app", async () => {
  const webhook = storeWebhook({
    catalog,
    env: { STORE_WEBHOOK_SECRET: "secret" },
    features: { paymentsEnabled: true, iosBundleId: "dev.example", androidApplicationId: "dev.example" },
  }) as unknown as { _handler: (ctx: unknown, req: Request) => Promise<Response> };
  const actions: unknown[] = [];
  const ctx = { runAction: async (_ref: unknown, args: unknown) => actions.push(args) };
  const send = (token: string, packageName: string) => webhook._handler(ctx, new Request(
    "https://example.convex.site/payments/store?token=" + token,
    {
      method: "POST",
      body: JSON.stringify({ message: { data: btoa(JSON.stringify({
        packageName, subscriptionNotification: { purchaseToken: "order" },
      })) } }),
    },
  ));
  expect((await send("wrong", "dev.example")).status).toBe(401);
  expect((await send("secret", "other.app")).status).toBe(204);
  expect(actions).toHaveLength(0);
  expect((await send("secret", "dev.example")).status).toBe(204);
  expect(actions).toEqual([{ receipt: { store: "google", token: "order", subscription: true } }]);

  // Also accepts legacy `?key=` query param for existing store webhook URLs
  const keyRes = await webhook._handler(
    ctx,
    new Request("https://example.convex.site/payments/store?key=secret", {
      method: "POST",
      body: JSON.stringify({
        message: {
          data: btoa(JSON.stringify({ packageName: "dev.example", oneTimeProductNotification: { purchaseToken: "topup_tok" } })),
        },
      }),
    }),
  );
  expect(keyRes.status).toBe(204);
  expect(actions).toHaveLength(2);
});
