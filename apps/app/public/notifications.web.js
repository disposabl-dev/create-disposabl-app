const PENDING_CACHE = 'disposabl-push-opens'
const PENDING_PREFIX = '/_notifications/pending-opens/'
const PENDING_TTL_MS = 10 * 60 * 1000
let pendingOp = Promise.resolve()

function serializePending(fn) {
  const next = pendingOp.then(fn, fn)
  pendingOp = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function createNonce() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function pendingKey(nonce) {
  return new URL(PENDING_PREFIX + encodeURIComponent(nonce), self.location.origin).href
}

function queuePendingOpen(entry) {
  if (typeof entry.id !== 'string' || !entry.id || typeof entry.nonce !== 'string' || !entry.nonce)
    return Promise.resolve()
  return serializePending(async () => {
    try {
      const cache = await caches.open(PENDING_CACHE)
      const keys = await cache.keys()
      if (keys.length >= 20) {
        await Promise.all(keys.slice(0, keys.length - 19).map((k) => cache.delete(k)))
      }
      await cache.put(
        pendingKey(entry.nonce),
        new Response(JSON.stringify(entry), {
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    } catch {
      // Cache API may be unavailable in restricted contexts.
    }
  })
}

function listPendingOpens() {
  return serializePending(async () => {
    try {
      const cache = await caches.open(PENDING_CACHE)
      const keys = await cache.keys()
      const now = Date.now()
      const items = []
      for (const req of keys) {
        const res = await cache.match(req)
        const entry = res ? await res.json().catch(() => null) : null
        const fresh =
          entry &&
          typeof entry.id === 'string' &&
          entry.id &&
          typeof entry.nonce === 'string' &&
          entry.nonce &&
          typeof entry.createdAt === 'number' &&
          now - entry.createdAt <= PENDING_TTL_MS
        if (fresh) {
          items.push(entry)
        } else {
          await cache.delete(req)
        }
      }
      return items
    } catch {
      return []
    }
  })
}

function ackPendingOpen(nonce) {
  if (typeof nonce !== 'string' || !nonce) return Promise.resolve()
  return serializePending(async () => {
    try {
      const cache = await caches.open(PENDING_CACHE)
      await cache.delete(pendingKey(nonce))
    } catch {
      // Cache API may be unavailable in restricted contexts.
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
  if (event.data?.type === 'push-open-ack') {
    event.waitUntil(ackPendingOpen(event.data.nonce))
    return
  }
  if (event.data?.type !== 'push-ready' || !event.source) return
  const source = event.source
  event.waitUntil(
    listPendingOpens().then((items) => {
      for (const item of items) {
        source.postMessage({
          type: 'push-open',
          nonce: item.nonce,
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
      const existing = windows.find((client) => client.url === target.href)
      if (existing) {
        let client = null
        try {
          client = (await existing.focus()) ?? existing
        } catch {
          // Focusing can fail if the tab just closed; fall through to openWindow.
        }
        if (client) {
          if (entry) {
            client.postMessage({
              type: 'push-open',
              nonce: entry.nonce,
              id: entry.id,
              deliveryId: entry.deliveryId,
              action: entry.action,
            })
          }
          return
        }
      }
      await self.clients.openWindow(target.href)
    })(),
  )
})
