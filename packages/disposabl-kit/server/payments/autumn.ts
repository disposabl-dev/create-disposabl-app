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
  roundCredits,
  type PaymentsCatalog,
  type Store,
  type StoreProduct,
} from "../../payments";
import { storeReady, type PaymentEnv, type Status } from "./config";

const API_VERSION = "2.6.0";
const CARRY_OVER = {
  carryOverBalances: { enabled: true },
  carryOverUsages: { enabled: true },
} as const;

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
    price?: {
      amount?: number;
      interval?: string;
      billingUnits: number;
      billingMethod: string;
    } | null;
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
  sandbox?: boolean;
  product: StoreProduct;
  order: string;
  expires?: number;
  revoked: boolean;
};
export type TrackOptions = {
  idempotencyKey?: string;
  properties?: Record<string, unknown>;
  async?: boolean;
};
export type BillingConfig = {
  catalog: PaymentsCatalog;
  autumnPlanId?: (product: StoreProduct, sandbox: boolean) => string;
  fallbackPlanIds?: (product: StoreProduct, sandbox: boolean) => string[];
  successPath?: string;
};

export const autumnPlanId = (
  product: StoreProduct,
  sandbox: boolean,
  config?: Pick<BillingConfig, "autumnPlanId">,
): string =>
  config?.autumnPlanId
    ? config.autumnPlanId(product, sandbox)
    : (sandbox && product.sandboxAutumnPlanId) || product.autumnPlanId || product.id;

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
  return [...new Set([primary, ...fallbacks].filter(Boolean))];
}

const isSandboxSub = (sub: AutumnSubscription) =>
  sub.id.startsWith("apple_sandbox_") || sub.id.startsWith("google_sandbox_");
const sourceOf = (sub: AutumnSubscription): Status["source"] =>
  sub.id.startsWith("apple_") ? "apple" : sub.id.startsWith("google_") ? "google" : "web";
const requireHttpsUrl = (v: unknown) => {
  if (typeof v !== "string" || !v.startsWith("https://"))
    throw new ConvexError("Checkout is unavailable.");
  return v;
};

function errorText(err: unknown): string {
  if (err && typeof err === "object") {
    const { body, message } = err as { body?: unknown; message?: unknown };
    if (typeof body === "string" && body) {
      try {
        const p = JSON.parse(body) as { message?: unknown };
        if (typeof p.message === "string" && p.message) return p.message;
      } catch {
        /* fallback */
      }
    }
    if (typeof message === "string" && message) return message;
  }
  return "Billing service unavailable.";
}

const isDuplicateIdempotencyError = (err: unknown): boolean => {
  if (!err || typeof err !== "object") return false;
  const { statusCode, body, message } = err as {
    statusCode?: unknown;
    body?: unknown;
    message?: unknown;
  };
  return (
    Number(statusCode) === 409 ||
    [body, message].some((x) => typeof x === "string" && /duplicate_idempotency_key/i.test(x))
  );
};

const unwrap = <T>(res: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (res.ok) return res.value;
  throw new ConvexError(errorText(res.error));
};

function planMatchesProduct(
  plan: CatalogPlan,
  product: StoreProduct,
  expectedId: string,
  creditFeature: string,
): boolean {
  const credits = plan.items[0],
    price = credits?.price,
    interval = isSubscription(product) ? (product.interval ?? "month") : "one_off";
  const resetMatches =
    credits?.reset?.interval === interval ||
    (interval === "year" && credits?.reset?.interval === "month");
  const matches = isSubscription(product)
    ? !plan.addOn &&
      plan.price?.amount === product.dollars &&
      plan.price?.interval === interval &&
      plan.items.length === 1 &&
      credits?.featureId === creditFeature &&
      credits.included === product.credits &&
      resetMatches &&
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
  const { catalog } = config,
    creditFeature = catalog.creditFeature,
    sandbox = secretKey.startsWith("am_sk_test_");
  const client = new AutumnCore({ secretKey, xApiVersion: API_VERSION }),
    knownPlanToProduct = new Map<string, string>();
  for (const plan of catalog.subscriptions)
    for (const id of candidatePlanIds(plan, sandbox, config))
      if (!knownPlanToProduct.has(id)) knownPlanToProduct.set(id, plan.id);

  const isActiveSub = (s: AutumnSubscription) =>
    knownPlanToProduct.has(s.planId) &&
    s.status === "active" &&
    !s.pastDue &&
    (s.expiresAt === null || s.expiresAt > Date.now());
  const active = (state: AutumnCustomer) =>
    state.subscriptions.find((s) => isActiveSub(s) && !isSandboxSub(s)) ??
    state.subscriptions.find(isActiveSub);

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
    for (const id of candidatePlanIds(product, sandbox, config)) {
      const res = await plansGet(client, { planId: id });
      if (res.ok && planMatchesProduct(res.value, product, id, creditFeature)) return id;
    }
    throw new ConvexError("Autumn pricing or credits do not match this offer.");
  }

  async function checkProduct(id: string, targetSource?: Status["source"]) {
    const product = catalog.productFor(id);
    if (!product) throw new ConvexError("Unknown product.");
    const subscription = active(await customer()),
      planId = await resolveCatalogPlanId(product);
    if (isSubscription(product) && subscription) {
      if (targetSource && sourceOf(subscription) !== targetSource)
        throw new ConvexError("Manage your active plan in its original store.");
      if (subscription.planId === planId) throw new ConvexError("You already have this plan.");
    }
    return { product, planId };
  }

  const cancelSub = async (subscriptionId: string, planId: string) =>
    unwrap(
      await billingUpdate(client, {
        customerId,
        subscriptionId,
        noBillingChanges: true,
        planId,
        cancelAction: "cancel_immediately",
      }),
    );

  const replaceSub = async (
    previous: AutumnSubscription,
    next: Parameters<typeof billingAttach>[1],
  ) => {
    await cancelSub(previous.id, previous.planId);
    try {
      unwrap(await billingAttach(client, next));
    } catch (err) {
      await billingAttach(client, {
        customerId,
        subscriptionId: previous.id,
        noBillingChanges: true,
        planId: previous.planId,
        ...CARRY_OVER,
        ...(previous.expiresAt !== null ? { endsAt: previous.expiresAt } : {}),
      }).catch(() => {});
      throw err;
    }
  };

  return {
    check: async (id: string, targetSource?: Status["source"]) =>
      (await checkProduct(id, targetSource)).product,
    async status(env: PaymentEnv): Promise<Status> {
      const state = await customer(),
        sub = active(state);
      return {
        credits: roundCredits(state.balances[creditFeature]?.remaining ?? 0),
        plan: sub ? (knownPlanToProduct.get(sub.planId) ?? null) : null,
        source: sub ? sourceOf(sub) : null,
        sandbox,
        apple: storeReady(env, "apple"),
        google: storeReady(env, "google"),
      };
    },
    async checkCredits(requiredBalance = 1): Promise<{ allowed: boolean; balance: number }> {
      const required =
        Number.isFinite(requiredBalance) && requiredBalance > 0 ? requiredBalance : 1e-6;
      const res = await autumnCheck(client, {
        customerId,
        featureId: creditFeature,
        requiredBalance: required,
      });
      if (!res.ok) {
        const balance = (await customer()).balances[creditFeature]?.remaining ?? 0;
        return { allowed: balance >= required, balance };
      }
      return { allowed: Boolean(res.value.allowed), balance: res.value.balance?.remaining ?? 0 };
    },
    async trackCredits(
      value: number,
      optsOrKey?: string | TrackOptions,
    ): Promise<{ balance: number | null; duplicate: boolean }> {
      const amount = Number.isFinite(value) && value > 0 ? Math.round(value * 1e6) / 1e6 : 0;
      if (amount <= 0) return { balance: null, duplicate: false };
      const opts: TrackOptions =
        typeof optsOrKey === "string" ? { idempotencyKey: optsOrKey } : (optsOrKey ?? {});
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
      return requireHttpsUrl(
        unwrap(
          await billingAttach(client, {
            customerId,
            planId,
            redirectMode: "always",
            enablePlan: "on_payment",
            successUrl: new URL(config.successPath ?? "/?billing=success", site).href,
            ...(isSubscription(product)
              ? {}
              : { featureQuantities: [{ featureId: creditFeature, quantity: product.credits }] }),
          }),
        ).paymentUrl,
      );
    },
    async portal(site: string) {
      const sub = active(await customer());
      if (!sub || sourceOf(sub) !== "web") throw new ConvexError("Manage this plan in its store.");
      return requireHttpsUrl(
        unwrap(await billingOpenCustomerPortal(client, { customerId, returnUrl: site })).url,
      );
    },
    async sync(purchase: VerifiedPurchase) {
      const { store, product, order, expires, revoked } = purchase,
        subscriptionId = `${store}_${purchase.sandbox ? "sandbox_" : ""}${order}`;
      const state = await customer(),
        existing = state.subscriptions.find((s) => s.id === subscriptionId);
      if (revoked || (expires !== undefined && expires <= Date.now())) {
        if (existing || !isSubscription(product))
          await cancelSub(
            subscriptionId,
            existing?.planId ?? autumnPlanId(product, sandbox, config),
          );
        return;
      }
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
          ...CARRY_OVER,
        });
        return;
      }
      const sub = active(state),
        planId = await resolveCatalogPlanId(product);
      if (isSubscription(product)) {
        if (!expires) throw new ConvexError("Invalid subscription.");
        if (sub) {
          if (purchase.sandbox && !isSandboxSub(sub))
            throw new ConvexError("A sandbox purchase cannot replace an active live subscription.");
          if (sourceOf(sub) !== store) throw new ConvexError("Another subscription is active.");
          if (
            isSandboxSub(sub) === Boolean(purchase.sandbox) &&
            sub.planId === planId &&
            sub.expiresAt &&
            sub.expiresAt >= expires
          )
            return;
        }
      }
      const attachReq: Parameters<typeof billingAttach>[1] = {
        customerId,
        subscriptionId,
        noBillingChanges: true,
        planId,
        ...(isSubscription(product)
          ? {}
          : { featureQuantities: [{ featureId: creditFeature, quantity: product.credits }] }),
        ...(expires !== undefined ? { endsAt: expires } : {}),
      };
      if (isSubscription(product) && sub) await replaceSub(sub, attachReq);
      else unwrap(await billingAttach(client, attachReq));
    },
  };
}
