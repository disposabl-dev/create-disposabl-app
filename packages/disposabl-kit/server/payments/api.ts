import {
  actionGeneric,
  httpActionGeneric,
  internalActionGeneric,
  internalMutationGeneric,
  internalQueryGeneric,
  makeFunctionReference,
  type GenericActionCtx,
  type GenericDataModel,
} from "convex/server";
import { ConvexError, type GenericId, v } from "convex/values";
import type { DisposablFeatures } from "../../features";
import { isSubscription, type PaymentsCatalog, type Receipt } from "../../payments";
import { requireUserId } from "../lib/auth";
import { deploymentOrigin, type DeploymentEnv } from "../lib/deployment";
import { createExposedBuilders, type Platforms } from "../lib/functions";
import { billing, type BillingConfig } from "./autumn";
import {
  autumnConfigured,
  autumnKey,
  balanceStatus,
  mobileStore,
  receipt,
  status,
  storeReady,
  type CatalogProductSummary,
  type PaymentEnv,
} from "./config";
import { notification, verify } from "./stores";

type UserId = GenericId<"users">;
type Options = {
  env: PaymentEnv & DeploymentEnv;
  features: Pick<DisposablFeatures, "paymentsEnabled" | "iosBundleId" | "androidApplicationId">;
  catalog: PaymentsCatalog;
  billing?: Omit<BillingConfig, "catalog">;
  origin?: () => string;
  expose?: Platforms;
};

const storeAccount = makeFunctionReference<"mutation", { userId: UserId }, string>(
  "payments:storeAccount",
);
const owner = makeFunctionReference<"query", { token: string }, UserId | null>("payments:owner");
const reconcile = makeFunctionReference<"action", { receipt: Receipt; userId?: UserId }, null>(
  "payments:reconcile",
);
const exposedBuilders = createExposedBuilders({
  internalQuery: internalQueryGeneric,
  internalMutation: internalMutationGeneric,
  internalAction: internalActionGeneric,
});
const summarizeCatalog = (catalog: PaymentsCatalog): CatalogProductSummary[] =>
  catalog.products.map((p) => ({
    id: p.id,
    kind: p.kind,
    name: p.name,
    tagline: p.tagline,
    dollars: p.dollars,
    credits: p.credits,
    ...(isSubscription(p) ? { interval: p.interval ?? "month" } : {}),
  }));

export function paymentsApi({
  env,
  features,
  catalog,
  billing: billingOverrides,
  origin,
  expose,
}: Options) {
  const billingConfig: BillingConfig = { catalog, ...billingOverrides },
    key = () => autumnKey(env, features.paymentsEnabled);
  const siteOrigin = () => (origin ? origin() : deploymentOrigin(env)),
    exposedPlatforms = expose ?? features.paymentsEnabled;
  const forUser = (userId: UserId, secret = key()) => billing(secret, userId, billingConfig);
  const configuredFor = (userId: UserId) => {
    const s = autumnConfigured(env, features.paymentsEnabled);
    return s ? forUser(userId, s) : null;
  };
  const account = async (ctx: GenericActionCtx<GenericDataModel>) => {
    const userId = await requireUserId(ctx);
    return { userId, customer: forUser(userId) };
  };

  return {
    current: actionGeneric({
      args: {},
      returns: status,
      handler: async (ctx) => (await account(ctx)).customer.status(env),
    }),
    open: actionGeneric({
      args: { productId: v.optional(v.string()) },
      returns: v.object({ url: v.string() }),
      handler: async (ctx, { productId }) => {
        const { customer } = await account(ctx),
          site = siteOrigin();
        return {
          url:
            productId === undefined
              ? await customer.portal(site)
              : await customer.checkout(productId, site),
        };
      },
    }),
    prepare: actionGeneric({
      args: { store: mobileStore, productId: v.string() },
      returns: v.string(),
      handler: async (ctx, { store, productId }) => {
        const { userId, customer } = await account(ctx);
        if (!storeReady(env, store)) throw new ConvexError("Store purchases are unavailable.");
        await customer.check(productId, store);
        return ctx.runMutation(storeAccount, { userId });
      },
    }),
    sync: actionGeneric({
      args: { receipt },
      returns: v.null(),
      handler: async (ctx, args) => {
        const userId = await requireUserId(ctx);
        key();
        return ctx.runAction(reconcile, { ...args, userId });
      },
    }),
    reconcile: internalActionGeneric({
      args: { receipt, userId: v.optional(v.id("users")) },
      returns: v.null(),
      handler: async (ctx, { receipt, userId }) => {
        const secret = key(),
          sandbox = secret.startsWith("am_sk_test_");
        const { purchase, finish } = await verify(env, receipt, sandbox, { catalog, ...features });
        if (sandbox && !purchase.sandbox)
          throw new ConvexError("Purchase does not match this deployment.");
        const id = await ctx.runQuery(owner, { token: purchase.account });
        if (!id || (userId && userId !== id))
          throw new ConvexError("Purchase belongs to another account.");
        await forUser(id, secret).sync(purchase);
        await finish?.();
        return null;
      },
    }),
    checkCredits: internalActionGeneric({
      args: { userId: v.id("users"), required: v.optional(v.number()) },
      returns: v.object({
        enabled: v.boolean(),
        allowed: v.boolean(),
        balance: v.number(),
        plan: v.union(v.string(), v.null()),
      }),
      handler: async (_ctx, { userId, required = 1 }) => {
        const customer = configuredFor(userId);
        if (!customer) return { enabled: false, allowed: true, balance: 0, plan: null };
        const res = await customer.checkCredits(required);
        if (res.allowed) return { enabled: true, allowed: true, balance: res.balance, plan: null };
        return {
          enabled: true,
          allowed: false,
          balance: res.balance,
          plan: (await customer.status(env).catch(() => null))?.plan ?? null,
        };
      },
    }),
    deductCredits: internalActionGeneric({
      args: {
        userId: v.id("users"),
        credits: v.number(),
        idempotencyKey: v.string(),
        properties: v.optional(v.record(v.string(), v.any())),
      },
      returns: v.object({
        enabled: v.boolean(),
        balance: v.union(v.number(), v.null()),
        duplicate: v.boolean(),
      }),
      handler: async (_ctx, { userId, credits, idempotencyKey, properties }) => {
        const customer = configuredFor(userId);
        if (!customer || credits <= 0)
          return { enabled: Boolean(customer), balance: null, duplicate: false };
        const res = await customer.trackCredits(credits, {
          idempotencyKey,
          ...(properties ? { properties } : {}),
          async: false,
        });
        return { enabled: true, balance: res.balance, duplicate: res.duplicate };
      },
    }),
    balance: exposedBuilders.internalAction({
      platforms: exposedPlatforms,
      description:
        "Read your current subscription, remaining credits, and available catalog products from Autumn.",
      args: { userId: v.id("users") },
      returns: balanceStatus,
      handler: async (_ctx, { userId }) => ({
        ...(await forUser(userId).status(env)),
        products: summarizeCatalog(catalog),
      }),
    }),
    checkout: exposedBuilders.internalAction({
      platforms: exposedPlatforms,
      description:
        "Create a hosted Stripe browser checkout link via Autumn for a subscription or credit top-up (defaults to the first catalog plan when productId is omitted).",
      args: { userId: v.id("users"), productId: v.optional(v.string()) },
      returns: v.object({ url: v.string(), productId: v.string() }),
      handler: async (_ctx, { userId, productId }) => {
        const resolvedId = productId ?? catalog.plans[0]?.id ?? catalog.products[0]?.id;
        if (!resolvedId) throw new ConvexError("No products configured.");
        return {
          url: await forUser(userId).checkout(resolvedId, siteOrigin()),
          productId: resolvedId,
        };
      },
    }),
    portal: exposedBuilders.internalAction({
      platforms: exposedPlatforms,
      description:
        "Create a hosted Stripe customer billing portal link via Autumn to manage an active web subscription.",
      args: { userId: v.id("users") },
      returns: v.object({ url: v.string() }),
      handler: async (_ctx, { userId }) => ({ url: await forUser(userId).portal(siteOrigin()) }),
    }),
  };
}

export function storeWebhook({
  env,
  catalog,
  features,
}: Pick<Options, "env" | "catalog" | "features">) {
  return httpActionGeneric(async (ctx, request) => {
    const secret = env.STORE_WEBHOOK_SECRET?.trim();
    if (
      !features.paymentsEnabled ||
      !secret ||
      new URL(request.url).searchParams.get("token") !== secret
    )
      return new Response(null, { status: 401 });
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body))
      return new Response(null, { status: 400 });
    const parsed = notification(body as Record<string, unknown>, { catalog, ...features });
    if (parsed) await ctx.runAction(reconcile, { receipt: parsed });
    return new Response(null, { status: 204 });
  });
}
