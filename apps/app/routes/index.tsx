import { useConvexAvailable, type AuthApi } from '@disposabl/kit/client/auth'
import { useAppScheme } from '@disposabl/kit/client/auth/hooks'
import {
  isMobilePlatform,
  useNativeAuthApi,
  useNativeAuthState,
} from '@disposabl/kit/client/auth/native'
import { NativeAuthDialog } from '@disposabl/kit/client/auth/ui'
import { FeedbackDialog } from '@disposabl/kit/client/feedback/ui'
import { buildNotificationsApi, NotificationControl } from '@disposabl/kit/client/notifications/ui'
import { SettingsSheet } from '@disposabl/kit/client/settings'
import { Button, canvasTriggerProps } from '@disposabl/kit/client/ui'
import { lazy, Suspense, useEffect, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AppLogo } from '../components/AppLogo'
import Home from '../components/Home'
import { environment } from '../generated/push'
import { app, features } from '../lib/features'

const LazyPaymentsPanel = lazy(() => import('../components/PaymentsPanel'))
const notificationsApi = buildNotificationsApi(api.notifications, api.pushWorker.webKey)

function NativeHome({ auth }: { auth?: ReturnType<typeof useNativeAuthState> & { api: AuthApi } }) {
  const scheme = useAppScheme()
  const convexReady = useConvexAvailable()
  const feedback = convexReady ? api.feedback : undefined
  const [panel, setPanel] = useState<'account' | 'settings' | 'feedback' | null>(null)
  const openAccount = () => setPanel('account')
  const openSettings = () => setPanel(isMobilePlatform ? 'settings' : 'feedback')
  const close = () => setPanel(null)

  useEffect(() => {
    if (isMobilePlatform && auth?.isAuthenticated) setPanel(null)
  }, [auth?.isAuthenticated])

  const payments = features.paymentsEnabled ? (
    <Suspense fallback={null}>
      <LazyPaymentsPanel embedded />
    </Suspense>
  ) : undefined

  return (
    <div
      className={
        isMobilePlatform
          ? `flex min-h-dvh flex-col ${scheme.value === 'dark' ? 'scheme-dark' : 'scheme-light'}`
          : 'contents'
      }
    >
      <Home
        signedIn={auth?.isAuthenticated}
        userLabel={auth?.account?.label}
        scheme={isMobilePlatform ? scheme.value : undefined}
        onOpenLogin={auth && openAccount}
        onOpenSettings={isMobilePlatform ? openSettings : auth && openAccount}
        actions={
          <div className="flex flex-wrap items-center justify-center gap-2">
            {features.notificationsEnabled && convexReady && isMobilePlatform && (
              <NotificationControl
                api={notificationsApi}
                environment={environment}
                signedIn={!!auth?.isAuthenticated}
              />
            )}
            {auth && (
              <Button size="lg" onClick={openAccount}>
                {auth.isAuthenticated ? 'Account' : 'Sign in'}
              </Button>
            )}
            {(isMobilePlatform || feedback) && (
              <Button
                {...canvasTriggerProps(isMobilePlatform ? 'sheet' : 'dialog')}
                variant="outline"
                size="lg"
                onClick={openSettings}
              >
                {isMobilePlatform ? 'Settings' : 'Feedback'}
              </Button>
            )}
          </div>
        }
      />
      {auth && (
        <NativeAuthDialog
          open={panel === 'account'}
          onOpenChange={(open) => (open ? openAccount() : close())}
          api={auth.api}
          appName={app.name}
          logo={<AppLogo size={44} />}
          isMobile={isMobilePlatform}
          signedIn={auth.isAuthenticated}
          loading={auth.isLoading}
          providers={auth.providers}
          site={auth.site}
          scheme={isMobilePlatform ? scheme.value : undefined}
          payments={payments}
        />
      )}
      {isMobilePlatform ? (
        <SettingsSheet
          open={panel === 'settings'}
          onOpenChange={(open) => (open ? openSettings() : close())}
          api={auth?.api}
          accountLabel={auth?.account?.label}
          feedback={feedback}
          site={auth?.site}
          signedIn={auth?.isAuthenticated}
          paymentsEnabled={features.paymentsEnabled}
          onOpenLogin={auth && openAccount}
        />
      ) : (
        feedback && (
          <FeedbackDialog
            api={feedback}
            open={panel === 'feedback'}
            onOpenChange={(open) => (open ? openSettings() : close())}
          />
        )
      )}
    </div>
  )
}

function ConnectedHome({ api }: { api: AuthApi }) {
  const auth = useNativeAuthState(api)
  return <NativeHome auth={auth.enabled ? { ...auth, api } : undefined} />
}

export default function Index() {
  const api = useNativeAuthApi()
  return api ? <ConnectedHome api={api} /> : <NativeHome />
}
