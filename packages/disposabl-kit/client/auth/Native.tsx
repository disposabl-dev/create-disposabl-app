import { ConvexAuthProvider, useAuthActions, type TokenStorage } from '@convex-dev/auth/react'
import { InMemoryStorage } from '@convex-dev/auth/browser'
import { ConvexProvider, useConvexAuth, useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { One } from 'one'
import { Button, Dialog, SafeArea } from 'one/ui'
import { CloseButton, Layout, mobile, Panel } from './Shell'
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import { authenticationEnabled, mobileCallback } from '../../features'
import { AppLogo } from '../AppLogo'
import { FeedbackForm, type FeedbackApi } from '../feedback/Feedback'
import {
  AUTH_ALERT_CLASS,
  AUTH_BODY_CLASS,
  AUTH_BTN_CLASS,
  AUTH_HEADING_CLASS,
  AUTH_PRIMARY_BTN_CLASS,
  AUTH_SUBTEXT_CLASS,
  Account,
  AuthForm,
} from './Form'
import type { MobileHomeProps } from './Mobile'
import { deviceKeys, openSession } from './transfer'
import {
  CancelAction,
  useAppClient,
  useCancel,
  useDialogClose,
  type AuthApi,
  type Mode,
  type Provider,
} from './client'

const useMobileScheme = mobile?.useScheme ?? (() => undefined)
const PRIMARY_ACTION_CLASS =
  'min-h-[44px] cursor-pointer rounded-[var(--radius,12px)] border-0 bg-primary px-6 py-2.5 font-semibold text-primary-foreground'
const SECONDARY_ACTION_CLASS =
  'min-h-[44px] cursor-pointer rounded-[var(--radius,12px)] border border-border bg-transparent px-[18px] py-2.5 font-semibold text-foreground'

function tokenStorage(): TokenStorage {
  const memory = new InMemoryStorage()
  if (!mobile && One.platform !== 'macos') return memory
  const options = { keychainAccessible: 'whenUnlockedThisDeviceOnly' } as const
  // A host without a working secure store gets a process-only session.
  // Never fall back to a file, preferences, or unencrypted local storage.
  let secureOk = true
  return {
    getItem: async (key) => {
      if (!secureOk) return memory.getItem(key)
      try {
        return await One.SecureStore.getItem(key, options)
      } catch {
        secureOk = false
        return memory.getItem(key)
      }
    },
    setItem: async (key, value) => {
      if (!secureOk) return memory.setItem(key, value)
      try {
        await One.SecureStore.setItem(key, value, options)
      } catch {
        secureOk = false
        await memory.setItem(key, value)
      }
    },
    removeItem: async (key) => {
      if (!secureOk) return memory.removeItem(key)
      try {
        await One.SecureStore.deleteItem(key, options)
      } catch {
        secureOk = false
        await memory.removeItem(key)
      }
    },
  }
}

type SignInProps = {
  api: AuthApi
  loading: boolean
  config?: FunctionReturnType<AuthApi['providers']>
}

function MobileSignIn({ api, loading, config }: SignInProps) {
  const [mode, setMode] = useState<Mode>('sign-in')
  const startGoogle = useMutation(api.startSignInWithGoogle)
  const startApple = useMutation(api.startSignInWithApple)
  const finishGoogle = useMutation(api.completeSignInWithGoogle)
  const finishApple = useMutation(api.completeSignInWithApple)
  const { setSession } = useAuthActions()
  const supported = typeof One.Browser?.openAuthSession === 'function'

  async function signIn(provider: Provider) {
    if (!config?.[provider] || !supported) return
    const start = provider === 'google' ? startGoogle : startApple
    const finish = provider === 'google' ? finishGoogle : finishApple
    const { redirect, state } = await start({ redirectTo: config.mobileReturn })
    const result = await One.Browser.openAuthSession(redirect, mobileCallback)
    if (result.type !== 'success') return
    if (result.url.split('?')[0] !== mobileCallback) throw new Error('Invalid callback')
    const params = new URL(result.url).searchParams
    if (params.get('error') === 'cancelled') return
    const code = params.get('code')
    if (!code) throw new Error('Sign-in failed')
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

type Request = FunctionReturnType<AuthApi['startDesktop']> & { privateKey: CryptoKey; url: string }

function DesktopSignIn({ api, loading, config }: SignInProps) {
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
  const cancelled = useRef(false)

  function cancel({ id, proof }: Pick<Request, 'id' | 'proof'>) {
    // The local proof is discarded on close. Offline requests expire after five minutes.
    void take({ id, proof, cancel: true }).catch(() => {})
  }

  useCancel((close) => {
    if (claiming.current || status?.approved) return
    cancelled.current = true
    if (request) cancel(request)
    close()
  })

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
      if (cancelled.current) return
      const device = await start({ publicKey })
      if (cancelled.current) return cancel(device)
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
    setPending(true)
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
        setPending(false)
      }
    }
    void complete()
  }, [status, request, take, refresh, setSession])

  return (
    <div className={AUTH_BODY_CLASS}>
      <h2 className={AUTH_HEADING_CLASS}>Sign in on desktop</h2>
      {request ? (
        <>
          <p className={AUTH_SUBTEXT_CLASS}>
            Enter this code in your browser within five minutes. Only approve a computer you trust.
          </p>
          <strong className="text-[28px] tracking-[3px]">{request.code}</strong>
          <Button
            className={AUTH_PRIMARY_BTN_CLASS}
            aria-busy={pending}
            disabled={pending}
            onClick={() => open(request.url)}
          >
            Open browser
          </Button>
          <Button
            className={AUTH_BTN_CLASS}
            disabled={pending}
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
          </Button>
        </>
      ) : (
        <>
          <p className={AUTH_SUBTEXT_CLASS}>
            Use your browser here or on another device to sign in.
          </p>
          <Button
            className={AUTH_PRIMARY_BTN_CLASS}
            disabled={loading || pending || !config?.enabled}
            onClick={begin}
          >
            Continue in browser
          </Button>
        </>
      )}
      {error && (
        <p className={AUTH_ALERT_CLASS} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export type PanelProps = {
  open: boolean
  scheme?: string
  dismiss: () => void
  children: ReactNode
}

type HomeOptions = {
  home: ComponentType<MobileHomeProps>
  feedback?: FeedbackApi
  customChrome?: boolean
}

function DesktopFeedback({ api }: { api: FeedbackApi }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog.Root open={open} onOpenChange={setOpen} presentation="adaptive">
      <Dialog.Trigger className={SECONDARY_ACTION_CLASS}>Feedback</Dialog.Trigger>
      <Panel open={open} dismiss={() => setOpen(false)}>
        <SafeArea.View
          edges={{ left: 'maximum', right: 'maximum', bottom: 'maximum' }}
          style={{ paddingTop: 16, paddingLeft: 20, paddingRight: 20, paddingBottom: 24 }}
        >
          {open ? <FeedbackForm api={api} onClose={() => setOpen(false)} /> : null}
        </SafeArea.View>
      </Panel>
    </Dialog.Root>
  )
}

function ConnectedHome({
  home: Home,
  api,
  feedback,
  customChrome,
}: HomeOptions & { api: AuthApi }) {
  const { isAuthenticated: signedIn, isLoading: loading } = useConvexAuth()
  const methods = useQuery(api.providers)
  const account = useQuery(api.account, signedIn ? {} : 'skip')
  const site = methods?.site
  const scheme = useMobileScheme()
  const [authOpen, setAuthOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  useEffect(() => {
    if (mobile && signedIn) {
      setAuthOpen(false)
      setSettingsOpen(false)
    }
  }, [signedIn])
  const { action, dismiss } = useDialogClose(() => setAuthOpen(false))

  if (methods?.enabled === false) {
    return <OfflineHome home={Home} feedback={feedback} customChrome={customChrome} />
  }

  const panelContent = authOpen ? (
    <CancelAction.Provider value={action}>
      <SafeArea.View
        edges={{ left: 'maximum', right: 'maximum', bottom: 'maximum' }}
        style={{ paddingTop: 16, paddingLeft: 16, paddingRight: 16, paddingBottom: 24 }}
      >
        <div
          className={`relative mb-2.5 flex w-full flex-col items-center ${mobile ? 'pt-[22px]' : ''}`}
        >
          <AppLogo />
          <CloseButton onClose={dismiss} scheme={scheme} />
        </div>
        <div className="px-1.5">
          {signedIn && !loading ? (
            <Account api={api} desktop={!mobile} />
          ) : mobile ? (
            <>
              <MobileSignIn api={api} loading={loading} config={methods} />
              <mobile.Agreement site={site} />
            </>
          ) : (
            <DesktopSignIn api={api} loading={loading} config={methods} />
          )}
        </div>
      </SafeArea.View>
    </CancelAction.Provider>
  ) : null

  if (mobile) {
    return (
      <div className={`flex min-h-screen flex-col ${scheme === 'dark' ? 'scheme-dark' : 'scheme-light'}`}>
        <Home
          signedIn={signedIn}
          userLabel={account?.label}
          scheme={scheme}
          onOpenLogin={() => setAuthOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          actions={
            customChrome ? undefined : (
              <div className="flex flex-row items-center gap-2">
                <Button className={PRIMARY_ACTION_CLASS} onClick={() => setAuthOpen(true)}>
                  {signedIn ? 'Account' : 'Sign in'}
                </Button>
                <Button className={SECONDARY_ACTION_CLASS} onClick={() => setSettingsOpen(true)}>
                  Settings
                </Button>
              </div>
            )
          }
        />
        <mobile.SettingsSheet
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          api={api}
          feedback={feedback}
          site={site}
          signedIn={signedIn}
          onLogin={() => setAuthOpen(true)}
        />
        {authOpen ? (
          <Dialog.Root
            open
            onOpenChange={(next) => {
              if (!next) dismiss()
            }}
            presentation="sheet"
          >
            <Panel open scheme={scheme} dismiss={dismiss}>
              {panelContent}
            </Panel>
          </Dialog.Root>
        ) : null}
      </div>
    )
  }

  return (
    <Dialog.Root
      open={authOpen}
      onOpenChange={(next) => (next ? setAuthOpen(true) : dismiss())}
      presentation="adaptive"
    >
      <Home
        signedIn={signedIn}
        userLabel={account?.label}
        onOpenLogin={() => setAuthOpen(true)}
        onOpenSettings={() => setAuthOpen(true)}
        actions={
          customChrome ? undefined : (
            <div className="flex flex-row items-center gap-2">
              <Dialog.Trigger className={PRIMARY_ACTION_CLASS}>
                {signedIn ? 'Account' : 'Sign in'}
              </Dialog.Trigger>
              {feedback ? <DesktopFeedback api={feedback} /> : null}
            </div>
          )
        }
      />
      <Panel open={authOpen} scheme={scheme} dismiss={dismiss}>
        {panelContent}
      </Panel>
    </Dialog.Root>
  )
}

function OfflineHome({ home: Home, feedback, customChrome }: HomeOptions) {
  const scheme = useMobileScheme()
  const [settingsOpen, setSettingsOpen] = useState(false)

  if (mobile) {
    return (
      <div className={`flex min-h-screen flex-col ${scheme === 'dark' ? 'scheme-dark' : 'scheme-light'}`}>
        <Home
          scheme={scheme}
          onOpenSettings={() => setSettingsOpen(true)}
          actions={
            customChrome ? undefined : (
              <Button className={SECONDARY_ACTION_CLASS} onClick={() => setSettingsOpen(true)}>
                Settings
              </Button>
            )
          }
        />
        <mobile.SettingsSheet
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          feedback={feedback}
        />
      </div>
    )
  }

  return (
    <Home
      actions={
        customChrome ? undefined : feedback ? <DesktopFeedback api={feedback} /> : undefined
      }
    />
  )
}

const AccountApi = createContext<AuthApi | null>(null)

export function NativeHome(props: HomeOptions) {
  const api = useContext(AccountApi)
  return api ? <ConnectedHome {...props} api={api} /> : <OfflineHome {...props} />
}

export function NativeLayout({ auth }: { auth: AuthApi }) {
  const client = useAppClient()
  useEffect(() => {
    try {
      if (!One.Updates.isEnabled) return
      // Stage verified updates for the next launch. Offline starts use the installed app.
      const download = () => void One.Updates.fetch().catch(() => {})
      download()
      return One.AppState.subscribe((state) => {
        if (state === 'active') download()
      })
    } catch {
      return undefined
    }
  }, [])

  const [storage] = useState(() => (authenticationEnabled && client ? tokenStorage() : undefined))
  const screen = <Layout />
  if (!client) return screen
  if (!authenticationEnabled) return <ConvexProvider client={client}>{screen}</ConvexProvider>
  return (
    <ConvexAuthProvider client={client} api={auth} storage={storage} ambientSignIns={[]}>
      <AccountApi.Provider value={auth}>{screen}</AccountApi.Provider>
    </ConvexAuthProvider>
  )
}
