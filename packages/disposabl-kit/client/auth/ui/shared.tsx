import { useReducedMotion } from "one";
import { useId, useState, type ReactNode } from "react";
import { Button, cn, Field, FieldLabel, FormSubmit, Input, Separator, Spinner } from "../../ui";
import { DEFAULT_MIN_PASSWORD_LENGTH, maskIdentity, type Provider, type Social } from "../client";

export { maskIdentity };

export const GoogleIcon = () => (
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
);

export const AppleIcon = () => (
  <svg width="16" height="16" viewBox="18 15 20 21" aria-hidden="true">
    <path
      fill="currentColor"
      d="M28.2226562,20.3846154 C29.0546875,20.3846154 30.0976562,19.8048315 30.71875,19.0317864 C31.28125,18.3312142 31.6914062,17.352829 31.6914062,16.3744437 C31.6914062,16.2415766 31.6796875,16.1087095 31.65625,16 C30.7304687,16.0362365 29.6171875,16.640178 28.9492187,17.4494596 C28.421875,18.06548 27.9414062,19.0317864 27.9414062,20.0222505 C27.9414062,20.1671964 27.9648438,20.3121424 27.9765625,20.3604577 C28.0351562,20.3725366 28.1289062,20.3846154 28.2226562,20.3846154 Z M25.2929688,35 C26.4296875,35 26.9335938,34.214876 28.3515625,34.214876 C29.7929688,34.214876 30.109375,34.9758423 31.375,34.9758423 C32.6171875,34.9758423 33.4492188,33.792117 34.234375,32.6325493 C35.1132812,31.3038779 35.4765625,29.9993643 35.5,29.9389701 C35.4179688,29.9148125 33.0390625,28.9122695 33.0390625,26.0979021 C33.0390625,23.6579784 34.9140625,22.5588048 35.0195312,22.474253 C33.7773438,20.6382708 31.890625,20.5899555 31.375,20.5899555 C29.9804688,20.5899555 28.84375,21.4596313 28.1289062,21.4596313 C27.3554688,21.4596313 26.3359375,20.6382708 25.1289062,20.6382708 C22.8320312,20.6382708 20.5,22.5950413 20.5,26.2911634 C20.5,28.5861411 21.3671875,31.013986 22.4335938,32.5842339 C23.3476562,33.9129053 24.1445312,35 25.2929688,35 Z"
    />
  </svg>
);

export const EyeIcon = ({ visible }: { visible: boolean }) => (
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
);

export const AuthOutlineButton = ({
  disabled,
  onClick,
  className,
  children,
}: {
  disabled?: boolean;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) => (
  <Button
    variant="outline"
    size="lg"
    className={cn("w-full", className)}
    disabled={disabled}
    onClick={onClick}
  >
    {children}
  </Button>
);

export const AuthLinkButton = ({
  disabled,
  onClick,
  choice,
  children,
}: {
  disabled?: boolean;
  onClick: () => void;
  choice?: string;
  children: ReactNode;
}) => (
  <div className="flex items-center justify-center">
    <Button variant="link" size="sm" data-choice={choice} disabled={disabled} onClick={onClick}>
      {children}
    </Button>
  </div>
);

export function AuthSubmitButton({
  ready,
  pending,
  busyLabel,
  className = "relative w-full",
  children,
}: {
  ready: boolean;
  pending: boolean;
  busyLabel: string;
  className?: string;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  return (
    <FormSubmit size="lg" className={className} disabled={!ready} aria-busy={pending}>
      <span>{children}</span>
      {pending && !reduced && (
        <span className="absolute right-3.5">
          <Spinner className="text-current" aria-label={busyLabel} />
        </span>
      )}
    </FormSubmit>
  );
}

export function SocialButtons({
  social,
  disabled,
  onSignIn,
}: {
  social?: Social;
  disabled?: boolean;
  onSignIn: (provider: Provider) => void;
}) {
  if (!social?.google && !social?.apple) return null;
  return (
    <div className="flex flex-col gap-2.5">
      {social.google && (
        <AuthOutlineButton disabled={disabled} onClick={() => onSignIn("google")}>
          <GoogleIcon />
          Continue with Google
        </AuthOutlineButton>
      )}
      {social.apple && (
        <AuthOutlineButton disabled={disabled} onClick={() => onSignIn("apple")}>
          <AppleIcon />
          Continue with Apple
        </AuthOutlineButton>
      )}
      <div className="my-1 flex items-center gap-3 text-xs text-muted-foreground">
        <Separator className="flex-1" />
        <span>or</span>
        <Separator className="flex-1" />
      </div>
    </div>
  );
}

export function PasswordField({
  name,
  value,
  onChange,
  disabled,
  signup,
  onForgot,
  minPasswordLength = DEFAULT_MIN_PASSWORD_LENGTH,
}: {
  name: "password" | "current-password" | "new-password";
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  signup?: boolean;
  onForgot?: () => void;
  minPasswordLength?: number;
}) {
  const [visible, setVisible] = useState(false);
  const hintId = useId();
  const label =
    name === "password"
      ? "Password"
      : name === "new-password"
        ? "New password"
        : "Current password";
  const isNew = signup || name === "new-password";

  return (
    <Field name={name}>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel>{label}</FieldLabel>
        {onForgot && !isNew ? (
          <Button
            variant="link"
            size="sm"
            className="min-h-11 px-1 text-xs font-normal text-muted-foreground hover:text-foreground sm:h-auto sm:min-h-0 sm:px-0 sm:py-0"
            disabled={disabled}
            onClick={onForgot}
          >
            Forgot password?
          </Button>
        ) : name !== "current-password" && isNew ? (
          <span id={hintId} className="text-xs text-muted-foreground">
            At least {minPasswordLength} characters
          </span>
        ) : null}
      </div>
      <div className="relative flex items-center">
        <Input
          type={visible ? "text" : "password"}
          className="min-h-11 pr-11"
          aria-describedby={isNew ? hintId : undefined}
          autoComplete={isNew ? "new-password" : "current-password"}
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
          className="absolute right-0 text-muted-foreground hover:bg-transparent hover:text-foreground sm:right-0.5"
          aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}
          disabled={disabled}
          onClick={() => setVisible((prev) => !prev)}
        >
          <EyeIcon visible={visible} />
        </Button>
      </div>
    </Field>
  );
}

export const LoadingBox = ({ label }: { label: string }) => (
  <div className="flex justify-center py-8" role="status" aria-busy="true">
    <Spinner aria-label={label} />
  </div>
);
