import { AccountDialog } from './auth/Dialog.web'
import { AppLogo } from './AppLogo'
import type { McpServer } from '@convex-dev/mcp'
import { useAction, useConvexAuth, useQuery } from 'convex/react'
import { Button } from 'one/ui'
import type { ApiFromModules } from 'convex/server'
import { useState, type ReactNode } from 'react'

type McpApi = ApiFromModules<{ mcp: ReturnType<McpServer['api']> }>['mcp']

export type ConsentProps = {
  api: Pick<McpApi, 'getAuthRequest' | 'authorize'>
  appName: string
  requestId: string
  signedOut: ReactNode
  account?: ReactNode
}

export function LogoLoading() {
  return (
    <div
      className="flex items-center justify-center py-7 [&_.app-logo]:animate-pulse"
      role="status"
      aria-busy="true"
      aria-label="Loading"
    >
      <AppLogo size={40} />
    </div>
  )
}

export function ConsentPage({ appName, children }: { appName: string; children: ReactNode }) {
  return (
    <AccountDialog label={'Connect to ' + appName}>
      <section className="text-center text-sm leading-relaxed [&>[role=status]]:grid [&>[role=status]]:min-h-[min(40dvh,280px)] [&>[role=status]]:place-items-center [&>[role=status]]:m-0 [&>[role=status]]:text-muted-foreground [&_h1]:m-0 [&_h1]:text-xl [&_h1]:font-bold [&_h1]:leading-tight [&_h1]:tracking-[-0.025em] [&_p]:mt-2 [&_p]:mb-0 [&_p]:text-muted-foreground [&_strong]:text-foreground">
        {children}
      </section>
    </AccountDialog>
  )
}

function resolveOAuthRedirectUrl(redirectUrl: string): string {
  try {
    const url = new URL(redirectUrl)
    const iss = url.searchParams.get('iss')
    if (
      iss &&
      /\.convex\.site$/i.test(new URL(iss).hostname) &&
      window.location.protocol === 'https:' &&
      !/\.convex\.site$/i.test(window.location.hostname)
    ) {
      url.searchParams.set('iss', window.location.origin)
      return url.toString()
    }
  } catch {
    // Leave non-standard redirect URLs untouched.
  }
  return redirectUrl
}

/** Render inside the app's existing Convex auth provider. */
export function McpConsent({ api, appName, requestId, signedOut, account }: ConsentProps) {
  const request = useQuery(api.getAuthRequest, { requestId })
  const authorize = useAction(api.authorize)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [submission, setSubmission] = useState<'idle' | 'pending' | 'failed'>('idle')

  async function decide(approve: boolean) {
    setSubmission('pending')
    try {
      const { redirectUrl } = await authorize({ requestId, approve })
      window.location.assign(resolveOAuthRedirectUrl(redirectUrl))
    } catch {
      setSubmission('failed')
    }
  }

  if (submission === 'pending' || request === undefined) return <LogoLoading />
  if (!request || request.status !== 'pending') {
    return (
      <>
        <h1>Link expired</h1>
        <p>Start a new connection and try again.</p>
      </>
    )
  }

  if (isLoading) return <LogoLoading />
  if (!isAuthenticated) return <>{signedOut}</>

  const client = request.clientName || 'This app'
  return (
    <>
      <h1>Connect to {appName}</h1>
      <p>
        Allow{' '}
        <strong>
          <bdi>{client}</bdi>
        </strong>{' '}
        to access your account.
      </p>
      {account ? <div className="mt-3 text-[13px]">{account}</div> : null}
      {request.scopes?.length ? (
        <details className="mt-4 border-y border-border py-2.5 text-left">
          <summary className="cursor-pointer select-none text-[13px] font-medium text-muted-foreground">
            Permissions ({request.scopes.length})
          </summary>
          <ul className="mt-2 mb-0 list-disc space-y-1 pl-[18px] text-[13px] text-muted-foreground">
            {request.scopes.map((scope: string) => (
              <li key={scope}>{scope}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {submission === 'failed' ? (
        <p className="!text-destructive" role="alert">
          Couldn’t complete this request. Try again.
        </p>
      ) : null}
      <footer className="mt-5 flex flex-wrap gap-2.5">
        <Button
          className="min-h-[44px] flex-1 cursor-pointer rounded-lg border border-border bg-background px-4 py-2.5 font-sans text-sm font-semibold text-foreground hover:opacity-85"
          onClick={() => void decide(false)}
        >
          Cancel
        </Button>
        <Button
          className="min-h-[44px] flex-1 cursor-pointer rounded-lg border-0 bg-primary px-4 py-2.5 font-sans text-sm font-semibold text-primary-foreground hover:opacity-85"
          onClick={() => void decide(true)}
        >
          Allow
        </Button>
      </footer>
    </>
  )
}
