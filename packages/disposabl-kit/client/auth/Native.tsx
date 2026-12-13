import { ConvexAuthProvider, useAuthActions, type TokenStorage } from '@convex-dev/auth/react'
import { InMemoryStorage } from '@convex-dev/auth/browser'
import { ConvexProvider, useConvexAuth, useMutation, useQuery } from 'convex/react'
import { One, Slot } from 'one'
import { Dialog } from 'one/ui'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { authenticationEnabled, mobileCallback } from '../../features'
import { AppLogo } from '../AppLogo'
import { Account, AuthForm } from './Form'
import { deviceKeys, openSession } from './transfer'
import { useAppClient, type AuthApi, type Mode, type Provider } from './client'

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

function MobileSignIn({ api, loading }: { api: AuthApi; loading: boolean }) {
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
    if (callback.searchParams.get('error') === 'cancelled') return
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
      waiting={loading || config === undefined}
      unavailable={config?.enabled === false ? 'Sign-in is unavailable.' : undefined}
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

function DesktopSignIn({ api, loading }: { api: AuthApi; loading: boolean }) {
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
    if (loading || pending || !config?.enabled) return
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
            disabled={loading || pending || !config?.enabled}
            onClick={begin}
          >
            Continue in browser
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
  api: AuthApi
  signedIn?: boolean
  loading?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog.Root
      open={open}
      onOpenChange={setOpen}
      presentation={One.platform === 'android' ? 'card' : 'adaptive'}
    >
      <Dialog.Trigger
        style={{
          minHeight: 44,
          padding: '10px 24px',
          border: 0,
          fontWeight: 600,
          borderRadius: 12,
          backgroundColor: 'var(--app-foreground)',
          color: 'var(--app-background)',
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
            <div
              style={{
                display: 'flex',
                width: '100%',
                alignItems: 'center',
                flexDirection: 'column',
                marginBottom: 10,
              }}
            >
              <AppLogo />
            </div>
          )}
          {open &&
            (signedIn && !loading ? (
              <Account api={api} desktop={!mobile} />
            ) : mobile ? (
              <MobileSignIn api={api} loading={loading} />
            ) : (
              <DesktopSignIn api={api} loading={loading} />
            ))}
          <Dialog.Close
            style={{
              minHeight: 44,
              padding: '12px 18px',
              border: 0,
              borderRadius: 12,
              color: 'var(--app-foreground)',
              backgroundColor: 'var(--app-control)',
              alignSelf: 'center',
            }}
          >
            Close
          </Dialog.Close>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}

function ConnectedMenu({ api }: { api: AuthApi }) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const methods = useQuery(api.providers)
  if (methods?.enabled === false) return null
  return <Menu api={api} signedIn={isAuthenticated} loading={isLoading} />
}

const AccountApi = createContext<AuthApi | null>(null)

export function NativeAuthMenu() {
  const api = useContext(AccountApi)
  return api ? <ConnectedMenu api={api} /> : null
}

export function NativeLayout({ api }: { api: AuthApi }) {
  const client = useAppClient()
  useEffect(() => {
    if (!One.Updates.isEnabled) return

    // Stage verified updates for the next launch. Offline starts use the installed app.
    const download = () => void One.Updates.fetch().catch(() => {})
    download()
    return One.AppState.subscribe((state) => {
      if (state === 'active') download()
    })
  }, [])

  const [storage] = useState(() => (authenticationEnabled && client ? tokenStorage() : undefined))
  if (!client) return <Slot />
  if (!authenticationEnabled)
    return (
      <ConvexProvider client={client}>
        <Slot />
      </ConvexProvider>
    )
  return (
    <ConvexAuthProvider client={client} api={api} storage={storage} ambientSignIns={[]}>
      <AccountApi.Provider value={api}>
        <Slot />
      </AccountApi.Provider>
    </ConvexAuthProvider>
  )
}
