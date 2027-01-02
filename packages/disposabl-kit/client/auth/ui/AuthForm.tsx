import { useState, type ReactNode } from "react";
import { AnalyticsPrivacyCard } from "../../analytics";
import {
  Avatar,
  AvatarFallback,
  Button,
  Field,
  FieldLabel,
  Form,
  FormSubmit,
  Input,
} from "../../ui";
import { UserBadge } from "../../ui/_shared";
import {
  DEFAULT_MIN_PASSWORD_LENGTH,
  type AccountApi,
  type AuthApi,
  type DeleteAccountMutation,
  type DesktopAuthApi,
  type Mode,
  type Social,
} from "../client";
import {
  useAccount,
  useAuthAction,
  useDesktopSignIn,
  usePasswordSubmit,
  type CredentialsSubmit,
  type ProvidersConfig,
} from "../hooks";
import { AuthAlert, AuthStatus, SessionActions } from "./AccountActions";
import { formatDeviceCode } from "./DeviceCodeInput";
import {
  AuthLinkButton,
  AuthOutlineButton,
  AuthSubmitButton,
  EyeIcon,
  maskIdentity,
  PasswordField,
  SocialButtons,
} from "./shared";

export function CredentialsForm({
  mode,
  onMode,
  onSubmit,
  onRequestReset,
  identity = "username",
  minPasswordLength = DEFAULT_MIN_PASSWORD_LENGTH,
  social,
  waiting,
  unavailable,
  footer,
}: {
  mode: Mode;
  onMode: (mode: Mode) => void;
  onSubmit?: CredentialsSubmit;
  onRequestReset?: (email: string) => Promise<string | undefined>;
  identity?: "username" | "email";
  minPasswordLength?: number;
  social?: Social;
  waiting?: boolean;
  unavailable?: string;
  footer?: ReactNode;
}) {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const { pending, error, setError, run: runTask } = useAuthAction();

  const isEmail = identity === "email";
  const isSignUp = mode === "sign-up";
  const isForgot = mode === "forgot-password";
  const inputsDisabled = !(isForgot ? onRequestReset : onSubmit) || pending || !!unavailable;
  const actionsDisabled = inputsDisabled || !!waiting;
  const trimmed = identifier.trim();
  const validIdentity = isEmail ? trimmed.includes("@") && trimmed.includes(".") : Boolean(trimmed);
  const ready =
    !actionsDisabled &&
    validIdentity &&
    (isForgot || [...password].length >= (isSignUp ? minPasswordLength : 1));
  const alert = error || unavailable || (!isForgot ? social?.error : undefined);

  const run = (action: () => Promise<string | void>) => {
    if (actionsDisabled) return;
    void runTask(
      action,
      isForgot
        ? "Couldn’t send reset email. Please try again."
        : "Couldn’t sign in. Please try again.",
    );
  };

  const switchMode = (next: Mode) => {
    setPassword("");
    setError(undefined);
    onMode(next);
  };

  return (
    <div className="flex flex-col gap-4">
      {isForgot && (
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          Enter your email address and we’ll send you a reset link.
        </p>
      )}
      {!isForgot && (
        <SocialButtons
          social={social}
          disabled={actionsDisabled}
          onSignIn={(provider) => run(() => social!.signIn(provider))}
        />
      )}
      <Form
        className="gap-3.5"
        onFormSubmit={() => {
          if (!ready) return;
          if (isForgot && onRequestReset) run(() => onRequestReset(trimmed));
          else if (onSubmit) run(() => onSubmit(isEmail ? trimmed : identifier, password));
        }}
      >
        <Field name={isEmail ? "email" : "username"}>
          <FieldLabel>{isEmail ? "Email" : "Username"}</FieldLabel>
          <Input
            type={isEmail ? "email" : "text"}
            className="min-h-11"
            placeholder={isEmail ? "you@example.com" : "Username"}
            autoComplete={isEmail ? "email" : "username"}
            autoCapitalize="none"
            spellCheck={false}
            required
            disabled={inputsDisabled}
            value={identifier}
            onValueChange={setIdentifier}
          />
        </Field>
        {!isForgot && (
          <PasswordField
            key={mode}
            name="password"
            value={password}
            onChange={setPassword}
            signup={isSignUp}
            disabled={inputsDisabled}
            minPasswordLength={minPasswordLength}
            onForgot={!isSignUp && onRequestReset ? () => switchMode("forgot-password") : undefined}
          />
        )}
        {alert && <AuthAlert>{alert}</AuthAlert>}
        <AuthSubmitButton
          ready={ready}
          pending={pending}
          className="relative mt-1 w-full"
          busyLabel={isForgot ? "Sending reset link" : isSignUp ? "Creating account" : "Signing in"}
        >
          {isForgot ? "Send reset link" : isSignUp ? "Create account" : "Continue"}
        </AuthSubmitButton>
      </Form>
      <AuthLinkButton
        choice={isForgot || isSignUp ? "sign-in" : "sign-up"}
        disabled={pending}
        onClick={() => switchMode(isForgot || isSignUp ? "sign-in" : "sign-up")}
      >
        {isForgot || isSignUp ? "Already have an account? Sign in" : "New here? Create an account"}
      </AuthLinkButton>
      {!isForgot && footer}
    </div>
  );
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
  api: AuthApi;
  mode: Mode;
  onMode: (mode: Mode) => void;
  social?: Social;
  waiting?: boolean;
  unavailable?: string;
  footer?: ReactNode;
}) {
  return (
    <CredentialsForm
      mode={mode}
      onMode={onMode}
      onSubmit={usePasswordSubmit(api, mode)}
      social={social}
      waiting={waiting}
      unavailable={unavailable}
      footer={footer}
    />
  );
}

export function AccountPanel({
  api,
  desktop = false,
  payments,
  deleteAccount,
  maskIdentity: shouldMaskIdentity = false,
  accountFooter,
  confirmDelete = "inline",
  deleteTitle,
  deleteDescription,
  onFeedback,
  onSignedOut,
}: {
  api: AccountApi;
  desktop?: boolean;
  payments?: ReactNode;
  deleteAccount?: DeleteAccountMutation;
  maskIdentity?: boolean;
  accountFooter?: ReactNode;
  confirmDelete?: "inline" | "dialog";
  deleteTitle?: string;
  deleteDescription?: ReactNode;
  onFeedback?: () => void;
  onSignedOut?: () => void;
}) {
  const state = useAccount(api, { deleteAccount });
  const [reveal, setReveal] = useState(false);
  const label = state.account?.label;
  const canChangePassword =
    !desktop && (state.account?.hasPassword ?? Boolean(state.account?.username));
  const showOuterError = Boolean(
    state.error && !(confirmDelete === "dialog" && state.confirmingDelete),
  );

  return (
    <div className="flex flex-col gap-4">
      {label &&
        (shouldMaskIdentity ? (
          <div className="flex items-center gap-3 rounded-xl bg-muted/40 p-3.5">
            <Avatar>
              <AvatarFallback className="bg-primary font-semibold text-primary-foreground">
                {reveal ? label.slice(0, 2).toUpperCase() : "•"}
              </AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-sm font-semibold text-foreground">
                {reveal ? label : maskIdentity(label)}
              </span>
              <span className="text-xs text-muted-foreground">Signed in</span>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 text-muted-foreground hover:text-foreground sm:h-9 sm:w-9"
              aria-label={reveal ? "Hide email" : "Reveal email"}
              aria-pressed={reveal}
              onClick={() => setReveal((prev) => !prev)}
            >
              <EyeIcon visible={reveal} />
            </Button>
          </div>
        ) : (
          <UserBadge label={label} subtitle="Signed in" className="rounded-xl bg-muted/40 p-3.5" />
        ))}
      {showOuterError && <AuthAlert>{state.error}</AuthAlert>}
      {state.changed && (
        <AuthStatus>Password changed. Other sessions have been signed out.</AuthStatus>
      )}
      {payments && !state.changingPassword && !state.confirmingDelete ? payments : null}
      {!state.changingPassword && !state.confirmingDelete ? <AnalyticsPrivacyCard /> : null}
      {state.changingPassword ? (
        <Form className="gap-3.5" onFormSubmit={() => void state.savePassword()}>
          <PasswordField
            name="current-password"
            value={state.currentPassword}
            onChange={state.setCurrentPassword}
            disabled={state.pending}
          />
          <PasswordField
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
      ) : (
        <SessionActions
          state={state}
          onSignedOut={onSignedOut}
          confirmDelete={confirmDelete}
          deleteTitle={deleteTitle}
          deleteDescription={deleteDescription}
        >
          {canChangePassword && (
            <AuthOutlineButton disabled={state.pending} onClick={state.startPasswordChange}>
              Change password
            </AuthOutlineButton>
          )}
          {onFeedback && (
            <AuthOutlineButton disabled={state.pending} onClick={onFeedback}>
              Send feedback
            </AuthOutlineButton>
          )}
          {accountFooter}
        </SessionActions>
      )}
    </div>
  );
}

export function DesktopSignInPanel({
  api,
  loading,
  config,
}: {
  api: DesktopAuthApi;
  loading: boolean;
  config?: ProvidersConfig;
}) {
  const desktop = useDesktopSignIn({ api, loading, config });
  return (
    <div className="flex flex-col gap-4">
      {desktop.request ? (
        <>
          <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
            Approve sign-in in your browser within five minutes, or copy the link to approve from
            another device.
          </p>
          <div
            data-ph-block=""
            data-ph-mask=""
            className="flex flex-col items-center gap-1 rounded-xl bg-muted/60 px-4 py-3 text-center"
          >
            <span className="text-xs text-muted-foreground">Confirmation code</span>
            <span
              data-ph-block=""
              data-ph-mask=""
              className="font-mono text-xl font-semibold tracking-[0.2em] text-foreground tabular-nums"
            >
              {formatDeviceCode(desktop.request.code) || desktop.request.code}
            </span>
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
            <AuthOutlineButton disabled={desktop.pending} onClick={() => void desktop.copyLink()}>
              {desktop.copied ? "Link copied" : "Copy sign-in link"}
            </AuthOutlineButton>
          </div>
        </>
      ) : (
        <>
          <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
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
      {desktop.error && <AuthAlert>{desktop.error}</AuthAlert>}
    </div>
  );
}
