import { useAction, useConvex } from 'convex/react'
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
import type { PaymentsCatalog, Product } from '../../payments'
import { openExternalUrl, subscribeActive } from './native'
import { openCheckout } from './open'
import type {
  NativeStore,
  Offer,
  PaymentsApi,
  PaymentStatus,
  StoreEvents,
  TestOrder,
} from './types'

export { createStore } from './store'
export { openCheckout, openExternalUrl, subscribeActive }
export type {
  NativeStore,
  Offer,
  PaymentsApi,
  PaymentStatus,
  PlayBillingBridge,
  PlayReceipt,
  StoreEvents,
  TestOrder,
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
  busy: boolean
  notice: string
  failed: boolean
  storeEnabled: boolean
  testing: boolean
  testOrder: TestOrder | undefined
  refresh: () => Promise<PaymentStatus | undefined>
  buy: (product: Product) => Promise<void>
  restore: () => Promise<void>
  manage: () => Promise<void>
  confirmTestOrder: () => Promise<void>
  cancelTestOrder: (declined?: boolean) => void
  clearNotice: () => void
}

const PaymentsSessionContext = createContext<PaymentsSession | null>(null)

export function usePayments({
  api,
  catalog,
  store,
  enabled = true,
}: {
  api: PaymentsApi
  catalog: PaymentsCatalog
  store?: NativeStore
  enabled?: boolean
}): PaymentsSession {
  const convex = useConvex()
  const current = useAction(api.current)
  const open = useAction(api.open)
  const prepare = useAction(api.prepare)
  const sync = useAction(api.sync)
  const testStoreApi = api.testStore
  const hasTestStore = Boolean(testStoreApi)

  const [testOrder, setTestOrder] = useState<TestOrder>()
  const [status, setStatus] = useState<PaymentStatus>()
  const [offers, setOffers] = useState<Record<string, Offer>>()
  const [opBusy, setOpBusy] = useState(false)
  const [awaitingStore, setAwaitingStore] = useState(false)
  const [notice, setNotice] = useState('')
  const [failed, setFailed] = useState(false)

  // Keep the explicit operation lock separate from asynchronous store callbacks
  // so background receipt deliveries cannot unlock an in-flight buy/prepare call.
  const opActiveRef = useRef(false)
  const awaitingStoreRef = useRef(false)

  const busy = opBusy || awaitingStore

  const startOp = useCallback(() => {
    if (opActiveRef.current || awaitingStoreRef.current) return false
    opActiveRef.current = true
    setOpBusy(true)
    return true
  }, [])

  const finishOp = useCallback(() => {
    opActiveRef.current = false
    setOpBusy(false)
  }, [])

  const clearAwaitingStore = useCallback(() => {
    if (awaitingStoreRef.current) {
      awaitingStoreRef.current = false
      setAwaitingStore(false)
    }
  }, [])

  const storeEnabled = Boolean(enabled && store && status?.[store.id])
  const testing = Boolean(
    enabled && store && hasTestStore && !storeEnabled && status?.testStores?.includes(store.id),
  )

  const refresh = useCallback(async () => {
    if (!enabled) return undefined
    try {
      const result = await current({})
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
    let closed = false
    void store.load().then(
      (items) => {
        if (!closed && Object.keys(items).length > 0) setOffers(items)
      },
      () => {
        // Leave offers undefined so an explicit buy() tap retries cleanly.
      },
    )
    return () => {
      closed = true
    }
  }, [store, storeEnabled, offers])

  const buy = useCallback(
    async (product: Product) => {
      if (!enabled || testOrder || !startOp()) return
      setNotice('')
      try {
        if (store) {
          const latestStatus = status ?? (await refresh())
          const activeStore = Boolean(latestStatus?.[store.id])
          const activeTesting = Boolean(
            hasTestStore && !activeStore && latestStatus?.testStores?.includes(store.id),
          )
          if (activeTesting && testStoreApi) {
            const id = await convex.mutation(testStoreApi.begin, {
              store: store.id,
              productId: product.id,
            })
            setTestOrder({ product, id })
            return
          }
          if (!activeStore) {
            setNotice('In-app purchases are unavailable in this build.')
            return
          }
          let offer = offers?.[product.id]
          if (!offer) {
            const loaded = await store.load().catch(() => ({}) as Record<string, Offer>)
            if (Object.keys(loaded).length > 0) {
              setOffers((prev) => ({ ...(prev ?? {}), ...loaded }))
            }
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
    [
      enabled,
      testOrder,
      startOp,
      finishOp,
      store,
      status,
      refresh,
      hasTestStore,
      testStoreApi,
      convex,
      offers,
      prepare,
      events,
      open,
    ],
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
    if (!enabled || testOrder || !status?.plan || !startOp()) return
    setNotice('')
    try {
      if (store && status.source === 'test' && hasTestStore) {
        const currentPlan = catalog.plans.find((p) => p.id === status.plan) ?? catalog.plans[0]
        if (currentPlan) setTestOrder({ product: currentPlan, end: true })
      } else if (store && status.source === store.id) {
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
  }, [enabled, testOrder, status, startOp, finishOp, store, hasTestStore, catalog.plans, refresh, open])

  const confirmTestOrder = useCallback(async () => {
    if (!testOrder || !testStoreApi || !startOp()) return
    setNotice('')
    try {
      if ('end' in testOrder) {
        await convex.action(testStoreApi.endSubscription, {})
      } else {
        await convex.action(testStoreApi.confirm, { id: testOrder.id })
      }
      await refresh()
      setTestOrder(undefined)
      setNotice('Balance updated.')
    } catch (error) {
      setNotice(paymentErrorMessage(error, 'Couldn’t complete the test purchase.'))
    } finally {
      finishOp()
    }
  }, [testOrder, testStoreApi, startOp, finishOp, convex, refresh])

  const cancelTestOrder = useCallback((declined = false) => {
    setTestOrder(undefined)
    if (declined) setNotice('Test purchase declined.')
  }, [])

  const clearNotice = useCallback(() => setNotice(''), [])

  return useMemo(
    () => ({
      status,
      offers,
      busy,
      notice,
      failed,
      storeEnabled,
      testing,
      testOrder,
      refresh,
      buy,
      restore,
      manage,
      confirmTestOrder,
      cancelTestOrder,
      clearNotice,
    }),
    [
      status,
      offers,
      busy,
      notice,
      failed,
      storeEnabled,
      testing,
      testOrder,
      refresh,
      buy,
      restore,
      manage,
      confirmTestOrder,
      cancelTestOrder,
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
