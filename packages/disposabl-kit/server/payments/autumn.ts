import { AutumnCore } from "autumn-js/core";
import { billingAttach } from "autumn-js/funcs/billing-attach";
import { billingOpenCustomerPortal } from "autumn-js/funcs/billing-open-customer-portal";
import { billingUpdate } from "autumn-js/funcs/billing-update";
import { check as autumnCheck } from "autumn-js/funcs/check";
import { customersGetOrCreate } from "autumn-js/funcs/customers-get-or-create";
import { plansGet } from "autumn-js/funcs/plans-get";
import { track as autumnTrack } from "autumn-js/funcs/track";
import { ConvexError } from "convex/values";
import {
  isSubscription,
  type PaymentsCatalog,
  type Product,
  type Store,
  type StoreProduct,
} from "../../payments";
import { storeReady, testStoreEnabled, type PaymentEnv, type Status } from "./config";

const API_VERSION = "2.6.0";

type CatalogPlan = {
  id: string;
  active?: boolean;
  archived?: boolean;
  addOn?: boolean;
  price?: { amount?: number; interval?: string } | null;
  items: Array<{
    featureId: string;
    included: number;
    reset?: { interval?: string } | null;
    price?: { amount?: number; interval?: string; billingUnits: number; billingMethod: string } | null;
  }>;
};

type AutumnSubscription = {
  id: string;
  planId: string;
  status: string;
  pastDue: boolean;
  expiresAt: number | null;
};

type AutumnCustomer = {
  subscriptions: AutumnSubscription[];
  balances: Record<string, { remaining: number }>;
};

export type VerifiedPurchase = {
  store: Store;
  account: string;
  legacyOwnership?: boolean;
  sandbox?: boolean;
  product: StoreProduct;
  order: string;
  expires?: number;
  revoked: boolean;
};

export type TestPurchase = {
  store: "test";
  product: Product;
  order: string;
  expires?: number;
  revoked: boolean;
};

export type TrackOptions = {
  idempotencyKey?: string;
  properties?: Record<string, unknown>;
  /** Allow balance check/deduct without async queue so callers get the updated balance immediately. */
  async?: boolean;
};

export type BillingConfig = {
  catalog: PaymentsCatalog;
  /** Optional custom mapper from catalog product to Autumn plan ID. */
  autumnPlanId?: (product: StoreProduct, sandbox: boolean) => string;
  /** Optional fallback Autumn plan IDs tried when the primary plan ID is absent in Autumn. */
  fallbackPlanIds?: (product: StoreProduct, sandbox: boolean) => string[];
  /** Relative checkout success redirect path (defaults to "/?billing=success"). */
  successPath?: string;
};

export function autumnPlanId(
  product: StoreProduct,
  sandbox: boolean,
  config?: Pick<BillingConfig, "autumnPlanId">,
): string {
  if (config?.autumnPlanId) return config.autumnPlanId(product, sandbox);
  if (sandbox && product.sandboxAutumnPlanId) return product.sandboxAutumnPlanId;
  return product.autumnPlanId ?? product.id;
}

function candidatePlanIds(
  product: StoreProduct,
  sandbox: boolean,
  config: Pick<BillingConfig, "autumnPlanId" | "fallbackPlanIds">,
): string[] {
  const primary = autumnPlanId(product, sandbox, config);
  const fallbacks = config.fallbackPlanIds
    ? config.fallbackPlanIds(product, sandbox)
    : sandbox && isSubscription(product)
      ? [
          ...(product.fallbackSandboxAutumnPlanIds ?? []),
          ...(product.sandboxAutumnPlanId && (product.autumnPlanId ?? product.id) !== primary
            ? [product.autumnPlanId ?? product.id]
            : []),
        ]
      : [];
  const seen = new Set<string>([primary]);
  const result = [primary];
  for (const id of fallbacks) {
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function source(sub: AutumnSubscription): Status["source"] {
  if (sub.id.startsWith("apple_")) return "apple";
  if (sub.id.startsWith("google_")) return "google";
  if (sub.id.startsWith("test_")) return "test";
  return "web";
}

function url(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("https://")) {
    throw new ConvexError("Checkout is unavailable.");
  }
  return value;
}

function errorText(err: unknown): string {
  if (err && typeof err === "object") {
    const body = "body" in err ? (err as { body?: unknown }).body : undefined;
    if (typeof body === "string" && body) {
      try {
        const parsed = JSON.parse(body) as { message?: unknown };
        if (typeof parsed.message === "string" && parsed.message) return parsed.message;
      } catch {
        // Fallback below.
      }
    }
    if ("message" in err && typeof (err as { message?: unknown }).message === "string") {
      const msg = (err as { message: string }).message;
      if (msg) return msg;
    }
  }
  return "Billing service unavailable.";
}

function isDuplicateIdempotencyError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = "statusCode" in err ? Number((err as { statusCode?: unknown }).statusCode) : NaN;
  const rawBody = "body" in err ? (err as { body?: unknown }).body : undefined;
  const body = typeof rawBody === "string" ? rawBody : "";
  const rawMsg = "message" in err ? (err as { message?: unknown }).message : undefined;
  const msg = typeof rawMsg === "string" ? rawMsg : "";
  return status === 409 || /duplicate_idempotency_key/i.test(body) || /duplicate_idempotency_key/i.test(msg);
}

function unwrap<T>(res: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (res.ok) return res.value;
  throw new ConvexError(errorText(res.error));
}

function planMatchesProduct(
  plan: CatalogPlan,
  product: StoreProduct,
  expectedId: string,
  creditFeature: string,
): boolean {
  const credits = plan.items[0];
  const price = credits?.price;
  const matches = isSubscription(product)
    ? !plan.addOn &&
      plan.price?.amount === product.dollars &&
      plan.price?.interval === "month" &&
      plan.items.length === 1 &&
      credits?.featureId === creditFeature &&
      credits.included === product.credits &&
      credits.reset?.interval === "month" &&
      !price
    : plan.addOn &&
      !plan.price &&
      plan.items.length === 1 &&
      credits?.featureId === creditFeature &&
      credits.included === 0 &&
      credits.reset?.interval === "one_off" &&
      price?.billingMethod === "prepaid" &&
      price.interval === "one_off" &&
      price.billingUnits > 0 &&
      price.amount !== undefined &&
      product.credits % price.billingUnits === 0 &&
      (product.credits / price.billingUnits) * price.amount === product.dollars;
  return plan.id === expectedId && Boolean(plan.active) && !plan.archived && Boolean(matches);
}

export function billing(secretKey: string, customerId: string, config: BillingConfig) {
  const { catalog } = config;
  const creditFeature = catalog.creditFeature;
  const sandbox = secretKey.startsWith("am_sk_test_");
  const client = new AutumnCore({ secretKey, xApiVersion: API_VERSION });

  const knownPlanToProduct = new Map<string, string>();
  for (const plan of catalog.subscriptions) {
    for (const candidateId of candidatePlanIds(plan, sandbox, config)) {
      if (!knownPlanToProduct.has(candidateId)) {
        knownPlanToProduct.set(candidateId, plan.id);
      }
    }
  }

  const active = (state: AutumnCustomer) =>
    state.subscriptions.find(
      (sub) =>
        knownPlanToProduct.has(sub.planId) &&
        sub.status === "active" &&
        !sub.pastDue &&
        (sub.expiresAt === null || sub.expiresAt > Date.now()),
    );

  const planIdForSub = (sub: AutumnSubscription | undefined): string | null =>
    sub ? (knownPlanToProduct.get(sub.planId) ?? null) : null;

  const customer = async (): Promise<AutumnCustomer> => {
    const res = unwrap(await customersGetOrCreate(client, { customerId }));
    return {
      subscriptions: (res.subscriptions ?? []).map((s) => ({
        id: s.id,
        planId: s.planId,
        status: s.status,
        pastDue: Boolean(s.pastDue),
        expiresAt: typeof s.expiresAt === "number" ? s.expiresAt : null,
      })),
      balances: Object.fromEntries(
        Object.entries(res.balances ?? {}).map(([k, v]) => [k, { remaining: v?.remaining ?? 0 }]),
      ),
    };
  };

  async function resolveCatalogPlanId(product: StoreProduct): Promise<string> {
    for (const candidateId of candidatePlanIds(product, sandbox, config)) {
      const res = await plansGet(client, { planId: candidateId });
      if (res.ok && planMatchesProduct(res.value, product, candidateId, creditFeature)) {
        return candidateId;
      }
    }
    throw new ConvexError("Autumn pricing or credits do not match this offer.");
  }

  async function checkProduct(id: string, targetSource?: Status["source"]) {
    const product = catalog.productFor(id);
    if (!product) throw new ConvexError("Unknown product.");
    const subscription = active(await customer());
    const planId = await resolveCatalogPlanId(product);
    if (isSubscription(product) && subscription) {
      const currentSource = source(subscription);
      if (targetSource && currentSource !== targetSource) {
        throw new ConvexError("Manage your active plan in its original store.");
      }
      if (subscription.planId === planId) {
        throw new ConvexError("You already have this plan.");
      }
    }
    return { product, planId };
  }

  return {
    check: async (id: string, targetSource?: Status["source"]) => (await checkProduct(id, targetSource)).product,
    async status(env: PaymentEnv): Promise<Status> {
      const state = await customer();
      const sub = active(state);
      return {
        credits: state.balances[creditFeature]?.remaining ?? 0,
        plan: planIdForSub(sub),
        source: sub ? source(sub) : null,
        sandbox,
        apple: storeReady(env, "apple"),
        google: storeReady(env, "google"),
        testStores: (["apple", "google"] as const).filter((store) => sandbox && testStoreEnabled(env, store)),
      };
    },
    async checkCredits(requiredBalance = 1): Promise<{ allowed: boolean; balance: number }> {
      const required = Number.isFinite(requiredBalance) && requiredBalance > 0 ? requiredBalance : 1e-6;
      const res = await autumnCheck(client, {
        customerId,
        featureId: creditFeature,
        requiredBalance: required,
      });
      if (!res.ok) {
        // Fallback to get_or_create when a brand-new user hasn't been provisioned in Autumn yet.
        const state = await customer();
        const balance = state.balances[creditFeature]?.remaining ?? 0;
        return { allowed: balance >= required, balance };
      }
      const balance = res.value.balance?.remaining ?? 0;
      return { allowed: Boolean(res.value.allowed), balance };
    },
    async trackCredits(
      value: number,
      optsOrIdempotencyKey?: string | TrackOptions,
    ): Promise<{ balance: number | null; duplicate: boolean }> {
      if (!Number.isFinite(value) || value <= 0) return { balance: null, duplicate: false };
      const amount = Math.round(value * 1e6) / 1e6;
      if (amount <= 0) return { balance: null, duplicate: false };
      const opts: TrackOptions =
        typeof optsOrIdempotencyKey === "string"
          ? { idempotencyKey: optsOrIdempotencyKey }
          : (optsOrIdempotencyKey ?? {});
      const res = await autumnTrack(client, {
        customerId,
        featureId: creditFeature,
        value: amount,
        overageBehavior: "cap",
        async: opts.async ?? false,
        ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
        ...(opts.properties ? { properties: opts.properties } : {}),
      });
      if (!res.ok) {
        if (isDuplicateIdempotencyError(res.error)) return { balance: null, duplicate: true };
        throw new ConvexError(errorText(res.error));
      }
      return { balance: res.value.balance?.remaining ?? null, duplicate: false };
    },
    async checkout(id: string, site: string) {
      const { product, planId } = await checkProduct(id, "web");
      const result = unwrap(
        await billingAttach(client, {
          customerId,
          planId,
          ...(isSubscription(product)
            ? {}
            : { featureQuantities: [{ featureId: creditFeature, quantity: product.credits }] }),
          redirectMode: "always",
          enablePlan: "on_payment",
          successUrl: new URL(config.successPath ?? "/?billing=success", site).href,
        }),
      );
      return url(result.paymentUrl);
    },
    async portal(site: string) {
      const sub = active(await customer());
      if (!sub || source(sub) !== "web") throw new ConvexError("Manage this plan in its store.");
      const result = unwrap(
        await billingOpenCustomerPortal(client, { customerId, returnUrl: site }),
      );
      return url(result.url);
    },
    async endTestSubscription() {
      if (!sandbox) throw new ConvexError("Test purchases are unavailable.");
      const sub = active(await customer());
      if (!sub || source(sub) !== "test") throw new ConvexError("No test subscription.");
      unwrap(
        await billingUpdate(client, {
          customerId,
          planId: sub.planId,
          subscriptionId: sub.id,
          noBillingChanges: true,
          cancelAction: "cancel_immediately",
        }),
      );
    },
    async sync(purchase: VerifiedPurchase | TestPurchase) {
      const { store, product, order, expires, revoked } = purchase;
      if (store === "test" && !sandbox) throw new ConvexError("Test purchases are unavailable.");
      const subscriptionId =
        store !== "test" && purchase.sandbox ? `${store}_sandbox_${order}` : `${store}_${order}`;
      const state = await customer();
      const existing = state.subscriptions.find((sub) => sub.id === subscriptionId);
      if (revoked || (expires !== undefined && expires <= Date.now())) {
        if (existing || !isSubscription(product)) {
          unwrap(
            await billingUpdate(client, {
              customerId,
              subscriptionId,
              noBillingChanges: true,
              planId: existing?.planId ?? autumnPlanId(product, sandbox, config),
              cancelAction: "cancel_immediately",
            }),
          );
        }
        return;
      }
      const restoreSub = async (previous: AutumnSubscription) => {
        try {
          await billingAttach(client, {
            customerId,
            subscriptionId: previous.id,
            noBillingChanges: true,
            planId: previous.planId,
            carryOverBalances: { enabled: true },
            carryOverUsages: { enabled: true },
            ...(previous.expiresAt !== null ? { endsAt: previous.expiresAt } : {}),
          });
        } catch {
          // Preserve the original attach failure if rollback also fails.
        }
      };

      const replaceSub = async (
        previous: AutumnSubscription,
        next: Parameters<typeof billingAttach>[1],
      ) => {
        unwrap(
          await billingUpdate(client, {
            customerId,
            noBillingChanges: true,
            planId: previous.planId,
            subscriptionId: previous.id,
            cancelAction: "cancel_immediately",
          }),
        );
        try {
          unwrap(await billingAttach(client, next));
        } catch (err) {
          await restoreSub(previous);
          throw err;
        }
      };

      if (existing) {
        if (!isSubscription(product)) return;
        if (!expires) throw new ConvexError("Invalid subscription.");
        const planId = await resolveCatalogPlanId(product);
        if (existing.planId === planId && existing.expiresAt === expires) return;
        await replaceSub(existing, {
          customerId,
          subscriptionId,
          noBillingChanges: true,
          planId,
          endsAt: expires,
          carryOverBalances: { enabled: true },
          carryOverUsages: { enabled: true },
        });
        return;
      }
      const sub = active(state);
      const planId = await resolveCatalogPlanId(product);
      if (isSubscription(product)) {
        if (!expires) throw new ConvexError("Invalid subscription.");
        if (sub) {
          if (source(sub) !== store) {
            throw new ConvexError("Another subscription is active.");
          }
          if (sub.planId === planId && sub.expiresAt && sub.expiresAt >= expires) return;
        }
      }
      const attachRequest: Parameters<typeof billingAttach>[1] = {
        customerId,
        subscriptionId,
        noBillingChanges: true,
        planId,
        ...(isSubscription(product)
          ? {}
          : { featureQuantities: [{ featureId: creditFeature, quantity: product.credits }] }),
        ...(expires !== undefined ? { endsAt: expires } : {}),
      };
      if (isSubscription(product) && sub) {
        await replaceSub(sub, attachRequest);
        return;
      }
      unwrap(await billingAttach(client, attachRequest));
    },
  };
}
