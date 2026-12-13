import { useWebAuth } from '@disposabl/kit/client/auth/web'
import { ConsentPage, McpConsent } from '@disposabl/kit/client/mcp-consent'
import { useQuery } from 'convex/react'
import { Head, useSearchParams } from 'one'
import { useEffect } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import project from '../../../disposabl.json'
import { loginForConsent } from '../components/loginRedirect'
import '../components/theme.css'

function Account() {
  const account = useQuery(api.auth.account)
  return account ? (
    <p>
      Signed in as <strong>{account.label}</strong>
    </p>
  ) : null
}

function Login({ requestId }: { requestId: string }) {
  useEffect(() => window.location.replace(loginForConsent(requestId)), [requestId])
  return <p role="status">Redirecting…</p>
}

export default function Connect() {
  const requestId = useSearchParams().get('request')
  const connection = useWebAuth()
  return (
    <>
      <Head>
        <title>Connect an agent</title>
      </Head>
      <ConsentPage appName={project.name}>
        {!requestId ? (
          <>
            <h1>No connection request</h1>
            <p>Start a connection from your MCP client to review its access here.</p>
          </>
        ) : !connection ? (
          <p role="status">A connection requires authentication in a top-level browser window.</p>
        ) : (
          <McpConsent
            key={requestId}
            api={api.platformKeys}
            requestId={requestId}
            account={<Account />}
            signedOut={<Login requestId={requestId} />}
          />
        )}
      </ConsentPage>
    </>
  )
}
