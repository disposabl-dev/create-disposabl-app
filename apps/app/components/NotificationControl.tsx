import { useAuthClientConfig, useConvexAvailable } from '@disposabl/kit/client/auth'
import { useConvex, useConvexAuth } from 'convex/react'
import { useRouter } from 'one'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { installation, transport } from '../lib/push'
import { Button } from './ui/button'

function usePush(onRemoved?: () => void) {
  const client = useConvex()
  const [id, setId] = useState('')
  const [error, setError] = useState('')
  const onRemovedRef = useRef(onRemoved)
  onRemovedRef.current = onRemoved
  const report = useCallback(
    (e: unknown) => setError(e instanceof Error ? e.message : 'Could not update notifications.'),
    [],
  )
  useEffect(() => {
    if (client) void installation().then(setId, report)
  }, [client, report])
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
          onRemovedRef.current?.()
        },
      }),
    [id, client],
  )
  return { client, id, push, report, error, setError }
}

function ConnectedNotificationListener() {
  const { client, id, push } = usePush()
  const router = useRouter()
  useEffect(() => {
    if (!client || !id) return
    const report = () => console.warn('Could not sync notification state.')
    return push.listen(
      (notificationId, path, action, deliveryId) => {
        if (typeof notificationId === 'string')
          void client
            .mutation(api.notifications.markRead, {
              installation: id,
              notificationId:
                notificationId as import('../../../packages/backend/convex/_generated/dataModel').Id<'notifications'>,
              opened: true,
              ...(typeof deliveryId === 'string' && deliveryId ? { deliveryId } : {}),
              ...(action ? { actionId: action.slice(0, 64) } : {}),
            })
            .catch(report)
        if (path) router.push(path)
      },
      report,
      (notificationId, deliveryId) => {
        if (typeof notificationId === 'string')
          void client
            .mutation(api.notifications.confirmDelivery, {
              installation: id,
              notificationId:
                notificationId as import('../../../packages/backend/convex/_generated/dataModel').Id<'notifications'>,
              ...(typeof deliveryId === 'string' && deliveryId ? { deliveryId } : {}),
            })
            .catch(report)
      },
    )
  }, [client, id, push, router])
  return null
}

function AuthGatedNotificationListener() {
  const { isLoading } = useConvexAuth()
  return isLoading ? null : <ConnectedNotificationListener />
}

// Notification responses and rotated tokens can arrive on any screen.
export function NotificationListener() {
  const connected = useConvexAvailable()
  const { authenticationEnabled } = useAuthClientConfig()
  if (!connected) return null
  return authenticationEnabled ? (
    <AuthGatedNotificationListener />
  ) : (
    <ConnectedNotificationListener />
  )
}

function ConnectedNotificationControl({ signedIn }: { signedIn: boolean }) {
  const removedRef = useRef(false)
  const { client, id, push, report, error, setError } = usePush(() => {
    removedRef.current = true
  })
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const seqRef = useRef(0)
  useEffect(() => {
    if (!client || !id) return
    const seq = ++seqRef.current
    const isCurrent = () => seqRef.current === seq
    setBusy(true)
    setError('')
    void client
      .query(api.notifications.registered, { installation: id })
      .then(async (active) => {
        if (!isCurrent()) return
        setEnabled(active)
        if (!active) return
        removedRef.current = false
        try {
          await push.enable(false)
        } catch (e) {
          if (!isCurrent()) return
          // Keep opt-out available if a transient refresh error left the server registration active.
          const stillActive = removedRef.current
            ? false
            : await client
                .query(api.notifications.registered, { installation: id })
                .catch(() => true)
          if (isCurrent()) {
            setEnabled(stillActive)
            report(e)
          }
        }
      })
      .catch((e) => {
        if (isCurrent()) report(e)
      })
      .finally(() => {
        if (isCurrent()) setBusy(false)
      })
    return () => {
      seqRef.current++
    }
  }, [push, id, signedIn, client, report, setError])
  const toggle = async () => {
    const seq = ++seqRef.current
    setBusy(true)
    setError('')
    try {
      if (enabled) await push.disable()
      else await push.enable(true)
      if (seqRef.current === seq) setEnabled(!enabled)
    } catch (e) {
      if (seqRef.current === seq) report(e)
    } finally {
      if (seqRef.current === seq) setBusy(false)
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

export function NotificationControl({ signedIn }: { signedIn: boolean }) {
  return useConvexAvailable() ? <ConnectedNotificationControl signedIn={signedIn} /> : null
}
