import { describe, expect, test } from "bun:test";
import {
  creditsFromUsage,
  definePaymentsCatalog,
  formatCredits,
  isSubscription,
  roundCredits,
} from "../payments";
import { paymentsApi, storeWebhook } from "../server/payments/api";
import { billing } from "../server/payments/autumn";
import { applePurchase, googlePurchase, verify, type StoreConfig } from "../server/payments/stores";

const catalog = definePaymentsCatalog({
  creditFeature: "app_credits",
  plans: [
    {
      id: "lite_monthly",
      kind: "subscription",
      name: "Lite",
      tagline: "750 credits",
      dollars: 5,
      credits: 750,
    },
    {
      id: "pro_monthly",
      kind: "subscription",
      name: "Pro",
      tagline: "10000 credits",
      dollars: 49,
      credits: 10_000,
    },
  ],
  topups: [
    {
      id: "pack_500",
      kind: "topup",
      name: "Pack",
      tagline: "500 credits",
      dollars: 5,
      credits: 500,
    },
  ],
});

const storeConfig: StoreConfig = {
  catalog,
  iosBundleId: "dev.example.mobile",
  androidApplicationId: "com.example.app",
};

function mockBillingFetch(credits: number) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const endpoint = url.replace("https://api.useautumn.com/v1/", "");
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (endpoint === "customers.get_or_create") {
      return Response.json({
        id: String(body.customer_id ?? "u1"),
        created_at: Date.now(),
        env: "sandbox",
        name: null,
        email: null,
        fingerprint: null,
        metadata: {},
        send_email_receipts: false,
        billing_controls: {},
        licenses: [],
        subscriptions: [],
        purchases: [],
        balances: {
          app_credits: {
            feature_id: "app_credits",
            granted: credits,
            remaining: credits,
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
    if (endpoint === "balances.check") {
      const req = Number(body.required_balance ?? 1);
      return Response.json({
        allowed: credits >= req,
        customer_id: String(body.customer_id ?? "u1"),
        entity_id: null,
        required_balance: req,
        balance: {
          feature_id: "app_credits",
          granted: credits,
          remaining: credits,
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
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

describe("billing and store security invariants", () => {
  test("rounds display credits while preserving exact balance gating", async () => {
    expect(isSubscription(catalog.productFor("lite_monthly")!)).toBe(true);
    expect(isSubscription(catalog.productFor("pack_500")!)).toBe(false);
    expect(creditsFromUsage({ costUsd: 0.125 })).toBe(13);
    expect(roundCredits(488.997)).toBe(489);
    expect(roundCredits(-5)).toBe(0);
    expect(formatCredits(9999.78)).toBe((10_000).toLocaleString());

    const restore = mockBillingFetch(0.4);
    try {
      expect((await billing("am_sk_test_1", "u1", { catalog }).status({})).credits).toBe(0);
      const api = paymentsApi({
        env: { AUTUMN_SECRET_KEY: "am_sk_test_1", CONVEX_SITE_URL: "https://app.convex.site" },
        features: {
          paymentsEnabled: true,
          iosBundleId: "dev.example.mobile",
          androidApplicationId: "com.example.app",
        },
        catalog,
      });
      const checked = await (api.checkCredits as any)._handler({}, { userId: "u1", required: 1 });
      expect(checked).toEqual({ enabled: true, allowed: false, balance: 0.4, plan: null });
    } finally {
      restore();
    }
  });

  test("rejects unbound store receipts and unsigned store webhooks", async () => {
    expect(() =>
      applePurchase(
        {
          productId: "lite_monthly",
          transactionId: "1000001",
          bundleId: "dev.example.mobile",
          environment: "Sandbox",
          quantity: 1,
          type: "Auto-Renewable Subscription",
          expiresDate: Date.now() + 86_400_000,
        },
        "1000001",
        true,
        storeConfig,
      ),
    ).toThrow(/could not be verified/i);

    expect(() =>
      googlePurchase(
        {
          testPurchase: {},
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          lineItems: [
            {
              productId: "lite_monthly",
              expiryTime: new Date(Date.now() + 86_400_000).toISOString(),
              latestSuccessfulOrderId: "GPA.1",
              offerDetails: { basePlanId: "monthly" },
            },
          ],
        },
        true,
        true,
        "hash_1",
        storeConfig,
      ),
    ).toThrow(/could not be verified/i);

    await expect(
      verify({}, { store: "apple", token: "1000001", subscription: true }, true, storeConfig),
    ).rejects.toThrow(/unavailable/i);

    const webhook = storeWebhook({
      env: { STORE_WEBHOOK_SECRET: "whsec_test_123" },
      features: {
        paymentsEnabled: true,
        iosBundleId: "dev.example.mobile",
        androidApplicationId: "com.example.app",
      },
      catalog,
    });
    const res = await (webhook as any)._handler(
      {},
      new Request("https://app.convex.site/payments/store?token=wrong", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(401);
  });
});
