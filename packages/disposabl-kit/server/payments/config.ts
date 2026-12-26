import { ConvexError, v, type Infer } from "convex/values";
import type { Store } from "../../payments";

const optional = v.optional(v.string());
export const paymentEnv = {
  AUTUMN_SECRET_KEY: optional,
  APP_STORE_ISSUER_ID: optional,
  APP_STORE_KEY_ID: optional,
  APP_STORE_PRIVATE_KEY: optional,
  GOOGLE_PLAY_SERVICE_ACCOUNT: optional,
  STORE_WEBHOOK_SECRET: optional,
};

export type PaymentEnv = { [K in keyof typeof paymentEnv]?: string };
export const mobileStore = v.union(v.literal("apple"), v.literal("google"));
export const receipt = v.object({
  store: mobileStore,
  token: v.string(),
  subscription: v.boolean(),
  restore: v.optional(v.boolean()),
  signedTransaction: v.optional(v.string()),
});

export const status = v.object({
  credits: v.number(),
  plan: v.union(v.string(), v.null()),
  source: v.union(mobileStore, v.literal("web"), v.null()),
  sandbox: v.boolean(),
  apple: v.boolean(),
  google: v.boolean(),
});
export type Status = Infer<typeof status>;

export const catalogProduct = v.object({
  id: v.string(),
  kind: v.union(v.literal("subscription"), v.literal("topup")),
  name: v.string(),
  tagline: v.string(),
  dollars: v.number(),
  credits: v.number(),
  interval: v.optional(v.union(v.literal("month"), v.literal("year"))),
});
export type CatalogProductSummary = Infer<typeof catalogProduct>;

export const balanceStatus = v.object({
  credits: v.number(),
  plan: v.union(v.string(), v.null()),
  source: v.union(mobileStore, v.literal("web"), v.null()),
  sandbox: v.boolean(),
  apple: v.boolean(),
  google: v.boolean(),
  products: v.array(catalogProduct),
});
export type BalanceStatus = Infer<typeof balanceStatus>;

export function autumnKey(env: PaymentEnv, enabled = true) {
  if (!enabled) throw new ConvexError("Payments are disabled.");
  const key = env.AUTUMN_SECRET_KEY?.trim();
  if (!key || !/^am_sk_(test|live)_/.test(key)) {
    throw new ConvexError("Configure AUTUMN_SECRET_KEY on the Convex deployment.");
  }
  return key;
}

export function autumnConfigured(env: PaymentEnv, enabled = true): string | null {
  if (!enabled) return null;
  const key = env.AUTUMN_SECRET_KEY?.trim();
  return key && /^am_sk_(test|live)_/.test(key) ? key : null;
}

export function storeReady(env: PaymentEnv, store: Store) {
  return store === "apple"
    ? !!(env.APP_STORE_ISSUER_ID && env.APP_STORE_KEY_ID && env.APP_STORE_PRIVATE_KEY)
    : !!env.GOOGLE_PLAY_SERVICE_ACCOUNT;
}
