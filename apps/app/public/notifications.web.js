const PENDING_CACHE = 'disposabl-push-opens'
const PENDING_PREFIX = '/_notifications/pending-opens/'
let pendingOp = Promise.resolve()

function serializePending(fn) {
  const next = pendingOp.then(fn, fn)
  pendingOp = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function queuePendingOpen(entry) {
  if (typeof entry.id !== 'string' || !entry.id) return Promise.resolve()
  return serializePending(async () => {
    try {
      const cache = await caches.open(PENDING_CACHE)
      const keys = await cache.keys()
      if (keys.length >= 20) {
        await Promise.all(keys.slice(0, keys.length - 19).map((k) => cache.delete(k)))
      }
      await cache.put(
        PENDING_PREFIX + encodeURIComponent(entry.id),
        new Response(JSON.stringify(entry), {
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    } catch {
      // Cache API may be unavailable in restricted contexts.
    }
  })
}

function drainPendingOpens() {
  return serializePending(async () => {
    try {
      const cache = await caches.open(PENDING_CACHE)
      const keys = await cache.keys()
      const items = []
      for (const req of keys) {
        const res = await cache.match(req)
        await cache.delete(req)
        const entry = res ? await res.json().catch(() => null) : null
        if (entry && typeof entry.id === 'string') items.push(entry)
      }
      return items
    } catch {
      return []
    }
  })
}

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
    // Delivery receipts are best-effort and must never stall the push event deadline.
  } finally {
    clearTimeout(timer)
  }
}

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'push-ready' || !event.source) return
  const source = event.source
  event.waitUntil(
    drainPendingOpens().then((items) => {
      for (const item of items) {
        source.postMessage({
          type: 'push-open',
          id: item.id,
          deliveryId: item.deliveryId,
          action: item.action,
        })
      }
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
        actions: actions.map(({ title }, index) => ({ action: String(index), title })),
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
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const existing = windows.find((client) => client.url === target.href)
      if (existing) {
        const client = await existing.focus()
        client?.postMessage({
          type: 'push-open',
          id: notificationId,
          deliveryId,
          action: event.action,
        })
        return
      }
      await queuePendingOpen({ id: notificationId, deliveryId, action: event.action })
      await self.clients.openWindow(target.href)
    })(),
  )
})
