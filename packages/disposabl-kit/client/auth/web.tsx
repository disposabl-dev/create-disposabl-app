import { ConvexAuthProvider, useAuthActions } from '@convex-dev/auth/react'
import {
  InMemoryStorage,
  JWT_STORAGE_KEY,
  REFRESH_TOKEN_STORAGE_KEY,
} from '@convex-dev/auth/browser'
import { useSignInWithApple } from '@convex-dev/auth/methods/apple/react'
import { useSignInWithGoogle } from '@convex-dev/auth/methods/google/react'
import { useOauth } from '@convex-dev/auth/methods/oauth/react'
import { ConvexProvider, useConvexAuth, useMutation, useQuery } from 'convex/react'
import { useRouteValues, useSearchParams } from 'one'
import { useCurrent, useDerive } from 'one/values'
import {
  createContext,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import {
  AccountDeletionContext,
  AuthClientConfigContext,
  ConvexAvailableContext,
  useAppClient,
  useCancel,
  type AuthApi,
  type AuthClientConfig,
  type DeleteAccountMutation,
  type Social,
} from './client'
import { sealSession } from './transfer'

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

export type WebAuthConnection = {
  api: AuthApi
  storage?: ReturnType<typeof desktopStorage>
}

const Connection = createContext<WebAuthConnection | null>(null)
export const useWebAuth = () => useContext(Connection)

export function WebAuthProvider({
  api,
  deleteAccount,
  features,
  children,
}: {
  api: AuthApi
  deleteAccount?: DeleteAccountMutation
  features: AuthClientConfig
  children: ReactNode
}) {
  const client = useAppClient()
  const { pathname, params } = useRouteValues()
  const device = useCurrent(
    useDerive(() => {
      if (pathname.get() !== '/device') return null
      const req = params.get().request
      return typeof req === 'string' && req ? req : null
    }, [pathname, params]),
  )
  const storage = useMemo(() => (device ? desktopStorage() : undefined), [device])
  const value = useMemo(() => ({ api, storage }), [api, storage])
  const wrapped = (
    <AuthClientConfigContext.Provider value={features}>
      <AccountDeletionContext.Provider value={deleteAccount ?? null}>
        {children}
      </AccountDeletionContext.Provider>
    </AuthClientConfigContext.Provider>
  )
  if (!client || (typeof window !== 'undefined' && window.top !== window.self)) return wrapped
  const connected = (
    <ConvexAvailableContext.Provider value={true}>{wrapped}</ConvexAvailableContext.Provider>
  )
  if (!features.authenticationEnabled) {
    return <ConvexProvider client={client}>{connected}</ConvexProvider>
  }
  return (
    <ConvexAuthProvider
      key={device ?? 'web'}
      api={api}
      client={client}
      storage={storage}
      storageNamespace={device ? client.url + device : undefined}
    >
      <Connection.Provider value={value}>{connected}</Connection.Provider>
    </ConvexAuthProvider>
  )
}

// Static HTML has no query string. Keep the first browser render identical,
// while the provider above isolates device sessions from the very start.
const subscribe = () => () => {}
export function usePageParams() {
  const params = useSearchParams()
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  )
  return ready ? params : null
}

export function useWebSocialAuth(api: AuthApi): {
  waiting: boolean
  unavailable?: string
  social: Social
} {
  const methods = useQuery(api.providers)
  const google = useSignInWithGoogle(api)
  const apple = useSignInWithApple(api)
  const { flowError } = useOauth()
  const supported =
    !!methods?.enabled &&
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    !!window.crypto?.subtle &&
    methods.site === window.location.origin

  return {
    waiting: methods === undefined,
    unavailable: methods?.enabled === false ? 'Sign-in is unavailable.' : undefined,
    social: {
      google: supported && methods.google,
      apple: supported && methods.apple,
      async signIn(provider) {
        const result = await (provider === 'google' ? google : apple).signIn()
        if (result.status !== 'redirect') throw new Error('Provider unavailable')
      },
      error: flowError
        ? flowError.error === 'ACCESS_DENIED'
          ? 'Sign-in was cancelled.'
          : 'Sign-in expired or failed. Please try again.'
        : undefined,
    },
  }
}

export function useDesktopApproval({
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

  const ready = !!account && !pending && /^[A-F0-9]{8}$/.test(code)

  useCancel(
    isAuthenticated && status && !status.approved
      ? (close) => {
          if (pending) return
          setPending(true)
          void signOut().then(close, close)
        }
      : undefined,
  )

  async function submit() {
    if (!ready || !status) return
    setPending(true)
    setError(undefined)
    try {
      const refresh = token()
      if (!refresh) throw new Error('Session unavailable')
      const sealed = await sealSession(status.publicKey, refresh)
      const result = await approve({ id: status.id, code, sealed })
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
  }

  return {
    loading: status === undefined || isLoading,
    expired: !status || status.approved,
    isAuthenticated,
    account,
    code,
    setCode: (value: string) => setCode(value.replace(/\s/g, '').toUpperCase()),
    error,
    pending,
    ready,
    submit,
  }
}
