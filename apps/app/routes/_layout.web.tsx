import { WebAuthProvider } from '@disposabl/kit/client/auth/web'
import { NotificationListener } from '../components/NotificationControl'
import { Slot } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import { features } from '../lib/features'

export default function Layout() {
  return (
    <WebAuthProvider api={api.auth} deleteAccount={api.users.deleteAccount} features={features}>
      {features.notificationsEnabled && <NotificationListener />}
      <Slot />
    </WebAuthProvider>
  )
}
