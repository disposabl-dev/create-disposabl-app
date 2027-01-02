import { One } from "one";
import { Scroll } from "one/ui";
import { Children, Fragment, isValidElement, useEffect, useState, type ReactNode } from "react";
import { AnalyticsPrivacyRow, useAnalyticsOptOut } from "../analytics";
import {
  maskIdentity as maskIdentityValue,
  useAuthClientConfig,
  type AccountApi,
  type DeleteAccountMutation,
} from "../auth/client";
import {
  useAppScheme,
  useAppVersion,
  useExternalLegal,
  usePurchases,
  type SchemeSetting,
} from "../auth/hooks";
import { AccountActions } from "../auth/ui/AccountActions";
import { EyeIcon } from "../auth/ui/shared";
import type { FeedbackApi } from "../feedback/index";
import { FeedbackForm } from "../feedback/ui/FeedbackDialog";
import {
  Badge,
  Button,
  Card,
  cn,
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
  type SheetContentProps,
} from "../ui";
import { AlertBanner, UserBadge } from "../ui/_shared";

const APPEARANCE_LABELS: Record<SchemeSetting, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

function triggerSelectionHaptic() {
  try {
    One.Haptics?.selection();
  } catch {
    // Haptics unavailable on this platform or runtime.
  }
}

function runRowHaptic(onRowHaptic?: () => void, hapticsEnabled?: boolean) {
  if (hapticsEnabled === false) return;
  if (onRowHaptic) onRowHaptic();
  else if (hapticsEnabled) triggerSelectionHaptic();
}

export function resolveProfileLabel({
  label,
  displayLabel,
  signedIn,
  masked = false,
}: {
  label?: string;
  displayLabel?: string;
  signedIn?: boolean;
  masked?: boolean;
}): { title: string; subtitle: string; initials: string; isMasked: boolean } {
  const raw = label?.trim() ?? "";
  const display = displayLabel?.trim() || undefined;
  if (!signedIn) {
    const initialsSource = display ?? raw;
    return {
      title: display ?? "Sign in or create account",
      subtitle: "Sync your data across devices",
      initials: initialsSource ? initialsSource.slice(0, 2).toUpperCase() : "?",
      isMasked: false,
    };
  }
  const isMasked = Boolean(masked && raw && !display);
  const title = display ?? (isMasked ? maskIdentityValue(raw) : raw || "Account");
  const initialsSource = display ?? raw;
  const initials = isMasked ? "•" : initialsSource ? initialsSource.slice(0, 2).toUpperCase() : "?";
  return {
    title,
    subtitle: "Manage your account",
    initials,
    isMasked,
  };
}

export type SettingsSectionProps = {
  title?: ReactNode;
  children: ReactNode;
  divided?: boolean;
  className?: string;
};

export function SettingsSection({
  title,
  children,
  divided = false,
  className,
}: SettingsSectionProps) {
  const items = divided ? Children.toArray(children) : null;
  const body = items
    ? items.map((child, index) => (
        <Fragment key={isValidElement(child) && child.key != null ? child.key : index}>
          {index > 0 && <Separator />}
          {child}
        </Fragment>
      ))
    : children;
  const card = <Card className={cn("gap-0 overflow-hidden p-0", className)}>{body}</Card>;
  if (!title) return card;
  return (
    <section className="flex flex-col gap-2">
      <span className="px-1 text-xs font-medium text-muted-foreground">{title}</span>
      {card}
    </section>
  );
}

export type SettingsRowProps = {
  label: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  chevron?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  onHaptic?: () => void;
  hapticsEnabled?: boolean;
  className?: string;
};

export function SettingsRow({
  label,
  subtitle,
  trailing,
  chevron = false,
  disabled,
  onClick,
  onHaptic,
  hapticsEnabled,
  className,
}: SettingsRowProps) {
  const content = (
    <>
      {subtitle ? (
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium text-foreground">{label}</span>
          <span className="text-xs leading-snug break-words text-muted-foreground">{subtitle}</span>
        </div>
      ) : (
        <span className="text-sm font-medium text-foreground">{label}</span>
      )}
      {chevron ? (
        <span className="inline-flex shrink-0 items-center gap-2 text-muted-foreground">
          {trailing}
          <span aria-hidden="true" className="text-base leading-none text-muted-foreground">
            ›
          </span>
        </span>
      ) : (
        trailing
      )}
    </>
  );

  if (!onClick) {
    return (
      <div
        className={cn(
          "flex min-h-12 w-full min-w-0 items-center justify-between gap-3 px-4 py-3 text-left",
          className,
        )}
      >
        {content}
      </div>
    );
  }

  return (
    <Button
      variant="ghost"
      className={cn(
        "flex min-h-12 w-full min-w-0 items-center justify-between gap-3 rounded-none border-0 px-4 text-left whitespace-normal sm:min-h-12",
        className,
      )}
      disabled={disabled}
      onClick={() => {
        runRowHaptic(onHaptic, hapticsEnabled);
        onClick();
      }}
    >
      {content}
    </Button>
  );
}

export type ProfileCardProps = {
  label?: string;
  displayLabel?: string;
  subtitle?: string;
  signedIn?: boolean;
  maskIdentity?: boolean;
  onOpen: () => void;
  onHaptic?: () => void;
  hapticsEnabled?: boolean;
  className?: string;
};

export function ProfileCard({
  label: accountLabel,
  displayLabel,
  subtitle,
  signedIn,
  maskIdentity: shouldMaskIdentity = false,
  onOpen,
  onHaptic,
  hapticsEnabled,
  className,
}: ProfileCardProps) {
  const [reveal, setReveal] = useState(false);
  const canReveal = Boolean(
    signedIn && shouldMaskIdentity && accountLabel?.trim() && !displayLabel?.trim(),
  );
  const resolved = resolveProfileLabel({
    label: accountLabel,
    displayLabel,
    signedIn,
    masked: canReveal && !reveal,
  });
  const handleOpen = () => {
    runRowHaptic(onHaptic, hapticsEnabled);
    onOpen();
  };

  if (canReveal) {
    return (
      <Card className={cn("flex flex-row items-center gap-0 overflow-hidden p-0", className)}>
        <Button
          variant="ghost"
          aria-label={resolved.isMasked ? "Account" : resolved.title}
          className="flex min-h-[72px] min-w-0 flex-1 items-center justify-between gap-3.5 rounded-none px-4 py-3 text-left sm:min-h-[72px]"
          onClick={handleOpen}
        >
          <UserBadge
            className="flex-1"
            label={resolved.title}
            subtitle={subtitle ?? resolved.subtitle}
            initialsSource={resolved.initials}
          />
          <span aria-hidden="true" className="text-base text-muted-foreground">
            ›
          </span>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="me-1.5 h-11 w-11 shrink-0 text-muted-foreground hover:text-foreground sm:h-11 sm:w-11"
          aria-label={reveal ? "Hide account" : "Reveal account"}
          aria-pressed={reveal}
          onClick={() => {
            runRowHaptic(onHaptic, hapticsEnabled);
            setReveal((prev) => !prev);
          }}
        >
          <EyeIcon visible={reveal} />
        </Button>
      </Card>
    );
  }

  return (
    <Card className={cn("p-0", className)}>
      <Button
        variant="ghost"
        className="flex min-h-[72px] w-full items-center justify-between gap-3.5 rounded-xl px-4 py-3 text-left sm:min-h-[72px]"
        onClick={handleOpen}
      >
        <UserBadge
          className="flex-1"
          label={resolved.title}
          subtitle={subtitle ?? resolved.subtitle}
          initialsSource={resolved.initials}
        />
        <span aria-hidden="true" className="text-base text-muted-foreground">
          ›
        </span>
      </Button>
    </Card>
  );
}

export type SettingsSheetFrameProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  snapPoints?: number[];
  closeButton?: ReactNode;
  headerRight?: ReactNode;
  contentClassName?: string;
  contentStyle?: SheetContentProps["style"];
  children: ReactNode;
};

export function SettingsSheetFrame({
  open,
  onOpenChange,
  title,
  snapPoints = [0.9],
  closeButton,
  headerRight,
  contentClassName,
  contentStyle,
  children,
}: SettingsSheetFrameProps) {
  const scheme = useAppScheme();
  const hasCustomClose = closeButton !== undefined;

  return (
    <Sheet open={open} onOpenChange={onOpenChange} snapPoints={snapPoints}>
      <SheetContent
        showCloseButton={!hasCustomClose}
        style={contentStyle}
        className={cn(
          "h-[88dvh] bg-muted px-4 pt-3",
          scheme.value === "dark" ? "scheme-dark" : "scheme-light",
          contentClassName,
        )}
      >
        {hasCustomClose ? (
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex shrink-0 items-center">{closeButton}</div>
            <SheetHeader className="flex-1 items-center pr-0 text-center">
              <SheetTitle>{title}</SheetTitle>
            </SheetHeader>
            {headerRight !== undefined ? (
              <div className="flex shrink-0 items-center">{headerRight}</div>
            ) : (
              <span className="w-11 shrink-0 sm:w-9" aria-hidden="true" />
            )}
          </div>
        ) : headerRight !== undefined ? (
          <div className="flex items-center justify-between gap-2 px-1 pr-10">
            <SheetHeader className="flex-1 pr-0">
              <SheetTitle>{title}</SheetTitle>
            </SheetHeader>
            <div className="flex shrink-0 items-center">{headerRight}</div>
          </div>
        ) : (
          <SheetHeader className="px-1">
            <SheetTitle>{title}</SheetTitle>
          </SheetHeader>
        )}
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          <div className="flex flex-col gap-4 pb-6">{children}</div>
        </Scroll>
      </SheetContent>
    </Sheet>
  );
}

function PurchasesSection({
  billingEnabled,
  onRowHaptic,
  hapticsEnabled,
}: {
  billingEnabled?: boolean;
  onRowHaptic?: () => void;
  hapticsEnabled?: boolean;
}) {
  const purchases = usePurchases(billingEnabled);
  if (!purchases.enabled) return null;
  return (
    <SettingsSection>
      <SettingsRow
        label="Subscription"
        disabled={purchases.pending}
        onHaptic={onRowHaptic}
        hapticsEnabled={hapticsEnabled}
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
        onHaptic={onRowHaptic}
        hapticsEnabled={hapticsEnabled}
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
    </SettingsSection>
  );
}

function AnalyticsPrivacySection() {
  const { enabled } = useAnalyticsOptOut();
  if (!enabled) return null;
  return (
    <SettingsSection title="Privacy">
      <AnalyticsPrivacyRow />
    </SettingsSection>
  );
}

export type SettingsSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountLabel?: string;
  accountDisplayLabel?: string;
  api?: AccountApi;
  feedback?: FeedbackApi;
  site?: string;
  signedIn?: boolean;
  /** When true, full payments live in AccountPanel/PaymentsPanel instead of the legacy iOS billing section. */
  paymentsEnabled?: boolean;
  billingEnabled?: boolean;
  onOpenLogin?: () => void;
  title?: string;
  snapPoints?: number[];
  contentClassName?: string;
  contentStyle?: SheetContentProps["style"];
  closeButton?: ReactNode;
  headerRight?: ReactNode;
  maskIdentity?: boolean;
  hapticsEnabled?: boolean;
  onRowHaptic?: () => void;
  beforeAccountSlot?: ReactNode;
  plansSection?: ReactNode;
  extraSections?: ReactNode;
  appearanceSection?: ReactNode;
  appearanceRows?: ReactNode;
  feedbackSlot?: ReactNode;
  footerSlot?: ReactNode;
  deleteAccount?: DeleteAccountMutation;
  confirmDelete?: "inline" | "dialog";
  deleteTitle?: string;
  deleteDescription?: ReactNode;
};

export function SettingsSheet({
  open,
  onOpenChange,
  api,
  accountLabel,
  accountDisplayLabel,
  feedback,
  site,
  signedIn,
  paymentsEnabled = false,
  billingEnabled,
  onOpenLogin,
  title = "Settings",
  snapPoints,
  contentClassName,
  contentStyle,
  closeButton,
  headerRight,
  maskIdentity = false,
  hapticsEnabled,
  onRowHaptic,
  beforeAccountSlot,
  plansSection,
  extraSections,
  appearanceSection,
  appearanceRows,
  feedbackSlot,
  footerSlot,
  deleteAccount,
  confirmDelete,
  deleteTitle,
  deleteDescription,
}: SettingsSheetProps) {
  const scheme = useAppScheme();
  const versionText = useAppVersion();
  const legal = useExternalLegal(site);
  const authConfig = useAuthClientConfig();
  const [reporting, setReporting] = useState(false);
  const [copiedVersion, setCopiedVersion] = useState(false);
  const showLegacyPurchases =
    open && (billingEnabled ?? authConfig.billingEnabled) && !paymentsEnabled;

  useEffect(() => {
    if (!open) {
      setReporting(false);
      setCopiedVersion(false);
    }
  }, [open]);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setReporting(false);
      setCopiedVersion(false);
    }
    onOpenChange(next);
  };

  const defaultFeedbackRow = feedback ? (
    <SettingsRow
      label="Report bug or feedback"
      trailing={
        <span aria-hidden="true" className="text-muted-foreground">
          ›
        </span>
      }
      onHaptic={onRowHaptic}
      hapticsEnabled={hapticsEnabled}
      onClick={() => setReporting(true)}
    />
  ) : null;

  return (
    <SettingsSheetFrame
      open={open}
      onOpenChange={handleOpenChange}
      title={reporting ? "Report a bug or feedback" : title}
      snapPoints={snapPoints}
      closeButton={closeButton}
      headerRight={headerRight}
      contentClassName={contentClassName}
      contentStyle={contentStyle}
    >
      {reporting && feedback ? (
        <Card className="p-4">
          <FeedbackForm api={feedback} onClose={() => setReporting(false)} />
        </Card>
      ) : (
        <>
          {legal.error && <AlertBanner>{legal.error}</AlertBanner>}
          {beforeAccountSlot}
          {api && onOpenLogin && (
            <ProfileCard
              label={accountLabel}
              displayLabel={accountDisplayLabel}
              signedIn={signedIn}
              maskIdentity={maskIdentity}
              onHaptic={onRowHaptic}
              hapticsEnabled={hapticsEnabled}
              onOpen={() => {
                handleOpenChange(false);
                setTimeout(onOpenLogin, 120);
              }}
            />
          )}
          {plansSection !== undefined
            ? plansSection
            : showLegacyPurchases && (
                <PurchasesSection
                  billingEnabled={billingEnabled}
                  onRowHaptic={onRowHaptic}
                  hapticsEnabled={hapticsEnabled}
                />
              )}
          {extraSections}
          {appearanceSection !== undefined ? (
            <>
              {appearanceSection}
              {feedbackSlot !== undefined ? (
                feedbackSlot
              ) : defaultFeedbackRow ? (
                <SettingsSection>{defaultFeedbackRow}</SettingsSection>
              ) : null}
            </>
          ) : (
            <SettingsSection>
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="flex min-h-12 w-full cursor-pointer items-center justify-between border-0 bg-transparent px-4 text-left text-sm font-medium text-foreground hover:bg-accent"
                  aria-label={`Appearance, ${APPEARANCE_LABELS[scheme.setting]}`}
                >
                  <span>Appearance</span>
                  <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                    <span>{APPEARANCE_LABELS[scheme.setting]}</span>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M5 6.25 8 3.25l3 3M5 9.75l3 3 3-3"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    value={scheme.setting}
                    onValueChange={(v) => {
                      if (v === "system" || v === "light" || v === "dark") {
                        runRowHaptic(onRowHaptic, hapticsEnabled);
                        scheme.set(v);
                      }
                    }}
                  >
                    <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              {appearanceRows ? (
                <>
                  <Separator />
                  {appearanceRows}
                </>
              ) : null}
              {feedbackSlot !== undefined ? (
                feedbackSlot ? (
                  <>
                    <Separator />
                    {feedbackSlot}
                  </>
                ) : null
              ) : defaultFeedbackRow ? (
                <>
                  <Separator />
                  {defaultFeedbackRow}
                </>
              ) : null}
            </SettingsSection>
          )}
          <AnalyticsPrivacySection />
          <SettingsSection>
            {legal.canOpen && (
              <>
                <SettingsRow
                  label="Privacy Policy"
                  trailing={
                    <span aria-hidden="true" className="text-muted-foreground">
                      ↗
                    </span>
                  }
                  onHaptic={onRowHaptic}
                  hapticsEnabled={hapticsEnabled}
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
                  onHaptic={onRowHaptic}
                  hapticsEnabled={hapticsEnabled}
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
              onHaptic={onRowHaptic}
              hapticsEnabled={hapticsEnabled}
              onClick={() =>
                void One.Clipboard.setString(versionText)
                  .then((ok) => {
                    if (ok) setCopiedVersion(true);
                  })
                  .catch(() => {})
              }
            />
          </SettingsSection>
          {api && signedIn && open && (
            <AccountActions
              api={api}
              deleteAccount={deleteAccount}
              confirmDelete={confirmDelete}
              deleteTitle={deleteTitle}
              deleteDescription={deleteDescription}
              onSignedOut={() => handleOpenChange(false)}
            />
          )}
          {footerSlot}
        </>
      )}
    </SettingsSheetFrame>
  );
}
