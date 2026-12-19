import { useQuery } from 'convex/react'
import { Head, usePathname, useRouter } from 'one'
import { useEffect } from 'react'
import { authenticationEnabled, project } from '../features'
import { usePageParams, useWebAuth } from './auth/Provider.web'
import { WebAuthOverlay } from './auth/Web.web'
import type { AuthApi } from './auth/client'
import { ConsentPage, LogoLoading, McpConsent, type ConsentProps } from './McpConsent.web'

function Account({ api }: { api: AuthApi }) {
  const account = useQuery(api.account)
  return account ? (
    <p>
      Signed in as <strong>{account.label}</strong>
    </p>
  ) : null
}

function Login({ requestId }: { requestId: string }) {
  const router = useRouter()
  useEffect(() => {
    const redirectTo = `/connect?request=${encodeURIComponent(requestId)}`
    router.replace(`/login?redirectTo=${encodeURIComponent(redirectTo)}`)
  }, [router, requestId])
  return null
}

function Connect({ api }: { api: ConsentProps['api'] }) {
  const requestId = usePageParams()?.get('request')
  const connection = useWebAuth()
  return (
    <ConsentPage appName={project.name}>
      {requestId === undefined ? (
        <LogoLoading />
      ) : !requestId ? (
        <>
          <h1>No request found</h1>
          <p>Start a connection from your app to continue.</p>
        </>
      ) : !connection ? (
        <p role="status">Open this link in your browser to continue.</p>
      ) : (
        <McpConsent
          key={requestId}
          api={api}
          appName={project.name}
          requestId={requestId}
          account={<Account api={connection.api} />}
          signedOut={<Login requestId={requestId} />}
        />
      )}
    </ConsentPage>
  )
}

export function WebAccountPage({ mcp }: { mcp: ConsentProps['api'] }) {
  const path = usePathname()
  const redirect = usePageParams()?.get('redirectTo')
  const title = path === '/connect' ? `Connect an agent · ${project.name}` : project.name
  if (!authenticationEnabled) return null
  const returnTo =
    redirect && /^\/connect\?request=[A-Za-z0-9_-]+$/.test(redirect) ? redirect : undefined
  return (
    <>
      <Head>
        <title>{title}</title>
      </Head>
      {path === '/connect' ? (
        <Connect api={mcp} />
      ) : (
        <WebAuthOverlay key={path} appName={project.name} returnTo={returnTo} />
      )}
    </>
  )
}
