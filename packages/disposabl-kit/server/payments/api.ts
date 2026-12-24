import {
  actionGeneric,
  httpActionGeneric,
  internalActionGeneric,
  makeFunctionReference,
  type GenericActionCtx,
  type GenericDataModel,
} from "convex/server";
import { ConvexError, type GenericId, v } from "convex/values";
import type { DisposablFeatures } from "../../features";
import type { PaymentsCatalog, Receipt } from "../../payments";
import { requireUserId } from "../lib/auth";
import { deploymentOrigin, type DeploymentEnv } from "../lib/deployment";
import { billing } from "./autumn";
import { autumnKey, mobileStore, receipt, status, storeReady, type PaymentEnv } from "./config";
import { notification, verify } from "./stores";

type UserId = GenericId<"users">;
type Options = {
  env: PaymentEnv & DeploymentEnv;
  features: Pick<DisposablFeatures, "paymentsEnabled" | "iosBundleId" | "androidApplicationId">;
  catalog: PaymentsCatalog;
};

const storeAccount = makeFunctionReference<"mutation", { userId: UserId }, string>("payments:storeAccount");
const owner = makeFunctionReference<"query", { token: string }, UserId | null>("payments:owner");
const reconcile = makeFunctionReference<"action", { receipt: Receipt; userId?: UserId }, null>(
  "payments:reconcile",
);

export function paymentsApi({ env, features, catalog }: Options) {
  const key = () => autumnKey(env, features.paymentsEnabled);
  async function account(ctx: GenericActionCtx<GenericDataModel>) {
    const userId = await requireUserId(ctx);
    return { userId, customer: billing(key(), userId, { catalog }) };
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
        const site = deploymentOrigin(env);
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
        if (purchase.legacyOwnership || purchase.sandbox !== sandbox) {
          throw new ConvexError("Purchase does not match this deployment.");
        }
        const id = await ctx.runQuery(owner, { token: purchase.account });
        if (!id || (userId && userId !== id)) throw new ConvexError("Purchase belongs to another account.");
        await billing(secret, id, { catalog }).sync(purchase);
        await finish?.();
        return null;
      },
    }),
  };
}

export function storeWebhook({ env, catalog, features }: Options) {
  return httpActionGeneric(async (ctx, request) => {
    const secret = env.STORE_WEBHOOK_SECRET?.trim();
    if (!features.paymentsEnabled || !secret || new URL(request.url).searchParams.get("token") !== secret) {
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
