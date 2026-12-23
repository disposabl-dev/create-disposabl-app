import { AccountDialog } from './Dialog.web'
import { LegalAgreement } from '../legal/Legal.web'
import { useAuthActions } from '@convex-dev/auth/react'
import { useSignInWithApple } from '@convex-dev/auth/methods/apple/react'
import { useSignInWithGoogle } from '@convex-dev/auth/methods/google/react'
import { useOauth } from '@convex-dev/auth/methods/oauth/react'
import { useConvexAuth, useMutation, useQuery } from 'convex/react'
import { Field, Form, Input } from 'one/ui'
import { usePathname, useRouter } from 'one'
import { useEffect, useState } from 'react'
import { authenticationEnabled } from '../../features'
import { signupPaths } from '../../routes'
import {
  AUTH_ALERT_CLASS,
  AUTH_BODY_CLASS,
  AUTH_FIELD_CLASS,
  AUTH_HEADING_CLASS,
  AUTH_INPUT_CLASS,
  AUTH_PRIMARY_BTN_CLASS,
  AUTH_SUBTEXT_CLASS,
  Account,
  AuthForm,
  Credentials,
} from './Form'
import { usePageParams, useWebAuth } from './Provider.web'
import { sealSession } from './transfer'
import { useCancel, type AuthApi, type Mode } from './client'

export { WebAuthMenu, WebAuthProvider, usePageParams, useWebAuth } from './Provider.web'

function WebSignIn({
  api,
  initialMode,
  waiting,
}: {
  api: AuthApi
  initialMode: Mode
  waiting?: boolean
}) {
  const [mode, setMode] = useState(initialMode)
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
  return (
    <AuthForm
      api={api}
      agreement={<LegalAgreement />}
      waiting={waiting || methods === undefined}
      unavailable={methods?.enabled === false ? 'Sign-in is unavailable.' : undefined}
      mode={mode}
      onMode={setMode}
      social={{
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
  const ready = !!account && !pending && /^[A-F0-9]{8}$/.test(code)

  useCancel(
    isAuthenticated && status && !status.approved
      ? (close) => {
          if (pending) return
          setPending(true)
          // Leaving this page also discards its isolated in-memory session.
          void signOut().then(close, close)
        }
      : undefined,
  )

  if (status === undefined || isLoading) return <div role="status" aria-busy="true" />
  if (!status || status.approved)
    return <p role="status">This request has ended. Start again from the desktop app.</p>
  if (!isAuthenticated) {
    return (
      <div className={AUTH_BODY_CLASS}>
        <p className={AUTH_SUBTEXT_CLASS}>
          Sign in for the desktop app. Only continue if you started this request.
        </p>
        <WebSignIn api={api} initialMode="sign-in" />
      </div>
    )
  }
  return (
    <div className={AUTH_BODY_CLASS}>
      <h2 className={AUTH_HEADING_CLASS}>Authorize desktop</h2>
      <p className={AUTH_SUBTEXT_CLASS}>
        This will sign the requesting computer in as{' '}
        <strong className="text-foreground">{account?.label}</strong>. Only approve a computer you
        trust.
      </p>
      <Form.Root
        className="flex flex-col gap-2.5"
        onFormSubmit={async () => {
          if (!ready) return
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
        }}
      >
        <Field.Root className={AUTH_FIELD_CLASS} name="code">
          <Field.Label>Code shown in the desktop app</Field.Label>
          <Input
            className={AUTH_INPUT_CLASS}
            value={code}
            onValueChange={(value) => setCode(value.replace(/\s/g, '').toUpperCase())}
            autoComplete="off"
            disabled={pending}
            required
          />
        </Field.Root>
        {error && (
          <p className={AUTH_ALERT_CLASS} role="alert">
            {error}
          </p>
        )}
        <Form.Submit className={AUTH_PRIMARY_BTN_CLASS} disabled={!ready}>
          Authorize desktop
        </Form.Submit>
      </Form.Root>
    </div>
  )
}

function ActivePanel({ api, mode, returnTo }: { api: AuthApi; mode: Mode; returnTo?: string }) {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const router = useRouter()
  useEffect(() => {
    if (!isLoading && isAuthenticated && returnTo) router.replace(returnTo)
  }, [isLoading, isAuthenticated, returnTo, router])
  if (!isLoading && isAuthenticated && !returnTo) return <Account api={api} />
  return <WebSignIn api={api} initialMode={mode} waiting={isLoading || isAuthenticated} />
}

export function WebAuthOverlay({ appName, returnTo }: { appName: string; returnTo?: string }) {
  const path = usePathname()
  const params = usePageParams()
  const device = path === '/device'
  const request = params?.get('request')
  const signup = signupPaths.includes(path)
  const initial = signup && !returnTo && params?.get('mode') !== 'sign-in' ? 'sign-up' : 'sign-in'
  const [mode, setMode] = useState<Mode>()
  const connection = useWebAuth()
  if (!authenticationEnabled) return null
  return (
    <AccountDialog
      label={appName + ' account'}
      onClose={device ? () => window.location.replace('/') : undefined}
    >
      {device && !params ? (
        <div role="status" aria-busy="true" />
      ) : device && !request ? (
        <p role="status">
          {params?.has('complete')
            ? 'Desktop authorized. You can close this tab.'
            : 'Start sign-in from the desktop app.'}
        </p>
      ) : !connection ? (
        <Credentials
          mode={mode ?? initial}
          onMode={setMode}
          agreement={<LegalAgreement />}
          unavailable="Sign-in is unavailable. Check the app configuration."
        />
      ) : device && request && connection.storage ? (
        <DesktopApproval api={connection.api} request={request} token={connection.storage.token} />
      ) : (
        <ActivePanel key={initial} api={connection.api} mode={initial} returnTo={returnTo} />
      )}
    </AccountDialog>
  )
}
