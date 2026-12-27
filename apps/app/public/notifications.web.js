const PENDING_CACHE = 'disposabl-push-opens'
const PENDING_PREFIX = '/_notifications/pending-opens/'
const PENDING_TTL_MS = 10 * 60 * 1000
let pendingOp = Promise.resolve()

function withCache(fn, fallback) {
  const next = pendingOp.then(async () => {
    try {
      return await fn(await caches.open(PENDING_CACHE))
    } catch {
      return fallback
    }
  })
  pendingOp = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

const createNonce = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`

const pendingKey = (nonce) =>
  new URL(PENDING_PREFIX + encodeURIComponent(nonce), self.location.origin).href

const queuePendingOpen = (entry) =>
  typeof entry.id === 'string' && entry.id && typeof entry.nonce === 'string' && entry.nonce
    ? withCache(async (cache) => {
        const keys = await cache.keys()
        if (keys.length >= 20)
          await Promise.all(keys.slice(0, keys.length - 19).map((k) => cache.delete(k)))
        await cache.put(
          pendingKey(entry.nonce),
          new Response(JSON.stringify(entry), { headers: { 'Content-Type': 'application/json' } }),
        )
      })
    : Promise.resolve()

const listPendingOpens = () =>
  withCache(async (cache) => {
    const now = Date.now()
    const items = []
    for (const req of await cache.keys()) {
      const res = await cache.match(req)
      const e = res ? await res.json().catch(() => null) : null
      if (
        e &&
        typeof e.id === 'string' &&
        e.id &&
        typeof e.nonce === 'string' &&
        e.nonce &&
        typeof e.createdAt === 'number' &&
        now - e.createdAt <= PENDING_TTL_MS
      ) {
        items.push(e)
      } else {
        await cache.delete(req)
      }
    }
    return items
  }, [])

const ackPendingOpen = (nonce) =>
  typeof nonce === 'string' && nonce
    ? withCache((cache) => cache.delete(pendingKey(nonce)))
    : Promise.resolve()

async function acknowledgeDelivery(deliveryId, receiptToken) {
  if (
    typeof deliveryId !== 'string' ||
    !deliveryId ||
    typeof receiptToken !== 'string' ||
    !receiptToken
  )
    return
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    await fetch(new URL('/notifications/receipt', self.location.origin), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deliveryId, receiptToken, source: 'web_push' }),
      signal: controller.signal,
      keepalive: true,
    })
  } catch {
    /* best-effort delivery receipt */
  } finally {
    clearTimeout(timer)
  }
}

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('message', (event) => {
  if (event.data?.type === 'push-open-ack')
    return void event.waitUntil(ackPendingOpen(event.data.nonce))
  if (event.data?.type !== 'push-ready' || !event.source) return
  const source = event.source
  event.waitUntil(
    listPendingOpens().then((items) => {
      for (const i of items)
        source.postMessage({
          type: 'push-open',
          nonce: i.nonce,
          id: i.id,
          deliveryId: i.deliveryId,
          action: i.action,
        })
    }),
  )
})
self.addEventListener('push', (event) => {
  let payload
  try {
    payload = event.data?.json()
  } catch {
    return
  }
  if (!payload || typeof payload.title !== 'string') return
  const {
    title,
    body,
    tag,
    notificationId,
    deliveryId,
    receiptToken,
    image,
    url,
    icon,
    badge,
    requireInteraction,
    actions = [],
    data,
  } = payload
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, {
        body,
        tag,
        image,
        icon: icon || '/app-icon.png',
        badge,
        requireInteraction,
        data: { notificationId, deliveryId, url, actions, data },
        actions: actions.map(({ title: t }, idx) => ({ action: String(idx), title: t })),
      })
      await acknowledgeDelivery(deliveryId, receiptToken)
    })(),
  )
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const { url, notificationId, deliveryId, actions } = event.notification.data || {}
  const target = new URL(actions?.[event.action]?.url || url || '/', self.location.origin)
  if (target.origin !== self.location.origin) return
  event.waitUntil(
    (async () => {
      const entry =
        typeof notificationId === 'string' && notificationId
          ? {
              nonce: createNonce(),
              id: notificationId,
              deliveryId,
              action: event.action,
              createdAt: Date.now(),
            }
          : null
      if (entry) await queuePendingOpen(entry)
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const existing = windows.find((c) => c.url === target.href)
      if (existing) {
        let client = null
        try {
          client = (await existing.focus()) ?? existing
        } catch {
          /* tab closed */
        }
        if (client) {
          if (entry)
            client.postMessage({
              type: 'push-open',
              nonce: entry.nonce,
              id: entry.id,
              deliveryId: entry.deliveryId,
              action: entry.action,
            })
          return
        }
      }
      await self.clients.openWindow(target.href)
    })(),
  )
})
