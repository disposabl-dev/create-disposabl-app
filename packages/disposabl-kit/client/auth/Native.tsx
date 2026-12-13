import { ConvexAuthProvider, useAuthActions, type TokenStorage } from '@convex-dev/auth/react'
import { InMemoryStorage } from '@convex-dev/auth/browser'
import { ConvexReactClient, useConvexAuth, useMutation, useQuery } from 'convex/react'
import { One } from 'one'
import { Dialog } from 'one/ui'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { authenticationEnabled, mobileCallback } from '../../features'
import { AppLogo } from '../AppLogo'
import { Account, AuthForm, Credentials } from './Form'
import { deviceKeys, openSession } from './transfer'
import type { AuthApi, Mode, Provider } from './types'

const mobile = One.platform === 'ios' || One.platform === 'android'

function tokenStorage(): TokenStorage {
  const memory = new InMemoryStorage()
  if (!mobile && One.platform !== 'macos') return memory
  const options = { keychainAccessible: 'whenUnlockedThisDeviceOnly' } as const
  // A host without a working secure store gets a process-only session.
  // Never fall back to a file, preferences, or unencrypted local storage.
  const available = (async () => {
    try {
      await One.SecureStore.getItem('disposabl.auth.probe', options)
      return true
    } catch {
      return false
    }
  })()
  return {
    getItem: async (key) =>
      (await available) ? One.SecureStore.getItem(key, options) : memory.getItem(key),
    setItem: async (key, value) =>
      (await available) ? One.SecureStore.setItem(key, value, options) : memory.setItem(key, value),
    removeItem: async (key) =>
      (await available) ? One.SecureStore.deleteItem(key, options) : memory.removeItem(key),
  }
}

function MobileSignIn({ api }: { api: AuthApi }) {
  const config = useQuery(api.providers)
  const [mode, setMode] = useState<Mode>('sign-in')
  const startGoogle = useMutation(api.startSignInWithGoogle)
  const startApple = useMutation(api.startSignInWithApple)
  const finishGoogle = useMutation(api.completeSignInWithGoogle)
  const finishApple = useMutation(api.completeSignInWithApple)
  const { setSession } = useAuthActions()
  const supported = mobile && typeof One.Browser?.openAuthSession === 'function'

  async function signIn(provider: Provider) {
    if (!config?.[provider] || !supported) return
    const start = provider === 'google' ? startGoogle : startApple
    const finish = provider === 'google' ? finishGoogle : finishApple
    const { redirect, state } = await start({ redirectTo: config.mobileReturn })
    const result = await One.Browser.openAuthSession(redirect, mobileCallback)
    if (result.type !== 'success') return
    const callback = new URL(result.url)
    const code = callback.searchParams.get('code')
    if (!code || result.url.split('?')[0] !== mobileCallback) throw new Error('Invalid callback')
    const response = await finish({ state, code })
    if (response.status !== 'complete') throw new Error('Sign-in expired')
    await setSession(response.tokens)
  }

  return (
    <AuthForm
      api={api}
      mode={mode}
      onMode={setMode}
      social={{
        google: supported && !!config?.google,
        apple: supported && !!config?.apple,
        signIn,
      }}
    />
  )
}

type Request = AuthApi['startDesktop']['_returnType'] & { privateKey: CryptoKey; url: string }

function DesktopSignIn({ api }: { api: AuthApi }) {
  const config = useQuery(api.providers)
  const start = useMutation(api.startDesktop)
  const take = useMutation(api.takeDesktop)
  const refresh = useMutation(api.refreshSession)
  const { setSession } = useAuthActions()
  const [request, setRequest] = useState<Request>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [copied, setCopied] = useState(false)
  const status = useQuery(api.desktopStatus, request ? { request: request.id } : 'skip')
  const claiming = useRef(false)

  async function open(url: string) {
    try {
      await One.Linking.open(url)
    } catch {
      setError('Couldn’t open the browser. Copy the link to another browser.')
    }
  }

  async function begin() {
    if (pending || !config?.enabled) return
    setPending(true)
    setError(undefined)
    setCopied(false)
    try {
      const { publicKey, privateKey } = await deviceKeys()
      const device = await start({ publicKey })
      const url = new URL('/device', config.site)
      url.searchParams.set('request', device.id)
      setRequest({ ...device, privateKey, url: url.href })
      await open(url.href)
    } catch {
      setError('Couldn’t start desktop sign-in. Please try again.')
    } finally {
      setPending(false)
    }
  }

  useEffect(() => {
    if (!request || claiming.current || status === undefined) return
    if (status === null) {
      setRequest(undefined)
      setError('This request has ended. Start again to get a new code.')
      return
    }
    if (!status.approved) return
    claiming.current = true
    const { id, proof, privateKey } = request
    async function complete() {
      try {
        const approved = await take({ id, proof, cancel: false })
        if (!approved) throw new Error('Expired request')
        const refreshToken = await openSession(privateKey, approved.sealed)
        const session = await refresh({ refreshToken })
        if (session.kind !== 'rotated' || session.tokens.userId !== approved.userId) {
          throw new Error('Invalid session')
        }
        await setSession(session.tokens)
      } catch {
        setRequest(undefined)
        setError('Couldn’t finish signing in. Start a new request.')
      } finally {
        claiming.current = false
      }
    }
    void complete()
  }, [status, request, take, refresh, setSession])

  return (
    <div className="auth-body">
      <h2>Sign in on desktop</h2>
      {request ? (
        <>
          <p>
            Enter this code in your browser within five minutes. Only approve a computer you trust.
          </p>
          <strong style={{ fontSize: 28, letterSpacing: 3 }}>{request.code}</strong>
          <button type="button" className="auth-primary" onClick={() => open(request.url)}>
            Open browser
          </button>
          <button
            type="button"
            className="auth-social"
            onClick={async () => {
              try {
                const success = await One.Clipboard.setString(request.url)
                if (!success) throw new Error('Clipboard unavailable')
                setCopied(true)
              } catch {
                setError('Couldn’t copy the sign-in link.')
              }
            }}
          >
            {copied ? 'Link copied' : 'Copy sign-in link'}
          </button>
          <button
            type="button"
            className="auth-link"
            disabled={status?.approved}
            onClick={() => {
              setRequest(undefined)
              void take({ id: request.id, proof: request.proof, cancel: true }).catch(() =>
                setError('Request closed here. The link expires after five minutes.'),
              )
            }}
          >
            Cancel
          </button>
        </>
      ) : (
        <>
          <p>Use your browser here or on another device to sign in.</p>
          <button
            type="button"
            className="auth-primary"
            disabled={pending || !config?.enabled}
            onClick={begin}
          >
            {pending ? 'Opening…' : 'Continue in browser'}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

function Menu({
  api,
  signedIn = false,
  loading = false,
}: {
  api?: AuthApi
  signedIn?: boolean
  loading?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<Mode>('sign-in')
  return (
    <Dialog.Root open={open} onOpenChange={setOpen} presentation="adaptive">
      <Dialog.Trigger
        style={{
          minHeight: 44,
          padding: '10px 18px',
          borderRadius: 12,
          backgroundColor: 'var(--app-control)',
          color: 'var(--app-foreground)',
        }}
      >
        {signedIn ? 'Account' : 'Sign in'}
      </Dialog.Trigger>
      <Dialog.Viewport>
        <Dialog.Backdrop />
        <Dialog.Popup
          style={{
            padding: 24,
            paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
            backgroundColor: 'var(--app-background)',
          }}
        >
          {open && (
            <div style={{ alignSelf: 'center', marginBottom: 10 }}>
              <AppLogo />
            </div>
          )}
          {open &&
            (loading ? (
              <p role="status">Checking session…</p>
            ) : !api && !mobile ? (
              <p role="alert">Sign-in is unavailable. Check the app configuration.</p>
            ) : !api ? (
              <Credentials
                mode={mode}
                onMode={setMode}
                unavailable="Sign-in is unavailable. Check the app configuration."
              />
            ) : signedIn ? (
              <Account api={api} desktop={!mobile} />
            ) : mobile ? (
              <MobileSignIn api={api} />
            ) : (
              <DesktopSignIn api={api} />
            ))}
          <Dialog.Close style={{ minHeight: 44 }}>Close</Dialog.Close>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}

function ConnectedMenu({ api }: { api: AuthApi }) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  return <Menu api={api} signedIn={isAuthenticated} loading={isLoading} />
}

export function NativeAuth({
  url,
  api,
  children,
}: {
  url?: string
  api: AuthApi
  children: (menu: ReactNode) => ReactNode
}) {
  const [storage] = useState(() =>
    authenticationEnabled && url ? tokenStorage() : new InMemoryStorage(),
  )
  const [client, setClient] = useState<ConvexReactClient>()
  useEffect(() => {
    if (!url || !authenticationEnabled) return
    const convex = new ConvexReactClient(url)
    setClient(convex)
    return () => {
      void convex.close()
    }
  }, [url])
  if (!authenticationEnabled) return children(null)
  if (!client) return children(<Menu />)
  return (
    <ConvexAuthProvider client={client} api={api} storage={storage} ambientSignIns={[]}>
      {children(<ConnectedMenu api={api} />)}
    </ConvexAuthProvider>
  )
}
