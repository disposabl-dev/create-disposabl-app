import { DEFAULT_MIN_PASSWORD_LENGTH } from "@convex-dev/auth/methods/username-password";
import { ConvexReactClient } from "convex/react";
import type { ApiFromModules, FunctionReference } from "convex/server";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { desktopAuth } from "../../server/auth/desktop";
import type { setupAuth, setupEmailPasswordAuth } from "../../server/auth/setup";

export { DEFAULT_MIN_PASSWORD_LENGTH };

type Cancel = (close: () => void) => void;
export const CancelAction = createContext<RefObject<Cancel | undefined> | null>(null);
export function useDialogClose(close: () => void) {
  const action = useRef<Cancel | undefined>(undefined);
  return { action, dismiss: () => (action.current ? action.current(close) : close()) };
}
export function useCancel(cancel?: Cancel) {
  const action = useContext(CancelAction);
  useLayoutEffect(() => {
    if (!action || !cancel) return;
    action.current = cancel;
    return () => {
      action.current = undefined;
    };
  }, [action, cancel]);
}
export function useAppClient() {
  const url = process.env.VITE_CONVEX_URL;
  const [client] = useState(() =>
    url ? new ConvexReactClient(url, { initialAuthTokenReuse: true }) : null,
  );
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current) void client?.close();
      });
    };
  }, [client]);
  return client;
}

export type AuthUserError = {
  error: string;
  retryAfterMs?: number;
  minimumLength?: number;
  maximumLength?: number;
};

const AUTH_ERRORS: Record<string, string | ((e: AuthUserError) => string)> = {
  USERNAME_TAKEN: "That username is taken. Try another one.",
  USERNAME_TOO_SHORT: "Enter a username.",
  USERNAME_TOO_LONG: "Choose a shorter username.",
  USERNAME_HAS_INVALID_CHARACTERS: "Check your username for spaces or special characters.",
  USERNAME_HAS_SURROUNDING_WHITESPACE: "Check your username for spaces or special characters.",
  INVALID_EMAIL: "Enter a valid email address.",
  EMAIL_TAKEN: "An account with that email already exists. Try signing in instead.",
  EMAIL_NOT_FOUND: "No account found with that email address.",
  INVALID_CHALLENGE: "This link has expired or was already used. Request a new one.",
  INCORRECT_CODE:
    "This verification code is invalid or out of date. Open the newest email we sent.",
  MISSING_SECRET: "Open this link in the same browser or app where you started.",
  WRONG_USER: "Sign in to the account that started this request and open the link again.",
  PASSWORD_TOO_SHORT: (e) =>
    `Use at least ${e.minimumLength ?? DEFAULT_MIN_PASSWORD_LENGTH} characters.`,
  PASSWORD_TOO_LONG: (e) => `Use at most ${e.maximumLength ?? 128} characters.`,
  PASSWORD_HAS_SURROUNDING_WHITESPACE: "Remove spaces at the start or end of the password.",
  PASSWORD_TOO_COMMON: "This password is too common. Choose a less predictable one.",
  RATE_LIMITED: (e) =>
    `Too many attempts. Try again in ${Math.ceil((e.retryAfterMs ?? 1000) / 1000)} seconds.`,
  NOT_LOGGED_IN: "Your session has ended. Sign in again.",
  INVALID_CREDENTIALS: "Incorrect current password.",
  OTHER_ERROR: "Something went wrong. Please try again.",
};

const EMAIL_FALLBACK_ERROR = "Check your email and password and try again.";

export const formatAuthError = (
  error: AuthUserError,
  fallback = "Check your username and password and try again.",
): string => {
  const entry = AUTH_ERRORS[error.error];
  return typeof entry === "function" ? entry(error) : (entry ?? fallback);
};

export const emailAuthErrorMessage = (error: AuthUserError): string =>
  error.error === "USER_NOT_FOUND"
    ? "No account found with that email address."
    : formatAuthError(error, EMAIL_FALLBACK_ERROR);

export function maskIdentity(value: string): string {
  const s = value.trim();
  const at = s.indexOf("@");
  return at > 1 ? `${s[0]}••••${s.slice(at)}` : s.length > 3 ? `${s.slice(0, 2)}••••` : "••••";
}

export type AuthClientConfig = {
  authenticationEnabled: boolean;
  billingEnabled: boolean;
  mobileCallback: string;
};
export const DEFAULT_AUTH_CLIENT_CONFIG: AuthClientConfig = {
  authenticationEnabled: true,
  billingEnabled: false,
  mobileCallback: "",
};
export const AuthClientConfigContext = createContext<AuthClientConfig>(DEFAULT_AUTH_CLIENT_CONFIG);
export const useAuthClientConfig = (): AuthClientConfig => useContext(AuthClientConfigContext);
export type DeleteAccountMutation = FunctionReference<
  "mutation",
  "public",
  Record<string, never>,
  unknown
>;
export const AccountDeletionContext = createContext<DeleteAccountMutation | null>(null);
export const useDeleteAccountMutation = (): DeleteAccountMutation | null =>
  useContext(AccountDeletionContext);
export const ConvexAvailableContext = createContext(false);
export const useConvexAvailable = (): boolean => useContext(ConvexAvailableContext);

export type AuthApi = ApiFromModules<{
  auth: ReturnType<typeof setupAuth> & ReturnType<typeof desktopAuth>;
}>["auth"];
export type EmailAuthApi = ApiFromModules<{
  auth: ReturnType<typeof setupEmailPasswordAuth> & ReturnType<typeof desktopAuth>;
}>["auth"];

export type AccountInfo = {
  label: string;
  username?: string | null;
  email?: string | null;
  hasPassword?: boolean;
};

export type ChangePasswordResult = { success: true } | { success: false; userError: AuthUserError };

export type AccountApi = {
  account: FunctionReference<"query", "public", Record<string, never>, AccountInfo | null>;
  changePassword: FunctionReference<
    "mutation",
    "public",
    {
      currentPassword: string;
      newPassword: string;
      signOutOtherSessions?: boolean;
    },
    ChangePasswordResult
  >;
};

export type SocialAuthApi = Pick<
  AuthApi,
  | "providers"
  | "startSignInWithGoogle"
  | "completeSignInWithGoogle"
  | "startSignInWithApple"
  | "completeSignInWithApple"
>;

export type DesktopAuthApi = Pick<
  AuthApi,
  "startDesktop" | "desktopStatus" | "approveDesktop" | "takeDesktop" | "refreshSession"
>;

export type DesktopApprovalApi = Pick<AuthApi, "desktopStatus" | "approveDesktop"> &
  Pick<AccountApi, "account">;

export type BaseAuthApi = AccountApi &
  SocialAuthApi &
  DesktopAuthApi &
  Pick<AuthApi, "signOut" | "isAuthenticated">;

export type Mode = "sign-in" | "sign-up" | "forgot-password";
export type EmailFlowKind = "validate-email" | "reset-password" | "confirm-email-change";
export type Provider = "google" | "apple";
export type Social = {
  google: boolean;
  apple: boolean;
  signIn: (provider: Provider) => Promise<void>;
  error?: string;
};

const VALID_EMAIL_FLOWS = new Set<string>([
  "validate-email",
  "reset-password",
  "confirm-email-change",
]);
export function extractEmailCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.includes("://") && !trimmed.includes("?"))) return trimmed;
  try {
    return (
      new URL(trimmed.startsWith("?") ? `https://example.invalid/${trimmed}` : trimmed).searchParams
        .get("code")
        ?.trim() || trimmed
    );
  } catch {
    const m = trimmed.match(/[?&]code=([^&#]+)/);
    if (m?.[1]) {
      try {
        return decodeURIComponent(m[1]).trim();
      } catch {
        return m[1].trim();
      }
    }
    return trimmed;
  }
}
export const mobileAuthDeepLink = (flow: EmailFlowKind, code: string, scheme: string): string =>
  `${scheme.toLowerCase()}://auth/${flow}?code=${encodeURIComponent(code.trim())}`;
export function parseMobileAuthDeepLink(
  rawUrl: string,
  scheme: string,
): { flow: EmailFlowKind; code: string } | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol.toLowerCase() !== scheme.toLowerCase() + ":") return null;
    const parts = `${parsed.hostname}${parsed.pathname}`
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean);
    const flow = parts[0] === "auth" ? parts[1] : parts[0];
    const code = parsed.searchParams.get("code")?.trim();
    return flow && VALID_EMAIL_FLOWS.has(flow) && code
      ? { flow: flow as EmailFlowKind, code }
      : null;
  } catch {
    return null;
  }
}
