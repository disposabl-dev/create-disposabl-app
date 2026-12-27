import { DEFAULT_MIN_PASSWORD_LENGTH } from "@convex-dev/auth/methods/username-password";
import { ConvexReactClient } from "convex/react";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { ApiFromModules, FunctionReference } from "convex/server";
import type { setupAuth, setupEmailPasswordAuth } from "../../server/auth/setup";
import type { desktopAuth } from "../../server/auth/desktop";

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
  const url = process.env.VITE_CONVEX_URL,
    [client] = useState(() =>
      url ? new ConvexReactClient(url, { initialAuthTokenReuse: true }) : null,
    ),
    mounted = useRef(false);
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

type AuthErr = {
  error: string;
  retryAfterMs?: number;
  minimumLength?: number;
  maximumLength?: number;
};
const AUTH_ERRORS: Record<string, string | ((e: AuthErr) => string)> = {
  USERNAME_TAKEN: "That username is taken. Try another one.",
  USERNAME_TOO_SHORT: "Enter a username.",
  USERNAME_TOO_LONG: "Choose a shorter username.",
  USERNAME_HAS_INVALID_CHARACTERS: "Check your username for spaces or special characters.",
  USERNAME_HAS_SURROUNDING_WHITESPACE: "Check your username for spaces or special characters.",
  PASSWORD_TOO_SHORT: (e) => `Use at least ${e.minimumLength} characters.`,
  PASSWORD_TOO_LONG: (e) => `Use at most ${e.maximumLength} characters.`,
  PASSWORD_HAS_SURROUNDING_WHITESPACE: "Remove spaces at the start or end of the password.",
  PASSWORD_TOO_COMMON: "This password is too common. Choose a less predictable one.",
  RATE_LIMITED: (e) =>
    `Too many attempts. Try again in ${Math.ceil((e.retryAfterMs ?? 1000) / 1000)} seconds.`,
  NOT_LOGGED_IN: "Your session has ended. Sign in again.",
  INVALID_CREDENTIALS: "Incorrect current password.",
};
export const formatAuthError = (error: AuthErr): string => {
  const entry = AUTH_ERRORS[error.error];
  return typeof entry === "function"
    ? entry(error)
    : (entry ?? "Check your username and password and try again.");
};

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
    if (m?.[1])
      try {
        return decodeURIComponent(m[1]).trim();
      } catch {
        return m[1].trim();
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
        .filter(Boolean),
      flow = parts[0] === "auth" ? parts[1] : parts[0],
      code = parsed.searchParams.get("code")?.trim();
    return flow && VALID_EMAIL_FLOWS.has(flow) && code
      ? { flow: flow as EmailFlowKind, code }
      : null;
  } catch {
    return null;
  }
}
