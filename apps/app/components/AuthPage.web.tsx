import { ConvexAuthProvider } from '@convex-dev/auth/react'
import { ConsentPage } from '@disposabl/kit/client/mcp-consent'
import { ConvexReactClient } from 'convex/react'
import { Head } from 'one'
import { useEffect, useState, type ReactNode } from 'react'
import project from '../../../disposabl.json'
import { api } from '../../../packages/backend/convex/_generated/api'
import './theme.css'

export function AuthPage({ title, children }: { title: string; children: ReactNode }) {
  const [inBrowser, setInBrowser] = useState<boolean>()
  useEffect(() => setInBrowser(window.top === window.self), [])

  return (
    <>
      <Head>
        <title>{title}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <ConsentPage appName={project.name}>
        {inBrowser === undefined ? (
          <p role="status">Loading…</p>
        ) : inBrowser ? (
          children
        ) : (
          <p role="status">Open this page in your browser to continue.</p>
        )}
      </ConsentPage>
    </>
  )
}

export function Session({
  convexUrl,
  children,
}: {
  convexUrl: string | null
  children: ReactNode
}) {
  const [client, setClient] = useState<ConvexReactClient>()
  useEffect(() => {
    if (!convexUrl) return
    const convex = new ConvexReactClient(convexUrl)
    setClient(convex)
    return () => {
      void convex.close()
    }
  }, [convexUrl])

  if (!convexUrl) return <p role="alert">Sign-in is unavailable. Contact the app owner.</p>
  if (!client) return <p role="status">Checking session…</p>
  return (
    <ConvexAuthProvider client={client} api={api.auth} ambientSignIns={[]}>
      {children}
    </ConvexAuthProvider>
  )
}

export function Redirect({ to }: { to: string }) {
  useEffect(() => {
    window.location.replace(to)
  }, [to])
  return <p role="status">Redirecting…</p>
}
