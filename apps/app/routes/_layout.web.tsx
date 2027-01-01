import { AnalyticsProvider } from '@disposabl/kit/client/analytics'
import { WebAuthProvider } from '@disposabl/kit/client/auth/web'
import { buildNotificationsApi, NotificationListener } from '@disposabl/kit/client/notifications/ui'
import { Slot } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import { app, features } from '../lib/features'

const notificationsApi = buildNotificationsApi(api.notifications, api.pushWorker.webKey)

export default function Layout() {
  return (
    <WebAuthProvider api={api.auth} deleteAccount={api.users.deleteAccount} features={features}>
      <AnalyticsProvider
        configQuery={api.analytics.config}
        accountQuery={features.authenticationEnabled ? api.auth.account : undefined}
        appName={app.name}
        appVersion={features.appVersion}
      >
        {features.notificationsEnabled && <NotificationListener api={notificationsApi} />}
        <Slot />
      </AnalyticsProvider>
    </WebAuthProvider>
  )
}
