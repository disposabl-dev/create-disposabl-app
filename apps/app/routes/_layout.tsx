import { AnalyticsProvider } from '@disposabl/kit/client/analytics'
import {
  NativeAuthProvider,
  NativeRootLayout,
  isMobilePlatform,
} from '@disposabl/kit/client/auth/native'
import { buildNotificationsApi, NotificationListener } from '@disposabl/kit/client/notifications/ui'
import { api } from '../../../packages/backend/convex/_generated/api'
import { environment } from '../generated/push'
import { app, features } from '../lib/features'

const notificationsApi = buildNotificationsApi(api.notifications, api.pushWorker.webKey)

export default function Layout() {
  return (
    <NativeAuthProvider auth={api.auth} deleteAccount={api.users.deleteAccount} features={features}>
      <AnalyticsProvider
        configQuery={api.analytics.config}
        accountQuery={features.authenticationEnabled ? api.auth.account : undefined}
        appName={app.name}
        appVersion={features.appVersion}
      >
        {features.notificationsEnabled && isMobilePlatform && (
          <NotificationListener api={notificationsApi} environment={environment} />
        )}
        <NativeRootLayout installMacMenu={Boolean(app.platforms?.includes('macos'))} />
      </AnalyticsProvider>
    </NativeAuthProvider>
  )
}
