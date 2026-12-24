import {
  DEFAULT_MIN_PASSWORD_LENGTH,
  type AuthApi,
  type Mode,
  type Social,
} from '@disposabl/kit/client/auth'
import {
  useAccount,
  useCredentialsForm,
  useDesktopSignIn,
  usePasswordSubmit,
  type CredentialsSubmit,
  type ProvidersConfig,
} from '@disposabl/kit/client/auth/hooks'
import { useReducedMotion } from 'one'
import { useId, useState, type ReactNode } from 'react'
import { Avatar, AvatarFallback } from '../ui/avatar'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Field, FieldLabel, Form, FormSubmit } from '../ui/field'
import { Input } from '../ui/input'
import { Separator } from '../ui/separator'
import { Spinner } from '../ui/spinner'

function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1Z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23Z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09a7.12 7.12 0 0 1 0-4.18V7.07H2.18A11.98 11.98 0 0 0 1 12c0 1.94.46 3.77 1.18 4.93l3.66-2.84Z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53Z"
      />
    </svg>
  )
}

function AppleIcon() {
  return (
    <svg width="16" height="16" viewBox="18 15 20 21" aria-hidden="true">
      <path
        fill="currentColor"
        d="M28.2226562,20.3846154 C29.0546875,20.3846154 30.0976562,19.8048315 30.71875,19.0317864 C31.28125,18.3312142 31.6914062,17.352829 31.6914062,16.3744437 C31.6914062,16.2415766 31.6796875,16.1087095 31.65625,16 C30.7304687,16.0362365 29.6171875,16.640178 28.9492187,17.4494596 C28.421875,18.06548 27.9414062,19.0317864 27.9414062,20.0222505 C27.9414062,20.1671964 27.9648438,20.3121424 27.9765625,20.3604577 C28.0351562,20.3725366 28.1289062,20.3846154 28.2226562,20.3846154 Z M25.2929688,35 C26.4296875,35 26.9335938,34.214876 28.3515625,34.214876 C29.7929688,34.214876 30.109375,34.9758423 31.375,34.9758423 C32.6171875,34.9758423 33.4492188,33.792117 34.234375,32.6325493 C35.1132812,31.3038779 35.4765625,29.9993643 35.5,29.9389701 C35.4179688,29.9148125 33.0390625,28.9122695 33.0390625,26.0979021 C33.0390625,23.6579784 34.9140625,22.5588048 35.0195312,22.474253 C33.7773438,20.6382708 31.890625,20.5899555 31.375,20.5899555 C29.9804688,20.5899555 28.84375,21.4596313 28.1289062,21.4596313 C27.3554688,21.4596313 26.3359375,20.6382708 25.1289062,20.6382708 C22.8320312,20.6382708 20.5,22.5950413 20.5,26.2911634 C20.5,28.5861411 21.3671875,31.013986 22.4335938,32.5842339 C23.3476562,33.9129053 24.1445312,35 25.2929688,35 Z"
      />
    </svg>
  )
}

function PasswordInputField({
  name,
  value,
  onChange,
  disabled,
  signup,
}: {
  name: 'password' | 'current-password' | 'new-password'
  value: string
  onChange: (value: string) => void
  disabled: boolean
  signup?: boolean
}) {
  const [visible, setVisible] = useState(false)
  const hintId = useId()
  const label =
    name === 'password' ? 'Password' : name === 'new-password' ? 'New password' : 'Current password'
  const isNew = signup || name === 'new-password'
  const hint = `At least ${DEFAULT_MIN_PASSWORD_LENGTH} characters`

  return (
    <Field name={name}>
      <div className="flex items-baseline justify-between gap-2">
        <FieldLabel>{label}</FieldLabel>
        {name !== 'current-password' && isNew && (
          <span id={hintId} className="text-xs text-muted-foreground">
            {hint}
          </span>
        )}
      </div>
      <div className="relative flex items-center">
        <Input
          type={visible ? 'text' : 'password'}
          className="min-h-11 pr-11"
          aria-describedby={isNew ? hintId : undefined}
          autoComplete={isNew ? 'new-password' : 'current-password'}
          autoCapitalize="none"
          spellCheck={false}
          placeholder={label}
          required
          disabled={disabled}
          value={value}
          onValueChange={onChange}
        />
        <Button
          variant="ghost"
          size="icon"
          className="absolute right-0.5 h-10 w-10 text-muted-foreground hover:bg-transparent hover:text-foreground"
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          disabled={disabled}
          onClick={() => setVisible((prev) => !prev)}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {visible ? (
              <path d="M3 3l18 18M9.4 5.4A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 4M6 6.8A17 17 0 0 0 2 12s3.5 7 10 7a10 10 0 0 0 5.2-1.5M10 10a3 3 0 0 0 4.2 4.2" />
            ) : (
              <>
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                <circle cx="12" cy="12" r="3" />
              </>
            )}
          </svg>
        </Button>
      </div>
    </Field>
  )
}

export function CredentialsForm({
  mode,
  onMode,
  onSubmit,
  social,
  waiting,
  unavailable,
  footer,
}: {
  mode: Mode
  onMode: (mode: Mode) => void
  onSubmit?: CredentialsSubmit
  social?: Social
  waiting?: boolean
  unavailable?: string
  footer?: ReactNode
}) {
  const reduced = useReducedMotion()
  const form = useCredentialsForm({ mode, onSubmit, waiting, unavailable })
  const hasSocial = !!(social?.google || social?.apple)
  const alert = form.error || unavailable || social?.error

  return (
    <div className="flex flex-col gap-4">
      {hasSocial && (
        <div className="flex flex-col gap-2.5">
          {social.google && (
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={form.actionsDisabled}
              onClick={() => void form.runAction(() => social.signIn('google'))}
            >
              <GoogleIcon />
              Continue with Google
            </Button>
          )}
          {social.apple && (
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={form.actionsDisabled}
              onClick={() => void form.runAction(() => social.signIn('apple'))}
            >
              <AppleIcon />
              Continue with Apple
            </Button>
          )}
          <div className="my-1 flex items-center gap-3 text-xs text-muted-foreground">
            <Separator className="flex-1" />
            <span>or</span>
            <Separator className="flex-1" />
          </div>
        </div>
      )}

      <Form
        className="gap-3.5"
        onFormSubmit={() => {
          void form.submit()
        }}
      >
        <Field name="username">
          <FieldLabel>Username</FieldLabel>
          <Input
            className="min-h-11"
            placeholder="Username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            disabled={form.inputsDisabled}
            value={form.username}
            onValueChange={form.setUsername}
          />
        </Field>
        <PasswordInputField
          key={mode}
          name="password"
          value={form.password}
          onChange={form.setPassword}
          signup={form.isSignUp}
          disabled={form.inputsDisabled}
        />
        {alert && (
          <p
            role="alert"
            className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
          >
            {alert}
          </p>
        )}
        <FormSubmit
          size="lg"
          className="relative mt-1 w-full"
          disabled={!form.ready}
          aria-busy={form.pending}
        >
          <span>{form.isSignUp ? 'Create account' : 'Continue'}</span>
          {form.pending && !reduced && (
            <span className="absolute right-3.5">
              <Spinner aria-label={form.isSignUp ? 'Creating account' : 'Signing in'} />
            </span>
          )}
        </FormSubmit>
      </Form>

      <div className="flex items-center justify-center">
        <Button
          variant="link"
          size="sm"
          data-choice={form.isSignUp ? 'sign-in' : 'sign-up'}
          disabled={form.pending}
          onClick={() => {
            form.resetForModeSwitch()
            onMode(form.isSignUp ? 'sign-in' : 'sign-up')
          }}
        >
          {form.isSignUp ? 'Already have an account? Sign in' : 'New here? Create an account'}
        </Button>
      </div>

      {footer}
    </div>
  )
}

export function ConnectedAuthForm({
  api,
  mode,
  onMode,
  social,
  waiting,
  unavailable,
  footer,
}: {
  api: AuthApi
  mode: Mode
  onMode: (mode: Mode) => void
  social?: Social
  waiting?: boolean
  unavailable?: string
  footer?: ReactNode
}) {
  const onSubmit = usePasswordSubmit(api, mode)
  return (
    <CredentialsForm
      mode={mode}
      onMode={onMode}
      onSubmit={onSubmit}
      social={social}
      waiting={waiting}
      unavailable={unavailable}
      footer={footer}
    />
  )
}

export function AccountPanel({
  api,
  desktop = false,
  onSignedOut,
}: {
  api: AuthApi
  desktop?: boolean
  onSignedOut?: () => void
}) {
  const state = useAccount(api)
  const initials = state.account?.label ? state.account.label.slice(0, 2).toUpperCase() : '?'

  return (
    <div className="flex flex-col gap-4">
      {state.account && (
        <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/40 p-3.5">
          <Avatar>
            <AvatarFallback className="bg-primary font-semibold text-primary-foreground">
              {initials}
            </AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm font-semibold text-foreground">
              {state.account.label}
            </span>
            <span className="text-xs text-muted-foreground">Signed in</span>
          </div>
          <Badge variant="secondary">Active</Badge>
        </div>
      )}

      {state.error && (
        <p
          role="alert"
          className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
        >
          {state.error}
        </p>
      )}

      {state.changed && (
        <p
          role="status"
          className="m-0 rounded-lg border border-border bg-muted px-3 py-2 text-xs leading-relaxed text-foreground"
        >
          Password changed. Other sessions have been signed out.
        </p>
      )}

      {state.changingPassword ? (
        <Form
          className="gap-3.5"
          onFormSubmit={() => {
            void state.savePassword()
          }}
        >
          <PasswordInputField
            name="current-password"
            value={state.currentPassword}
            onChange={state.setCurrentPassword}
            disabled={state.pending}
          />
          <PasswordInputField
            name="new-password"
            value={state.newPassword}
            onChange={state.setNewPassword}
            disabled={state.pending}
          />
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">
            Changing your password signs you out on other devices.
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1"
              disabled={state.pending}
              onClick={state.cancelPasswordChange}
            >
              Cancel
            </Button>
            <FormSubmit className="flex-1" disabled={!state.canSavePassword}>
              Save password
            </FormSubmit>
          </div>
        </Form>
      ) : state.confirmingDelete ? (
        <div className="flex flex-col gap-3 rounded-xl border border-destructive/25 bg-destructive/5 p-3.5">
          <p className="m-0 text-xs leading-relaxed text-foreground">
            This permanently deletes your account, active sessions, and associated data. Cancel any
            active App Store or Google Play subscriptions separately in store settings.
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1"
              disabled={state.pending}
              onClick={state.cancelDeleteAccount}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="flex-1"
              disabled={state.pending}
              onClick={() => void state.deleteAccount(onSignedOut)}
            >
              {state.deletingAccount ? 'Deleting…' : 'Delete account'}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {!desktop && state.account?.username && (
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={state.pending}
              onClick={state.startPasswordChange}
            >
              Change password
            </Button>
          )}
          <Button
            variant="outline"
            size="lg"
            className="w-full text-destructive hover:text-destructive"
            disabled={state.pending}
            onClick={() => void state.signOut(onSignedOut)}
          >
            {state.pending && !state.deletingAccount ? 'Signing out…' : 'Sign out'}
          </Button>
          {state.canDeleteAccount && (
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-destructive hover:text-destructive"
              disabled={state.pending}
              onClick={state.startDeleteAccount}
            >
              Delete account
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

export function DesktopSignInPanel({
  api,
  loading,
  config,
}: {
  api: AuthApi
  loading: boolean
  config?: ProvidersConfig
}) {
  const desktop = useDesktopSignIn({ api, loading, config })

  return (
    <div className="flex flex-col gap-4">
      {desktop.request ? (
        <>
          <p className="m-0 text-sm leading-relaxed text-muted-foreground">
            Enter this code in your browser within five minutes. Only approve a computer you trust.
          </p>
          <div className="rounded-xl border border-border bg-muted/60 px-4 py-3.5 text-center font-mono text-2xl font-bold tracking-[0.26em] text-foreground tabular-nums">
            {desktop.request.code}
          </div>
          <div className="flex flex-col gap-2">
            <Button
              size="lg"
              className="w-full"
              aria-busy={desktop.pending}
              disabled={desktop.pending}
              onClick={() => void desktop.openBrowser(desktop.request!.url)}
            >
              Open browser
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={desktop.pending}
              onClick={() => void desktop.copyLink()}
            >
              {desktop.copied ? 'Link copied' : 'Copy sign-in link'}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="m-0 text-sm leading-relaxed text-muted-foreground">
            Continue in your browser here or on another device to sign in securely.
          </p>
          <Button
            size="lg"
            className="w-full"
            disabled={!desktop.canBegin}
            onClick={() => void desktop.begin()}
          >
            Continue in browser
          </Button>
        </>
      )}

      {desktop.error && (
        <p
          role="alert"
          className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
        >
          {desktop.error}
        </p>
      )}
    </div>
  )
}
