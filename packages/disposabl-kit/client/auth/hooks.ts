import { useAuthActions } from "@convex-dev/auth/react";
import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { One } from "one";
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_MIN_PASSWORD_LENGTH,
  formatAuthError,
  useAuthClientConfig,
  useCancel,
  useDeleteAccountMutation,
  type AccountApi,
  type AuthApi,
  type DeleteAccountMutation,
  type DesktopAuthApi,
  type Mode,
  type Provider,
  type Social,
  type SocialAuthApi,
} from "./client";
import { deviceKeys, openSession } from "./transfer";

export { useAppScheme, type ResolvedScheme, type SchemeSetting } from "./scheme";
export type ProvidersConfig = FunctionReturnType<AuthApi["providers"]>;
export type CredentialsSubmit = (username: string, password: string) => Promise<string | undefined>;

function useAsync() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const run = async <T>(fn: () => Promise<T>, fallbackError: string): Promise<T | undefined> => {
    setError(undefined);
    setPending(true);
    try {
      return await fn();
    } catch {
      setError(fallbackError);
      return undefined;
    } finally {
      setPending(false);
    }
  };
  return { pending, setPending, error, setError, run };
}

export function useAuthAction() {
  const { pending, error, setError, run: runAsync } = useAsync();
  const run = async (action: () => Promise<string | void>, fallback: string): Promise<boolean> => {
    const outcome = await runAsync(async () => {
      const failure = await action();
      if (failure) {
        setError(failure);
        return false;
      }
      return true;
    }, fallback);
    return outcome === true;
  };
  return { pending, error, setError, run };
}

export function usePasswordSubmit(api: AuthApi, mode: Mode): CredentialsSubmit {
  const { setSession } = useAuthActions(),
    signIn = useMutation(api.signInWithUsernamePassword),
    signUp = useMutation(api.signUpWithUsernamePassword);
  return async (username, password) => {
    const result = await (mode === "sign-up" ? signUp : signIn)({ username, password });
    if (result.status === "error") return formatAuthError(result.userError);
    await setSession(result.tokens);
  };
}

export function useCredentialsForm({
  mode,
  onSubmit,
  waiting,
  unavailable,
}: {
  mode: Mode;
  onSubmit?: CredentialsSubmit;
  waiting?: boolean;
  unavailable?: string;
}) {
  const [username, setUsername] = useState(""),
    [password, setPassword] = useState("");
  const { pending, error, setError, run } = useAsync();
  const isSignUp = mode === "sign-up",
    inputsDisabled = !onSubmit || pending || !!unavailable,
    actionsDisabled = inputsDisabled || !!waiting;
  const ready =
    !actionsDisabled &&
    !!username.trim() &&
    [...password].length >= (isSignUp ? DEFAULT_MIN_PASSWORD_LENGTH : 1);
  async function runAction(action: () => Promise<string | void>) {
    if (actionsDisabled) return;
    const failure = await run(action, "Couldn’t sign in. Please try again.");
    if (typeof failure === "string" && failure) setError(failure);
  }
  return {
    username,
    setUsername,
    password,
    setPassword,
    pending,
    error,
    setError,
    isSignUp,
    inputsDisabled,
    actionsDisabled,
    ready,
    minPasswordLength: DEFAULT_MIN_PASSWORD_LENGTH,
    runAction,
    submit: async () => {
      if (ready && onSubmit) await runAction(() => onSubmit(username, password));
    },
    resetForModeSwitch: () => {
      setPassword("");
      setError(undefined);
    },
  };
}

export function useDeleteAccount(deleteAccountMutation?: DeleteAccountMutation) {
  const defaultMutation = useDeleteAccountMutation(),
    mutationRef = deleteAccountMutation ?? defaultMutation,
    convex = useConvex(),
    { signOut } = useAuthActions();
  const [confirming, setConfirming] = useState(false),
    { pending, error, setError, run } = useAsync(),
    available = !!mutationRef;
  return {
    available,
    confirming,
    pending,
    error,
    start: () => {
      if (available && !pending) {
        setError(undefined);
        setConfirming(true);
      }
    },
    cancel: () => {
      if (!pending) {
        setError(undefined);
        setConfirming(false);
      }
    },
    confirm: async (onDone?: () => void): Promise<boolean> => {
      if (!mutationRef || pending) return false;
      const ok =
        (await run(async () => {
          await convex.mutation(mutationRef, {});
          await signOut().catch(() => {});
          setConfirming(false);
          onDone?.();
          return true;
        }, "Couldn’t delete your account. Try again.")) ?? false;
      if (!ok && (One.platform === "ios" || One.platform === "android")) {
        setConfirming(false);
      }
      return ok;
    },
  };
}

export function useAccount(api: AccountApi, options?: { deleteAccount?: DeleteAccountMutation }) {
  const account = useQuery(api.account),
    { signOut } = useAuthActions(),
    changePasswordMutation = useMutation(api.changePassword);
  const deletion = useDeleteAccount(options?.deleteAccount);
  const [changingPassword, setChangingPassword] = useState(false),
    [currentPassword, setCurrentPassword] = useState(""),
    [newPassword, setNewPassword] = useState(""),
    [changed, setChanged] = useState(false);
  const { pending, setPending, error, setError, run } = useAsync();
  const busy = pending || deletion.pending,
    canSavePassword =
      !busy && !!currentPassword && [...newPassword].length >= DEFAULT_MIN_PASSWORD_LENGTH;
  const cancelPasswordChange = () => {
    setCurrentPassword("");
    setNewPassword("");
    setError(undefined);
    setChangingPassword(false);
  };

  return {
    account,
    changingPassword,
    currentPassword,
    setCurrentPassword,
    newPassword,
    setNewPassword,
    pending: busy,
    error: error ?? deletion.error,
    changed,
    canSavePassword,
    minPasswordLength: DEFAULT_MIN_PASSWORD_LENGTH,
    startPasswordChange: () => {
      if (!busy) {
        deletion.cancel();
        setError(undefined);
        setChanged(false);
        setChangingPassword(true);
      }
    },
    cancelPasswordChange,
    signOut: async (onDone?: () => void) => {
      if (busy) return;
      setPending(true);
      setError(undefined);
      try {
        await signOut();
        onDone?.();
      } catch {
        setError("Couldn’t sign out. Try again.");
        setPending(false);
      }
    },
    savePassword: async () => {
      if (!canSavePassword) return;
      await run(async () => {
        const res = await changePasswordMutation({
          currentPassword,
          newPassword,
          signOutOtherSessions: true,
        });
        if (res.success) {
          cancelPasswordChange();
          setChanged(true);
        } else setError(formatAuthError(res.userError));
      }, "Couldn’t update your password. Try again.");
    },
    canDeleteAccount: deletion.available,
    confirmingDelete: deletion.confirming,
    deletingAccount: deletion.pending,
    deleteAccountError: deletion.error,
    startDeleteAccount: () => {
      if (!busy && deletion.available) {
        cancelPasswordChange();
        setChanged(false);
        deletion.start();
      }
    },
    cancelDeleteAccount: deletion.cancel,
    deleteAccount: deletion.confirm,
  };
}

export function useMobileSocialAuth(
  api: SocialAuthApi,
  config?: ProvidersConfig,
  mobileCallbackOverride?: string,
): Social {
  const { mobileCallback: defaultMobileCallback } = useAuthClientConfig(),
    mobileCallback = mobileCallbackOverride ?? defaultMobileCallback;
  const startGoogle = useMutation(api.startSignInWithGoogle),
    startApple = useMutation(api.startSignInWithApple);
  const finishGoogle = useMutation(api.completeSignInWithGoogle),
    finishApple = useMutation(api.completeSignInWithApple);
  const { setSession } = useAuthActions(),
    supported = typeof One.Browser?.openAuthSession === "function" && !!mobileCallback;

  async function signIn(provider: Provider) {
    if (!config?.[provider] || !supported) return;
    const { redirect, state } = await (provider === "google" ? startGoogle : startApple)({
      redirectTo: config.mobileReturn,
    });
    const result = await One.Browser.openAuthSession(redirect, mobileCallback);
    if (result.type !== "success") return;
    if (result.url.split("?")[0] !== mobileCallback) throw new Error("Invalid callback");
    const params = new URL(result.url).searchParams;
    if (params.get("error") === "cancelled") return;
    const code = params.get("code");
    if (!code) throw new Error("Sign-in failed");
    const response = await (provider === "google" ? finishGoogle : finishApple)({ state, code });
    if (response.status !== "complete") throw new Error("Sign-in expired");
    await setSession(response.tokens);
  }
  return { google: supported && !!config?.google, apple: supported && !!config?.apple, signIn };
}

type DesktopRequest = FunctionReturnType<AuthApi["startDesktop"]> & {
  privateKey: CryptoKey;
  url: string;
};

export function useDesktopSignIn({
  api,
  loading,
  config,
}: {
  api: DesktopAuthApi;
  loading: boolean;
  config?: ProvidersConfig;
}) {
  const start = useMutation(api.startDesktop),
    take = useMutation(api.takeDesktop),
    refresh = useMutation(api.refreshSession);
  const { setSession } = useAuthActions(),
    [request, setRequest] = useState<DesktopRequest>(),
    [copied, setCopied] = useState(false);
  const { pending, setPending, error, setError, run } = useAsync();
  const status = useQuery(api.desktopStatus, request ? { request: request.id } : "skip");
  const claiming = useRef(false),
    cancelled = useRef(false);
  const cancel = ({ id, proof }: Pick<DesktopRequest, "id" | "proof">) => {
    void take({ id, proof, cancel: true }).catch(() => {});
  };

  useCancel((close) => {
    if (claiming.current || status?.approved) return;
    cancelled.current = true;
    if (request) cancel(request);
    close();
  });
  const openBrowser = async (url: string) => {
    try {
      await One.Linking.open(url);
    } catch {
      setError("Couldn’t open the browser. Copy the link to another browser.");
    }
  };
  const copyLink = async () => {
    if (!request) return;
    try {
      if (!(await One.Clipboard.setString(request.url))) throw new Error("Clipboard unavailable");
      setCopied(true);
    } catch {
      setError("Couldn’t copy the sign-in link.");
    }
  };
  const begin = async () => {
    if (loading || pending || !config?.enabled) return;
    setCopied(false);
    await run(async () => {
      const { publicKey, privateKey } = await deviceKeys();
      if (cancelled.current) return;
      const device = await start({ publicKey });
      if (cancelled.current) return cancel(device);
      const url = new URL("/device", config.site);
      url.searchParams.set("request", device.id);
      url.searchParams.set("code", device.code);
      setRequest({ ...device, privateKey, url: url.href });
      await openBrowser(url.href);
    }, "Couldn’t start desktop sign-in. Please try again.");
  };

  useEffect(() => {
    if (!request || claiming.current || status === undefined) return;
    if (status === null) {
      setRequest(undefined);
      setError("This request has ended. Start again to get a new sign-in link.");
      return;
    }
    if (!status.approved) return;
    claiming.current = true;
    setPending(true);
    const { id, proof, privateKey } = request;
    void (async () => {
      try {
        const approved = await take({ id, proof, cancel: false });
        if (!approved) throw new Error("Expired request");
        const session = await refresh({
          refreshToken: await openSession(privateKey, approved.sealed),
        });
        if (session.kind !== "rotated" || session.tokens.userId !== approved.userId)
          throw new Error("Invalid session");
        await setSession(session.tokens);
      } catch {
        setRequest(undefined);
        setError("Couldn’t finish signing in. Start a new request.");
      } finally {
        claiming.current = false;
        setPending(false);
      }
    })();
  }, [status, request, take, refresh, setSession]);

  return {
    request,
    pending,
    error,
    copied,
    canBegin: !loading && !pending && !!config?.enabled,
    begin,
    openBrowser,
    copyLink,
  };
}

export function usePurchases(billingEnabledOverride?: boolean) {
  const { billingEnabled: defaultBillingEnabled } = useAuthClientConfig(),
    enabled = (billingEnabledOverride ?? defaultBillingEnabled) && One.platform === "ios";
  const [plan, setPlan] = useState<string>(),
    [notice, setNotice] = useState<string>(),
    [pending, setPending] = useState(false);
  const refresh = async (restore = false) => {
    if (!enabled) return;
    setPending(true);
    setNotice(undefined);
    try {
      if (restore) {
        const { status } = await One.Purchases.sync();
        if (status === "cancelled") return;
      }
      const owned = await One.Purchases.getCurrentEntitlements();
      setPlan(owned.find((i) => i.productType === "autoRenewable")?.productId);
      if (restore) setNotice(owned.length ? "Purchases restored" : "No purchases to restore");
    } catch (error) {
      const ConnectionError = One.Purchases?.ConnectionError;
      if (restore) {
        setNotice(
          typeof ConnectionError === "function" && error instanceof ConnectionError
            ? "Couldn’t reach the App Store. Check your connection and try again."
            : "Couldn’t restore purchases",
        );
      }
    } finally {
      setPending(false);
    }
  };
  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled]);
  return {
    enabled,
    plan: plan ?? "Free",
    notice,
    pending,
    restore: () => refresh(true),
    manageSubscriptions: async () => {
      if (!enabled || pending) return;
      try {
        await One.Purchases.showManageSubscriptions();
        await refresh();
      } catch {
        setNotice("Subscriptions unavailable");
      }
    },
  };
}

export function useAppVersion(): string {
  try {
    const { version, build, name } = One.AppInfo;
    return version ? `v${version}${build ? ` (${build})` : ""}` : (name ?? "App");
  } catch {
    return "App";
  }
}

export function useExternalLegal(site?: string) {
  const [error, setError] = useState<string>();
  const open = (path: "/legal/privacy" | "/legal/terms-of-use") => {
    if (!site) return;
    setError(undefined);
    void One.Linking.open(new URL(path, site).href).catch(() =>
      setError("Couldn’t open the browser."),
    );
  };
  return {
    canOpen: !!site,
    error,
    openPrivacy: () => open("/legal/privacy"),
    openTerms: () => open("/legal/terms-of-use"),
  };
}
