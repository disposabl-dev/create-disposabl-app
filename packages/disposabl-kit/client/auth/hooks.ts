import { useAuthActions } from '@convex-dev/auth/react'
import { useConvex, useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { One } from 'one'
import { useEffect, useRef, useState } from 'react'
import {
  DEFAULT_MIN_PASSWORD_LENGTH,
  formatAuthError,
  useAuthClientConfig,
  useCancel,
  useDeleteAccountMutation,
  type AuthApi,
  type DeleteAccountMutation,
  type Mode,
  type Provider,
  type Social,
} from './client'
import { deviceKeys, openSession } from './transfer'

export { useAppScheme, type ResolvedScheme, type SchemeSetting } from './scheme'

export type ProvidersConfig = FunctionReturnType<AuthApi['providers']>

export type CredentialsSubmit = (username: string, password: string) => Promise<string | undefined>

export function usePasswordSubmit(api: AuthApi, mode: Mode): CredentialsSubmit {
  const { setSession } = useAuthActions()
  const signInMutation = useMutation(api.signInWithUsernamePassword)
  const signUpMutation = useMutation(api.signUpWithUsernamePassword)
  return async (username: string, password: string) => {
    const authenticate = mode === 'sign-up' ? signUpMutation : signInMutation
    const result = await authenticate({ username, password })
    if (result.status === 'error') return formatAuthError(result.userError)
    await setSession(result.tokens)
  }
}

export function useCredentialsForm({
  mode,
  onSubmit,
  waiting,
  unavailable,
}: {
  mode: Mode
  onSubmit?: CredentialsSubmit
  waiting?: boolean
  unavailable?: string
}) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()

  const isSignUp = mode === 'sign-up'
  const inputsDisabled = !onSubmit || pending || !!unavailable
  const actionsDisabled = inputsDisabled || !!waiting
  const ready =
    !actionsDisabled &&
    !!username.trim() &&
    [...password].length >= (isSignUp ? DEFAULT_MIN_PASSWORD_LENGTH : 1)

  async function runAction(action: () => Promise<string | void>) {
    if (actionsDisabled) return
    setError(undefined)
    setPending(true)
    try {
      const failure = await action()
      if (failure) setError(failure)
    } catch {
      setError('Couldn’t sign in. Please try again.')
    } finally {
      setPending(false)
    }
  }

  async function submit() {
    if (!ready || !onSubmit) return
    await runAction(() => onSubmit(username, password))
  }

  function resetForModeSwitch() {
    setPassword('')
    setError(undefined)
  }

  return {
    username,
    setUsername,
    password,
    setPassword,
    pending,
    error,
    setError,
    isSignUp,
    inputsDisabled,
    actionsDisabled,
    ready,
    minPasswordLength: DEFAULT_MIN_PASSWORD_LENGTH,
    runAction,
    submit,
    resetForModeSwitch,
  }
}

/**
 * Headless GDPR / App Store / Google Play account deletion flow.
 * Works across Web, iOS, Android, and macOS with either an explicit mutation reference
 * or the `deleteAccount` prop provided on `WebAuthProvider` / `NativeAuthProvider`.
 */
export function useDeleteAccount(deleteAccountMutation?: DeleteAccountMutation) {
  const contextMutation = useDeleteAccountMutation()
  const mutationRef = deleteAccountMutation ?? contextMutation
  const convex = useConvex()
  const { signOut } = useAuthActions()

  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()

  const available = !!mutationRef

  function start() {
    if (!available || pending) return
    setError(undefined)
    setConfirming(true)
  }

  function cancel() {
    if (pending) return
    setError(undefined)
    setConfirming(false)
  }

  async function confirm(onDone?: () => void): Promise<boolean> {
    if (!mutationRef || pending) return false
    setPending(true)
    setError(undefined)
    try {
      await convex.mutation(mutationRef, {})
      // Server already revoked all sessions; clear local token storage across Web/iOS/Android/macOS.
      await signOut().catch(() => {})
      setConfirming(false)
      onDone?.()
      return true
    } catch {
      setError('Couldn’t delete your account. Try again.')
      return false
    } finally {
      setPending(false)
    }
  }

  return {
    available,
    confirming,
    pending,
    error,
    start,
    cancel,
    confirm,
  }
}

export function useAccount(
  api: AuthApi,
  options?: { deleteAccount?: DeleteAccountMutation },
) {
  const account = useQuery(api.account)
  const { signOut } = useAuthActions()
  const changePasswordMutation = useMutation(api.changePassword)
  const deletion = useDeleteAccount(options?.deleteAccount)

  const [changingPassword, setChangingPassword] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [changed, setChanged] = useState(false)

  const busy = pending || deletion.pending
  const canSavePassword =
    !busy && !!currentPassword && [...newPassword].length >= DEFAULT_MIN_PASSWORD_LENGTH

  function startPasswordChange() {
    if (busy) return
    deletion.cancel()
    setError(undefined)
    setChanged(false)
    setChangingPassword(true)
  }

  function cancelPasswordChange() {
    setCurrentPassword('')
    setNewPassword('')
    setError(undefined)
    setChangingPassword(false)
  }

  function startDeleteAccount() {
    if (busy || !deletion.available) return
    cancelPasswordChange()
    setChanged(false)
    deletion.start()
  }

  async function handleSignOut(onDone?: () => void) {
    if (busy) return
    setPending(true)
    setError(undefined)
    try {
      await signOut()
      onDone?.()
    } catch {
      setError('Couldn’t sign out. Try again.')
      setPending(false)
    }
  }

  async function savePassword() {
    if (!canSavePassword) return
    setPending(true)
    setError(undefined)
    try {
      const result = await changePasswordMutation({
        currentPassword,
        newPassword,
        signOutOtherSessions: true,
      })
      if (result.success) {
        cancelPasswordChange()
        setChanged(true)
      } else {
        setError(formatAuthError(result.userError))
      }
    } catch {
      setError('Couldn’t update your password. Try again.')
    } finally {
      setPending(false)
    }
  }

  return {
    account,
    changingPassword,
    currentPassword,
    setCurrentPassword,
    newPassword,
    setNewPassword,
    pending: busy,
    error: error ?? deletion.error,
    changed,
    canSavePassword,
    minPasswordLength: DEFAULT_MIN_PASSWORD_LENGTH,
    startPasswordChange,
    cancelPasswordChange,
    signOut: handleSignOut,
    savePassword,
    canDeleteAccount: deletion.available,
    confirmingDelete: deletion.confirming,
    deletingAccount: deletion.pending,
    deleteAccountError: deletion.error,
    startDeleteAccount,
    cancelDeleteAccount: deletion.cancel,
    deleteAccount: deletion.confirm,
  }
}

export function useMobileSocialAuth(
  api: AuthApi,
  config?: ProvidersConfig,
  mobileCallbackOverride?: string,
): Social {
  const clientConfig = useAuthClientConfig()
  const mobileCallback = mobileCallbackOverride ?? clientConfig.mobileCallback
  const startGoogle = useMutation(api.startSignInWithGoogle)
  const startApple = useMutation(api.startSignInWithApple)
  const finishGoogle = useMutation(api.completeSignInWithGoogle)
  const finishApple = useMutation(api.completeSignInWithApple)
  const { setSession } = useAuthActions()
  const supported = typeof One.Browser?.openAuthSession === 'function' && !!mobileCallback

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

  return {
    google: supported && !!config?.google,
    apple: supported && !!config?.apple,
    signIn,
  }
}

type DesktopRequest = FunctionReturnType<AuthApi['startDesktop']> & {
  privateKey: CryptoKey
  url: string
}

export function useDesktopSignIn({
  api,
  loading,
  config,
}: {
  api: AuthApi
  loading: boolean
  config?: ProvidersConfig
}) {
  const start = useMutation(api.startDesktop)
  const take = useMutation(api.takeDesktop)
  const refresh = useMutation(api.refreshSession)
  const { setSession } = useAuthActions()

  const [request, setRequest] = useState<DesktopRequest>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [copied, setCopied] = useState(false)
  const status = useQuery(api.desktopStatus, request ? { request: request.id } : 'skip')
  const claiming = useRef(false)
  const cancelled = useRef(false)

  function cancel({ id, proof }: Pick<DesktopRequest, 'id' | 'proof'>) {
    void take({ id, proof, cancel: true }).catch(() => {})
  }

  useCancel((close) => {
    if (claiming.current || status?.approved) return
    cancelled.current = true
    if (request) cancel(request)
    close()
  })

  async function openBrowser(url: string) {
    try {
      await One.Linking.open(url)
    } catch {
      setError('Couldn’t open the browser. Copy the link to another browser.')
    }
  }

  async function copyLink() {
    if (!request) return
    try {
      const success = await One.Clipboard.setString(request.url)
      if (!success) throw new Error('Clipboard unavailable')
      setCopied(true)
    } catch {
      setError('Couldn’t copy the sign-in link.')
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
      await openBrowser(url.href)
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

  return {
    request,
    pending,
    error,
    copied,
    canBegin: !loading && !pending && !!config?.enabled,
    begin,
    openBrowser,
    copyLink,
  }
}

export function usePurchases(billingEnabledOverride?: boolean) {
  const clientConfig = useAuthClientConfig()
  const enabled = (billingEnabledOverride ?? clientConfig.billingEnabled) && One.platform === 'ios'
  const [plan, setPlan] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [pending, setPending] = useState(false)

  async function refresh(restore = false) {
    if (!enabled) return
    setPending(true)
    setNotice(undefined)
    try {
      if (restore) await One.Purchases.sync()
      const owned = await One.Purchases.getCurrentEntitlements()
      setPlan(owned.find((item) => item.productType === 'autoRenewable')?.productId)
      if (restore) setNotice(owned.length ? 'Purchases restored' : 'No purchases to restore')
    } catch {
      if (restore) setNotice('Couldn’t restore purchases')
    } finally {
      setPending(false)
    }
  }

  useEffect(() => {
    if (enabled) void refresh()
  }, [enabled])

  async function manageSubscriptions() {
    if (!enabled || pending) return
    try {
      await One.Purchases.showManageSubscriptions()
      await refresh()
    } catch {
      setNotice('Subscriptions unavailable')
    }
  }

  return {
    enabled,
    plan: plan ?? 'Free',
    notice,
    pending,
    manageSubscriptions,
    restore: () => refresh(true),
  }
}

export function useAppVersion(): string {
  try {
    const { version, build, name } = One.AppInfo
    return version ? `v${version}${build ? ` (${build})` : ''}` : (name ?? 'App')
  } catch {
    return 'App'
  }
}

export function useExternalLegal(site?: string) {
  const [error, setError] = useState<string>()
  function open(path: '/legal/privacy' | '/legal/terms-of-use') {
    if (!site) return
    setError(undefined)
    void One.Linking.open(new URL(path, site).href).catch(() =>
      setError('Couldn’t open the browser.'),
    )
  }
  return {
    canOpen: !!site,
    error,
    openPrivacy: () => open('/legal/privacy'),
    openTerms: () => open('/legal/terms-of-use'),
  }
}
