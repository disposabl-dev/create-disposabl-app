import { useExternalLegal } from '@disposabl/kit/client/auth/hooks'
import {
  usePayments,
  usePaymentsSession,
  type PaymentsSession,
} from '@disposabl/kit/client/payments'
import { formatCredits, isSubscription, type Product } from '@disposabl/kit/payments'
import { useQuery } from 'convex/react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { catalog } from '../../../payments'
import { createStore } from '../generated/store'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { Separator } from './ui/separator'
import { Skeleton } from './ui/skeleton'
import { Spinner } from './ui/spinner'

const store = createStore(catalog)
const { current, open, prepare, sync } = api.payments

export type PaymentsPanelProps = {
  /** Outcome-led heading for dedicated paywalls. */
  headline?: string
  /** Concrete proof points (included quotas, capabilities, or guarantees) shown before pricing. */
  proof?: readonly string[]
  /** Catalog plan ID to emphasize with the primary CTA (defaults to the highest-tier plan when multiple exist). */
  featuredPlanId?: string
  /** Public HTTPS site origin used for Terms of Use and Privacy Policy links on mobile paywalls. */
  site?: string
  /** Custom auto-renewal disclosure text (replaces the default store-review disclosure on mobile). */
  disclosure?: string
  /** Render inside an existing card/sheet container without nesting another bordered card. */
  embedded?: boolean
}

function formatPrice(
  product: Product,
  isNativeStore: boolean,
  offers: PaymentsSession['offers'],
): string | null {
  const suffix = isSubscription(product) ? (product.interval === 'year' ? '/yr' : '/mo') : ''
  if (isNativeStore) {
    const localized = offers?.[product.id]?.price
    return localized ? `${localized}${suffix}` : null
  }
  return `$${product.dollars}${suffix}`
}

function PaymentsPanelContent({
  session,
  headline,
  proof,
  featuredPlanId,
  site,
  disclosure,
  embedded = false,
}: PaymentsPanelProps & { session: PaymentsSession }) {
  const {
    status,
    offers,
    offersLoading,
    offersFailed,
    storeEnabled,
    failed,
    notice,
    busy,
    pendingProductId,
    platformMode,
    refresh,
    reloadOffers,
    buy,
    manage,
    restore,
  } = session

  const isNativeStore = platformMode !== 'web'
  const providers = useQuery(api.auth.providers, isNativeStore && !site ? {} : 'skip')
  const resolvedSite = site ?? providers?.site
  const legal = useExternalLegal(resolvedSite)

  const activePlan = status?.plan ? catalog.productFor(status.plan) : undefined
  const storeUnavailable = isNativeStore && !!status && !storeEnabled
  const pricesLoading =
    isNativeStore && storeEnabled && (offersLoading || offers === undefined) && !offersFailed

  const defaultFeaturedId =
    featuredPlanId ??
    (catalog.plans.length > 1
      ? catalog.plans.reduce((best, plan) => (plan.dollars > best.dollars ? plan : best)).id
      : catalog.plans[0]?.id)

  const otherStoreActive =
    !!activePlan &&
    !!status?.source &&
    (isNativeStore ? status.source !== platformMode : status.source !== 'web')

  const surfaceBody = (
    <>
      <div className="flex items-center justify-between gap-3 px-4 py-3.5">
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-medium text-muted-foreground">
            {activePlan ? activePlan.name : 'Free'}
          </span>
          {failed ? (
            <span className="text-sm font-medium text-foreground">Billing unavailable</span>
          ) : !status ? (
            <Skeleton className="mt-0.5 h-6 w-28" />
          ) : (
            <span className="text-xl leading-tight font-semibold tracking-tight text-foreground tabular-nums">
              {formatCredits(status.credits)} credits
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {failed && (
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 sm:min-h-9"
              disabled={busy}
              onClick={() => void refresh()}
            >
              Retry
            </Button>
          )}
          {status?.plan && (
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 sm:min-h-9"
              disabled={busy}
              onClick={() => void manage()}
            >
              Manage
            </Button>
          )}
        </div>
      </div>

      {status && isNativeStore && storeEnabled && offersFailed && !offers && (
        <>
          <Separator />
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-xs text-muted-foreground">Couldn’t load store prices.</span>
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 shrink-0 sm:min-h-9"
              disabled={busy || offersLoading}
              onClick={() => void reloadOffers()}
            >
              {offersLoading && <Spinner className="text-current" />}
              Retry
            </Button>
          </div>
        </>
      )}

      {status && !storeUnavailable && (
        <>
          {catalog.plans.map((plan) => {
            const isCurrent = status.plan === plan.id
            const isFeatured = !isCurrent && plan.id === defaultFeaturedId
            const isPending = pendingProductId === plan.id
            const price = formatPrice(plan, isNativeStore, offers)
            const disabled = busy || isCurrent || otherStoreActive || pricesLoading

            return (
              <div key={plan.id}>
                <Separator />
                <div className="flex flex-col gap-3 px-4 py-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <strong className="text-sm font-semibold text-foreground">
                          {plan.name}
                        </strong>
                        {isCurrent && (
                          <span className="text-xs font-medium text-muted-foreground">Current</span>
                        )}
                      </div>
                      <span className="text-xs leading-snug text-muted-foreground">
                        {plan.tagline}
                      </span>
                    </div>

                    {pricesLoading ? (
                      <Skeleton className="h-5 w-16 shrink-0" />
                    ) : (
                      <span className="shrink-0 text-sm font-semibold text-foreground tabular-nums">
                        {price ?? '—'}
                      </span>
                    )}
                  </div>

                  <Button
                    variant={isFeatured ? 'default' : 'outline'}
                    className="min-h-11 w-full sm:min-h-11"
                    disabled={disabled}
                    onClick={() => void buy(plan)}
                  >
                    {isPending && <Spinner className="text-current" />}
                    {isCurrent
                      ? 'Current plan'
                      : isPending
                        ? isNativeStore
                          ? 'Connecting to store…'
                          : 'Opening checkout…'
                        : activePlan
                          ? `Switch to ${plan.name}`
                          : `Choose ${plan.name}`}
                  </Button>
                </div>
              </div>
            )
          })}

          {catalog.topups.map((pack) => {
            const isPending = pendingProductId === pack.id
            const price = formatPrice(pack, isNativeStore, offers)
            const disabled = busy || pricesLoading

            return (
              <div key={pack.id}>
                <Separator />
                <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <strong className="text-sm font-semibold text-foreground">{pack.name}</strong>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {pack.tagline}
                    </span>
                  </div>

                  <Button
                    variant="outline"
                    className="min-h-11 shrink-0 tabular-nums sm:min-h-11"
                    disabled={disabled}
                    onClick={() => void buy(pack)}
                  >
                    {isPending && <Spinner className="text-current" />}
                    {pricesLoading ? 'Loading…' : price ? `Buy · ${price}` : 'Buy'}
                  </Button>
                </div>
              </div>
            )
          })}
        </>
      )}

      {storeUnavailable && (
        <>
          <Separator />
          <p className="m-0 px-4 py-3 text-xs text-muted-foreground">
            In-app purchases are unavailable in this build.
          </p>
        </>
      )}
    </>
  )

  return (
    <div className="flex flex-col gap-3">
      {headline && (
        <div className="flex flex-col gap-2 px-1">
          <h2 className="m-0 text-lg leading-tight font-semibold tracking-tight text-foreground">
            {headline}
          </h2>
          {proof && proof.length > 0 && (
            <ul className="m-0 flex flex-col gap-1.5 pl-4 text-sm leading-snug text-muted-foreground">
              {proof.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {embedded ? (
        <div className="flex flex-col overflow-hidden rounded-xl bg-muted/40">{surfaceBody}</div>
      ) : (
        <Card className="gap-0 overflow-hidden p-0">{surfaceBody}</Card>
      )}

      {(notice || legal.error) && (
        <p
          role="status"
          className="m-0 rounded-lg border border-border bg-muted px-3 py-2 text-xs leading-relaxed text-foreground"
        >
          {notice || legal.error}
        </p>
      )}

      {isNativeStore && (
        <div className="flex flex-col items-center gap-1.5 pt-0.5 text-center">
          {storeEnabled && (
            <Button
              variant="ghost"
              size="sm"
              className="min-h-11"
              disabled={busy}
              onClick={() => void restore()}
            >
              Restore purchases
            </Button>
          )}
          <p className="m-0 px-2 text-[11px] leading-relaxed text-muted-foreground">
            {disclosure ??
              'Subscriptions auto-renew unless canceled at least 24 hours before the end of the current period in your store account settings.'}
          </p>
          {legal.canOpen && (
            <div className="flex items-center justify-center gap-2 text-[11px] text-muted-foreground">
              <Button
                variant="link"
                size="sm"
                className="min-h-11 px-1 text-[11px] text-muted-foreground"
                onClick={legal.openTerms}
              >
                Terms of Use
              </Button>
              <span aria-hidden="true">·</span>
              <Button
                variant="link"
                size="sm"
                className="min-h-11 px-1 text-[11px] text-muted-foreground"
                onClick={legal.openPrivacy}
              >
                Privacy Policy
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function StandalonePaymentsPanel(props: PaymentsPanelProps) {
  const session = usePayments({ api: { current, open, prepare, sync }, catalog, store })
  return <PaymentsPanelContent session={session} {...props} />
}

export default function PaymentsPanel(props: PaymentsPanelProps) {
  const existing = usePaymentsSession()
  if (existing) return <PaymentsPanelContent session={existing} {...props} />
  return <StandalonePaymentsPanel {...props} />
}
