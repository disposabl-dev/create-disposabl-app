import { useConvex, useConvexAuth } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import type { GenericId } from 'convex/values'
import { useRouter } from 'one'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuthClientConfig, useConvexAvailable } from '../auth/client'
import { Button } from '../ui'
import type { Endpoint } from './index'
import { installation, transport, type PushTransport } from './push'

export { installation, transport, type PushTransport }

export type NotificationsApi = {
  webKey: FunctionReference<'action', 'public', Record<string, never>, string>
  register: FunctionReference<'mutation', 'public', { installation: string; endpoint: Endpoint; refreshOnly?: boolean }, unknown>
  unregister: FunctionReference<'mutation', 'public', { installation: string }, unknown>
  registered: FunctionReference<'query', 'public', { installation: string }, boolean>
  markRead: FunctionReference<'mutation', 'public', { installation: string; notificationId: GenericId<'notifications'>; deliveryId?: string; actionId?: string; opened?: boolean }, unknown>
  confirmDelivery: FunctionReference<'mutation', 'public', { installation: string; notificationId: GenericId<'notifications'>; deliveryId?: string }, unknown>
}

type NotificationsProps = {
  api: NotificationsApi
  environment?: 'sandbox' | 'production'
}

function usePush(api: NotificationsApi, environment: 'sandbox' | 'production', onRemoved?: () => void) {
  const { webKey, register, unregister } = api
  const client = useConvex()
  const [id, setId] = useState('')
  const [error, setError] = useState('')
  const onRemovedRef = useRef(onRemoved)
  onRemovedRef.current = onRemoved
  const report = useCallback((e: unknown) => setError(e instanceof Error ? e.message : 'Could not update notifications.'), [])

  useEffect(() => {
    if (client) void installation().then(setId, report)
  }, [client, report])

  const push = useMemo(
    () =>
      transport(
        {
          key: () => client.action(webKey, {}),
          save: async (endpoint, refreshOnly) => { await client.mutation(register, { installation: id, endpoint, refreshOnly }) },
          remove: async () => { await client.mutation(unregister, { installation: id }); onRemovedRef.current?.() },
        },
        environment,
      ),
    [id, client, webKey, register, unregister, environment],
  )
  return { client, id, push, report, error, setError }
}

function ConnectedNotificationListener({ api, environment = 'sandbox' }: NotificationsProps) {
  const { markRead, confirmDelivery } = api
  const { client, id, push } = usePush(api, environment)
  const router = useRouter()

  useEffect(() => {
    if (!client || !id) return
    const warn = () => console.warn('Could not sync notification state.')
    return push.listen(
      (notificationId, path, action, deliveryId) => {
        if (typeof notificationId === 'string') {
          void client.mutation(markRead, {
            installation: id,
            notificationId: notificationId as GenericId<'notifications'>,
            opened: true,
            ...(typeof deliveryId === 'string' && deliveryId ? { deliveryId } : {}),
            ...(action ? { actionId: action.slice(0, 64) } : {}),
          }).catch(warn)
        }
        if (path) router.push(path)
      },
      warn,
      (notificationId, deliveryId) => {
        if (typeof notificationId === 'string') {
          void client.mutation(confirmDelivery, {
            installation: id,
            notificationId: notificationId as GenericId<'notifications'>,
            ...(typeof deliveryId === 'string' && deliveryId ? { deliveryId } : {}),
          }).catch(warn)
        }
      },
    )
  }, [client, id, push, router, markRead, confirmDelivery])

  return null
}

function AuthGatedNotificationListener(props: NotificationsProps) {
  const { isLoading } = useConvexAuth()
  return isLoading ? null : <ConnectedNotificationListener {...props} />
}

export function NotificationListener(props: NotificationsProps) {
  const connected = useConvexAvailable()
  const { authenticationEnabled } = useAuthClientConfig()
  if (!connected) return null
  return authenticationEnabled ? <AuthGatedNotificationListener {...props} /> : <ConnectedNotificationListener {...props} />
}

function ConnectedNotificationControl({ api, environment = 'sandbox', signedIn }: NotificationsProps & { signedIn: boolean }) {
  const { registered } = api
  const removedRef = useRef(false)
  const { client, id, push, report, error, setError } = usePush(api, environment, () => { removedRef.current = true })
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
      .query(registered, { installation: id })
      .then(async (active) => {
        if (!isCurrent()) return
        setEnabled(active)
        if (!active) return
        removedRef.current = false
        try { await push.enable(false) } catch (e) {
          if (!isCurrent()) return
          const stillActive = removedRef.current ? false : await client.query(registered, { installation: id }).catch(() => true)
          if (isCurrent()) { setEnabled(stillActive); report(e) }
        }
      })
      .catch((e) => { if (isCurrent()) report(e) })
      .finally(() => { if (isCurrent()) setBusy(false) })
    return () => { seqRef.current++ }
  }, [push, id, signedIn, client, registered, report, setError])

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
      <Button className="min-h-12" variant="outline" disabled={!id || busy} onClick={() => void toggle()}>
        {busy ? 'Updating…' : enabled ? 'Turn off notifications' : 'Enable notifications'}
      </Button>
      {error && <span role="alert" className="text-sm text-destructive">{error}</span>}
    </div>
  )
}

export function NotificationControl(props: NotificationsProps & { signedIn: boolean }) {
  return useConvexAvailable() ? <ConnectedNotificationControl {...props} /> : null
}
