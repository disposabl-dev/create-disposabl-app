import { useQuery } from "convex/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  formatCredits,
  isSubscription,
  type PaymentsCatalog,
  type PlanProduct,
  type Product,
} from "../../../payments";
import type { AuthApi } from "../../auth/client";
import { useExternalLegal } from "../../auth/hooks";
import { Badge, Button, Card, cn, Separator, Skeleton, Spinner } from "../../ui";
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
  session?: PaymentsSession;
  providersQuery?: AuthApi["providers"];
  headline?: string;
  proof?: readonly string[];
  featuredPlanId?: string;
  site?: string;
  disclosure?: string;
  embedded?: boolean;
  defaultExpanded?: boolean;
  collapsible?: boolean;
  compact?: boolean;
  className?: string;
  headerIcon?: ReactNode;
  planIcon?: ReactNode | ((plan: PlanProduct) => ReactNode);
  balanceLabel?: string;
  balanceFormatter?: (balance: number) => ReactNode;
  featuredBadge?: ReactNode;
  brandButtonClassName?: string;
  afterBalanceSlot?: ReactNode;
  footerSlot?: ReactNode;
  extraRefreshKey?: unknown;
};

export function formatProductPrice(
  product: Product,
  isNativeStore: boolean,
  offers: PaymentsSession["offers"],
): string | null {
  const suffix = isSubscription(product) ? (product.interval === "year" ? "/yr" : "/mo") : "";
  if (!isNativeStore) return `$${product.dollars}${suffix}`;
  const localized = offers?.[product.id]?.price;
  return localized ? `${localized}${suffix}` : null;
}

export function resolveFeaturedPlanId(
  plans: readonly PlanProduct[],
  featuredPlanId?: string,
): string | undefined {
  if (featuredPlanId !== undefined) return featuredPlanId;
  if (plans.length > 1) {
    return plans.reduce((best, plan) => (plan.dollars > best.dollars ? plan : best)).id;
  }
  return plans[0]?.id;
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
  defaultExpanded = true,
  collapsible,
  compact = false,
  className,
  headerIcon,
  planIcon,
  balanceLabel,
  balanceFormatter,
  featuredBadge,
  brandButtonClassName,
  afterBalanceSlot,
  footerSlot,
  extraRefreshKey,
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
  const [expanded, setExpanded] = useState(defaultExpanded);
  const prevRefreshKeyRef = useRef(extraRefreshKey);

  useEffect(() => {
    if (Object.is(prevRefreshKeyRef.current, extraRefreshKey)) return;
    prevRefreshKeyRef.current = extraRefreshKey;
    if (extraRefreshKey !== undefined) void refresh();
  }, [extraRefreshKey, refresh]);

  const isCollapsible = collapsible ?? !defaultExpanded;
  const isNativeStore = platformMode !== "web";
  const activePlan = status?.plan ? catalog.productFor(status.plan) : undefined;
  const storeUnavailable = isNativeStore && !!status && !storeEnabled;
  const pricesLoading =
    isNativeStore && storeEnabled && (offersLoading || offers === undefined) && !offersFailed;
  const defaultFeaturedId = resolveFeaturedPlanId(catalog.plans, featuredPlanId);
  const otherStoreActive =
    !!activePlan &&
    !!status?.source &&
    (isNativeStore ? status.source !== platformMode : status.source !== "web");

  const rowPad = compact ? "px-3.5 py-2.5" : "px-4 py-3.5";
  const actionBtnClass = "min-h-11 sm:min-h-9";
  const planBtnClass = compact ? "min-h-11 w-full sm:min-h-9" : "min-h-11 w-full sm:min-h-11";
  const topupBtnClass = compact
    ? "min-h-11 shrink-0 tabular-nums sm:min-h-9"
    : "min-h-11 shrink-0 tabular-nums sm:min-h-11";

  const showOffersRetry = Boolean(
    expanded && status && isNativeStore && storeEnabled && offersFailed && !offers,
  );
  const showCatalog = Boolean(
    expanded &&
    status &&
    !storeUnavailable &&
    (catalog.plans.length > 0 || catalog.topups.length > 0),
  );
  const showStoreUnavailable = Boolean(expanded && storeUnavailable);
  const hasSecondaryBody = showOffersRetry || showCatalog || showStoreUnavailable;
  const hasAfterBalance =
    afterBalanceSlot !== undefined && afterBalanceSlot !== null && afterBalanceSlot !== false;

  const balanceSection = (
    <div className={cn("flex items-center justify-between gap-3", rowPad)}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex items-center gap-1.5">
          {!headline && headerIcon ? (
            <span className="inline-flex shrink-0">{headerIcon}</span>
          ) : null}
          <span className="text-xs font-medium text-muted-foreground">
            {balanceLabel ?? (activePlan ? activePlan.name : "Free")}
          </span>
          {balanceLabel && activePlan ? <Badge variant="secondary">{activePlan.name}</Badge> : null}
        </div>
        {failed ? (
          <span className="text-sm font-medium text-foreground">Billing unavailable</span>
        ) : !status ? (
          <Skeleton className="mt-0.5 h-6 w-28" />
        ) : (
          <span
            className={cn(
              "leading-tight font-semibold tracking-tight text-foreground tabular-nums",
              compact ? "text-lg" : "text-xl",
            )}
          >
            {balanceFormatter
              ? balanceFormatter(status.credits)
              : `${formatCredits(status.credits)} credits`}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {isCollapsible && (
          <Button
            variant="outline"
            size="sm"
            aria-expanded={expanded}
            className={actionBtnClass}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? "Hide" : "Plans"}
          </Button>
        )}
        {failed && (
          <Button
            variant="outline"
            size="sm"
            className={actionBtnClass}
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
            className={actionBtnClass}
            disabled={busy}
            onClick={() => void manage()}
          >
            Manage
          </Button>
        )}
      </div>
    </div>
  );

  const renderSecondaryBody = (leadingSeparator: boolean) => {
    let needsSeparator = leadingSeparator;
    const takeSeparator = () => {
      const show = needsSeparator;
      needsSeparator = true;
      return show ? <Separator /> : null;
    };

    return (
      <>
        {showOffersRetry && (
          <>
            {takeSeparator()}
            <div
              className={cn(
                "flex items-center justify-between gap-3",
                compact ? "px-3.5 py-2.5" : "px-4 py-3",
              )}
            >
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

        {showCatalog && status && (
          <>
            {catalog.plans.map((plan) => {
              const isCurrent = status.plan === plan.id;
              const isFeatured = !isCurrent && plan.id === defaultFeaturedId;
              const isPending = pendingProductId === plan.id;
              const price = formatProductPrice(plan, isNativeStore, offers);
              const resolvedPlanIcon = typeof planIcon === "function" ? planIcon(plan) : planIcon;
              return (
                <div key={plan.id}>
                  {takeSeparator()}
                  <div className={cn("flex flex-col", compact ? "gap-2.5" : "gap-3", rowPad)}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          {resolvedPlanIcon ? (
                            <span className="inline-flex shrink-0">{resolvedPlanIcon}</span>
                          ) : null}
                          <strong className="text-sm font-semibold text-foreground">
                            {plan.name}
                          </strong>
                          {isCurrent ? (
                            <span className="text-xs font-medium text-muted-foreground">
                              Current
                            </span>
                          ) : isFeatured && featuredBadge ? (
                            featuredBadge
                          ) : null}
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
                      variant={isFeatured ? "default" : "outline"}
                      size={compact ? "sm" : "default"}
                      className={cn(planBtnClass, isFeatured && brandButtonClassName)}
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
              const isPending = pendingProductId === pack.id;
              const price = formatProductPrice(pack, isNativeStore, offers);
              return (
                <div key={pack.id}>
                  {takeSeparator()}
                  <div className={cn("flex items-center justify-between gap-3", rowPad)}>
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <strong className="text-sm font-semibold text-foreground">{pack.name}</strong>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {pack.tagline}
                      </span>
                    </div>
                    <Button
                      variant="outline"
                      size={compact ? "sm" : "default"}
                      className={topupBtnClass}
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

        {showStoreUnavailable && (
          <>
            {takeSeparator()}
            <p
              className={cn(
                "m-0 text-xs text-muted-foreground",
                compact ? "px-3.5 py-2.5" : "px-4 py-3",
              )}
            >
              In-app purchases are unavailable in this build.
            </p>
          </>
        )}
      </>
    );
  };

  const wrapSurface = (content: ReactNode) =>
    embedded ? (
      <div className="flex flex-col overflow-hidden rounded-xl bg-muted/40">{content}</div>
    ) : (
      <Card className="gap-0 overflow-hidden p-0">{content}</Card>
    );

  return (
    <div className={cn("flex flex-col", compact ? "gap-2.5" : "gap-3", className)}>
      {headline && (
        <div className="flex flex-col gap-2 px-1">
          <div className="flex items-center gap-2">
            {headerIcon ? <span className="inline-flex shrink-0">{headerIcon}</span> : null}
            <h2 className="m-0 text-lg leading-tight font-semibold tracking-tight text-foreground">
              {headline}
            </h2>
          </div>
          {proof && proof.length > 0 && (
            <ul className="m-0 flex flex-col gap-1.5 pl-4 text-sm leading-snug text-muted-foreground">
              {proof.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {hasAfterBalance ? (
        <>
          {wrapSurface(balanceSection)}
          {afterBalanceSlot}
          {hasSecondaryBody ? wrapSurface(renderSecondaryBody(false)) : null}
        </>
      ) : (
        wrapSurface(
          <>
            {balanceSection}
            {renderSecondaryBody(true)}
          </>,
        )
      )}
      {notice && <AlertBanner tone="status">{notice}</AlertBanner>}
      {expanded &&
        isNativeStore &&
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
      {footerSlot}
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
      {...props}
      catalog={catalog}
      session={usePayments({ api, catalog, store })}
    />
  );
}

export function PaymentsPanel(props: PaymentsPanelProps) {
  const existing = usePaymentsSession();
  const activeSession = props.session ?? existing;
  if (activeSession) return <PaymentsPanelContent {...props} session={activeSession} />;
  return props.api ? <StandalonePaymentsPanel {...props} api={props.api} /> : null;
}

export default PaymentsPanel;
