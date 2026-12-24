import { NativeAuthProvider } from '@disposabl/kit/client/auth/native'
import { api } from '../../../packages/backend/convex/_generated/api'
import { features, project } from '../lib/features'

export default function Layout() {
  return (
    <NativeAuthProvider
      auth={api.auth}
      deleteAccount={api.users.deleteAccount}
      features={features}
      installMacMenu={Boolean(project.platforms?.includes('macos'))}
    />
  )
}
