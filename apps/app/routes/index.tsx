import type { AuthApi } from '@disposabl/kit/client/auth'
import { useAppScheme } from '@disposabl/kit/client/auth/hooks'
import {
  isMobilePlatform,
  useNativeAuthApi,
  useNativeAuthState,
} from '@disposabl/kit/client/auth/native'
import { useEffect, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { FeedbackDialog } from '../components/FeedbackDialog'
import Home from '../components/Home'
import { SettingsSheet } from '../components/SettingsSheet'
import { NativeAuthDialog } from '../components/auth/NativeAuthDialog'
import { Button } from '../components/ui/button'

function ConnectedNativeHome({ authApi }: { authApi: AuthApi }) {
  const auth = useNativeAuthState(authApi)
  const scheme = useAppScheme()
  const [authOpen, setAuthOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)

  useEffect(() => {
    if (auth.isMobile && auth.isAuthenticated) {
      setAuthOpen(false)
      setSettingsOpen(false)
    }
  }, [auth.isMobile, auth.isAuthenticated])

  if (!auth.enabled) {
    return <OfflineNativeHome />
  }

  return (
    <div
      className={
        auth.isMobile
          ? `flex min-h-screen flex-col ${scheme.value === 'dark' ? 'scheme-dark' : 'scheme-light'}`
          : 'contents'
      }
    >
      <Home
        signedIn={auth.isAuthenticated}
        userLabel={auth.account?.label}
        scheme={auth.isMobile ? scheme.value : undefined}
        onOpenLogin={() => setAuthOpen(true)}
        onOpenSettings={() => (auth.isMobile ? setSettingsOpen(true) : setAuthOpen(true))}
        actions={
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button size="lg" onClick={() => setAuthOpen(true)}>
              {auth.isAuthenticated ? 'Account' : 'Sign in'}
            </Button>
            {auth.isMobile ? (
              <Button variant="outline" size="lg" onClick={() => setSettingsOpen(true)}>
                Settings
              </Button>
            ) : (
              <Button variant="outline" size="lg" onClick={() => setFeedbackOpen(true)}>
                Feedback
              </Button>
            )}
          </div>
        }
      />

      <NativeAuthDialog
        open={authOpen}
        onOpenChange={setAuthOpen}
        api={authApi}
        isMobile={auth.isMobile}
        signedIn={auth.isAuthenticated}
        loading={auth.isLoading}
        providers={auth.providers}
        site={auth.site}
        scheme={auth.isMobile ? scheme.value : undefined}
      />

      {auth.isMobile ? (
        <SettingsSheet
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          api={authApi}
          feedback={api.feedback}
          site={auth.site}
          signedIn={auth.isAuthenticated}
          onOpenLogin={() => setAuthOpen(true)}
        />
      ) : (
        <FeedbackDialog api={api.feedback} open={feedbackOpen} onOpenChange={setFeedbackOpen} />
      )}
    </div>
  )
}

function OfflineNativeHome() {
  const scheme = useAppScheme()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)

  return (
    <div
      className={
        isMobilePlatform
          ? `flex min-h-screen flex-col ${scheme.value === 'dark' ? 'scheme-dark' : 'scheme-light'}`
          : 'contents'
      }
    >
      <Home
        scheme={isMobilePlatform ? scheme.value : undefined}
        onOpenSettings={isMobilePlatform ? () => setSettingsOpen(true) : undefined}
        actions={
          isMobilePlatform ? (
            <Button variant="outline" size="lg" onClick={() => setSettingsOpen(true)}>
              Settings
            </Button>
          ) : (
            <Button variant="outline" size="lg" onClick={() => setFeedbackOpen(true)}>
              Feedback
            </Button>
          )
        }
      />

      {isMobilePlatform ? (
        <SettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} feedback={api.feedback} />
      ) : (
        <FeedbackDialog api={api.feedback} open={feedbackOpen} onOpenChange={setFeedbackOpen} />
      )}
    </div>
  )
}

export default function Index() {
  const authApi = useNativeAuthApi()
  return authApi ? <ConnectedNativeHome authApi={authApi} /> : <OfflineNativeHome />
}
