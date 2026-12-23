import { One } from 'one'
import { isSubscription, type PaymentsCatalog } from '../../payments'
import type { NativeStore, StoreEvents } from './types'

type Transaction = Awaited<ReturnType<typeof One.Purchases.getCurrentEntitlements>>[number]

export function createAppleStore(catalog: PaymentsCatalog): NativeStore {
  const inFlight = new Map<string, Promise<void>>()

  async function deliver(item: Transaction, events: StoreEvents, finish = true, restore = false) {
    const product = catalog.storeProductFor(item.productId)
    if (!product) return
    // The purchase sheet, listener, and unfinished queue can report the same sale.
    const pending = inFlight.get(item.id)
    if (pending) return pending
    const verified = events.deliver({
      store: 'apple',
      token: item.id,
      subscription: isSubscription(product),
      ...(item.jws ? { signedTransaction: item.jws } : {}),
      ...(restore ? { restore: true } : {}),
    })
    if (!finish) {
      inFlight.set(item.id, verified)
      try {
        await verified
      } finally {
        inFlight.delete(item.id)
      }
      return
    }
    const delivery = verified.then(() => One.Purchases.finishTransaction(item.id))
    inFlight.set(item.id, delivery)
    try {
      await delivery
    } finally {
      inFlight.delete(item.id)
    }
  }

  return {
    id: 'apple',
    listen(events) {
      let active = true
      const remove = One.Purchases.addTransactionListener((update) => {
        if (active && update.status === 'verified' && update.transaction) {
          void deliver(update.transaction, events).catch((err) => {
            if (active) events.fail(err)
          })
        }
      })
      void One.Purchases.getUnfinishedTransactions()
        .then(async (items) => {
          for (const item of items) {
            if (!active) return
            await deliver(item, events).catch((err) => {
              if (active) events.fail(err)
            })
          }
        })
        .catch((err) => {
          if (active) events.fail(err)
        })
      return () => {
        active = false
        remove()
      }
    },
    async load() {
      const available = await One.Purchases.getProducts(catalog.products.map((p) => p.id))
      return Object.fromEntries(available.map((item) => [item.id, { price: item.displayPrice }]))
    },
    async buy(product, _offer, account, events) {
      const result = await One.Purchases.purchase(product.id, account)
      if (result.status === 'cancelled') return events.cancel()
      if (result.status === 'pending') return events.pending()
      if (!result.transaction) return events.fail()
      await deliver(result.transaction, events)
    },
    async restore(events) {
      await One.Purchases.sync()
      const owned = await One.Purchases.getCurrentEntitlements()
      const unfinished = await One.Purchases.getUnfinishedTransactions()
      const pending = new Set(unfinished.map((item) => item.id))
      // Restore subscriptions before consumable top-ups. An active entitlement
      // can already be finished, or it can also appear in the unfinished queue.
      for (const item of owned) {
        try {
          await deliver(item, events, pending.delete(item.id), true)
        } catch (error) {
          events.fail(error)
        }
      }
      for (const item of unfinished) {
        if (!pending.has(item.id)) continue
        try {
          await deliver(item, events, true, true)
        } catch (error) {
          events.fail(error)
        }
      }
    },
    manage: () => One.Purchases.showManageSubscriptions(),
  }
}
