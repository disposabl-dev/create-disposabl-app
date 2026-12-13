import { ConvexAuthProvider } from '@convex-dev/auth/react'
import { useSignInWithUsernamePassword } from '@convex-dev/auth/methods/username-password/react'
import { ConsentPage, McpConsent } from '@disposabl/kit/client/mcp-consent'
import { ConvexReactClient, useQuery } from 'convex/react'
import { Head, useLoader, useSearchParams } from 'one'
import { useEffect, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { appName } from '../brand'
import '../components/theme.css'

export function loader() {
  return { convexUrl: process.env.VITE_CONVEX_URL || process.env.CONVEX_URL || null }
}

function SignIn() {
  const { signIn, pending } = useSignInWithUsernamePassword(api.auth)
  const [failed, setFailed] = useState(false)
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const result = await signIn({
          username: String(data.get('username')),
          password: String(data.get('password')),
        })
        setFailed(result.status !== 'complete')
      }}
    >
      <strong>Sign in to review this request</strong>
      <label>
        Username
        <input name="username" autoComplete="username" required />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {failed && <p role="alert">Sign-in failed. Check your details and try again.</p>}
      <button className="primary" type="submit" disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  )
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
  const [client, setClient] = useState<ConvexReactClient | null>()

  useEffect(() => {
    if (!convexUrl || !requestId || window.top !== window.self) {
      setClient(null)
      return
    }
    const convex = new ConvexReactClient(convexUrl)
    setClient(convex)
    return () => {
      void convex.close()
    }
  }, [convexUrl, requestId])

  return (
    <>
      <Head>
        <title>Connect an agent</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <ConsentPage appName={appName}>
        {client === undefined ? (
          <p role="status">Checking request…</p>
        ) : !requestId ? (
          <>
            <h1>No connection request</h1>
            <p>Start a connection from your MCP client to review its access here.</p>
          </>
        ) : !convexUrl ? (
          <p role="alert">Connections are unavailable. Contact the app owner.</p>
        ) : !client ? (
          <p role="status">Open this request in your browser to continue.</p>
        ) : (
          <ConvexAuthProvider client={client} api={api.auth} ambientSignIns={[]}>
            <McpConsent
              key={requestId}
              api={api.platformKeys}
              requestId={requestId}
              account={<Account />}
              signedOut={<SignIn />}
            />
          </ConvexAuthProvider>
        )}
      </ConsentPage>
    </>
  )
}
