self.addEventListener('install', () => self.skipWaiting())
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
      const client = existing ? await existing.focus() : await self.clients.openWindow(target.href)
      client?.postMessage({ type: 'push-open', id: notificationId, action: event.action })
    })(),
  )
})
