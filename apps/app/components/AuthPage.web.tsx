import { WebAuthMenu, WebAuthOverlay } from '@disposabl/kit/client/auth/web'
import { useSearchParams } from 'one'
import project from '../../../disposabl.json'
import { afterLogin } from './loginRedirect'
import Home from './Home'

export default function AuthPage() {
  const redirect = afterLogin(useSearchParams().get('redirectTo'))
  return (
    <>
      <Home actions={<WebAuthMenu />} />
      <WebAuthOverlay appName={project.name} returnTo={redirect === '/' ? undefined : redirect} />
    </>
  )
}
