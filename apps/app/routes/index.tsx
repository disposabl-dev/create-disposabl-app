import { NativeAuth } from '@disposabl/kit/client/auth/native'
import { api } from '../../../packages/backend/convex/_generated/api'
import Home from '../components/Home'

export default function Index() {
  return (
    <NativeAuth
      api={api.auth}
      url={process.env.ONE_PUBLIC_CONVEX_URL || process.env.VITE_CONVEX_URL}
    >
      {(menu) => <Home actions={menu} />}
    </NativeAuth>
  )
}
