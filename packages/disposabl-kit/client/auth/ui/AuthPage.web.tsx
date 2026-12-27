import { useConvexAuth } from "convex/react";
import { Link, usePathname, useRouter } from "one";
import { useEffect, useState, type ReactNode } from "react";
import { signupPaths } from "../../../routes";
import {
  Badge,
  buttonVariants,
  Card,
  cn,
  Field,
  FieldLabel,
  Form,
  FormSubmit,
  Input,
  Spinner,
} from "../../ui";
import { LegalLinks } from "../../ui/_shared";
import type { AuthApi, Mode } from "../client";
import { useDesktopApproval, usePageParams, useWebAuth, useWebSocialAuth } from "../web";
import { AuthAlert } from "./AccountActions";
import { AccountPanel, ConnectedAuthForm, CredentialsForm } from "./AuthForm";

export function AuthShell({
  appName,
  logo,
  title,
  description,
  backHref = "/",
  onBack,
  maxWidthClass = "max-w-[400px]",
  showLegalFooter = true,
  className,
  children,
}: {
  appName: string;
  logo?: ReactNode;
  title?: string;
  description?: string;
  backHref?: string;
  onBack?: () => void;
  maxWidthClass?: string;
  showLegalFooter?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <main
      className={cn("flex min-h-dvh flex-col bg-background px-4 py-6 text-foreground", className)}
    >
      <div className="mx-auto flex w-full max-w-4xl items-center">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            ← Back to {appName}
          </button>
        ) : (
          <Link href={backHref} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            ← Back to {appName}
          </Link>
        )}
      </div>
      <div className="flex flex-1 flex-col items-center justify-center py-8">
        <Card className={cn("w-full gap-5 p-6 shadow-sm sm:p-7", maxWidthClass)}>
          {(logo || title || description) && (
            <div className="flex flex-col items-center gap-2 text-center">
              {logo}
              {title && (
                <h1 className="m-0 text-xl font-semibold tracking-tight text-card-foreground">
                  {title}
                </h1>
              )}
              {description && (
                <p className="m-0 text-sm leading-relaxed text-muted-foreground">{description}</p>
              )}
            </div>
          )}
          {children}
        </Card>
        {showLegalFooter && <LegalLinks className="mt-5" />}
      </div>
    </main>
  );
}

function WebSignInSection({
  api,
  mode,
  onMode,
  waiting,
}: {
  api: AuthApi;
  mode: Mode;
  onMode: (mode: Mode) => void;
  waiting?: boolean;
}) {
  const webSocial = useWebSocialAuth(api);
  return (
    <ConnectedAuthForm
      api={api}
      mode={mode}
      onMode={onMode}
      waiting={waiting || webSocial.waiting}
      unavailable={webSocial.unavailable}
      social={webSocial.social}
    />
  );
}

function DesktopApprovalSection({
  api,
  request,
  token,
}: {
  api: AuthApi;
  request: string;
  token: () => string | null;
}) {
  const approval = useDesktopApproval({ api, request, token }),
    [mode, setMode] = useState<Mode>("sign-in");
  if (approval.loading)
    return (
      <div className="flex justify-center py-8" role="status" aria-busy="true">
        <Spinner aria-label="Loading desktop sign-in" />
      </div>
    );
  if (approval.expired)
    return (
      <p role="status" className="m-0 text-center text-sm text-muted-foreground">
        This request has ended. Start again from the desktop app.
      </p>
    );
  if (!approval.isAuthenticated) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          Sign in for the desktop app. Only continue if you started this request.
        </p>
        <WebSignInSection api={api} mode={mode} onMode={setMode} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-1.5 text-center">
        {approval.account?.label && <Badge variant="secondary">{approval.account.label}</Badge>}
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          Only approve a computer you trust.
        </p>
      </div>
      <Form className="gap-3.5" onFormSubmit={() => void approval.submit()}>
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
        {approval.error && <AuthAlert>{approval.error}</AuthAlert>}
        <FormSubmit size="lg" className="w-full" disabled={!approval.ready}>
          {approval.pending ? "Authorizing…" : "Authorize desktop"}
        </FormSubmit>
      </Form>
    </div>
  );
}

function ActiveAccountSection({
  api,
  mode,
  onMode,
  onSignedInChange,
  returnTo,
  payments,
}: {
  api: AuthApi;
  mode: Mode;
  onMode: (mode: Mode) => void;
  onSignedInChange: (signedIn: boolean) => void;
  returnTo?: string;
  payments?: ReactNode;
}) {
  const { isLoading, isAuthenticated } = useConvexAuth(),
    router = useRouter(),
    showingAccount = !isLoading && isAuthenticated && !returnTo;
  useEffect(() => {
    onSignedInChange(showingAccount);
    return () => onSignedInChange(false);
  }, [showingAccount, onSignedInChange]);
  useEffect(() => {
    if (!isLoading && isAuthenticated && returnTo) router.replace(returnTo);
  }, [isLoading, isAuthenticated, returnTo, router]);
  return showingAccount ? (
    <AccountPanel api={api} payments={payments} />
  ) : (
    <WebSignInSection
      api={api}
      mode={mode}
      onMode={onMode}
      waiting={isLoading || isAuthenticated}
    />
  );
}

export function AuthPage({
  appName,
  logo,
  enabled = true,
  returnTo,
  payments,
}: {
  appName: string;
  logo?: ReactNode;
  enabled?: boolean;
  returnTo?: string;
  payments?: ReactNode;
}) {
  const path = usePathname(),
    params = usePageParams(),
    connection = useWebAuth(),
    isDevice = path === "/device",
    request = params?.get("request");
  const initialMode: Mode =
    signupPaths.includes(path) && !returnTo && params?.get("mode") !== "sign-in"
      ? "sign-up"
      : "sign-in";
  const [mode, setMode] = useState<Mode>(initialMode),
    [showingAccount, setShowingAccount] = useState(false);
  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);
  if (!enabled) return null;
  const title = isDevice
    ? "Authorize desktop"
    : showingAccount
      ? "Your account"
      : mode === "sign-up"
        ? `Create your ${appName} account`
        : `Sign in to ${appName}`;

  return (
    <AuthShell
      appName={appName}
      logo={logo}
      title={title}
      onBack={isDevice ? () => window.location.replace("/") : undefined}
    >
      {isDevice && !params ? (
        <div className="flex justify-center py-8" role="status" aria-busy="true">
          <Spinner aria-label="Loading" />
        </div>
      ) : isDevice && !request ? (
        <p role="status" className="m-0 text-center text-sm text-muted-foreground">
          {params?.has("complete")
            ? "Desktop authorized. You can close this tab."
            : "Start sign-in from the desktop app."}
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
          payments={payments}
        />
      )}
    </AuthShell>
  );
}
