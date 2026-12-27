import { One } from "one";
import { useState, type ReactNode } from "react";
import { useAuthClientConfig, type AccountApi } from "../auth/client";
import {
  useAppScheme,
  useAppVersion,
  useExternalLegal,
  usePurchases,
  type SchemeSetting,
} from "../auth/hooks";
import { AccountActions } from "../auth/ui/AccountActions";
import type { FeedbackApi } from "../feedback/index";
import { FeedbackForm } from "../feedback/ui/FeedbackDialog";
import {
  Badge,
  Button,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Separator,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "../ui";
import { AlertBanner, UserBadge } from "../ui/_shared";

const APPEARANCE_LABELS: Record<SchemeSetting, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

function SettingsRow({
  label,
  trailing,
  disabled,
  onClick,
}: {
  label: string;
  trailing?: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left sm:min-h-12"
      disabled={disabled}
      onClick={onClick}
    >
      <span className="text-sm font-medium text-foreground">{label}</span>
      {trailing}
    </Button>
  );
}

function ProfileCard({
  label: accountLabel,
  signedIn,
  onOpen,
}: {
  label?: string;
  signedIn?: boolean;
  onOpen: () => void;
}) {
  return (
    <Card className="p-0">
      <Button
        variant="ghost"
        className="flex min-h-[72px] w-full items-center justify-between gap-3.5 rounded-xl px-4 py-3 text-left sm:min-h-[72px]"
        onClick={onOpen}
      >
        <UserBadge
          className="flex-1"
          label={signedIn ? (accountLabel ?? "Account") : "Sign in or create account"}
          subtitle={signedIn ? "Manage your account" : "Sync your data across devices"}
          initialsSource={accountLabel ?? ""}
        />
        <span aria-hidden="true" className="text-base text-muted-foreground">
          ›
        </span>
      </Button>
    </Card>
  );
}

function PurchasesSection({ billingEnabled }: { billingEnabled?: boolean }) {
  const purchases = usePurchases(billingEnabled);
  if (!purchases.enabled) return null;
  return (
    <Card className="gap-0 overflow-hidden p-0">
      <SettingsRow
        label="Subscription"
        disabled={purchases.pending}
        onClick={() => void purchases.manageSubscriptions()}
        trailing={
          <div className="flex items-center gap-2">
            <Badge variant="secondary">{purchases.plan}</Badge>
            <span aria-hidden="true" className="text-muted-foreground">
              ›
            </span>
          </div>
        }
      />
      <Separator />
      <SettingsRow
        label="Restore purchases"
        disabled={purchases.pending}
        onClick={() => void purchases.restore()}
      />
      {purchases.notice && (
        <>
          <Separator />
          <p role="status" className="m-0 px-4 py-2.5 text-xs text-muted-foreground">
            {purchases.notice}
          </p>
        </>
      )}
    </Card>
  );
}

export type SettingsSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountLabel?: string;
  api?: AccountApi;
  feedback?: FeedbackApi;
  site?: string;
  signedIn?: boolean; /** When true, full payments live in AccountPanel/PaymentsPanel instead of the legacy iOS billing section. */
  paymentsEnabled?: boolean;
  billingEnabled?: boolean;
  onOpenLogin?: () => void;
};

export function SettingsSheet({
  open,
  onOpenChange,
  api,
  accountLabel,
  feedback,
  site,
  signedIn,
  paymentsEnabled = false,
  billingEnabled,
  onOpenLogin,
}: SettingsSheetProps) {
  const scheme = useAppScheme(),
    versionText = useAppVersion(),
    legal = useExternalLegal(site),
    authConfig = useAuthClientConfig();
  const [reporting, setReporting] = useState(false),
    [copiedVersion, setCopiedVersion] = useState(false);
  const showLegacyPurchases =
    open && (billingEnabled ?? authConfig.billingEnabled) && !paymentsEnabled;
  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setReporting(false);
      setCopiedVersion(false);
    }
    onOpenChange(next);
  };

  return (
    <Sheet open={open} onOpenChange={handleOpenChange} snapPoints={[0.9]}>
      <SheetContent
        className={`h-[88dvh] bg-muted px-4 pt-3 ${scheme.value === "dark" ? "scheme-dark" : "scheme-light"}`}
      >
        <SheetHeader className="px-1">
          <SheetTitle>{reporting ? "Report a bug or feedback" : "Settings"}</SheetTitle>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6">
          {reporting && feedback ? (
            <Card className="p-4">
              <FeedbackForm api={feedback} onClose={() => setReporting(false)} />
            </Card>
          ) : (
            <>
              {legal.error && <AlertBanner>{legal.error}</AlertBanner>}
              {api && onOpenLogin && (
                <ProfileCard
                  label={accountLabel}
                  signedIn={signedIn}
                  onOpen={() => {
                    handleOpenChange(false);
                    setTimeout(onOpenLogin, 120);
                  }}
                />
              )}
              {showLegacyPurchases && <PurchasesSection billingEnabled={billingEnabled} />}
              <Card className="gap-0 overflow-hidden p-0">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    className="flex min-h-12 w-full cursor-pointer items-center justify-between border-0 bg-transparent px-4 text-left text-sm font-medium text-foreground hover:bg-accent"
                    aria-label={`Appearance, ${APPEARANCE_LABELS[scheme.setting]}`}
                  >
                    <span>Appearance</span>
                    <span className="text-sm text-muted-foreground">
                      {APPEARANCE_LABELS[scheme.setting]} ⌵
                    </span>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuRadioGroup
                      value={scheme.setting}
                      onValueChange={(v) => {
                        if (v === "system" || v === "light" || v === "dark") scheme.set(v);
                      }}
                    >
                      <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                {feedback && (
                  <>
                    <Separator />
                    <SettingsRow
                      label="Report bug or feedback"
                      trailing={
                        <span aria-hidden="true" className="text-muted-foreground">
                          ›
                        </span>
                      }
                      onClick={() => setReporting(true)}
                    />
                  </>
                )}
              </Card>
              <Card className="gap-0 overflow-hidden p-0">
                {legal.canOpen && (
                  <>
                    <SettingsRow
                      label="Privacy Policy"
                      trailing={
                        <span aria-hidden="true" className="text-muted-foreground">
                          ↗
                        </span>
                      }
                      onClick={legal.openPrivacy}
                    />
                    <Separator />
                    <SettingsRow
                      label="Terms of Use"
                      trailing={
                        <span aria-hidden="true" className="text-muted-foreground">
                          ↗
                        </span>
                      }
                      onClick={legal.openTerms}
                    />
                    <Separator />
                  </>
                )}
                <SettingsRow
                  label="Version"
                  trailing={
                    <span className="font-mono text-xs text-muted-foreground">
                      {copiedVersion ? "Copied" : versionText}
                    </span>
                  }
                  onClick={() =>
                    void One.Clipboard.setString(versionText)
                      .then((ok) => {
                        if (ok) setCopiedVersion(true);
                      })
                      .catch(() => {})
                  }
                />
              </Card>
              {api && signedIn && open && (
                <AccountActions api={api} onSignedOut={() => handleOpenChange(false)} />
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
