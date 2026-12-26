import { WebAuthProvider } from '@disposabl/kit/client/auth/web'
import { Slot } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import { features } from '../lib/features'
import { I18nProvider } from '../lib/i18n'

export default function Layout() {
  return (
    <I18nProvider>
      <WebAuthProvider api={api.auth} deleteAccount={api.users.deleteAccount} features={features}>
        <Slot />
      </WebAuthProvider>
    </I18nProvider>
  )
}
