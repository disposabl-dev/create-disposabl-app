import { ConvexError, v, type Infer } from "convex/values";
import type { Store } from "../../payments";

const optStr = v.optional(v.string());
export const paymentEnv = {
  AUTUMN_SECRET_KEY: optStr,
  APP_STORE_ISSUER_ID: optStr,
  APP_STORE_KEY_ID: optStr,
  APP_STORE_PRIVATE_KEY: optStr,
  GOOGLE_PLAY_SERVICE_ACCOUNT: optStr,
  STORE_WEBHOOK_SECRET: optStr,
};
export type PaymentEnv = { [K in keyof typeof paymentEnv]?: string };
export const mobileStore = v.union(v.literal("apple"), v.literal("google"));
export const receipt = v.object({
  store: mobileStore,
  token: v.string(),
  subscription: v.boolean(),
});

const statusFields = {
  credits: v.number(),
  plan: v.union(v.string(), v.null()),
  source: v.union(mobileStore, v.literal("web"), v.null()),
  sandbox: v.boolean(),
  apple: v.boolean(),
  google: v.boolean(),
};
export const status = v.object(statusFields);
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
export const balanceStatus = v.object({ ...statusFields, products: v.array(catalogProduct) });
export type BalanceStatus = Infer<typeof balanceStatus>;

const readAutumnKey = (env: PaymentEnv): string | null => {
  const key = env.AUTUMN_SECRET_KEY?.trim();
  return key && /^am_sk_(test|live)_/.test(key) ? key : null;
};

export function autumnKey(env: PaymentEnv, enabled = true): string {
  if (!enabled) throw new ConvexError("Payments are disabled.");
  const key = readAutumnKey(env);
  if (!key) throw new ConvexError("Configure AUTUMN_SECRET_KEY on the Convex deployment.");
  return key;
}

export const autumnConfigured = (env: PaymentEnv, enabled = true): string | null =>
  enabled ? readAutumnKey(env) : null;
export const storeReady = (env: PaymentEnv, store: Store): boolean =>
  store === "apple"
    ? !!(env.APP_STORE_ISSUER_ID && env.APP_STORE_KEY_ID && env.APP_STORE_PRIVATE_KEY)
    : !!env.GOOGLE_PLAY_SERVICE_ACCOUNT;
