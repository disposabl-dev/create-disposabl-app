import { usePageParams } from '@disposabl/kit/client/auth/web'
import { authenticationEnabled, project } from '@disposabl/kit/features'
import { Head, usePathname } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AuthPage } from '../components/auth/AuthPage.web'
import { McpConsentPage } from '../components/auth/McpConsentPage.web'

export default function AccountRoute() {
  const path = usePathname()
  const redirect = usePageParams()?.get('redirectTo')
  if (!authenticationEnabled) return null

  const title = path === '/connect' ? `Connect an agent · ${project.name}` : project.name
  const returnTo =
    redirect && /^\/connect\?request=[A-Za-z0-9_-]+$/.test(redirect) ? redirect : undefined

  return (
    <>
      <Head>
        <title>{title}</title>
      </Head>
      {path === '/connect' ? (
        <McpConsentPage api={api.platformKeys} />
      ) : (
        <AuthPage key={path} returnTo={returnTo} />
      )}
    </>
  )
}
