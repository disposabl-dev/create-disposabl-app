import type { ReactNode } from 'react'
import { googleBasePlanId, isSubscription, type PaymentsCatalog } from '../../payments'
import { openExternalUrl, subscribeActive } from './native'
import type { NativeStore, PlayBillingBridge, PlayReceipt, StoreEvents } from './types'

export function createGoogleStore(
  catalog: PaymentsCatalog,
  bridge: PlayBillingBridge,
  Host?: () => ReactNode,
): NativeStore {
  // Convex verifies, then acknowledges or consumes each purchase after Autumn
  // records it. The listener and foreground refresh may see the same token.
  const pending = new Map<string, Promise<void>>()

  async function deliver(item: PlayReceipt, events: StoreEvents, restoring = false) {
    const product = catalog.storeProductFor(item.productId)
    if (!product) return
    if (item.pending) return events.pending()
    if (!item.token) return events.fail()
    const existing = pending.get(item.token)
    if (existing) return existing
    const result = events.deliver({
      store: 'google',
      token: item.token,
      subscription: isSubscription(product),
      ...(restoring && { restore: true }),
    })
    pending.set(item.token, result)
    try {
      await result
    } finally {
      pending.delete(item.token)
    }
  }

  async function restore(events: StoreEvents, active?: () => boolean) {
    for (const item of await bridge.restore()) {
      if (active && !active()) return
      try {
        await deliver(item, events, !active)
      } catch (error) {
        if (!active || active()) events.fail(error)
      }
    }
  }

  return {
    id: 'google',
    ...(Host ? { Host } : {}),
    listen(events) {
      let active = true
      const recover = () =>
        void restore(events, () => active).catch(() => {
          if (active) events.fail()
        })
      const remove = bridge.onUpdate((status, items) => {
        if (status === 'cancelled') return events.cancel()
        if (status !== 'purchased' || !items.length) return events.fail()
        for (const item of items) void deliver(item, events).catch(events.fail)
      })
      const unsubscribe = subscribeActive(recover)
      recover()
      return () => {
        active = false
        remove()
        unsubscribe?.()
        void bridge.disconnect().catch(() => {})
      }
    },
    async load() {
      const prices = await bridge.prices(
        catalog.plans.map((p) => p.id),
        catalog.plans.map((p) => googleBasePlanId(p)),
        catalog.topups.map((p) => p.id),
      )
      return Object.fromEntries(Object.entries(prices).map(([id, price]) => [id, { price }]))
    },
    async buy(product, offer, account) {
      const sub = isSubscription(product)
      await bridge.buy(
        product.id,
        sub,
        sub ? googleBasePlanId(product) : '',
        offer.price,
        account,
      )
    },
    restore,
    async manage() {
      await openExternalUrl('https://play.google.com/store/account/subscriptions')
    },
  }
}
