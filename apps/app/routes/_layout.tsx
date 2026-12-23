import { NativeAuthProvider } from '@disposabl/kit/client/auth/native'
import { api } from '../../../packages/backend/convex/_generated/api'

export default function Layout() {
  return <NativeAuthProvider auth={api.auth} />
}
