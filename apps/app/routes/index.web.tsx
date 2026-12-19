import { WebHomePage } from '@disposabl/kit/client/web'
import { api } from '../../../packages/backend/convex/_generated/api'
import Home from '../components/Home'

export default function Index() {
  return <WebHomePage home={Home} feedback={api.feedback} />
}
