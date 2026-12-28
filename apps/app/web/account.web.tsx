import { AuthPage, sanitizeReturnTo } from '@disposabl/kit/client/auth/ui/AuthPage'
import { McpConsentPage } from '@disposabl/kit/client/auth/ui/McpConsentPage'
import { usePageParams } from '@disposabl/kit/client/auth/web'
import { SeoHead } from '@disposabl/kit/client/seo'
import { usePathname } from 'one'
import { lazy, Suspense } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AppLogo } from '../components/AppLogo'
import { app, authenticationEnabled, features } from '../lib/features'

const LazyPaymentsPanel = lazy(() => import('../components/PaymentsPanel'))

export default function AccountRoute() {
  const path = usePathname()
  const redirect = usePageParams()?.get('redirectTo')
  if (!authenticationEnabled) return null

  const title = path === '/connect' ? `Connect an agent · ${app.name}` : app.name
  const returnTo = sanitizeReturnTo(redirect)
  const logo = <AppLogo size={44} />
  const payments = features.paymentsEnabled ? (
    <Suspense fallback={null}>
      <LazyPaymentsPanel embedded />
    </Suspense>
  ) : undefined

  return (
    <>
      <SeoHead
        title={title}
        description={`Sign in or manage your ${app.name} account.`}
        path={path}
        siteUrl={features.siteUrl}
        siteName={app.name}
        noindex
      />
      {path === '/connect' ? (
        <McpConsentPage api={api.platformKeys} appName={app.name} logo={logo} />
      ) : (
        <AuthPage
          key={path}
          appName={app.name}
          logo={logo}
          enabled={authenticationEnabled}
          returnTo={returnTo}
          payments={payments}
        />
      )}
    </>
  )
}
