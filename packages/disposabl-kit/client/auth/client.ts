import { DEFAULT_MIN_PASSWORD_LENGTH } from '@convex-dev/auth/methods/username-password'
import { ConvexReactClient } from 'convex/react'
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import type { ApiFromModules } from 'convex/server'
import type { setupAuth } from '../../server/auth/setup'
import type { desktopAuth } from '../../server/auth/desktop'

export { DEFAULT_MIN_PASSWORD_LENGTH }

// One close control per dialog. A nested step may need to cancel work first.
type Cancel = (close: () => void) => void
export const CancelAction = createContext<RefObject<Cancel | undefined> | null>(null)

export function useDialogClose(close: () => void) {
  const action = useRef<Cancel | undefined>(undefined)
  return { action, dismiss: () => (action.current ? action.current(close) : close()) }
}

export function useCancel(cancel?: Cancel) {
  const action = useContext(CancelAction)
  useLayoutEffect(() => {
    if (!action || !cancel) return
    action.current = cancel
    return () => {
      action.current = undefined
    }
  }, [action, cancel])
}

// Convex connects when the first subscription mounts. Keep the client for the
// layout's lifetime, including React's development-only effect replay.
export function useAppClient() {
  const url = process.env.VITE_CONVEX_URL
  const [client] = useState(() =>
    url ? new ConvexReactClient(url, { initialAuthTokenReuse: true }) : null,
  )
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      queueMicrotask(() => {
        if (!mounted.current) void client?.close()
      })
    }
  }, [client])
  return client
}

export function formatAuthError(error: {
  error: string
  retryAfterMs?: number
  minimumLength?: number
  maximumLength?: number
}): string {
  switch (error.error) {
    case 'USERNAME_TAKEN':
      return 'That username is taken. Try another one.'
    case 'USERNAME_TOO_SHORT':
      return 'Enter a username.'
    case 'USERNAME_TOO_LONG':
      return 'Choose a shorter username.'
    case 'USERNAME_HAS_INVALID_CHARACTERS':
    case 'USERNAME_HAS_SURROUNDING_WHITESPACE':
      return 'Check your username for spaces or special characters.'
    case 'PASSWORD_TOO_SHORT':
      return 'Use at least ' + error.minimumLength + ' characters.'
    case 'PASSWORD_TOO_LONG':
      return 'Use at most ' + error.maximumLength + ' characters.'
    case 'PASSWORD_HAS_SURROUNDING_WHITESPACE':
      return 'Remove spaces at the start or end of the password.'
    case 'PASSWORD_TOO_COMMON':
      return 'This password is too common. Choose a less predictable one.'
    case 'RATE_LIMITED':
      return (
        'Too many attempts. Try again in ' +
        Math.ceil((error.retryAfterMs ?? 1000) / 1000) +
        ' seconds.'
      )
    case 'NOT_LOGGED_IN':
      return 'Your session has ended. Sign in again.'
    case 'INVALID_CREDENTIALS':
      return 'Incorrect current password.'
    default:
      return 'Check your username and password and try again.'
  }
}

export type AuthClientConfig = {
  authenticationEnabled: boolean
  billingEnabled: boolean
  mobileCallback: string
}

export const DEFAULT_AUTH_CLIENT_CONFIG: AuthClientConfig = {
  authenticationEnabled: true,
  billingEnabled: false,
  mobileCallback: '',
}

export const AuthClientConfigContext = createContext<AuthClientConfig>(DEFAULT_AUTH_CLIENT_CONFIG)

export function useAuthClientConfig(): AuthClientConfig {
  return useContext(AuthClientConfigContext)
}

export type AuthApi = ApiFromModules<{
  auth: ReturnType<typeof setupAuth> & ReturnType<typeof desktopAuth>
}>['auth']
export type Mode = 'sign-in' | 'sign-up'
export type Provider = 'google' | 'apple'
export type Social = {
  google: boolean
  apple: boolean
  signIn: (provider: Provider) => Promise<void>
  error?: string
}
