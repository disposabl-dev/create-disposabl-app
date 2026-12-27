import type { PushClient } from '@disposabl/kit/client/notifications'
export async function installation() {
  const key = 'disposabl.push.installation'
  const saved = localStorage.getItem(key)
  if (saved) return saved
  const value = crypto.randomUUID() + crypto.randomUUID()
  localStorage.setItem(key, value)
  return value
}

const seenOpens = new Set<string>()
const MAX_SEEN_OPENS = 100

function rememberOpen(nonce: string) {
  if (seenOpens.has(nonce)) return false
  if (seenOpens.size >= MAX_SEEN_OPENS) {
    const oldest = seenOpens.values().next().value
    if (oldest !== undefined) seenOpens.delete(oldest)
  }
  seenOpens.add(nonce)
  return true
}

function acknowledgeOpen(event: MessageEvent, nonce: string) {
  const message = { type: 'push-open-ack', nonce }
  if (typeof ServiceWorker !== 'undefined' && event.source instanceof ServiceWorker) {
    event.source.postMessage(message)
    return
  }
  void navigator.serviceWorker
    ?.getRegistration('/_notifications/')
    .then((reg) => {
      if (reg?.scope === location.origin + '/_notifications/') {
        reg.active?.postMessage(message)
      }
    })
    .catch(() => {})
}

export function transport(client: PushClient) {
  return {
    async enable(prompt: boolean) {
      if (
        !('serviceWorker' in navigator) ||
        !('PushManager' in window) ||
        !('Notification' in window)
      )
        throw new Error('Web Push is unavailable in this browser.')
      const permission = prompt ? await Notification.requestPermission() : Notification.permission
      if (permission !== 'granted') {
        await client.remove()
        throw new Error('Allow notifications in browser settings.')
      }
      const worker = await navigator.serviceWorker.register('/notifications.web.js', {
        scope: '/_notifications/',
      })
      const sw = worker.installing ?? worker.waiting ?? worker.active
      if (sw && sw.state !== 'activated') {
        await new Promise<void>((resolve, reject) => {
          const check = () => {
            if (sw.state === 'activated') {
              sw.removeEventListener('statechange', check)
              resolve()
            } else if (sw.state === 'redundant') {
              sw.removeEventListener('statechange', check)
              reject(new Error('Could not activate Web Push.'))
            }
          }
          sw.addEventListener('statechange', check)
          check()
        })
      }
      const sub =
        (await worker.pushManager.getSubscription()) ??
        (await worker.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: await client.key(),
        }))
      const { keys } = sub.toJSON()
      if (!keys?.auth || !keys.p256dh) throw new Error('Missing subscription keys.')
      await client.save(
        {
          platform: 'web',
          endpoint: sub.endpoint,
          keys: { auth: keys.auth, p256dh: keys.p256dh },
        },
        !prompt,
      )
    },
    async disable() {
      await client.remove()
      const worker = await navigator.serviceWorker.getRegistration('/_notifications/')
      if (worker?.scope === location.origin + '/_notifications/')
        await (await worker.pushManager.getSubscription())?.unsubscribe()
    },
    listen(
      open: (id: unknown, path: string | undefined, action: string, deliveryId?: unknown) => void,
      _onError: (error: unknown) => void,
      _onReceive?: (id: unknown, deliveryId?: unknown) => void,
    ) {
      let disposed = false
      const handler = (event: MessageEvent) => {
        if (disposed || event.data?.type !== 'push-open') return
        const nonce =
          typeof event.data.nonce === 'string' && event.data.nonce ? event.data.nonce : ''
        if (nonce) {
          acknowledgeOpen(event, nonce)
          if (!rememberOpen(nonce)) return
        }
        open(event.data.id, undefined, event.data.action, event.data.deliveryId)
      }
      navigator.serviceWorker?.addEventListener('message', handler)
      void navigator.serviceWorker
        ?.getRegistration('/_notifications/')
        .then((reg) => {
          if (!disposed && reg?.scope === location.origin + '/_notifications/') {
            reg.active?.postMessage({ type: 'push-ready' })
          }
        })
        .catch(() => {})
      return () => {
        disposed = true
        navigator.serviceWorker?.removeEventListener('message', handler)
      }
    },
  }
}
