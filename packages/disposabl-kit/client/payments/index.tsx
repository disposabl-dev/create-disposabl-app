import { useAction } from "convex/react";
import { One } from "one";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  formatCredits,
  roundCredits,
  type PaymentsCatalog,
  type Product,
  type Store,
} from "../../payments";
import { openExternalUrl, subscribeActive } from "./native";
import { openCheckout } from "./open";
import type { NativeStore, Offer, PaymentsApi, PaymentStatus, StoreEvents } from "./types";

export { createStore } from "./store";
export { formatCredits, openCheckout, openExternalUrl, roundCredits, subscribeActive };
export type {
  NativeStore,
  Offer,
  PaymentsApi,
  PaymentStatus,
  PlayBillingBridge,
  PlayReceipt,
  StoreEvents,
} from "./types";

export function paymentErrorMessage(error: unknown, fallback: string): string {
  const ConnectionError = One.Purchases?.ConnectionError;
  if (typeof ConnectionError === "function" && error instanceof ConnectionError) {
    return "Couldn’t reach the store. Check your connection and try again.";
  }
  const data =
    error && typeof error === "object" && "data" in error
      ? (error as { data?: unknown }).data
      : undefined;
  return typeof data === "string" && data.trim().length > 0 && data.trim().length <= 140
    ? data.trim()
    : fallback;
}

export type PaymentsSession = {
  status: PaymentStatus | undefined;
  offers: Record<string, Offer> | undefined;
  offersLoading: boolean;
  offersFailed: boolean;
  busy: boolean;
  pendingProductId: string | null;
  platformMode: Store | "web";
  notice: string;
  failed: boolean;
  storeEnabled: boolean;
  refresh: () => Promise<PaymentStatus | undefined>;
  reloadOffers: () => Promise<Record<string, Offer>>;
  buy: (product: Product) => Promise<void>;
  restore: () => Promise<void>;
  manage: () => Promise<void>;
  clearNotice: () => void;
};

const PaymentsSessionContext = createContext<PaymentsSession | null>(null);
const wrapEvents = (events: StoreEvents, onSettle: () => void): StoreEvents => ({
  deliver: (r) => {
    onSettle();
    return events.deliver(r);
  },
  restoreRequired: () => {
    onSettle();
    events.restoreRequired();
  },
  pending: () => {
    onSettle();
    events.pending();
  },
  cancel: () => {
    onSettle();
    events.cancel();
  },
  fail: (e) => {
    onSettle();
    events.fail(e);
  },
});

export function usePayments({
  api,
  catalog: _catalog,
  store,
  enabled = true,
}: {
  api: PaymentsApi;
  catalog: PaymentsCatalog;
  store?: NativeStore;
  enabled?: boolean;
}): PaymentsSession {
  const current = useAction(api.current),
    open = useAction(api.open),
    prepare = useAction(api.prepare),
    sync = useAction(api.sync);
  const [status, setStatus] = useState<PaymentStatus>(),
    [offers, setOffers] = useState<Record<string, Offer>>();
  const [offersLoading, setOffersLoading] = useState(false),
    [offersFailed, setOffersFailed] = useState(false);
  const [opBusy, setOpBusy] = useState(false),
    [awaitingStore, setAwaitingStore] = useState(false);
  const [pendingProductId, setPendingProductId] = useState<string | null>(null),
    [notice, setNotice] = useState(""),
    [failed, setFailed] = useState(false);
  const opActiveRef = useRef(false),
    awaitingStoreRef = useRef(false),
    offersLoadIdRef = useRef(0);
  const busy = opBusy || awaitingStore,
    platformMode: Store | "web" = store ? store.id : "web",
    storeEnabled = Boolean(enabled && store && status?.[store.id]);

  const startOp = useCallback((productId: string | null = null) => {
    if (opActiveRef.current || awaitingStoreRef.current) return false;
    opActiveRef.current = true;
    setOpBusy(true);
    setPendingProductId(productId);
    return true;
  }, []);
  const finishOp = useCallback(() => {
    opActiveRef.current = false;
    setOpBusy(false);
    if (!awaitingStoreRef.current) setPendingProductId(null);
  }, []);
  const clearAwaitingStore = useCallback(() => {
    if (awaitingStoreRef.current) {
      awaitingStoreRef.current = false;
      setAwaitingStore(false);
    }
    if (!opActiveRef.current) setPendingProductId(null);
  }, []);

  const reloadOffers = useCallback(async (): Promise<Record<string, Offer>> => {
    if (!enabled || !store) return {};
    const loadId = ++offersLoadIdRef.current;
    setOffersLoading(true);
    setOffersFailed(false);
    try {
      const items = await store.load();
      if (offersLoadIdRef.current !== loadId) return items;
      if (Object.keys(items).length) {
        setOffers(items);
        setOffersFailed(false);
      } else setOffersFailed(true);
      return items;
    } catch {
      if (offersLoadIdRef.current === loadId) setOffersFailed(true);
      return {};
    } finally {
      if (offersLoadIdRef.current === loadId) setOffersLoading(false);
    }
  }, [enabled, store]);

  const refresh = useCallback(async () => {
    if (!enabled) return undefined;
    try {
      const raw = await current({}),
        result = { ...raw, credits: roundCredits(raw.credits) };
      setStatus(result);
      setFailed(false);
      return result;
    } catch {
      setFailed(true);
      return undefined;
    }
  }, [current, enabled]);

  const events = useMemo<StoreEvents>(
    () => ({
      async deliver(receipt) {
        await sync({ receipt });
        await refresh();
        clearAwaitingStore();
        setNotice("Balance updated.");
      },
      restoreRequired: () => {
        clearAwaitingStore();
        setNotice("Tap Restore purchases to sync your active subscription.");
      },
      pending: () => {
        clearAwaitingStore();
        setNotice("Waiting for store approval.");
      },
      cancel: () => {
        clearAwaitingStore();
        setNotice("");
      },
      fail: (err) => {
        clearAwaitingStore();
        setNotice(
          paymentErrorMessage(err, "Couldn’t verify the purchase. Try restoring purchases."),
        );
      },
    }),
    [sync, refresh, clearAwaitingStore],
  );

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    return subscribeActive(() => void refresh());
  }, [enabled, refresh]);
  useEffect(
    () => (storeEnabled && store ? store.listen(events) : undefined),
    [storeEnabled, store, events],
  );
  useEffect(() => {
    if (!storeEnabled || !store || (offers && Object.keys(offers).length)) return;
    void reloadOffers();
    return () => {
      offersLoadIdRef.current += 1;
    };
  }, [store, storeEnabled, offers, reloadOffers]);

  const buy = useCallback(
    async (product: Product) => {
      if (!enabled || !startOp(product.id)) return;
      setNotice("");
      try {
        if (store) {
          const latest = status ?? (await refresh());
          if (!latest?.[store.id]) {
            setNotice("In-app purchases are unavailable in this build.");
            return;
          }
          const offer = offers?.[product.id] ?? (await reloadOffers())[product.id];
          if (!offer) {
            setNotice("This plan isn’t available in the store yet.");
            return;
          }
          const account = await prepare({ productId: product.id, store: store.id });
          let settled = false;
          await store.buy(
            product,
            offer,
            account,
            wrapEvents(events, () => {
              settled = true;
            }),
          );
          if (!settled) {
            awaitingStoreRef.current = true;
            setAwaitingStore(true);
          }
        } else await openCheckout((await open({ productId: product.id })).url);
      } catch (error) {
        events.fail(error);
      } finally {
        finishOp();
      }
    },
    [
      enabled,
      startOp,
      finishOp,
      store,
      status,
      refresh,
      offers,
      reloadOffers,
      prepare,
      events,
      open,
    ],
  );

  const restore = useCallback(async () => {
    if (!enabled || !store || !startOp()) return;
    setNotice("");
    try {
      let cancelled = false;
      await store.restore({
        ...events,
        cancel: () => {
          cancelled = true;
          events.cancel();
        },
      });
      if (cancelled) return;
      await refresh();
      setNotice((p) => p || "Purchases synced.");
    } catch (error) {
      events.fail(error);
    } finally {
      finishOp();
    }
  }, [enabled, store, startOp, finishOp, events, refresh]);

  const manage = useCallback(async () => {
    if (!enabled || !status?.plan || !startOp()) return;
    setNotice("");
    try {
      if (store && status.source === store.id) {
        await store.manage();
        await refresh();
      } else if (!store && status.source === "web") await openCheckout((await open({})).url);
      else setNotice("Manage this subscription in the store where it was purchased.");
    } catch {
      setNotice("Couldn’t open subscription management.");
    } finally {
      finishOp();
    }
  }, [enabled, status, startOp, finishOp, store, refresh, open]);

  const clearNotice = useCallback(() => setNotice(""), []);
  return useMemo(
    () => ({
      status,
      offers,
      offersLoading,
      offersFailed,
      busy,
      pendingProductId,
      platformMode,
      notice,
      failed,
      storeEnabled,
      refresh,
      reloadOffers,
      buy,
      restore,
      manage,
      clearNotice,
    }),
    [
      status,
      offers,
      offersLoading,
      offersFailed,
      busy,
      pendingProductId,
      platformMode,
      notice,
      failed,
      storeEnabled,
      refresh,
      reloadOffers,
      buy,
      restore,
      manage,
      clearNotice,
    ],
  );
}

export function PaymentsProvider({
  api,
  catalog,
  store,
  enabled = true,
  children,
}: {
  api: PaymentsApi;
  catalog: PaymentsCatalog;
  store?: NativeStore;
  enabled?: boolean;
  children: ReactNode;
}) {
  const session = usePayments({ api, catalog, store, enabled }),
    Host = store?.Host;
  return (
    <PaymentsSessionContext.Provider value={session}>
      {Host ? <Host /> : null}
      {children}
    </PaymentsSessionContext.Provider>
  );
}

export const usePaymentsSession = (): PaymentsSession | null => useContext(PaymentsSessionContext);
export const usePaymentStatus = (): PaymentStatus | undefined =>
  useContext(PaymentsSessionContext)?.status;
