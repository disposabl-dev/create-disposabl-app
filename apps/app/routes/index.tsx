import type { AuthApi } from '@disposabl/kit/client/auth'
import { useAppScheme } from '@disposabl/kit/client/auth/hooks'
import {
  isMobilePlatform,
  useNativeAuthApi,
  useNativeAuthState,
} from '@disposabl/kit/client/auth/native'
import { useConvex } from 'convex/react'
import { useEffect, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { FeedbackDialog } from '../components/FeedbackDialog'
import { NotificationControl } from '../components/NotificationControl'
import { features } from '../lib/features'
import Home from '../components/Home'
import { SettingsSheet } from '../components/SettingsSheet'
import { NativeAuthDialog } from '../components/auth/NativeAuthDialog'
import { Button } from '../components/ui/button'

function NativeHome({ auth }: { auth?: ReturnType<typeof useNativeAuthState> & { api: AuthApi } }) {
  const scheme = useAppScheme()
  const feedback = useConvex() ? api.feedback : undefined
  const [panel, setPanel] = useState<'account' | 'settings' | 'feedback' | null>(null)
  const openAccount = () => setPanel('account')
  const openSettings = () => setPanel(isMobilePlatform ? 'settings' : 'feedback')
  const close = () => setPanel(null)

  useEffect(() => {
    if (isMobilePlatform && auth?.isAuthenticated) setPanel(null)
  }, [auth?.isAuthenticated])

  return (
    <div
      className={
        isMobilePlatform
          ? `flex min-h-screen flex-col ${scheme.value === 'dark' ? 'scheme-dark' : 'scheme-light'}`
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
            {features.notificationsEnabled && feedback && isMobilePlatform && (
              <NotificationControl signedIn={!!auth?.isAuthenticated} />
            )}
            {auth && (
              <Button size="lg" onClick={openAccount}>
                {auth.isAuthenticated ? 'Account' : 'Sign in'}
              </Button>
            )}
            {(isMobilePlatform || feedback) && (
              <Button variant="outline" size="lg" onClick={openSettings}>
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
          isMobile={isMobilePlatform}
          signedIn={auth.isAuthenticated}
          loading={auth.isLoading}
          providers={auth.providers}
          site={auth.site}
          scheme={isMobilePlatform ? scheme.value : undefined}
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
