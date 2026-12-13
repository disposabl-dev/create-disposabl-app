import { NativeAuthMenu } from '@disposabl/kit/client/auth/native'
import Home from '../components/Home'

export default function Index() {
  return <Home actions={<NativeAuthMenu />} />
}
