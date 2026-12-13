import { McpConsent } from '@disposabl/kit/client/mcp-consent'
import { useQuery } from 'convex/react'
import { useLoader, useSearchParams } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AuthPage, Redirect, Session } from '../components/AuthPage.web'
import { loginForConsent } from '../components/loginRedirect'

export function loader() {
  return { convexUrl: process.env.VITE_CONVEX_URL || process.env.CONVEX_URL || null }
}

function Account() {
  const username = useQuery(api.users.viewer)
  return username ? (
    <p>
      Signed in as <strong>{username}</strong>
    </p>
  ) : null
}

export default function Connect() {
  const { convexUrl } = useLoader(loader)
  const requestId = useSearchParams().get('request')

  return (
    <AuthPage title="Connect an agent">
      {requestId ? (
        <Session convexUrl={convexUrl}>
          <McpConsent
            key={requestId}
            api={api.platformKeys}
            requestId={requestId}
            account={<Account />}
            signedOut={<Redirect to={loginForConsent(requestId)} />}
          />
        </Session>
      ) : (
        <>
          <h1>No connection request</h1>
          <p>Start a connection from your MCP client to review its access here.</p>
        </>
      )}
    </AuthPage>
  )
}
