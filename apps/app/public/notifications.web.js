const PENDING_CACHE = 'disposabl-push-opens'
const PENDING_KEY = '/_notifications/pending-opens'

async function queuePendingOpen(entry) {
  if (typeof entry.id !== 'string' || !entry.id) return
  try {
    const cache = await caches.open(PENDING_CACHE)
    const prev = await cache.match(PENDING_KEY)
    const list = prev ? await prev.json().catch(() => []) : []
    const next = Array.isArray(list) ? list.filter((item) => item?.id !== entry.id) : []
    next.push(entry)
    await cache.put(
      PENDING_KEY,
      new Response(JSON.stringify(next.slice(-20)), {
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  } catch {
    // Cache API may be unavailable in restricted contexts.
  }
}

async function drainPendingOpens() {
  try {
    const cache = await caches.open(PENDING_CACHE)
    const prev = await cache.match(PENDING_KEY)
    if (!prev) return []
    await cache.delete(PENDING_KEY)
    const list = await prev.json().catch(() => [])
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'push-ready' || !event.source) return
  const source = event.source
  event.waitUntil(
    drainPendingOpens().then((items) => {
      for (const item of items) {
        source.postMessage({ type: 'push-open', id: item.id, action: item.action })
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
    image,
    url,
    icon,
    badge,
    requireInteraction,
    actions = [],
    data,
  } = payload
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      image,
      icon: icon || '/app-icon.png',
      badge,
      requireInteraction,
      data: { notificationId, url, actions, data },
      actions: actions.map(({ title }, index) => ({ action: String(index), title })),
    }),
  )
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const { url, notificationId, actions } = event.notification.data || {}
  const target = new URL(actions?.[event.action]?.url || url || '/', self.location.origin)
  if (target.origin !== self.location.origin) return
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const existing = windows.find((client) => client.url === target.href)
      if (existing) {
        const client = await existing.focus()
        client?.postMessage({ type: 'push-open', id: notificationId, action: event.action })
        return
      }
      await queuePendingOpen({ id: notificationId, action: event.action })
      await self.clients.openWindow(target.href)
    })(),
  )
})
