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
  /** Optional billing overrides (e.g. custom `successPath` or Autumn plan ID mapping). */
  billing?: Omit<BillingConfig, "catalog">;
  /** Optional override for checkout/portal return origin (defaults to `deploymentOrigin(env)`). */
  origin?: () => string;
  /** Override API/CLI/MCP exposure for `balance`, `checkout`, and `portal` (defaults to `features.paymentsEnabled`). */
  expose?: Platforms;
};

const storeAccount = makeFunctionReference<"mutation", { userId: UserId }, string>("payments:storeAccount");
const owner = makeFunctionReference<"query", { token: string }, UserId | null>("payments:owner");
const reconcile = makeFunctionReference<"action", { receipt: Receipt; userId?: UserId }, null>(
  "payments:reconcile",
);

const exposedBuilders = createExposedBuilders({
  internalQuery: internalQueryGeneric,
  internalMutation: internalMutationGeneric,
  internalAction: internalActionGeneric,
});

function summarizeCatalog(catalog: PaymentsCatalog): CatalogProductSummary[] {
  return catalog.products.map((product) => ({
    id: product.id,
    kind: product.kind,
    name: product.name,
    tagline: product.tagline,
    dollars: product.dollars,
    credits: product.credits,
    ...(isSubscription(product) ? { interval: product.interval ?? "month" } : {}),
  }));
}

export function paymentsApi({
  env,
  features,
  catalog,
  billing: billingOverrides,
  origin,
  expose,
}: Options) {
  const billingConfig: BillingConfig = { catalog, ...billingOverrides };
  const key = () => autumnKey(env, features.paymentsEnabled);
  const siteOrigin = () => (origin ? origin() : deploymentOrigin(env));
  const exposedPlatforms = expose ?? features.paymentsEnabled;

  async function account(ctx: GenericActionCtx<GenericDataModel>) {
    const userId = await requireUserId(ctx);
    return { userId, customer: billing(key(), userId, billingConfig) };
  }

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
        const { customer } = await account(ctx);
        const site = siteOrigin();
        const url =
          productId === undefined ? await customer.portal(site) : await customer.checkout(productId, site);
        return { url };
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
        const secret = key();
        const sandbox = secret.startsWith("am_sk_test_");
        const { purchase, finish } = await verify(env, receipt, sandbox, { catalog, ...features });
        // Test deployments must never accept live or unmarked receipts. Production deployments
        // allow Apple App Store Review / TestFlight and Play License Tester sandbox receipts
        // (prefixed as `<store>_sandbox_<order>`, never allowed to replace an active live plan).
        if (sandbox && !purchase.sandbox) {
          throw new ConvexError("Purchase does not match this deployment.");
        }
        const id = await ctx.runQuery(owner, { token: purchase.account });
        if (!id || (userId && userId !== id)) throw new ConvexError("Purchase belongs to another account.");
        await billing(secret, id, billingConfig).sync(purchase);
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
        const secret = autumnConfigured(env, features.paymentsEnabled);
        if (!secret) return { enabled: false, allowed: true, balance: 0, plan: null };
        const customer = billing(secret, userId, billingConfig);
        const res = await customer.checkCredits(required);
        if (res.allowed) {
          return { enabled: true, allowed: true, balance: res.balance, plan: null };
        }
        const full = await customer.status(env).catch(() => null);
        return {
          enabled: true,
          allowed: false,
          balance: full?.credits ?? res.balance,
          plan: full?.plan ?? null,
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
        const secret = autumnConfigured(env, features.paymentsEnabled);
        if (!secret || credits <= 0) return { enabled: Boolean(secret), balance: null, duplicate: false };
        const res = await billing(secret, userId, billingConfig).trackCredits(credits, {
          idempotencyKey,
          ...(properties ? { properties } : {}),
          async: false,
        });
        return { enabled: true, balance: res.balance, duplicate: res.duplicate };
      },
    }),
    balance: exposedBuilders.internalAction({
      platforms: exposedPlatforms,
      description: "Read your current subscription, remaining credits, and available catalog products from Autumn.",
      args: { userId: v.id("users") },
      returns: balanceStatus,
      handler: async (_ctx, { userId }) => {
        const currentStatus = await billing(key(), userId, billingConfig).status(env);
        return { ...currentStatus, products: summarizeCatalog(catalog) };
      },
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
        const url = await billing(key(), userId, billingConfig).checkout(resolvedId, siteOrigin());
        return { url, productId: resolvedId };
      },
    }),
    portal: exposedBuilders.internalAction({
      platforms: exposedPlatforms,
      description: "Create a hosted Stripe customer billing portal link via Autumn to manage an active web subscription.",
      args: { userId: v.id("users") },
      returns: v.object({ url: v.string() }),
      handler: async (_ctx, { userId }) => ({
        url: await billing(key(), userId, billingConfig).portal(siteOrigin()),
      }),
    }),
  };
}

export function storeWebhook({ env, catalog, features }: Pick<Options, "env" | "catalog" | "features">) {
  return httpActionGeneric(async (ctx, request) => {
    const secret = env.STORE_WEBHOOK_SECRET?.trim();
    const params = new URL(request.url).searchParams;
    const provided = params.get("token") ?? params.get("key");
    if (!features.paymentsEnabled || !secret || provided !== secret) {
      return new Response(null, { status: 401 });
    }
    // Notifications are lookup hints only. Always verify against the store before crediting.
    const body = await request.json().catch(() => null);
    if (!body) return new Response(null, { status: 400 });
    const receipt = notification(body, { catalog, ...features });
    if (receipt) await ctx.runAction(reconcile, { receipt });
    return new Response(null, { status: 204 });
  });
}
