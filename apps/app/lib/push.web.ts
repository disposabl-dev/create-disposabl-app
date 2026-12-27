import type { PushClient } from '@disposabl/kit/client/notifications'
export async function installation() {
  const key = 'disposabl.push.installation'
  const saved = localStorage.getItem(key)
  if (saved) return saved
  const value = crypto.randomUUID() + crypto.randomUUID()
  localStorage.setItem(key, value)
  return value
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
      const pending = worker.installing ?? worker.waiting
      if (!worker.active && pending) {
        await new Promise<void>((resolve, reject) => {
          pending.onstatechange = () => {
            if (pending.state === 'activated') resolve()
            if (pending.state === 'redundant') reject(new Error('Could not activate Web Push.'))
          }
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
      open: (id: unknown, path: string | undefined, action: string) => void,
      _onError: (error: unknown) => void,
    ) {
      const handler = (event: MessageEvent) => {
        if (event.data?.type === 'push-open') open(event.data.id, undefined, event.data.action)
      }
      navigator.serviceWorker?.addEventListener('message', handler)
      return () => navigator.serviceWorker?.removeEventListener('message', handler)
    },
  }
}
