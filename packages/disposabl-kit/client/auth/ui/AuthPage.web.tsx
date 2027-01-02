import { useConvexAuth } from "convex/react";
import { Link, usePathname, useRouter } from "one";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { signupPaths } from "../../../routes";
import { Badge, buttonVariants, Card, cn, Field, FieldLabel, Form, FormSubmit } from "../../ui";
import { LegalLinks } from "../../ui/_shared";
import type {
  AccountApi,
  AuthApi,
  BaseAuthApi,
  DeleteAccountMutation,
  DesktopApprovalApi,
  EmailFlowKind,
  Mode,
  SocialAuthApi,
} from "../client";
import { useDesktopApproval, usePageParams, useWebAuth, useWebSocialAuth } from "../web";
import { AuthAlert } from "./AccountActions";
import { AccountPanel, ConnectedAuthForm, CredentialsForm } from "./AuthForm";
import {
  createReturnToHelpers,
  DEVICE_CODE_LENGTH,
  DeviceCodeInput,
  formatDeviceCode,
  sanitizeReturnTo,
} from "./DeviceCodeInput";
import { LoadingBox } from "./shared";

export { sanitizeReturnTo };

export type SignInSectionRenderProps = {
  api: BaseAuthApi;
  mode: Mode;
  onMode: (mode: Mode) => void;
  waiting?: boolean;
};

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

export function DesktopApprovalSection({
  api,
  request,
  code,
  token,
  isCli = false,
  renderSignInSection,
}: {
  api: DesktopApprovalApi & SocialAuthApi;
  request: string;
  code?: string | null;
  token: () => string | null;
  isCli?: boolean;
  renderSignInSection?: (props: SignInSectionRenderProps) => ReactNode;
}) {
  const approval = useDesktopApproval({ api, request, token, initialCode: code });
  const [chars, setChars] = useState<string[]>(() => Array<string>(DEVICE_CODE_LENGTH).fill(""));
  const [mode, setMode] = useState<Mode>("sign-in");
  const codeLabel = isCli ? "Code shown in your terminal" : "Code shown in the desktop app";

  useEffect(() => {
    setChars(Array<string>(DEVICE_CODE_LENGTH).fill(""));
  }, [request]);

  if (approval.loading) return <LoadingBox label="Loading sign-in request" />;
  if (approval.expired) {
    return (
      <p role="status" className="m-0 text-center text-sm text-muted-foreground">
        {isCli
          ? "This sign-in request has ended. Run login again in your terminal."
          : "This request has ended. Start again from the desktop app."}
      </p>
    );
  }
  if (approval.invalidCode) {
    return (
      <AuthAlert>
        {isCli
          ? "This sign-in link has an invalid code. Run login again in your terminal."
          : "This sign-in link has an invalid code. Start again from the desktop app."}
      </AuthAlert>
    );
  }
  if (!approval.isAuthenticated) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          {isCli ? "Sign in to authorize the CLI." : "Sign in for the desktop app."} Only continue
          if you started this request.
        </p>
        {renderSignInSection ? (
          renderSignInSection({ api: api as BaseAuthApi, mode, onMode: setMode })
        ) : (
          <WebSignInSection api={api as AuthApi} mode={mode} onMode={setMode} />
        )}
      </div>
    );
  }
  if (approval.hasPrefilledCode) {
    const formattedCode = formatDeviceCode(approval.code);
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col items-center gap-2 text-center">
          {approval.account?.label && (
            <Badge variant="secondary" className="max-w-full">
              <span className="truncate">{approval.account.label}</span>
            </Badge>
          )}
          <p className="m-0 text-sm leading-relaxed text-muted-foreground">
            {isCli
              ? "Approve sign-in for this CLI session. Only approve a terminal you trust."
              : "Approve sign-in for the desktop app. Only approve a computer you trust."}
          </p>
        </div>
        {formattedCode && (
          <div
            data-ph-block=""
            data-ph-mask=""
            className="flex flex-col items-center gap-1 rounded-xl bg-muted/50 px-4 py-3 text-center"
          >
            <span className="text-xs text-muted-foreground">Confirmation code</span>
            <span
              data-testid="device-confirmation-code"
              data-ph-block=""
              data-ph-mask=""
              className="font-mono text-lg font-semibold tracking-[0.2em] text-foreground tabular-nums"
            >
              {formattedCode}
            </span>
          </div>
        )}
        {approval.error && <AuthAlert>{approval.error}</AuthAlert>}
        <Form className="gap-3" onFormSubmit={() => void approval.submit()}>
          <FormSubmit
            size="lg"
            className="w-full"
            disabled={!approval.ready}
            aria-busy={approval.pending}
          >
            {approval.pending ? "Authorizing…" : `Approve ${isCli ? "CLI" : "desktop"} sign-in`}
          </FormSubmit>
        </Form>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-1.5 text-center">
        {approval.account?.label && (
          <Badge variant="secondary" className="max-w-full">
            <span className="truncate">{approval.account.label}</span>
          </Badge>
        )}
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          {isCli
            ? "This link didn’t include a code. Enter the code shown in your terminal, or update the CLI for one-click approval."
            : "This link didn’t include a code. Enter the code shown in the desktop app, or update the app for one-click approval."}
        </p>
      </div>
      <Form className="gap-3.5" onFormSubmit={() => void approval.submit()}>
        <Field name="code">
          <FieldLabel className="text-center">{codeLabel}</FieldLabel>
          <DeviceCodeInput
            value={chars}
            onChange={(next) => {
              setChars(next);
              approval.setCode(next.join(""));
            }}
            disabled={approval.pending}
            label={codeLabel}
          />
        </Field>
        {approval.error && <AuthAlert>{approval.error}</AuthAlert>}
        <FormSubmit
          size="lg"
          className="w-full"
          disabled={!approval.ready}
          aria-busy={approval.pending}
        >
          {approval.pending ? "Authorizing…" : `Authorize ${isCli ? "CLI" : "desktop"}`}
        </FormSubmit>
      </Form>
    </div>
  );
}

export function ActiveAccountSection({
  api,
  mode,
  onMode,
  onSignedInChange,
  returnTo,
  onBeforeReturnTo,
  payments,
  maskIdentity,
  confirmDelete,
  deleteAccount,
  deleteTitle,
  deleteDescription,
  accountFooter,
  renderSignInSection,
}: {
  api: AccountApi & SocialAuthApi;
  mode: Mode;
  onMode: (mode: Mode) => void;
  onSignedInChange: (signedIn: boolean) => void;
  returnTo?: string;
  onBeforeReturnTo?: () => void;
  payments?: ReactNode;
  maskIdentity?: boolean;
  confirmDelete?: "inline" | "dialog";
  deleteAccount?: DeleteAccountMutation;
  deleteTitle?: string;
  deleteDescription?: ReactNode;
  accountFooter?: ReactNode;
  renderSignInSection?: (props: SignInSectionRenderProps) => ReactNode;
}) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const router = useRouter();
  const showingAccount = !isLoading && isAuthenticated && !returnTo;

  useEffect(() => {
    onSignedInChange(showingAccount);
    return () => onSignedInChange(false);
  }, [showingAccount, onSignedInChange]);

  useEffect(() => {
    if (!isLoading && isAuthenticated && returnTo) {
      onBeforeReturnTo?.();
      router.replace(returnTo);
    }
  }, [isLoading, isAuthenticated, returnTo, onBeforeReturnTo, router]);

  if (showingAccount) {
    return (
      <AccountPanel
        api={api}
        payments={payments}
        maskIdentity={maskIdentity}
        confirmDelete={confirmDelete}
        deleteAccount={deleteAccount}
        deleteTitle={deleteTitle}
        deleteDescription={deleteDescription}
        accountFooter={accountFooter}
      />
    );
  }
  const waiting = isLoading || isAuthenticated;
  return renderSignInSection ? (
    renderSignInSection({ api: api as BaseAuthApi, mode, onMode, waiting })
  ) : (
    <WebSignInSection api={api as AuthApi} mode={mode} onMode={onMode} waiting={waiting} />
  );
}

export type AuthPageProps = {
  appName: string;
  logo?: ReactNode;
  enabled?: boolean;
  returnTo?: string;
  payments?: ReactNode;
  className?: string;
  extraReturnToPatterns?: readonly RegExp[];
  returnToStorageKey?: string;
  emailFlows?: Record<string, EmailFlowKind>;
  renderSignInSection?: (props: SignInSectionRenderProps) => ReactNode;
  renderEmailFlow?: (props: {
    flow: EmailFlowKind;
    api: BaseAuthApi;
    emailCode: string;
    onComplete: () => void;
    onRequestNewLink: () => void;
    onBack: () => void;
  }) => ReactNode;
  renderExtraRoute?: (props: {
    path: string;
    params: ReturnType<typeof usePageParams>;
    api?: BaseAuthApi;
  }) => { title?: string; showLegalFooter?: boolean; body: ReactNode } | null;
  maskIdentity?: boolean;
  confirmDelete?: "inline" | "dialog";
  deleteAccount?: DeleteAccountMutation;
  deleteTitle?: string;
  deleteDescription?: ReactNode;
  accountFooter?: ReactNode;
};

export function AuthPage({
  appName,
  logo,
  enabled = true,
  returnTo,
  payments,
  className,
  extraReturnToPatterns,
  returnToStorageKey,
  emailFlows,
  renderSignInSection,
  renderEmailFlow,
  renderExtraRoute,
  maskIdentity,
  confirmDelete,
  deleteAccount,
  deleteTitle,
  deleteDescription,
  accountFooter,
}: AuthPageProps) {
  const path = usePathname();
  const params = usePageParams();
  const router = useRouter();
  const connection = useWebAuth<BaseAuthApi>();
  const isDevice = path === "/device";
  const emailFlow = emailFlows?.[path];
  const request = params?.get("request");
  const isCli = params?.get("client") === "cli";
  const modeParam = params?.get("mode");
  const supportsPasswordRecovery = Boolean(emailFlows || renderSignInSection);
  const initialMode: Mode =
    modeParam === "forgot-password"
      ? supportsPasswordRecovery
        ? "forgot-password"
        : "sign-in"
      : signupPaths.includes(path) && (Boolean(emailFlows) || !returnTo) && modeParam !== "sign-in"
        ? "sign-up"
        : "sign-in";
  const [mode, setMode] = useState<Mode>(initialMode);
  const [showingAccount, setShowingAccount] = useState(false);

  const returnToStore = useMemo(
    () =>
      returnToStorageKey ? createReturnToHelpers(returnToStorageKey, extraReturnToPatterns) : null,
    [returnToStorageKey, extraReturnToPatterns],
  );
  const safeReturnTo = sanitizeReturnTo(returnTo, extraReturnToPatterns);
  const effectiveReturnTo = safeReturnTo ?? returnToStore?.read();

  useEffect(() => {
    if (safeReturnTo && returnToStore) returnToStore.write(safeReturnTo);
  }, [safeReturnTo, returnToStore]);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  if (!enabled) return null;

  const extraRoute = renderExtraRoute?.({ path, params, api: connection?.api }) ?? null;

  const title = extraRoute
    ? extraRoute.title
    : emailFlow
      ? undefined
      : isDevice
        ? `Authorize ${isCli ? "CLI" : "desktop"}`
        : showingAccount
          ? "Your account"
          : mode === "forgot-password"
            ? "Reset your password"
            : mode === "sign-up"
              ? `Create your ${appName} account`
              : `Sign in to ${appName}`;

  const showLegalFooter = extraRoute ? (extraRoute.showLegalFooter ?? false) : !emailFlow;

  const body = extraRoute ? (
    extraRoute.body
  ) : (isDevice || emailFlow) && !params ? (
    <LoadingBox label="Loading" />
  ) : isDevice && !request ? (
    <p role="status" className="m-0 text-center text-sm text-muted-foreground">
      {params?.has("complete")
        ? `${isCli ? "CLI" : "Desktop"} authorized. You can close this tab.`
        : isCli
          ? "Start sign-in from your terminal."
          : "Start sign-in from the desktop app."}
    </p>
  ) : !connection ? (
    <CredentialsForm
      identity={emailFlows ? "email" : "username"}
      mode={mode}
      onMode={setMode}
      unavailable="Sign-in is unavailable. Check the app configuration."
    />
  ) : emailFlow && renderEmailFlow ? (
    renderEmailFlow({
      flow: emailFlow,
      api: connection.api,
      emailCode: params?.get("code")?.trim() ?? "",
      onComplete: () => {
        returnToStore?.write();
        router.replace(effectiveReturnTo || "/");
      },
      onRequestNewLink: () => router.replace("/sign-in?mode=forgot-password"),
      onBack: () => router.replace("/sign-in"),
    })
  ) : isDevice && request && connection.storage ? (
    <DesktopApprovalSection
      key={request}
      api={connection.api}
      request={request}
      code={params?.get("code")}
      token={connection.storage.token}
      isCli={isCli}
      renderSignInSection={renderSignInSection}
    />
  ) : (
    <ActiveAccountSection
      api={connection.api}
      mode={mode}
      onMode={setMode}
      onSignedInChange={setShowingAccount}
      returnTo={effectiveReturnTo}
      onBeforeReturnTo={returnToStore ? () => returnToStore.write() : undefined}
      payments={payments}
      maskIdentity={maskIdentity}
      confirmDelete={confirmDelete}
      deleteAccount={deleteAccount}
      deleteTitle={deleteTitle}
      deleteDescription={deleteDescription}
      accountFooter={accountFooter}
      renderSignInSection={renderSignInSection}
    />
  );

  return (
    <AuthShell
      appName={appName}
      logo={logo}
      title={title}
      className={className}
      showLegalFooter={showLegalFooter}
      onBack={isDevice ? () => window.location.replace("/") : undefined}
    >
      {body}
    </AuthShell>
  );
}
