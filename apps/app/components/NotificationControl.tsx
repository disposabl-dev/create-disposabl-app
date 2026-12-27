import { useConvex } from 'convex/react'
import { useRouter } from 'one'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { installation, transport } from '../lib/push'
import { Button } from './ui/button'

function usePush() {
  const client = useConvex()
  const [id, setId] = useState('')
  const [error, setError] = useState('')
  const report = (e: unknown) =>
    setError(e instanceof Error ? e.message : 'Could not update notifications.')
  useEffect(() => {
    if (client) void installation().then(setId, report)
  }, [client])
  const push = useMemo(
    () =>
      transport({
        key: () => client.action(api.pushWorker.webKey, {}),
        save: async (endpoint, refreshOnly) => {
          await client.mutation(api.notifications.register, {
            installation: id,
            endpoint,
            refreshOnly,
          })
        },
        remove: async () => {
          await client.mutation(api.notifications.unregister, { installation: id })
        },
      }),
    [id, client],
  )
  return { client, id, push, report, error, setError }
}

// Notification responses and rotated tokens can arrive on any screen.
export function NotificationListener() {
  const { client, id, push } = usePush()
  const router = useRouter()
  useEffect(() => {
    if (!client || !id) return
    const report = () => console.warn('Could not sync notification state.')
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
  }, [client, id, push, router])
  return null
}

export function NotificationControl({ signedIn }: { signedIn: boolean }) {
  const { client, id, push, report, error, setError } = usePush()
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(true)
  useEffect(() => {
    if (!id) return
    let current = true
    setBusy(true)
    setEnabled(false)
    void client
      .query(api.notifications.registered, { installation: id })
      .then(async (active) => {
        if (!current) return
        if (active) await push.enable(false)
        if (current) setEnabled(active)
      })
      .catch((e) => {
        if (current) report(e)
      })
      .finally(() => {
        if (current) setBusy(false)
      })
    return () => {
      current = false
    }
  }, [push, id, signedIn, client])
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
