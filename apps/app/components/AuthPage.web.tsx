import { WebAuthOverlay } from '@disposabl/kit/client/auth/web'
import { useSearchParams } from 'one'
import project from '../../../disposabl.json'
import { afterLogin } from './loginRedirect'
import WebHome from './WebHome.web'

export default function AuthPage() {
  const redirect = afterLogin(useSearchParams().get('redirectTo'))
  return (
    <>
      <WebHome />
      <WebAuthOverlay appName={project.name} returnTo={redirect === '/' ? undefined : redirect} />
    </>
  )
}
