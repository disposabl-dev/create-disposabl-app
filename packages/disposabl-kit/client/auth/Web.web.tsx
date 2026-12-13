import { AccountDialog } from './Dialog.web'
import { LegalAgreement } from '../legal/Legal.web'
import { ConvexAuthProvider, useAuthActions } from '@convex-dev/auth/react'
import {
  InMemoryStorage,
  JWT_STORAGE_KEY,
  REFRESH_TOKEN_STORAGE_KEY,
} from '@convex-dev/auth/browser'
import { useSignInWithApple } from '@convex-dev/auth/methods/apple/react'
import { useSignInWithGoogle } from '@convex-dev/auth/methods/google/react'
import { useOauth } from '@convex-dev/auth/methods/oauth/react'
import { ConvexReactClient, useConvexAuth, useMutation, useQuery } from 'convex/react'
import { usePathname, useRouter, useSearchParams } from 'one'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { authenticationEnabled } from '../../features'
import { Account, AuthForm, Credentials } from './Form'
import { sealSession } from './transfer'
import type { AuthApi, Mode } from './types'

// Isolate a fresh desktop login from any browser account. Only OAuth state
// survives the provider redirect, and only in the initiating tab.
function desktopStorage() {
  const memory = new InMemoryStorage()
  let refresh: string | null = null
  function store(key: string) {
    return key.startsWith(JWT_STORAGE_KEY) || key.startsWith(REFRESH_TOKEN_STORAGE_KEY)
      ? memory
      : window.sessionStorage
  }
  return {
    token: () => refresh,
    getItem: (key: string) => store(key).getItem(key),
    setItem(key: string, value: string) {
      if (key.startsWith(REFRESH_TOKEN_STORAGE_KEY)) refresh = value
      store(key).setItem(key, value)
    },
    removeItem(key: string) {
      if (key.startsWith(REFRESH_TOKEN_STORAGE_KEY)) refresh = null
      store(key).removeItem(key)
    },
  }
}

// undefined while connecting, null when authentication is unavailable.
const Connection = createContext<
  | {
      api: AuthApi
      storage?: ReturnType<typeof desktopStorage>
    }
  | null
  | undefined
>(null)
export const useWebAuth = () => useContext(Connection)

export function WebAuthProvider({
  url,
  api,
  children,
}: {
  url: string | null
  api: AuthApi
  children: ReactNode
}) {
  const request = useSearchParams().get('request')
  const device = usePathname() === '/device' ? request : null
  const [client, setClient] = useState<ConvexReactClient | null>()
  const storage = useMemo(desktopStorage, [device])
  useEffect(() => {
    if (!authenticationEnabled || !url) return
    if (window.top !== window.self) {
      setClient(null)
      return
    }
    const convex = new ConvexReactClient(url)
    setClient(convex)
    return () => {
      void convex.close()
    }
  }, [url])
  if (!authenticationEnabled || !url || client === null) return children
  if (client === undefined)
    return <Connection.Provider value={undefined}>{children}</Connection.Provider>
  return (
    <ConvexAuthProvider
      key={device ?? 'web'}
      api={api}
      client={client}
      storage={device ? storage : undefined}
      storageNamespace={device ? client.url + device : undefined}
    >
      <Connection.Provider value={{ api, storage: device ? storage : undefined }}>
        {children}
      </Connection.Provider>
    </ConvexAuthProvider>
  )
}

function WebSignIn({ api, initialMode }: { api: AuthApi; initialMode: Mode }) {
  const [mode, setMode] = useState(initialMode)
  const methods = useQuery(api.providers)
  const google = useSignInWithGoogle(api)
  const apple = useSignInWithApple(api)
  const { flowError } = useOauth()
  if (methods === undefined) return <p role="status">Loading sign-in options…</p>
  if (!methods.enabled) return <p role="alert">Sign-in is unavailable.</p>
  const supported =
    window.isSecureContext && !!window.crypto?.subtle && methods.site === window.location.origin
  return (
    <AuthForm
      api={api}
      agreement={<LegalAgreement />}
      mode={mode}
      onMode={setMode}
      social={{
        google: methods.google && supported,
        apple: methods.apple && supported,
        async signIn(provider) {
          const result = await (provider === 'google' ? google : apple).signIn()
          if (result.status !== 'redirect') throw new Error('Provider unavailable')
        },
        error: flowError
          ? flowError.error === 'ACCESS_DENIED'
            ? 'Sign-in was cancelled.'
            : 'Sign-in expired or failed. Please try again.'
          : undefined,
      }}
    />
  )
}

function DesktopApproval({
  api,
  request,
  token,
}: {
  api: AuthApi
  request: string
  token: () => string | null
}) {
  const status = useQuery(api.desktopStatus, { request })
  const { isAuthenticated, isLoading } = useConvexAuth()
  const account = useQuery(api.account, isAuthenticated ? {} : 'skip')
  const approve = useMutation(api.approveDesktop)
  const { signOut } = useAuthActions()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)

  if (status === undefined || isLoading) return <p role="status">Checking request…</p>
  if (!status || status.approved)
    return <p role="status">This request has ended. Start again from the desktop app.</p>
  if (!isAuthenticated) {
    return (
      <div className="auth-body">
        <p>Sign in for the desktop app. Only continue if you started this request.</p>
        <WebSignIn api={api} initialMode="sign-in" />
      </div>
    )
  }
  return (
    <div className="auth-body">
      <h2>Authorize desktop</h2>
      <p>
        This will sign the requesting computer in as <strong>{account?.label}</strong>. Only approve
        a computer you trust.
      </p>
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          if (pending || !account) return
          setPending(true)
          setError(undefined)
          try {
            const refresh = token()
            if (!refresh) throw new Error('Session unavailable')
            const sealed = await sealSession(status.publicKey, refresh)
            const result = await approve({ id: status.id, code: code.trim().toUpperCase(), sealed })
            if (result === 'approved') {
              // Destroy this tab's temporary client before it can refresh again.
              window.location.replace('/device?complete=1')
              return
            }
            setError(
              result === 'incorrect' ? 'Check the code on your computer.' : 'This request expired.',
            )
          } catch {
            setError('Couldn’t authorize this computer. Try again.')
          }
          setPending(false)
        }}
      >
        <label>
          Code shown in the desktop app
          <input
            name="code"
            value={code}
            onChange={(e) => setCode(e.currentTarget.value)}
            autoComplete="off"
            maxLength={8}
            required
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button
          className="auth-primary"
          type="submit"
          disabled={!account || pending || code.length !== 8}
        >
          Authorize desktop
        </button>
        <button
          type="button"
          className="auth-link"
          disabled={pending}
          onClick={async () => {
            await signOut()
            window.location.replace('/')
          }}
        >
          Cancel
        </button>
      </form>
    </div>
  )
}

function ActivePanel({ api, mode, returnTo }: { api: AuthApi; mode: Mode; returnTo?: string }) {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const router = useRouter()
  useEffect(() => {
    if (isAuthenticated && returnTo) router.replace(returnTo)
  }, [isAuthenticated, returnTo, router])
  if (isLoading || (isAuthenticated && returnTo)) return <p role="status">Checking session…</p>
  return isAuthenticated ? <Account api={api} /> : <WebSignIn api={api} initialMode={mode} />
}

function Menu({ signedIn }: { signedIn: boolean }) {
  return (
    <div className="auth-menu">
      {signedIn ? (
        <a href="/sign-in">Account</a>
      ) : (
        <>
          <a href="/sign-in">Sign in</a>
          <a href="/get-started" className="auth-cta">
            Get started
          </a>
        </>
      )}
    </div>
  )
}

function ConnectedMenu() {
  const { isAuthenticated } = useConvexAuth()
  return <Menu signedIn={isAuthenticated} />
}

export function WebAuthMenu() {
  const connection = useWebAuth()
  if (!authenticationEnabled) return null
  return connection ? <ConnectedMenu /> : <Menu signedIn={false} />
}

export function WebAuthOverlay({ appName, returnTo }: { appName: string; returnTo?: string }) {
  const path = usePathname()
  const params = useSearchParams()
  const device = path === '/device'
  const request = params.get('request')
  const signup = ['/sign-up', '/signup', '/get-started'].includes(path)
  const initial = signup && !returnTo && params.get('mode') !== 'sign-in' ? 'sign-up' : 'sign-in'
  const [mode, setMode] = useState<Mode>(initial)
  const connection = useWebAuth()
  if (!authenticationEnabled) return null
  return (
    <AccountDialog
      label={appName + ' account'}
      onClose={device ? () => window.location.replace('/') : undefined}
    >
      {device && !request ? (
        <p role="status">
          {params.has('complete')
            ? 'Desktop authorized. You can close this tab.'
            : 'Start sign-in from the desktop app.'}
        </p>
      ) : connection === undefined ? (
        <p role="status">Checking session…</p>
      ) : !connection ? (
        <Credentials
          mode={mode}
          onMode={setMode}
          agreement={<LegalAgreement />}
          unavailable="Sign-in is unavailable. Check the app configuration."
        />
      ) : device && request && connection.storage ? (
        <DesktopApproval api={connection.api} request={request} token={connection.storage.token} />
      ) : (
        <ActivePanel api={connection.api} mode={mode} returnTo={returnTo} />
      )}
    </AccountDialog>
  )
}
