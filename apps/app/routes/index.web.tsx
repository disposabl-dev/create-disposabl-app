import { WebAuthMenu } from '@disposabl/kit/client/auth/web'
import Home from '../components/Home'

export default function Index() {
  return <Home actions={<WebAuthMenu />} />
}
