import { AuthPage } from '@disposabl/kit/client/auth/ui/AuthPage'
import { McpConsentPage } from '@disposabl/kit/client/auth/ui/McpConsentPage'
import { usePageParams } from '@disposabl/kit/client/auth/web'
import { Head, usePathname } from 'one'
import { lazy, Suspense } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AppLogo } from '../components/AppLogo'
import { authenticationEnabled, features, project } from '../lib/features'

const LazyPaymentsPanel = lazy(() => import('../components/PaymentsPanel'))

export default function AccountRoute() {
  const path = usePathname()
  const redirect = usePageParams()?.get('redirectTo')
  if (!authenticationEnabled) return null

  const title = path === '/connect' ? `Connect an agent · ${project.name}` : project.name
  const returnTo =
    redirect && /^\/connect\?request=[A-Za-z0-9_-]+$/.test(redirect) ? redirect : undefined
  const logo = <AppLogo size={44} />
  const payments = features.paymentsEnabled ? (
    <Suspense fallback={null}>
      <LazyPaymentsPanel embedded />
    </Suspense>
  ) : undefined

  return (
    <>
      <Head>
        <title>{title}</title>
      </Head>
      {path === '/connect' ? (
        <McpConsentPage api={api.platformKeys} appName={project.name} logo={logo} />
      ) : (
        <AuthPage
          key={path}
          appName={project.name}
          logo={logo}
          enabled={authenticationEnabled}
          returnTo={returnTo}
          payments={payments}
        />
      )}
    </>
  )
}
