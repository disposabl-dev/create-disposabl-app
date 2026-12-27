import type { ComponentType, ReactNode } from "react";
import { Avatar, AvatarFallback } from "./avatar";
import { Button } from "./button";
import { cn } from "./utils";

export function OverlayCloseButton({
  as: Close,
}: {
  as: ComponentType<{ "aria-label"?: string; className?: string; children?: ReactNode }>;
}) {
  return (
    <Close
      aria-label="Close"
      className="absolute top-2 right-2 grid h-11 w-11 cursor-pointer place-items-center rounded-full border-0 bg-transparent text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M3.5 3.5l9 9m0-9-9 9"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    </Close>
  );
}

export function AlertBanner({
  children,
  tone = "destructive",
  className,
}: {
  children: ReactNode;
  tone?: "destructive" | "status";
  className?: string;
}) {
  const isError = tone === "destructive";
  return (
    <p
      role={isError ? "alert" : "status"}
      className={cn(
        "m-0 rounded-lg border px-3 py-2 text-xs leading-relaxed",
        isError
          ? "border-destructive/25 bg-destructive/10 text-destructive"
          : "border-border bg-muted text-foreground",
        className,
      )}
    >
      {children}
    </p>
  );
}

export function UserBadge({
  label,
  subtitle,
  initialsSource,
  inline = false,
  className,
}: {
  label: string;
  subtitle?: string;
  initialsSource?: string;
  inline?: boolean;
  className?: string;
}) {
  if (inline) {
    return (
      <div
        className={cn(
          "flex items-center justify-center gap-1.5 text-xs text-muted-foreground",
          className,
        )}
      >
        {subtitle && <span>{subtitle}</span>}
        <span className="font-medium text-foreground">{label}</span>
      </div>
    );
  }
  const initials =
    (initialsSource ?? label) ? (initialsSource ?? label).slice(0, 2).toUpperCase() : "?";
  return (
    <div className={cn("flex min-w-0 items-center gap-3", className)}>
      <Avatar>
        <AvatarFallback className="bg-primary font-semibold text-primary-foreground">
          {initials}
        </AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-semibold text-foreground">{label}</span>
        {subtitle && <span className="text-xs text-muted-foreground">{subtitle}</span>}
      </div>
    </div>
  );
}

export function LegalLinks({
  prefix,
  onOpenPrivacy,
  onOpenTerms,
  disabled,
  error,
  termsFirst = false,
  compact = false,
  className,
}: {
  prefix?: ReactNode;
  onOpenPrivacy?: () => void;
  onOpenTerms?: () => void;
  disabled?: boolean;
  error?: string;
  termsFirst?: boolean;
  compact?: boolean;
  className?: string;
}) {
  if (onOpenPrivacy && onOpenTerms) {
    const btnClass = compact
      ? "min-h-11 px-1 text-[11px] text-muted-foreground"
      : "min-h-11 px-1.5 text-xs";
    const privacyBtn = (
      <Button
        variant="link"
        size="sm"
        className={btnClass}
        disabled={disabled}
        onClick={onOpenPrivacy}
      >
        Privacy Policy
      </Button>
    );
    const termsBtn = (
      <Button
        variant="link"
        size="sm"
        className={btnClass}
        disabled={disabled}
        onClick={onOpenTerms}
      >
        Terms of Use
      </Button>
    );
    return (
      <div
        className={cn(
          "flex flex-col items-center gap-1 text-center text-muted-foreground",
          compact ? "text-[11px]" : "pt-1 text-xs",
          className,
        )}
      >
        {error && (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )}
        {prefix && <span>{prefix}</span>}
        <div
          className={cn(
            "flex flex-wrap items-center justify-center",
            compact ? "gap-2" : "gap-1.5",
          )}
        >
          {termsFirst ? termsBtn : privacyBtn}
          {compact ? <span aria-hidden="true">·</span> : <span>and</span>}
          {termsFirst ? privacyBtn : termsBtn}
        </div>
      </div>
    );
  }
  const linkClass = "text-foreground underline underline-offset-2";
  return (
    <p className={cn("m-0 text-center text-xs leading-relaxed text-muted-foreground", className)}>
      {prefix ?? "By continuing, you agree to our "}
      <a href="/legal/privacy" target="_blank" rel="noreferrer" className={linkClass}>
        Privacy Policy
      </a>
      {" and "}
      <a href="/legal/terms-of-use" target="_blank" rel="noreferrer" className={linkClass}>
        Terms of Use
      </a>
      {prefix ? "" : "."}
    </p>
  );
}
