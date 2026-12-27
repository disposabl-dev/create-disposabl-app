import { useAction } from 'convex/react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  formatCredits,
  roundCredits,
  type PaymentsCatalog,
  type Product,
  type Store,
} from '../../payments'
import { openExternalUrl, subscribeActive } from './native'
import { openCheckout } from './open'
import type {
  NativeStore,
  Offer,
  PaymentsApi,
  PaymentStatus,
  StoreEvents,
} from './types'

export { createStore } from './store'
export { formatCredits, openCheckout, openExternalUrl, roundCredits, subscribeActive }
export type {
  NativeStore,
  Offer,
  PaymentsApi,
  PaymentStatus,
  PlayBillingBridge,
  PlayReceipt,
  StoreEvents,
} from './types'

export function paymentErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const data = 'data' in error ? (error as { data?: unknown }).data : undefined
    if (typeof data === 'string' && data.trim().length > 0 && data.trim().length <= 140) {
      return data.trim()
    }
  }
  return fallback
}

export type PaymentsSession = {
  status: PaymentStatus | undefined
  offers: Record<string, Offer> | undefined
  offersLoading: boolean
  offersFailed: boolean
  busy: boolean
  pendingProductId: string | null
  platformMode: Store | 'web'
  notice: string
  failed: boolean
  storeEnabled: boolean
  refresh: () => Promise<PaymentStatus | undefined>
  reloadOffers: () => Promise<Record<string, Offer>>
  buy: (product: Product) => Promise<void>
  restore: () => Promise<void>
  manage: () => Promise<void>
  clearNotice: () => void
}

const PaymentsSessionContext = createContext<PaymentsSession | null>(null)

export function usePayments({
  api,
  catalog: _catalog,
  store,
  enabled = true,
}: {
  api: PaymentsApi
  catalog: PaymentsCatalog
  store?: NativeStore
  enabled?: boolean
}): PaymentsSession {
  const current = useAction(api.current)
  const open = useAction(api.open)
  const prepare = useAction(api.prepare)
  const sync = useAction(api.sync)

  const [status, setStatus] = useState<PaymentStatus>()
  const [offers, setOffers] = useState<Record<string, Offer>>()
  const [offersLoading, setOffersLoading] = useState(false)
  const [offersFailed, setOffersFailed] = useState(false)
  const [opBusy, setOpBusy] = useState(false)
  const [awaitingStore, setAwaitingStore] = useState(false)
  const [pendingProductId, setPendingProductId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [failed, setFailed] = useState(false)

  // Keep the explicit operation lock separate from asynchronous store callbacks
  // so background receipt deliveries cannot unlock an in-flight buy/prepare call.
  const opActiveRef = useRef(false)
  const awaitingStoreRef = useRef(false)
  const offersLoadIdRef = useRef(0)

  const busy = opBusy || awaitingStore
  const platformMode: Store | 'web' = store ? store.id : 'web'

  const startOp = useCallback((productId: string | null = null) => {
    if (opActiveRef.current || awaitingStoreRef.current) return false
    opActiveRef.current = true
    setOpBusy(true)
    setPendingProductId(productId)
    return true
  }, [])

  const finishOp = useCallback(() => {
    opActiveRef.current = false
    setOpBusy(false)
    if (!awaitingStoreRef.current) setPendingProductId(null)
  }, [])

  const clearAwaitingStore = useCallback(() => {
    if (awaitingStoreRef.current) {
      awaitingStoreRef.current = false
      setAwaitingStore(false)
    }
    if (!opActiveRef.current) setPendingProductId(null)
  }, [])

  const storeEnabled = Boolean(enabled && store && status?.[store.id])

  const reloadOffers = useCallback(async (): Promise<Record<string, Offer>> => {
    if (!enabled || !store) return {}
    const loadId = ++offersLoadIdRef.current
    setOffersLoading(true)
    setOffersFailed(false)
    try {
      const items = await store.load()
      if (offersLoadIdRef.current !== loadId) return items
      if (Object.keys(items).length > 0) {
        setOffers(items)
        setOffersFailed(false)
      } else {
        setOffersFailed(true)
      }
      return items
    } catch {
      if (offersLoadIdRef.current === loadId) setOffersFailed(true)
      return {}
    } finally {
      if (offersLoadIdRef.current === loadId) setOffersLoading(false)
    }
  }, [enabled, store])

  const refresh = useCallback(async () => {
    if (!enabled) return undefined
    try {
      const raw = await current({})
      const result = { ...raw, credits: roundCredits(raw.credits) }
      setStatus(result)
      setFailed(false)
      return result
    } catch {
      setFailed(true)
      return undefined
    }
  }, [current, enabled])

  const events = useMemo<StoreEvents>(
    () => ({
      async deliver(receipt) {
        await sync({ receipt })
        await refresh()
        clearAwaitingStore()
        setNotice('Balance updated.')
      },
      restoreRequired() {
        clearAwaitingStore()
        setNotice('Tap Restore purchases to sync your active subscription.')
      },
      pending() {
        clearAwaitingStore()
        setNotice('Waiting for store approval.')
      },
      cancel() {
        clearAwaitingStore()
        setNotice('')
      },
      fail(error?: unknown) {
        clearAwaitingStore()
        setNotice(
          paymentErrorMessage(error, 'Couldn’t verify the purchase. Try restoring purchases.'),
        )
      },
    }),
    [sync, refresh, clearAwaitingStore],
  )

  useEffect(() => {
    if (!enabled) return undefined
    void refresh()
    return subscribeActive(() => void refresh())
  }, [enabled, refresh])

  useEffect(() => {
    if (storeEnabled && store) return store.listen(events)
    return undefined
  }, [storeEnabled, store, events])

  useEffect(() => {
    if (!storeEnabled || !store) return undefined
    if (offers && Object.keys(offers).length > 0) return undefined
    void reloadOffers()
    return () => {
      offersLoadIdRef.current += 1
    }
  }, [store, storeEnabled, offers, reloadOffers])

  const buy = useCallback(
    async (product: Product) => {
      if (!enabled || !startOp(product.id)) return
      setNotice('')
      try {
        if (store) {
          const latestStatus = status ?? (await refresh())
          const activeStore = Boolean(latestStatus?.[store.id])
          if (!activeStore) {
            setNotice('In-app purchases are unavailable in this build.')
            return
          }
          let offer = offers?.[product.id]
          if (!offer) {
            const loaded = await reloadOffers()
            offer = loaded[product.id]
          }
          if (!offer) {
            setNotice('This plan isn’t available in the store yet.')
            return
          }
          const account = await prepare({ productId: product.id, store: store.id })
          let buySettled = false
          const buyEvents: StoreEvents = {
            async deliver(receipt) {
              buySettled = true
              return events.deliver(receipt)
            },
            restoreRequired() {
              buySettled = true
              events.restoreRequired()
            },
            pending() {
              buySettled = true
              events.pending()
            },
            cancel() {
              buySettled = true
              events.cancel()
            },
            fail(error?: unknown) {
              buySettled = true
              events.fail(error)
            },
          }
          await store.buy(product, offer, account, buyEvents)
          // Async-callback stores (e.g. Play Billing) launch the native sheet
          // and return before firing events. Keep busy until that callback fires.
          if (!buySettled) {
            awaitingStoreRef.current = true
            setAwaitingStore(true)
          }
        } else {
          const { url } = await open({ productId: product.id })
          await openCheckout(url)
        }
      } catch (error) {
        events.fail(error)
      } finally {
        finishOp()
      }
    },
    [enabled, startOp, finishOp, store, status, refresh, offers, reloadOffers, prepare, events, open],
  )

  const restore = useCallback(async () => {
    if (!enabled || !store || !startOp()) return
    setNotice('')
    try {
      await store.restore(events)
      await refresh()
      setNotice((prev) => prev || 'Purchases synced.')
    } catch (error) {
      events.fail(error)
    } finally {
      finishOp()
    }
  }, [enabled, store, startOp, finishOp, events, refresh])

  const manage = useCallback(async () => {
    if (!enabled || !status?.plan || !startOp()) return
    setNotice('')
    try {
      if (store && status.source === store.id) {
        await store.manage()
        await refresh()
      } else if (!store && status.source === 'web') {
        const { url } = await open({})
        await openCheckout(url)
      } else {
        setNotice('Manage this subscription in the store where it was purchased.')
      }
    } catch {
      setNotice('Couldn’t open subscription management.')
    } finally {
      finishOp()
    }
  }, [enabled, status, startOp, finishOp, store, refresh, open])

  const clearNotice = useCallback(() => setNotice(''), [])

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
  )
}

export function PaymentsProvider({
  api,
  catalog,
  store,
  enabled = true,
  children,
}: {
  api: PaymentsApi
  catalog: PaymentsCatalog
  store?: NativeStore
  enabled?: boolean
  children: ReactNode
}) {
  const session = usePayments({ api, catalog, store, enabled })
  const Host = store?.Host
  return (
    <PaymentsSessionContext.Provider value={session}>
      {Host ? <Host /> : null}
      {children}
    </PaymentsSessionContext.Provider>
  )
}

export function usePaymentsSession(): PaymentsSession | null {
  return useContext(PaymentsSessionContext)
}

export function usePaymentStatus(): PaymentStatus | undefined {
  return useContext(PaymentsSessionContext)?.status
}
