import { type AuthApi, type Mode } from '@disposabl/kit/client/auth'
import {
  useDesktopApproval,
  usePageParams,
  useWebAuth,
  useWebSocialAuth,
} from '@disposabl/kit/client/auth/web'
import { signupPaths } from '@disposabl/kit/routes'
import { useConvexAuth } from 'convex/react'
import { Link, usePathname, useRouter } from 'one'
import { useEffect, useState, type ReactNode } from 'react'
import { authenticationEnabled, project } from '../../lib/features'
import { AppLogo } from '../AppLogo'
import { Badge } from '../ui/badge'
import { buttonVariants } from '../ui/button'
import { Card } from '../ui/card'
import { Field, FieldLabel, Form, FormSubmit } from '../ui/field'
import { Input } from '../ui/input'
import { Spinner } from '../ui/spinner'
import { AccountPanel, ConnectedAuthForm, CredentialsForm } from './AuthForm'

function AuthShell({
  title,
  description,
  backHref = '/',
  onBack,
  children,
}: {
  title: string
  description?: string
  backHref?: string
  onBack?: () => void
  children: ReactNode
}) {
  return (
    <main className="flex min-h-dvh flex-col bg-background px-4 py-6 text-foreground">
      <div className="mx-auto flex w-full max-w-4xl items-center">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          >
            ← Back to {project.name}
          </button>
        ) : (
          <Link href={backHref} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            ← Back to {project.name}
          </Link>
        )}
      </div>

      <div className="flex flex-1 flex-col items-center justify-center py-8">
        <Card className="w-full max-w-[400px] gap-5 p-6 shadow-sm sm:p-7">
          <div className="flex flex-col items-center gap-2 text-center">
            <AppLogo size={44} />
            <h1 className="m-0 text-xl font-semibold tracking-tight text-card-foreground">
              {title}
            </h1>
            {description && (
              <p className="m-0 text-sm leading-relaxed text-muted-foreground">{description}</p>
            )}
          </div>
          {children}
        </Card>

        <p className="mt-5 mb-0 text-center text-xs leading-relaxed text-muted-foreground">
          By continuing, you agree to our{' '}
          <a
            href="/legal/privacy"
            target="_blank"
            rel="noreferrer"
            className="text-foreground underline underline-offset-2"
          >
            Privacy Policy
          </a>{' '}
          and{' '}
          <a
            href="/legal/terms-of-use"
            target="_blank"
            rel="noreferrer"
            className="text-foreground underline underline-offset-2"
          >
            Terms of Use
          </a>
          .
        </p>
      </div>
    </main>
  )
}

function WebSignInSection({
  api,
  mode,
  onMode,
  waiting,
}: {
  api: AuthApi
  mode: Mode
  onMode: (mode: Mode) => void
  waiting?: boolean
}) {
  const webSocial = useWebSocialAuth(api)
  return (
    <ConnectedAuthForm
      api={api}
      mode={mode}
      onMode={onMode}
      waiting={waiting || webSocial.waiting}
      unavailable={webSocial.unavailable}
      social={webSocial.social}
    />
  )
}

function DesktopApprovalSection({
  api,
  request,
  token,
}: {
  api: AuthApi
  request: string
  token: () => string | null
}) {
  const approval = useDesktopApproval({ api, request, token })
  const [mode, setMode] = useState<Mode>('sign-in')

  if (approval.loading) {
    return (
      <div className="flex justify-center py-8" role="status" aria-busy="true">
        <Spinner aria-label="Loading desktop sign-in" />
      </div>
    )
  }

  if (approval.expired) {
    return (
      <p role="status" className="m-0 text-center text-sm text-muted-foreground">
        This request has ended. Start again from the desktop app.
      </p>
    )
  }

  if (!approval.isAuthenticated) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          Sign in for the desktop app. Only continue if you started this request.
        </p>
        <WebSignInSection api={api} mode={mode} onMode={setMode} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-1.5 text-center">
        {approval.account?.label ? (
          <Badge variant="secondary">{approval.account.label}</Badge>
        ) : null}
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          Only approve a computer you trust.
        </p>
      </div>
      <Form
        className="gap-3.5"
        onFormSubmit={() => {
          void approval.submit()
        }}
      >
        <Field name="code">
          <FieldLabel>Code shown in the desktop app</FieldLabel>
          <Input
            className="min-h-11 text-center font-mono text-base tracking-[0.2em] uppercase"
            value={approval.code}
            onValueChange={approval.setCode}
            autoComplete="off"
            placeholder="A1B2C3D4"
            disabled={approval.pending}
            required
          />
        </Field>
        {approval.error && (
          <p
            role="alert"
            className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {approval.error}
          </p>
        )}
        <FormSubmit size="lg" className="w-full" disabled={!approval.ready}>
          {approval.pending ? 'Authorizing…' : 'Authorize desktop'}
        </FormSubmit>
      </Form>
    </div>
  )
}

function ActiveAccountSection({
  api,
  mode,
  onMode,
  onSignedInChange,
  returnTo,
}: {
  api: AuthApi
  mode: Mode
  onMode: (mode: Mode) => void
  onSignedInChange: (signedIn: boolean) => void
  returnTo?: string
}) {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const router = useRouter()
  const showingAccount = !isLoading && isAuthenticated && !returnTo

  useEffect(() => {
    onSignedInChange(showingAccount)
    return () => onSignedInChange(false)
  }, [showingAccount, onSignedInChange])

  useEffect(() => {
    if (!isLoading && isAuthenticated && returnTo) router.replace(returnTo)
  }, [isLoading, isAuthenticated, returnTo, router])

  if (showingAccount) {
    return <AccountPanel api={api} />
  }

  return (
    <WebSignInSection
      api={api}
      mode={mode}
      onMode={onMode}
      waiting={isLoading || isAuthenticated}
    />
  )
}

export function AuthPage({ returnTo }: { returnTo?: string }) {
  const path = usePathname()
  const params = usePageParams()
  const connection = useWebAuth()
  const isDevice = path === '/device'
  const request = params?.get('request')
  const isSignupPath = signupPaths.includes(path)
  const initialMode: Mode =
    isSignupPath && !returnTo && params?.get('mode') !== 'sign-in' ? 'sign-up' : 'sign-in'
  const [mode, setMode] = useState<Mode>(initialMode)
  const [showingAccount, setShowingAccount] = useState(false)

  useEffect(() => {
    setMode(initialMode)
  }, [initialMode])

  if (!authenticationEnabled) return null

  const title = isDevice
    ? 'Authorize desktop'
    : showingAccount
      ? 'Your account'
      : mode === 'sign-up'
        ? `Create your ${project.name} account`
        : `Sign in to ${project.name}`

  return (
    <AuthShell title={title} onBack={isDevice ? () => window.location.replace('/') : undefined}>
      {isDevice && !params ? (
        <div className="flex justify-center py-8" role="status" aria-busy="true">
          <Spinner aria-label="Loading" />
        </div>
      ) : isDevice && !request ? (
        <p role="status" className="m-0 text-center text-sm text-muted-foreground">
          {params?.has('complete')
            ? 'Desktop authorized. You can close this tab.'
            : 'Start sign-in from the desktop app.'}
        </p>
      ) : !connection ? (
        <CredentialsForm
          mode={mode}
          onMode={setMode}
          unavailable="Sign-in is unavailable. Check the app configuration."
        />
      ) : isDevice && request && connection.storage ? (
        <DesktopApprovalSection
          api={connection.api}
          request={request}
          token={connection.storage.token}
        />
      ) : (
        <ActiveAccountSection
          api={connection.api}
          mode={mode}
          onMode={setMode}
          onSignedInChange={setShowingAccount}
          returnTo={returnTo}
        />
      )}
    </AuthShell>
  )
}
