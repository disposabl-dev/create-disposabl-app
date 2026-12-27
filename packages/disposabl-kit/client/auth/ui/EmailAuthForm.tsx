import { DEFAULT_MIN_PASSWORD_LENGTH } from "@convex-dev/auth/methods/email-password";
import {
  useCompleteChangeEmail,
  useCompletePasswordRecovery,
  useCompleteSignUpWithEmailPassword,
  useSignInWithEmailPassword,
  useSignUpWithEmailPassword,
  useStartPasswordRecovery,
} from "@convex-dev/auth/methods/email-password/react";
import { One } from "one";
import { useEffect, useState, type ReactNode } from "react";
import {
  Button,
  buttonVariants,
  Field,
  FieldLabel,
  Form,
  FormSubmit,
  Input,
  Spinner,
} from "../../ui";
import {
  extractEmailCode,
  formatAuthError,
  mobileAuthDeepLink,
  type AuthUserError,
  type EmailAuthApi,
  type EmailFlowKind,
  type Mode,
  type Social,
} from "../client";
import { useAuthAction } from "../hooks";
import { AuthAlert, AuthStatus } from "./AccountActions";
import { CredentialsForm } from "./AuthForm";
import { AuthLinkButton, AuthOutlineButton, AuthSubmitButton, PasswordField } from "./shared";

const H2 = "m-0 text-lg font-semibold tracking-tight text-foreground";
const EMAIL_FALLBACK_ERROR = "Check your email and password and try again.";

export function emailAuthErrorMessage(error: AuthUserError): string {
  return formatAuthError(error, EMAIL_FALLBACK_ERROR);
}

async function copyVerificationCode(code: string): Promise<boolean> {
  try {
    if (await One.Clipboard.setString(code)) return true;
  } catch {
    /* fall through */
  }
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(code);
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

export function MobileHandoffCard({
  appName,
  scheme,
  flow,
  emailCode,
  onFallback,
  fallbackLabel,
  onCopyCode = copyVerificationCode,
}: {
  appName: string;
  scheme: string;
  flow: EmailFlowKind;
  emailCode: string;
  onFallback: () => void;
  fallbackLabel: string;
  onCopyCode?: (code: string) => Promise<boolean>;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-3 text-center">
      <p className="m-0 text-sm leading-relaxed text-muted-foreground">
        Started in the {appName} mobile app? Tap below to continue in the app, or copy the code and
        paste it there.
      </p>
      <a
        href={mobileAuthDeepLink(flow, emailCode, scheme)}
        className={buttonVariants({ size: "lg", className: "w-full" })}
      >
        Open in {appName}
      </a>
      <AuthOutlineButton
        onClick={() =>
          void onCopyCode(emailCode).then(
            (success) => setCopied(success),
            () => setCopied(false),
          )
        }
      >
        {copied ? "Code copied" : "Copy verification code"}
      </AuthOutlineButton>
      <AuthLinkButton onClick={onFallback}>{fallbackLabel}</AuthLinkButton>
    </div>
  );
}

export function CheckEmailView({
  appName,
  kind,
  email,
  isNative,
  onResend,
  onCode,
  onBack,
}: {
  appName: string;
  kind: "sign-up" | "recovery";
  email: string;
  isNative?: boolean;
  onResend: () => Promise<string | undefined>;
  onCode?: (code: string) => void;
  onBack: () => void;
}) {
  const [rawCode, setRawCode] = useState("");
  const [resent, setResent] = useState(false);
  const { pending, error, run } = useAuthAction();
  const parsedCode = extractEmailCode(rawCode);

  async function resend() {
    if (pending) return;
    setResent(false);
    if (await run(onResend, "Couldn’t resend the email. Please try again.")) setResent(true);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5 text-center">
        <h2 className={H2}>Check your email</h2>
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          We sent a {kind === "sign-up" ? "verification" : "password reset"} link to{" "}
          <strong className="text-foreground">{email}</strong>.{" "}
          {kind === "sign-up"
            ? "Open it to finish creating your account."
            : "Open it within 10 minutes to choose a new password."}
        </p>
      </div>
      {isNative && onCode && (
        <Form className="gap-3" onFormSubmit={() => parsedCode && onCode(parsedCode)}>
          <p className="m-0 text-center text-xs leading-relaxed text-muted-foreground">
            Tap “Open in {appName}” from the link, or paste the verification code or link below.
          </p>
          <Field name="email-code">
            <FieldLabel>Verification code</FieldLabel>
            <Input
              className="min-h-11"
              placeholder="Paste code or link"
              autoCapitalize="none"
              spellCheck={false}
              value={rawCode}
              onValueChange={setRawCode}
            />
          </Field>
          <FormSubmit size="lg" className="w-full" disabled={!parsedCode}>
            {kind === "sign-up" ? "Verify email" : "Continue to reset password"}
          </FormSubmit>
        </Form>
      )}
      {error && <AuthAlert>{error}</AuthAlert>}
      {resent && <AuthStatus>Email sent again to {email}.</AuthStatus>}
      <AuthOutlineButton disabled={pending} onClick={() => void resend()}>
        {pending ? "Sending…" : "Resend email"}
      </AuthOutlineButton>
      <AuthLinkButton disabled={pending} onClick={onBack}>
        Back to sign in
      </AuthLinkButton>
    </div>
  );
}

// Format: loadTitle|loadAria|loadText|doneTitle|doneText|handoffVerb|handoffFallback|errTitle|errAction
const FLOW_COPY: Record<EmailFlowKind, string> = {
  "validate-email":
    "Verifying your email|Verifying email|Finishing account setup…|Email verified|Your account is ready. Signing you in…|Finish|Sign in in this browser|Couldn’t verify email|Back to sign in",
  "reset-password":
    "Checking reset link|Checking reset link|Validating your link…|Password updated|Your password has been reset. Signing you in…|Reset|Request a new link in this browser|Reset link unavailable|Request a new reset link",
  "confirm-email-change":
    "Updating your email|Updating email|Confirming your new address…|Email updated|Your primary email address has been changed.|Confirm|Return to account|Couldn’t update email|Back",
};

type CodeFlowState =
  { status: "loading" } | { status: "complete" } | { status: "error"; userError: AuthUserError };

function EmailCodeStatus({
  appName,
  scheme,
  flow,
  state,
  emailCode,
  isNative,
  onComplete,
  onPrimaryError,
  onSecondaryError,
  onDone,
  onCopyCode,
}: {
  appName: string;
  scheme?: string;
  flow: EmailFlowKind;
  state: CodeFlowState;
  emailCode: string;
  isNative?: boolean;
  onComplete?: () => void;
  onPrimaryError: () => void;
  onSecondaryError?: () => void;
  onDone?: () => void;
  onCopyCode?: (code: string) => Promise<boolean>;
}) {
  useEffect(() => {
    if (state.status === "complete") onComplete?.();
  }, [state.status, onComplete]);

  const c = FLOW_COPY[flow].split("|");
  if (state.status === "loading") {
    return (
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        <h2 className={H2}>{c[0]}</h2>
        <div
          className="flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
          aria-busy="true"
        >
          <Spinner aria-label={c[1]} />
          <span>{c[2]}</span>
        </div>
      </div>
    );
  }
  if (state.status === "complete") {
    return (
      <div className="flex flex-col items-center gap-3 py-2 text-center">
        <h2 className={H2}>{c[3]}</h2>
        <p role="status" className="m-0 text-sm text-muted-foreground">
          {c[4]}
        </p>
        {onDone && (
          <Button size="lg" className="mt-1 w-full" onClick={onDone}>
            Done
          </Button>
        )}
      </div>
    );
  }
  if (!isNative && scheme && state.userError.error === "MISSING_SECRET" && emailCode) {
    return (
      <div className="flex flex-col gap-3">
        <h2 className={`${H2} text-center`}>
          {c[5]} in {appName}
        </h2>
        <MobileHandoffCard
          appName={appName}
          scheme={scheme}
          flow={flow}
          emailCode={emailCode}
          onFallback={onPrimaryError}
          fallbackLabel={c[6]!}
          onCopyCode={onCopyCode}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4 text-center">
      <h2 className={H2}>{c[7]}</h2>
      <AuthAlert>{emailAuthErrorMessage(state.userError)}</AuthAlert>
      <Button size="lg" className="w-full" onClick={onPrimaryError}>
        {c[8]}
      </Button>
      {onSecondaryError && (
        <AuthLinkButton onClick={onSecondaryError}>Back to sign in</AuthLinkButton>
      )}
    </div>
  );
}

export type EmailFlowViewProps = {
  appName: string;
  scheme?: string;
  flow: EmailFlowKind;
  api: EmailAuthApi;
  emailCode: string;
  isNative?: boolean;
  onComplete?: () => void;
  onRequestNewLink?: () => void;
  onBack: () => void;
  onCopyCode?: (code: string) => Promise<boolean>;
};

function ValidateEmailFlow(props: EmailFlowViewProps) {
  return (
    <EmailCodeStatus
      {...props}
      flow="validate-email"
      state={useCompleteSignUpWithEmailPassword(props.api, { emailCode: props.emailCode })}
      onPrimaryError={props.onBack}
    />
  );
}

function ConfirmEmailChangeFlow(props: EmailFlowViewProps) {
  return (
    <EmailCodeStatus
      {...props}
      flow="confirm-email-change"
      state={useCompleteChangeEmail(props.api, { emailCode: props.emailCode })}
      onPrimaryError={props.onBack}
      onDone={props.onBack}
    />
  );
}

function ResetPasswordFlow(props: EmailFlowViewProps) {
  const state = useCompletePasswordRecovery(props.api, { emailCode: props.emailCode });
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<string>();

  if (state.status !== "ready") {
    return (
      <EmailCodeStatus
        {...props}
        flow="reset-password"
        state={state}
        onPrimaryError={props.onRequestNewLink ?? props.onBack}
        onSecondaryError={props.onBack}
      />
    );
  }
  const ready = !state.pending && [...newPassword].length >= DEFAULT_MIN_PASSWORD_LENGTH;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 text-center">
        <h2 className={H2}>Choose a new password</h2>
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          Resetting your password signs you out on other devices.
        </p>
      </div>
      <Form
        className="gap-3.5"
        onFormSubmit={async () => {
          if (!ready) return;
          setError(undefined);
          const res = await state.completePasswordRecovery({ newPassword });
          if (res.status === "error") setError(emailAuthErrorMessage(res.userError));
        }}
      >
        <PasswordField
          name="new-password"
          value={newPassword}
          onChange={setNewPassword}
          disabled={state.pending}
          minPasswordLength={DEFAULT_MIN_PASSWORD_LENGTH}
        />
        {error && <AuthAlert>{error}</AuthAlert>}
        <AuthSubmitButton ready={ready} pending={state.pending} busyLabel="Resetting password">
          Reset password
        </AuthSubmitButton>
      </Form>
    </div>
  );
}

export function EmailFlowView(props: EmailFlowViewProps) {
  if (props.flow === "validate-email") return <ValidateEmailFlow {...props} />;
  if (props.flow === "reset-password") return <ResetPasswordFlow {...props} />;
  return <ConfirmEmailChangeFlow {...props} />;
}

export function ConnectedEmailAuthForm({
  api,
  appName,
  scheme,
  mode,
  onMode,
  social,
  waiting,
  unavailable,
  isNative,
  initialFlow,
  onClearInitialFlow,
  onCopyCode,
  footer,
}: {
  api: EmailAuthApi;
  appName: string;
  scheme?: string;
  mode: Mode;
  onMode: (mode: Mode) => void;
  social?: Social;
  waiting?: boolean;
  unavailable?: string;
  isNative?: boolean;
  initialFlow?: { flow: EmailFlowKind; code: string } | null;
  onClearInitialFlow?: () => void;
  onCopyCode?: (code: string) => Promise<boolean>;
  footer?: ReactNode;
}) {
  const { signIn } = useSignInWithEmailPassword(api);
  const { signUp } = useSignUpWithEmailPassword(api);
  const { startPasswordRecovery } = useStartPasswordRecovery(api);
  const [pendingEmail, setPendingEmail] = useState<{
    kind: "sign-up" | "recovery";
    email: string;
    password?: string;
  } | null>(null);
  const [activeCode, setActiveCode] = useState<{ flow: EmailFlowKind; code: string } | null>(null);

  const currentFlow = activeCode ?? initialFlow ?? null;
  const clearCode = () => {
    setPendingEmail(null);
    setActiveCode(null);
    onClearInitialFlow?.();
  };
  const clearFlows = (nextMode: Mode = "sign-in") => {
    clearCode();
    onMode(nextMode);
  };

  if (currentFlow) {
    return (
      <EmailFlowView
        appName={appName}
        scheme={scheme}
        flow={currentFlow.flow}
        api={api}
        emailCode={currentFlow.code}
        isNative={isNative}
        onComplete={clearCode}
        onRequestNewLink={() => clearFlows("forgot-password")}
        onBack={() => clearFlows("sign-in")}
        onCopyCode={onCopyCode}
      />
    );
  }
  if (pendingEmail) {
    return (
      <CheckEmailView
        appName={appName}
        kind={pendingEmail.kind}
        email={pendingEmail.email}
        isNative={isNative}
        onResend={async () => {
          const res =
            pendingEmail.kind === "sign-up"
              ? await signUp({ email: pendingEmail.email, password: pendingEmail.password ?? "" })
              : await startPasswordRecovery({ email: pendingEmail.email });
          return res.success ? undefined : emailAuthErrorMessage(res.userError);
        }}
        onCode={
          isNative
            ? (code) =>
                setActiveCode({
                  flow: pendingEmail.kind === "sign-up" ? "validate-email" : "reset-password",
                  code,
                })
            : undefined
        }
        onBack={() => clearFlows("sign-in")}
      />
    );
  }
  return (
    <CredentialsForm
      identity="email"
      minPasswordLength={DEFAULT_MIN_PASSWORD_LENGTH}
      mode={mode}
      onMode={onMode}
      social={social}
      waiting={waiting}
      unavailable={unavailable}
      footer={footer}
      onSubmit={async (email, password) => {
        if (mode === "sign-up") {
          const res = await signUp({ email, password });
          if (!res.success) return emailAuthErrorMessage(res.userError);
          setPendingEmail({ kind: "sign-up", email, password });
          return undefined;
        }
        const res = await signIn({ email, password });
        return res.status === "error" ? emailAuthErrorMessage(res.userError) : undefined;
      }}
      onRequestReset={async (email) => {
        const res = await startPasswordRecovery({ email });
        if (!res.success) return emailAuthErrorMessage(res.userError);
        setPendingEmail({ kind: "recovery", email: res.sentTo });
        return undefined;
      }}
    />
  );
}
