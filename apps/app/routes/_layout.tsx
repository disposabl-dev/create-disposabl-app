import {
  NativeAuthProvider,
  NativeRootLayout,
  isMobilePlatform,
} from '@disposabl/kit/client/auth/native'
import { buildNotificationsApi, NotificationListener } from '@disposabl/kit/client/notifications/ui'
import { api } from '../../../packages/backend/convex/_generated/api'
import { environment } from '../generated/push'
import { features, project } from '../lib/features'

const notificationsApi = buildNotificationsApi(api.notifications, api.pushWorker.webKey)

export default function Layout() {
  return (
    <NativeAuthProvider auth={api.auth} deleteAccount={api.users.deleteAccount} features={features}>
      {features.notificationsEnabled && isMobilePlatform && (
        <NotificationListener api={notificationsApi} environment={environment} />
      )}
      <NativeRootLayout installMacMenu={Boolean(project.platforms?.includes('macos'))} />
    </NativeAuthProvider>
  )
}
