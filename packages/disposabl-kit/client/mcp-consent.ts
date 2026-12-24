import type { McpServer } from '@convex-dev/mcp'
import { useAction, useConvexAuth, useQuery } from 'convex/react'
import type { ApiFromModules } from 'convex/server'
import { useState } from 'react'

type McpApi = ApiFromModules<{ mcp: ReturnType<McpServer['api']> }>['mcp']

export type McpConsentApi = Pick<McpApi, 'getAuthRequest' | 'authorize'>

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

export type McpConsentStatus =
  'loading' | 'expired' | 'signed-out' | 'ready' | 'submitting' | 'complete'

export function useMcpConsent({ api, requestId }: { api: McpConsentApi; requestId: string }) {
  const request = useQuery(api.getAuthRequest, { requestId })
  const authorize = useAction(api.authorize)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [submission, setSubmission] = useState<'idle' | 'pending' | 'failed' | 'complete'>('idle')

  async function decide(approve: boolean, userCode?: string) {
    setSubmission('pending')
    try {
      const { redirectUrl } = await authorize({ requestId, approve, userCode })
      if (redirectUrl === null) {
        setSubmission('complete')
        return
      }
      window.location.assign(resolveOAuthRedirectUrl(redirectUrl))
    } catch {
      setSubmission('failed')
    }
  }

  let status: McpConsentStatus
  if (submission === 'complete') {
    status = 'complete'
  } else if (submission === 'pending') {
    status = 'submitting'
  } else if (request === undefined) {
    status = 'loading'
  } else if (!request || request.status !== 'pending') {
    status = 'expired'
  } else if (isLoading) {
    status = 'loading'
  } else if (!isAuthenticated) {
    status = 'signed-out'
  } else {
    status = 'ready'
  }

  return {
    status,
    clientName: request?.clientName || 'This app',
    scopes: request?.scopes.map((scope) => scope.description || scope.name) ?? [],
    userCode: request?.userCode,
    error: submission === 'failed' ? 'Couldn’t complete this request. Try again.' : undefined,
    approve: (confirmedCode?: string) => decide(true, confirmedCode),
    deny: () => decide(false),
  }
}
