import { useQuery } from "convex/react";
import {
  formatCredits,
  isSubscription,
  type PaymentsCatalog,
  type Product,
} from "../../../payments";
import type { AuthApi } from "../../auth/client";
import { useExternalLegal } from "../../auth/hooks";
import { Button, Card, Separator, Skeleton, Spinner } from "../../ui";
import { AlertBanner, LegalLinks } from "../../ui/_shared";
import {
  usePayments,
  usePaymentsSession,
  type NativeStore,
  type PaymentsApi,
  type PaymentsSession,
} from "../index";

export type PaymentsPanelProps = {
  catalog: PaymentsCatalog;
  api?: PaymentsApi;
  store?: NativeStore;
  providersQuery?: AuthApi["providers"];
  headline?: string;
  proof?: readonly string[];
  featuredPlanId?: string;
  site?: string;
  disclosure?: string;
  embedded?: boolean;
};

function formatPrice(
  product: Product,
  isNativeStore: boolean,
  offers: PaymentsSession["offers"],
): string | null {
  const suffix = isSubscription(product) ? (product.interval === "year" ? "/yr" : "/mo") : "";
  if (!isNativeStore) return `$${product.dollars}${suffix}`;
  const localized = offers?.[product.id]?.price;
  return localized ? `${localized}${suffix}` : null;
}

function NativeStoreFooter({
  site,
  disclosure,
  storeEnabled,
  busy,
  onRestore,
}: {
  site?: string;
  disclosure?: string;
  storeEnabled: boolean;
  busy: boolean;
  onRestore: () => void;
}) {
  const legal = useExternalLegal(site);
  return (
    <div className="flex flex-col items-center gap-1.5 pt-0.5 text-center">
      {legal.error && (
        <AlertBanner tone="status" className="w-full text-left">
          {legal.error}
        </AlertBanner>
      )}
      {storeEnabled && (
        <Button variant="ghost" size="sm" className="min-h-11" disabled={busy} onClick={onRestore}>
          Restore purchases
        </Button>
      )}
      <p className="m-0 px-2 text-[11px] leading-relaxed text-muted-foreground">
        {disclosure ??
          "Subscriptions auto-renew unless canceled at least 24 hours before the end of the current period in your store account settings."}
      </p>
      {legal.canOpen && (
        <LegalLinks
          compact
          termsFirst
          onOpenPrivacy={legal.openPrivacy}
          onOpenTerms={legal.openTerms}
        />
      )}
    </div>
  );
}

function QueriedNativeStoreFooter({
  providersQuery,
  ...props
}: Omit<Parameters<typeof NativeStoreFooter>[0], "site"> & {
  providersQuery: AuthApi["providers"];
}) {
  return <NativeStoreFooter site={useQuery(providersQuery, {})?.site} {...props} />;
}

function PaymentsPanelContent({
  session,
  catalog,
  providersQuery,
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
  } = session;
  const isNativeStore = platformMode !== "web",
    activePlan = status?.plan ? catalog.productFor(status.plan) : undefined;
  const storeUnavailable = isNativeStore && !!status && !storeEnabled,
    pricesLoading =
      isNativeStore && storeEnabled && (offersLoading || offers === undefined) && !offersFailed;
  const defaultFeaturedId =
    featuredPlanId ??
    (catalog.plans.length > 1
      ? catalog.plans.reduce((a, b) => (b.dollars > a.dollars ? b : a)).id
      : catalog.plans[0]?.id);
  const otherStoreActive =
    !!activePlan &&
    !!status?.source &&
    (isNativeStore ? status.source !== platformMode : status.source !== "web");

  const surfaceBody = (
    <>
      <div className="flex items-center justify-between gap-3 px-4 py-3.5">
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-medium text-muted-foreground">
            {activePlan ? activePlan.name : "Free"}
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
              {offersLoading && <Spinner className="text-current" />}Retry
            </Button>
          </div>
        </>
      )}

      {status && !storeUnavailable && (
        <>
          {catalog.plans.map((plan) => {
            const isCurrent = status.plan === plan.id,
              isPending = pendingProductId === plan.id,
              price = formatPrice(plan, isNativeStore, offers);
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
                        {price ?? "—"}
                      </span>
                    )}
                  </div>
                  <Button
                    variant={!isCurrent && plan.id === defaultFeaturedId ? "default" : "outline"}
                    className="min-h-11 w-full sm:min-h-11"
                    disabled={busy || isCurrent || otherStoreActive || pricesLoading}
                    onClick={() => void buy(plan)}
                  >
                    {isPending && <Spinner className="text-current" />}
                    {isCurrent
                      ? "Current plan"
                      : isPending
                        ? isNativeStore
                          ? "Connecting to store…"
                          : "Opening checkout…"
                        : activePlan
                          ? `Switch to ${plan.name}`
                          : `Choose ${plan.name}`}
                  </Button>
                </div>
              </div>
            );
          })}
          {catalog.topups.map((pack) => {
            const isPending = pendingProductId === pack.id,
              price = formatPrice(pack, isNativeStore, offers);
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
                    disabled={busy || pricesLoading}
                    onClick={() => void buy(pack)}
                  >
                    {isPending && <Spinner className="text-current" />}
                    {pricesLoading ? "Loading…" : price ? `Buy · ${price}` : "Buy"}
                  </Button>
                </div>
              </div>
            );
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
  );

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
      {notice && <AlertBanner tone="status">{notice}</AlertBanner>}
      {isNativeStore &&
        (!site && providersQuery ? (
          <QueriedNativeStoreFooter
            providersQuery={providersQuery}
            disclosure={disclosure}
            storeEnabled={storeEnabled}
            busy={busy}
            onRestore={() => void restore()}
          />
        ) : (
          <NativeStoreFooter
            site={site}
            disclosure={disclosure}
            storeEnabled={storeEnabled}
            busy={busy}
            onRestore={() => void restore()}
          />
        ))}
    </div>
  );
}

function StandalonePaymentsPanel({
  api,
  catalog,
  store,
  ...props
}: PaymentsPanelProps & { api: PaymentsApi }) {
  return (
    <PaymentsPanelContent
      session={usePayments({ api, catalog, store })}
      catalog={catalog}
      {...props}
    />
  );
}

export function PaymentsPanel(props: PaymentsPanelProps) {
  const existing = usePaymentsSession();
  if (existing) return <PaymentsPanelContent session={existing} {...props} />;
  return props.api ? <StandalonePaymentsPanel {...props} api={props.api} /> : null;
}

export default PaymentsPanel;
