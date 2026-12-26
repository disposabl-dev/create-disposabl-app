import { describe, expect, mock, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { definePaymentsCatalog, type Receipt } from '../payments'
import type { PlayBillingBridge, PlayReceipt, StoreEvents } from '../client/payments/types'

type AppleTx = { id: string; productId: string; jws?: string }
let appleListener: ((update: { status: string; transaction?: AppleTx }) => void) | null = null
const finishedAppleTxs: string[] = []
const openedUrls: string[] = []
let appleSynced = false
let appleManageOpened = false
let applePurchaseResult: { status: string; transaction?: AppleTx } = { status: 'cancelled' }
let appleEntitlements: AppleTx[] = []
let appleUnfinished: AppleTx[] = []

mock.module('one', () => ({
  One: {
    AppState: {
      subscribe: (_cb: (state: string) => void) => () => {},
    },
    Linking: {
      open: async (url: string) => {
        openedUrls.push(url)
      },
    },
    Purchases: {
      addTransactionListener(cb: (update: { status: string; transaction?: AppleTx }) => void) {
        appleListener = cb
        return () => {
          appleListener = null
        }
      },
      getUnfinishedTransactions: async () => appleUnfinished,
      getCurrentEntitlements: async () => appleEntitlements,
      getProducts: async (ids: string[]) =>
        ids.map((id) => ({ id, displayPrice: id === 'pro_monthly' ? '$9.99' : '$4.99' })),
      purchase: async () => applePurchaseResult,
      finishTransaction: async (id: string) => {
        finishedAppleTxs.push(id)
      },
      sync: async () => {
        appleSynced = true
      },
      showManageSubscriptions: async () => {
        appleManageOpened = true
      },
    },
  },
}))

const { createAppleStore } = await import('../client/payments/apple')
const { createGoogleStore } = await import('../client/payments/google')
const { paymentErrorMessage } = await import('../client/payments/index')

const catalog = definePaymentsCatalog({
  creditFeature: 'app_credits',
  plans: [
    {
      id: 'pro_monthly',
      kind: 'subscription',
      name: 'Pro',
      tagline: '1,000 credits every month',
      dollars: 10,
      credits: 1000,
    },
    {
      id: 'pro_yearly',
      kind: 'subscription',
      name: 'Pro Annual',
      tagline: '1,000 credits every month · billed yearly',
      dollars: 96,
      credits: 1000,
      interval: 'year',
    },
  ],
  topups: [
    {
      id: 'pack_500',
      kind: 'topup',
      name: 'Pack',
      tagline: '500 credits',
      dollars: 5,
      credits: 500,
    },
  ],
})

describe('headless client payments adapters', () => {
  test('paymentErrorMessage extracts safe ConvexError data and falls back otherwise', () => {
    expect(paymentErrorMessage({ data: '  Already subscribed.  ' }, 'fallback')).toBe(
      'Already subscribed.',
    )
    expect(paymentErrorMessage({ data: '' }, 'fallback')).toBe('fallback')
    expect(paymentErrorMessage({ data: 'x'.repeat(200) }, 'fallback')).toBe('fallback')
    expect(paymentErrorMessage(new Error('boom'), 'fallback')).toBe('fallback')
  })

  test('createAppleStore loads offers, handles buy/cancel/pending/restore, finishes verified transactions, and cleans up', async () => {
    finishedAppleTxs.length = 0
    appleSynced = false
    appleManageOpened = false
    appleEntitlements = [{ id: 'tx_owned_1', productId: 'pro_monthly', jws: 'jws_owned' }]
    appleUnfinished = [{ id: 'tx_owned_1', productId: 'pro_monthly', jws: 'jws_owned' }]

    const store = createAppleStore(catalog)
    expect(store.id).toBe('apple')

    const offers = await store.load()
    expect(offers).toEqual({
      pro_monthly: { price: '$9.99' },
      pro_yearly: { price: '$4.99' },
      pack_500: { price: '$4.99' },
    })

    const delivered: Receipt[] = []
    let pendingCount = 0
    let cancelCount = 0
    let failCount = 0
    const events: StoreEvents = {
      async deliver(receipt) {
        delivered.push(receipt)
      },
      restoreRequired() {},
      pending() {
        pendingCount += 1
      },
      cancel() {
        cancelCount += 1
      },
      fail() {
        failCount += 1
      },
    }

    applePurchaseResult = { status: 'cancelled' }
    await store.buy(catalog.plans[0], { price: '$9.99' }, 'acct-1', events)
    expect(cancelCount).toBe(1)

    applePurchaseResult = { status: 'pending' }
    await store.buy(catalog.plans[0], { price: '$9.99' }, 'acct-1', events)
    expect(pendingCount).toBe(1)

    applePurchaseResult = {
      status: 'verified',
      transaction: { id: 'tx_buy_1', productId: 'pack_500', jws: 'jws_buy' },
    }
    await store.buy(catalog.topups[0], { price: '$4.99' }, 'acct-1', events)
    expect(delivered).toEqual([
      {
        store: 'apple',
        token: 'tx_buy_1',
        subscription: false,
        signedTransaction: 'jws_buy',
      },
    ])
    expect(finishedAppleTxs).toEqual(['tx_buy_1'])

    delivered.length = 0
    await store.restore(events)
    expect(appleSynced).toBe(true)
    expect(delivered).toEqual([
      {
        store: 'apple',
        token: 'tx_owned_1',
        subscription: true,
        signedTransaction: 'jws_owned',
        restore: true,
      },
    ])
    expect(finishedAppleTxs).toEqual(['tx_buy_1', 'tx_owned_1'])

    await store.manage()
    expect(appleManageOpened).toBe(true)

    appleUnfinished = []
    const unsubscribe = store.listen(events)
    expect(appleListener).not.toBeNull()
    unsubscribe()
    expect(appleListener).toBeNull()
    expect(failCount).toBe(0)
  })

  test('createGoogleStore loads offers, deduplicates concurrent deliveries, handles restore/cancel/pending, and disconnects on cleanup', async () => {
    openedUrls.length = 0
    let updateListener: ((status: string, items: PlayReceipt[]) => void) | null = null
    let disconnected = false
    const bought: Array<{ id: string; sub: boolean; basePlanId: string; price: string; account: string }> = []
    const restoredItems: PlayReceipt[] = [
      { productId: 'pro_monthly', token: 'tok_restore_1', pending: false },
    ]

    const bridge: PlayBillingBridge = {
      onUpdate(listener) {
        updateListener = listener
        return () => {
          updateListener = null
        }
      },
      async restore() {
        return restoredItems
      },
      async prices(subs, basePlanIds, topups) {
        expect(subs).toEqual(['pro_monthly', 'pro_yearly'])
        expect(basePlanIds).toEqual(['monthly', 'yearly'])
        expect(topups).toEqual(['pack_500'])
        return { pro_monthly: '$10.00', pro_yearly: '$96.00', pack_500: '$5.00' }
      },
      async buy(id, sub, basePlanId, price, account) {
        bought.push({ id, sub, basePlanId, price, account })
      },
      async disconnect() {
        disconnected = true
      },
    }

    const store = createGoogleStore(catalog, bridge)
    expect(store.id).toBe('google')

    const offers = await store.load()
    expect(offers).toEqual({
      pro_monthly: { price: '$10.00' },
      pro_yearly: { price: '$96.00' },
      pack_500: { price: '$5.00' },
    })

    const delivered: Receipt[] = []
    let releaseFirst!: () => void
    const firstDeliveryBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let pendingCount = 0
    let cancelCount = 0
    let failCount = 0

    const events: StoreEvents = {
      async deliver(receipt) {
        delivered.push(receipt)
        if (receipt.token === 'tok_dup_1') await firstDeliveryBlocked
      },
      restoreRequired() {},
      pending() {
        pendingCount += 1
      },
      cancel() {
        cancelCount += 1
      },
      fail() {
        failCount += 1
      },
    }

    await store.restore(events)
    expect(delivered).toEqual([
      { store: 'google', token: 'tok_restore_1', subscription: true, restore: true },
    ])
    delivered.length = 0

    await store.buy(catalog.plans[0], { price: '$10.00' }, 'acct-1', events)
    await store.buy(catalog.plans[1], { price: '$96.00' }, 'acct-1', events)
    expect(bought).toEqual([
      { id: 'pro_monthly', sub: true, basePlanId: 'monthly', price: '$10.00', account: 'acct-1' },
      { id: 'pro_yearly', sub: true, basePlanId: 'yearly', price: '$96.00', account: 'acct-1' },
    ])

    await store.manage()
    expect(openedUrls).toEqual(['https://play.google.com/store/account/subscriptions'])

    const unsubscribe = store.listen(events)
    expect(updateListener).not.toBeNull()

    updateListener!('purchased', [
      { productId: 'pack_500', token: 'tok_dup_1', pending: false },
      { productId: 'pack_500', token: 'tok_dup_1', pending: false },
    ])
    updateListener!('purchased', [{ productId: 'pack_500', token: 'tok_pend', pending: true }])
    updateListener!('cancelled', [])
    releaseFirst()
    await new Promise((r) => setTimeout(r, 10))

    expect(delivered.filter((r) => r.token === 'tok_dup_1')).toHaveLength(1)
    expect(delivered.find((r) => r.token === 'tok_dup_1')).toEqual({
      store: 'google',
      token: 'tok_dup_1',
      subscription: false,
    })
    expect(pendingCount).toBe(1)
    expect(cancelCount).toBe(1)
    expect(failCount).toBe(0)

    unsubscribe()
    expect(disconnected).toBe(true)
  })

  test('Google and Apple restore continue delivering remaining receipts when an earlier receipt fails', async () => {
    const failedGoogle: unknown[] = []
    const deliveredGoogle: Receipt[] = []
    const googleBridge: PlayBillingBridge = {
      onUpdate: () => () => {},
      restore: async () => [
        { productId: 'pro_monthly', token: 'tok_bad_sub', pending: false },
        { productId: 'pack_500', token: 'tok_good_topup', pending: false },
      ],
      prices: async () => ({}),
      buy: async () => {},
      disconnect: async () => {},
    }
    const googleStore = createGoogleStore(catalog, googleBridge)
    await googleStore.restore({
      async deliver(receipt) {
        if (receipt.token === 'tok_bad_sub') throw new Error('legacy sub requires restore')
        deliveredGoogle.push(receipt)
      },
      restoreRequired() {},
      pending() {},
      cancel() {},
      fail(err) {
        failedGoogle.push(err)
      },
    })
    expect(failedGoogle).toHaveLength(1)
    expect(deliveredGoogle).toEqual([
      { store: 'google', token: 'tok_good_topup', subscription: false, restore: true },
    ])

    finishedAppleTxs.length = 0
    appleEntitlements = [{ id: 'tx_bad_apple', productId: 'pro_monthly', jws: 'jws_bad' }]
    appleUnfinished = [{ id: 'tx_good_apple', productId: 'pack_500', jws: 'jws_good' }]
    const failedApple: unknown[] = []
    const deliveredApple: Receipt[] = []
    const appleStore = createAppleStore(catalog)
    await appleStore.restore({
      async deliver(receipt) {
        if (receipt.token === 'tx_bad_apple') throw new Error('mismatch')
        deliveredApple.push(receipt)
      },
      restoreRequired() {},
      pending() {},
      cancel() {},
      fail(err) {
        failedApple.push(err)
      },
    })
    expect(failedApple).toHaveLength(1)
    expect(deliveredApple).toEqual([
      {
        store: 'apple',
        token: 'tx_good_apple',
        subscription: false,
        signedTransaction: 'jws_good',
        restore: true,
      },
    ])
    expect(finishedAppleTxs).toEqual(['tx_good_apple'])
  })

  test('keeps client/payments strictly headless with zero CSS or UI primitive imports', () => {
    const dir = join(import.meta.dir, '../client/payments')
    const files = readdirSync(dir)
    expect(files.some((f) => f.endsWith('.css'))).toBe(false)
    for (const file of files) {
      const source = readFileSync(join(dir, file), 'utf8')
      expect(source).not.toContain('one/ui')
      expect(source).not.toContain('.css')
    }
  })
})
