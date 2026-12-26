import { NativeAuthProvider } from '@disposabl/kit/client/auth/native'
import { api } from '../../../packages/backend/convex/_generated/api'
import { features, project } from '../lib/features'
import { I18nProvider } from '../lib/i18n'

export default function Layout() {
  return (
    <I18nProvider>
      <NativeAuthProvider
        auth={api.auth}
        deleteAccount={api.users.deleteAccount}
        features={features}
        installMacMenu={Boolean(project.platforms?.includes('macos'))}
      />
    </I18nProvider>
  )
}
