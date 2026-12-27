// Shared payment catalog types and helpers. Apps pass their own products,
// pricing, and credit feature ID; the server maps them to Autumn & native stores.
export type PlanProduct = {
  readonly id: string
  readonly kind: 'subscription'
  readonly name: string
  readonly tagline: string
  readonly dollars: number
  readonly credits: number
  /** Billing interval for this subscription (defaults to "month"). */
  readonly interval?: 'month' | 'year'
  /** Autumn plan ID when it differs from the store product ID. */
  readonly autumnPlanId?: string
  /** Optional sandbox-only Autumn plan ID override. */
  readonly sandboxAutumnPlanId?: string
  /** Optional additional sandbox fallback Autumn plan IDs. */
  readonly fallbackSandboxAutumnPlanIds?: readonly string[]
  /** Expected Google Play basePlanId for this subscription (defaults to "monthly"). */
  readonly basePlanId?: string
}

export type TopupProduct = {
  readonly id: string
  readonly kind: 'topup'
  readonly name: string
  readonly tagline: string
  readonly dollars: number
  readonly credits: number
  /** Autumn add-on plan ID when it differs from the store product ID. */
  readonly autumnPlanId?: string
  /** Optional sandbox-only Autumn plan ID override. */
  readonly sandboxAutumnPlanId?: string
}

export type Product = PlanProduct | TopupProduct
export type StoreProduct = Product
export type Store = 'apple' | 'google'

export type Receipt = {
  store: Store
  token: string
  subscription: boolean
}

export type PaymentsCatalog<
  P extends PlanProduct = PlanProduct,
  T extends TopupProduct = TopupProduct,
> = {
  readonly creditFeature: string
  readonly plans: readonly P[]
  readonly subscriptions: readonly P[]
  readonly topups: readonly T[]
  readonly products: readonly (P | T)[]
  productFor: (id: string) => (P | T) | undefined
  storeProductFor: (id: string) => (P | T) | undefined
}

export function definePaymentsCatalog<
  const P extends readonly PlanProduct[],
  const T extends readonly TopupProduct[],
>(config: { creditFeature: string; plans: P; topups: T }): PaymentsCatalog<P[number], T[number]> {
  const creditFeature = config.creditFeature.trim()
  if (!creditFeature) throw new Error('Payments catalog requires a non-empty creditFeature.')
  const products = [...config.plans, ...config.topups] as readonly (P[number] | T[number])[]
  const byId = new Map<string, P[number] | T[number]>()
  for (const product of products) {
    if (byId.has(product.id)) {
      throw new Error(`Duplicate payment product ID: ${product.id}`)
    }
    byId.set(product.id, product)
  }
  const productFor = (id: string) => byId.get(id)
  return {
    creditFeature,
    plans: config.plans,
    subscriptions: config.plans,
    topups: config.topups,
    products,
    productFor,
    storeProductFor: productFor,
  }
}

export function isSubscription(product: Product): product is PlanProduct {
  return product.kind === 'subscription'
}

export function googleBasePlanId(product: PlanProduct, fallback?: string): string {
  return product.basePlanId ?? fallback ?? (product.interval === 'year' ? 'yearly' : 'monthly')
}

export function productFor<P extends PlanProduct, T extends TopupProduct>(
  catalog: PaymentsCatalog<P, T>,
  id: string,
): (P | T) | undefined {
  return catalog.productFor(id)
}

export function roundCredits(credits: number): number {
  return Number.isFinite(credits) && credits > 0 ? Math.round(credits) : 0
}

export function formatCredits(credits: number): string {
  return roundCredits(credits).toLocaleString()
}

export type UsagePricing = {
  /** USD per 1M uncached input tokens (default: $1.50). */
  uncachedInputPerMillionUsd?: number
  /** USD per 1M cached input tokens (default: $0.15). */
  cachedInputPerMillionUsd?: number
  /** USD per 1M output tokens (default: $6.00). */
  outputPerMillionUsd?: number
  /** Credits per USD (default: 100, i.e. 1 credit = $0.01). */
  creditsPerUsd?: number
}

// 1 credit = $0.01 of metered AI/build usage by default (matching $5 = 500 top-up credits).
export function creditsFromUsage(
  usage: {
    costUsd?: number
    inputTokens?: number
    cachedInputTokens?: number
    outputTokens?: number
  },
  pricing: UsagePricing = {},
): number {
  const creditsPerUsd = pricing.creditsPerUsd ?? 100
  const cost = usage.costUsd ?? 0
  if (Number.isFinite(cost) && cost > 0) {
    return Math.max(1, Math.ceil(cost * creditsPerUsd))
  }
  const input = Math.max(0, usage.inputTokens ?? 0)
  const cached = Math.min(input, Math.max(0, usage.cachedInputTokens ?? 0))
  const uncachedInput = Math.max(0, input - cached)
  const output = Math.max(0, usage.outputTokens ?? 0)
  if (uncachedInput === 0 && cached === 0 && output === 0) return 0
  const uncachedRate = pricing.uncachedInputPerMillionUsd ?? 1.5
  const cachedRate = pricing.cachedInputPerMillionUsd ?? 0.15
  const outputRate = pricing.outputPerMillionUsd ?? 6.0
  const estimatedUsd =
    (uncachedInput * uncachedRate + cached * cachedRate + output * outputRate) / 1_000_000
  return Math.max(1, Math.ceil(estimatedUsd * creditsPerUsd))
}
