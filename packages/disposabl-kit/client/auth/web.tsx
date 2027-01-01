import { ConvexAuthProvider, useAuthActions } from "@convex-dev/auth/react";
import {
  InMemoryStorage,
  JWT_STORAGE_KEY,
  REFRESH_TOKEN_STORAGE_KEY,
} from "@convex-dev/auth/browser";
import { useSignInWithApple } from "@convex-dev/auth/methods/apple/react";
import { useSignInWithGoogle } from "@convex-dev/auth/methods/google/react";
import { useOauth } from "@convex-dev/auth/methods/oauth/react";
import { ConvexProvider, useConvexAuth, useMutation, useQuery } from "convex/react";
import { useRouteValues, useSearchParams } from "one";
import { useCurrent, useDerive } from "one/values";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  AccountDeletionContext,
  AuthClientConfigContext,
  ConvexAvailableContext,
  useAppClient,
  useCancel,
  type AuthApi,
  type AuthClientConfig,
  type BaseAuthApi,
  type DeleteAccountMutation,
  type DesktopApprovalApi,
  type Social,
  type SocialAuthApi,
} from "./client";
import { sealSession } from "./transfer";
import {
  normalizeDeviceCode,
  readStoredDeviceCode,
  writeStoredDeviceCode,
} from "./ui/DeviceCodeInput";

function desktopStorage() {
  const memory = new InMemoryStorage();
  let refresh: string | null = null;
  const getSessionStorage = () => {
    if (typeof window === "undefined") return memory;
    try {
      return window.sessionStorage ?? memory;
    } catch {
      return memory;
    }
  };
  const store = (key: string) =>
    key.startsWith(JWT_STORAGE_KEY) || key.startsWith(REFRESH_TOKEN_STORAGE_KEY)
      ? memory
      : getSessionStorage();
  return {
    token: () => refresh,
    getItem(k: string) {
      try {
        return store(k).getItem(k);
      } catch {
        return memory.getItem(k);
      }
    },
    setItem(k: string, v: string) {
      if (k.startsWith(REFRESH_TOKEN_STORAGE_KEY)) refresh = v;
      try {
        store(k).setItem(k, v);
      } catch {
        memory.setItem(k, v);
      }
    },
    removeItem(k: string) {
      if (k.startsWith(REFRESH_TOKEN_STORAGE_KEY)) refresh = null;
      try {
        store(k).removeItem(k);
      } catch {
        memory.removeItem(k);
      }
    },
  };
}

export type WebAuthConnection<T extends BaseAuthApi = AuthApi> = {
  api: T;
  storage?: ReturnType<typeof desktopStorage>;
};
const Connection = createContext<WebAuthConnection<BaseAuthApi> | null>(null);
export function useWebAuth<T extends BaseAuthApi = AuthApi>(): WebAuthConnection<T> | null {
  return useContext(Connection) as WebAuthConnection<T> | null;
}

const CANVAS_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopbackOrigin(origin: string): boolean {
  if (!origin || origin === "null") return false;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      CANVAS_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function isCanvasDevIframe(
  win: Pick<Window, "top" | "self" | "location"> | undefined = typeof window !== "undefined"
    ? window
    : undefined,
): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  if (!win || win.top === win.self) return false;
  try {
    const origin = win.location?.origin;
    if (!origin || origin === "null") return false;
    const host = (win.location?.hostname || "").toLowerCase();
    if (!CANVAS_LOOPBACK_HOSTS.has(host)) return false;
    const hash = win.location?.hash || "";
    return /(?:^|[#&])__canvas_live(?:=|&|$)/.test(hash);
  } catch {
    return false;
  }
}

function WebCanvasAuthBridge() {
  const { setSession } = useAuthActions();

  useEffect(() => {
    if (process.env.NODE_ENV !== "development" || typeof window === "undefined") return;
    const parent = window.parent;
    if (!parent || parent === window.self) return;

    const onMessage = (event: MessageEvent) => {
      if (event.source !== parent) return;
      if (!isLoopbackOrigin(event.origin)) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object" || msg.type !== "disposabl-canvas:set-session") return;
      const requestId = typeof msg.requestId === "string" ? msg.requestId : undefined;
      const tokens = msg.tokens;
      const hasValidTokens =
        Boolean(tokens) &&
        typeof tokens === "object" &&
        typeof tokens.accessToken === "string" &&
        tokens.accessToken.length > 0 &&
        typeof tokens.refreshToken === "string" &&
        tokens.refreshToken.length > 0;
      const nextSession = hasValidTokens
        ? { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken }
        : null;
      void Promise.resolve(setSession(nextSession as never)).then(
        () => {
          try {
            parent.postMessage(
              {
                type: "disposabl-canvas:session-applied",
                sessionId: nextSession ? "signed-in" : "signed-out",
                requestId,
                ok: true,
              },
              event.origin,
            );
          } catch {
            /* ignore closed parent */
          }
        },
        (err) => {
          try {
            parent.postMessage(
              {
                type: "disposabl-canvas:session-applied",
                sessionId: nextSession ? "signed-in" : "signed-out",
                requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              event.origin,
            );
          } catch {
            /* ignore closed parent */
          }
        },
      );
    };

    window.addEventListener("message", onMessage);
    try {
      parent.postMessage({ type: "disposabl-canvas:ready" }, "*");
    } catch {
      /* ignore closed parent */
    }
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [setSession]);

  return null;
}

export function WebAuthProvider({
  api,
  deleteAccount,
  features,
  children,
}: {
  api: BaseAuthApi;
  deleteAccount?: DeleteAccountMutation;
  features: AuthClientConfig;
  children: ReactNode;
}) {
  const client = useAppClient(),
    { pathname, params } = useRouteValues();
  const device = useCurrent(
    useDerive(() => {
      if (pathname.get() !== "/device") return null;
      const req = params.get().request;
      return typeof req === "string" && req ? req : null;
    }, [pathname, params]),
  );
  const [latchedCanvasIframe] = useState(() =>
    process.env.NODE_ENV === "development" ? isCanvasDevIframe() : false,
  );
  const canvasIframe = process.env.NODE_ENV === "development" && latchedCanvasIframe;
  const storage = useMemo(
      () => (device ? desktopStorage() : canvasIframe ? new InMemoryStorage() : undefined),
      [device, canvasIframe],
    ),
    value = useMemo(
      () => ({ api, storage: device ? (storage as ReturnType<typeof desktopStorage>) : undefined }),
      [api, device, storage],
    );
  const wrapped = (
    <AuthClientConfigContext.Provider value={features}>
      <AccountDeletionContext.Provider value={deleteAccount ?? null}>
        {children}
      </AccountDeletionContext.Provider>
    </AuthClientConfigContext.Provider>
  );
  if (!client || (typeof window !== "undefined" && window.top !== window.self && !canvasIframe))
    return wrapped;
  const connected = (
    <ConvexAvailableContext.Provider value={true}>{wrapped}</ConvexAvailableContext.Provider>
  );
  if (!features.authenticationEnabled)
    return <ConvexProvider client={client}>{connected}</ConvexProvider>;
  return (
    <ConvexAuthProvider
      key={device ?? (canvasIframe ? "canvas-live" : "web")}
      api={api}
      client={client}
      storage={storage}
      storageNamespace={
        device ? client.url + device : canvasIframe ? `${client.url}:canvas-live` : undefined
      }
    >
      {process.env.NODE_ENV === "development" && canvasIframe ? <WebCanvasAuthBridge /> : null}
      <Connection.Provider value={value}>{connected}</Connection.Provider>
    </ConvexAuthProvider>
  );
}

const subscribe = () => () => {};
export function usePageParams() {
  const params = useSearchParams();
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  )
    ? params
    : null;
}

export function useWebSocialAuth(api: SocialAuthApi): {
  waiting: boolean;
  unavailable?: string;
  social: Social;
} {
  const methods = useQuery(api.providers),
    google = useSignInWithGoogle(api),
    apple = useSignInWithApple(api),
    { flowError } = useOauth();
  const supported =
    !!methods?.enabled &&
    typeof window !== "undefined" &&
    window.isSecureContext &&
    !!window.crypto?.subtle &&
    methods.site === window.location.origin;
  return {
    waiting: methods === undefined,
    unavailable: methods?.enabled === false ? "Sign-in is unavailable." : undefined,
    social: {
      google: supported && methods.google,
      apple: supported && methods.apple,
      async signIn(provider) {
        if ((await (provider === "google" ? google : apple).signIn()).status !== "redirect")
          throw new Error("Provider unavailable");
      },
      error: flowError
        ? flowError.error === "ACCESS_DENIED"
          ? "Sign-in was cancelled."
          : "Sign-in expired or failed. Please try again."
        : undefined,
    },
  };
}

export function useDesktopApproval({
  api,
  request,
  token,
  initialCode,
}: {
  api: DesktopApprovalApi;
  request: string;
  token: () => string | null;
  initialCode?: string | null;
}) {
  const status = useQuery(api.desktopStatus, { request }),
    { isAuthenticated, isLoading } = useConvexAuth();
  const account = useQuery(api.account, isAuthenticated ? {} : "skip"),
    approve = useMutation(api.approveDesktop),
    { signOut } = useAuthActions();
  const rawInitialCode = initialCode?.trim() ?? "";
  const normalizedUrlCode = normalizeDeviceCode(rawInitialCode);
  const invalidCode = Boolean(rawInitialCode) && !normalizedUrlCode;
  const [storedCode, setStoredCode] = useState(() => readStoredDeviceCode(request));
  const prefilledCode = invalidCode ? "" : normalizedUrlCode || storedCode;
  const hasPrefilledCode = Boolean(prefilledCode);
  const [code, setCode] = useState(prefilledCode),
    [error, setError] = useState<string>(),
    [pending, setPending] = useState(false);

  useEffect(() => {
    if (normalizedUrlCode) {
      writeStoredDeviceCode(request, normalizedUrlCode);
      setStoredCode(normalizedUrlCode);
      setCode(normalizedUrlCode);
    } else if (invalidCode) {
      setStoredCode("");
      setCode("");
    } else {
      const saved = readStoredDeviceCode(request);
      setStoredCode(saved);
      setCode(saved);
    }
    setError(undefined);
  }, [request, normalizedUrlCode, invalidCode]);

  const loading = status === undefined || isLoading;
  const expired = !status || status.approved;

  useEffect(() => {
    if (!loading && expired) writeStoredDeviceCode(request, undefined);
  }, [loading, expired, request]);

  const ready = !!account && !pending && !invalidCode && /^[A-F0-9]{8}$/.test(code);
  useCancel(
    isAuthenticated && status && !status.approved
      ? (close) => {
          if (pending) return;
          setPending(true);
          void signOut().then(close, close);
        }
      : undefined,
  );

  async function submit() {
    if (!ready || !status) return;
    setPending(true);
    setError(undefined);
    try {
      const refresh = token();
      if (!refresh) throw new Error("Session unavailable");
      const result = await approve({
        id: status.id,
        code,
        sealed: await sealSession(status.publicKey, refresh),
      });
      if (result === "approved") {
        writeStoredDeviceCode(request, undefined);
        const client =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("client")
            : null;
        window.location.replace(
          client ? `/device?complete=1&client=${encodeURIComponent(client)}` : "/device?complete=1",
        );
        return;
      }
      if (result === "expired" || hasPrefilledCode) writeStoredDeviceCode(request, undefined);
      setError(
        result === "incorrect"
          ? hasPrefilledCode
            ? "This sign-in link has an invalid code. Start sign-in again."
            : "Check the code shown in your app or terminal."
          : "This request has expired. Start sign-in again.",
      );
    } catch {
      setError("Couldn’t authorize this device. Try again.");
    }
    setPending(false);
  }
  return {
    loading,
    expired,
    isAuthenticated,
    account,
    code,
    hasPrefilledCode,
    invalidCode,
    setCode: (v: string) => setCode(v.replace(/[\s-]/g, "").toUpperCase()),
    error,
    pending,
    ready,
    submit,
  };
}
