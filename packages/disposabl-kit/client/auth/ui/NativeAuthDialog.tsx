import { useState, type ReactNode } from "react";
import {
  cn,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "../../ui";
import { LegalLinks } from "../../ui/_shared";
import {
  CancelAction,
  useDialogClose,
  type AuthApi,
  type BaseAuthApi,
  type DeleteAccountMutation,
  type EmailFlowKind,
  type Mode,
} from "../client";
import { useExternalLegal, useMobileSocialAuth, type ProvidersConfig } from "../hooks";
import { AccountPanel, ConnectedAuthForm, DesktopSignInPanel } from "./AuthForm";

function MobileLegalFooter({ site }: { site?: string }) {
  const legal = useExternalLegal(site);
  return (
    <LegalLinks
      prefix="By continuing, you agree to our"
      disabled={!legal.canOpen}
      error={legal.error}
      onOpenPrivacy={legal.openPrivacy}
      onOpenTerms={legal.openTerms}
    />
  );
}

function MobileAuthBody({
  api,
  loading,
  providers,
  site,
}: {
  api: AuthApi;
  loading: boolean;
  providers?: ProvidersConfig;
  site?: string;
}) {
  const [mode, setMode] = useState<Mode>("sign-in");
  const social = useMobileSocialAuth(api, providers);
  return (
    <ConnectedAuthForm
      api={api}
      mode={mode}
      onMode={setMode}
      waiting={loading || providers === undefined}
      unavailable={providers?.enabled === false ? "Sign-in is unavailable." : undefined}
      social={social}
      footer={<MobileLegalFooter site={site} />}
    />
  );
}

export type NativeAuthDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  api: BaseAuthApi;
  appName: string;
  logo?: ReactNode;
  isMobile: boolean;
  signedIn: boolean;
  loading: boolean;
  providers?: ProvidersConfig;
  site?: string;
  scheme?: "light" | "dark";
  payments?: ReactNode;
  showCloseButton?: boolean;
  renderHeader?: (props: { title: string; dismiss: () => void; isMobile: boolean }) => ReactNode;
  contentClassName?: string;
  accountFooter?: ReactNode;
  maskIdentity?: boolean;
  confirmDelete?: "inline" | "dialog";
  deleteAccount?: DeleteAccountMutation;
  deleteTitle?: string;
  deleteDescription?: ReactNode;
  initialFlow?: { flow: EmailFlowKind; code: string } | null;
  onClearInitialFlow?: () => void;
  renderMobileAuth?: (props: {
    api: BaseAuthApi;
    loading: boolean;
    providers?: ProvidersConfig;
    site?: string;
    initialFlow?: { flow: EmailFlowKind; code: string } | null;
    onClearInitialFlow?: () => void;
    legalFooter: ReactNode;
  }) => ReactNode;
  renderAccount?: (props: {
    api: BaseAuthApi;
    desktop: boolean;
    onSignedOut: () => void;
    defaultPanel: ReactNode;
  }) => ReactNode;
};

export function NativeAuthDialog({
  open,
  onOpenChange,
  api,
  appName,
  logo,
  isMobile,
  signedIn,
  loading,
  providers,
  site,
  scheme,
  payments,
  showCloseButton,
  renderHeader,
  contentClassName,
  accountFooter,
  maskIdentity,
  confirmDelete,
  deleteAccount,
  deleteTitle,
  deleteDescription,
  initialFlow,
  onClearInitialFlow,
  renderMobileAuth,
  renderAccount,
}: NativeAuthDialogProps) {
  const { action, dismiss } = useDialogClose(() => {
    onClearInitialFlow?.();
    onOpenChange(false);
  });
  const showAccount = signedIn && !loading && !initialFlow;
  const title = showAccount
    ? "Your account"
    : isMobile
      ? `Continue to ${appName}`
      : `Sign in to ${appName}`;
  const handleOpenChange = (next: boolean) => {
    if (next) onOpenChange(true);
    else dismiss();
  };
  const closeOnSignOut = () => onOpenChange(false);

  const defaultAccountPanel = (
    <AccountPanel
      api={api}
      desktop={!isMobile}
      payments={payments}
      maskIdentity={maskIdentity}
      confirmDelete={confirmDelete}
      deleteAccount={deleteAccount}
      deleteTitle={deleteTitle}
      deleteDescription={deleteDescription}
      accountFooter={accountFooter}
      onSignedOut={closeOnSignOut}
    />
  );

  const body = open ? (
    <CancelAction.Provider value={action}>
      <div className="flex flex-col gap-4">
        {logo && <div className="flex justify-center">{logo}</div>}
        {showAccount ? (
          renderAccount ? (
            renderAccount({
              api,
              desktop: !isMobile,
              onSignedOut: closeOnSignOut,
              defaultPanel: defaultAccountPanel,
            })
          ) : (
            defaultAccountPanel
          )
        ) : isMobile ? (
          renderMobileAuth ? (
            renderMobileAuth({
              api,
              loading,
              providers,
              site,
              initialFlow,
              onClearInitialFlow,
              legalFooter: <MobileLegalFooter site={site} />,
            })
          ) : (
            <MobileAuthBody
              api={api as AuthApi}
              loading={loading}
              providers={providers}
              site={site}
            />
          )
        ) : (
          <DesktopSignInPanel api={api} loading={loading} config={providers} />
        )}
      </div>
    </CancelAction.Provider>
  ) : null;

  if (isMobile) {
    const schemeClass =
      scheme === "dark" ? "scheme-dark" : scheme === "light" ? "scheme-light" : "";
    return (
      <Sheet open={open} onOpenChange={handleOpenChange}>
        <SheetContent
          showCloseButton={showCloseButton}
          className={cn(schemeClass, contentClassName)}
        >
          {renderHeader ? (
            renderHeader({ title, dismiss, isMobile: true })
          ) : (
            <SheetHeader className="items-center pr-0 text-center">
              <SheetTitle>{title}</SheetTitle>
            </SheetHeader>
          )}
          {body}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={handleOpenChange} presentation="adaptive">
      <DialogContent showCloseButton={showCloseButton} className={contentClassName}>
        {renderHeader ? (
          renderHeader({ title, dismiss, isMobile: false })
        ) : (
          <DialogHeader className="items-center pr-0 text-center">
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
        )}
        {body}
      </DialogContent>
    </Dialog>
  );
}
