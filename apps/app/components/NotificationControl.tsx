import { useConvex } from 'convex/react'
import { useRouter } from 'one'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { installation, transport } from '../lib/push'
import { Button } from './ui/button'

export function NotificationControl({ signedIn }: { signedIn: boolean }) {
  const client = useConvex()
  const router = useRouter()
  const [id, setId] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const report = (e: unknown) =>
    setError(e instanceof Error ? e.message : 'Could not update notifications.')
  useEffect(() => {
    void installation().then(setId, report)
  }, [])
  const push = useMemo(
    () =>
      transport({
        key: () => client.action(api.pushWorker.webKey, {}),
        save: async (endpoint) => {
          await client.mutation(api.notifications.register, { installation: id, endpoint })
        },
        remove: async () => {
          await client.mutation(api.notifications.unregister, { installation: id })
        },
      }),
    [id, client],
  )
  useEffect(() => {
    if (!id) return
    let current = true
    void client
      .query(api.notifications.registered, { installation: id })
      .then(async (active) => {
        if (!current) return
        setEnabled(active)
        if (active) await push.enable(false)
      })
      .catch(report)
    return () => {
      current = false
    }
  }, [push, id, signedIn, client])
  useEffect(() => {
    if (!enabled) return
    return push.listen((notificationId, path) => {
      if (typeof notificationId === 'string')
        void client
          .mutation(api.notifications.markRead, {
            installation: id,
            notificationId:
              notificationId as import('../../../packages/backend/convex/_generated/dataModel').Id<'notifications'>,
          })
          .catch(report)
      if (path) router.push(path)
    }, report)
  }, [client, enabled, id, push, router])
  const toggle = async () => {
    setBusy(true)
    setError('')
    try {
      if (enabled) await push.disable()
      else await push.enable(true)
      setEnabled(!enabled)
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex max-w-xs flex-col items-center gap-2">
      <Button
        className="min-h-12"
        variant="outline"
        disabled={!id || busy}
        onClick={() => void toggle()}
      >
        {busy ? 'Updating…' : enabled ? 'Turn off notifications' : 'Enable notifications'}
      </Button>
      {error && (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      )}
    </div>
  )
}
