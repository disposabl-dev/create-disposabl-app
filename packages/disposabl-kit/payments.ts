export type PlanProduct = {
  readonly id: string;
  readonly kind: "subscription";
  readonly name: string;
  readonly tagline: string;
  readonly dollars: number;
  readonly credits: number;
  readonly interval?: "month" | "year";
  readonly autumnPlanId?: string;
  readonly sandboxAutumnPlanId?: string;
  readonly fallbackSandboxAutumnPlanIds?: readonly string[];
  readonly basePlanId?: string;
};

export type TopupProduct = {
  readonly id: string;
  readonly kind: "topup";
  readonly name: string;
  readonly tagline: string;
  readonly dollars: number;
  readonly credits: number;
  readonly autumnPlanId?: string;
  readonly sandboxAutumnPlanId?: string;
};

export type Product = PlanProduct | TopupProduct;
export type StoreProduct = Product;
export type Store = "apple" | "google";
export type Receipt = { store: Store; token: string; subscription: boolean };

export type PaymentsCatalog<
  P extends PlanProduct = PlanProduct,
  T extends TopupProduct = TopupProduct,
> = {
  readonly creditFeature: string;
  readonly plans: readonly P[];
  readonly subscriptions: readonly P[];
  readonly topups: readonly T[];
  readonly products: readonly (P | T)[];
  productFor: (id: string) => (P | T) | undefined;
  storeProductFor: (id: string) => (P | T) | undefined;
};

export function definePaymentsCatalog<
  const P extends readonly PlanProduct[],
  const T extends readonly TopupProduct[],
>(config: { creditFeature: string; plans: P; topups: T }): PaymentsCatalog<P[number], T[number]> {
  const creditFeature = config.creditFeature.trim();
  if (!creditFeature) throw new Error("Payments catalog requires a non-empty creditFeature.");
  const products = [...config.plans, ...config.topups] as readonly (P[number] | T[number])[];
  const byId = new Map<string, P[number] | T[number]>();
  for (const p of products) {
    if (byId.has(p.id)) throw new Error(`Duplicate payment product ID: ${p.id}`);
    byId.set(p.id, p);
  }
  const productFor = (id: string) => byId.get(id);
  return {
    creditFeature,
    plans: config.plans,
    subscriptions: config.plans,
    topups: config.topups,
    products,
    productFor,
    storeProductFor: productFor,
  };
}

export const isSubscription = (product: Product): product is PlanProduct =>
  product.kind === "subscription";
export const googleBasePlanId = (product: PlanProduct, fallback?: string): string =>
  product.basePlanId ?? fallback ?? (product.interval === "year" ? "yearly" : "monthly");
export const productFor = <P extends PlanProduct, T extends TopupProduct>(
  catalog: PaymentsCatalog<P, T>,
  id: string,
): (P | T) | undefined => catalog.productFor(id);
export const roundCredits = (credits: number): number =>
  Number.isFinite(credits) && credits > 0 ? Math.round(credits) : 0;
export const formatCredits = (credits: number): string => roundCredits(credits).toLocaleString();

export type UsagePricing = {
  uncachedInputPerMillionUsd?: number;
  cachedInputPerMillionUsd?: number;
  outputPerMillionUsd?: number;
  creditsPerUsd?: number;
};

export function creditsFromUsage(
  usage: {
    costUsd?: number;
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
  },
  pricing: UsagePricing = {},
): number {
  const creditsPerUsd = pricing.creditsPerUsd ?? 100,
    cost = usage.costUsd ?? 0;
  if (Number.isFinite(cost) && cost > 0) return Math.max(1, Math.ceil(cost * creditsPerUsd));
  const input = Math.max(0, usage.inputTokens ?? 0),
    cached = Math.min(input, Math.max(0, usage.cachedInputTokens ?? 0));
  const uncached = Math.max(0, input - cached),
    output = Math.max(0, usage.outputTokens ?? 0);
  if (!uncached && !cached && !output) return 0;
  const usd =
    (uncached * (pricing.uncachedInputPerMillionUsd ?? 1.5) +
      cached * (pricing.cachedInputPerMillionUsd ?? 0.15) +
      output * (pricing.outputPerMillionUsd ?? 6.0)) /
    1_000_000;
  return Math.max(1, Math.ceil(usd * creditsPerUsd));
}
