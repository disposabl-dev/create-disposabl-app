import { ConvexAuthProvider, useAuthActions, type TokenStorage } from "@convex-dev/auth/react";
import { InMemoryStorage } from "@convex-dev/auth/browser";
import { ConvexProvider, useConvexAuth, useQuery } from "convex/react";
import { One, useRouteValues, useRouter } from "one";
import { useCurrent } from "one/values";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AccountDeletionContext,
  AuthClientConfigContext,
  ConvexAvailableContext,
  useAppClient,
  type AccountApi,
  type AccountInfo,
  type AuthApi,
  type AuthClientConfig,
  type BaseAuthApi,
  type DeleteAccountMutation,
  type SocialAuthApi,
} from "./client";
import { NativeRootLayout, isMobilePlatform } from "./native-layout";
import type { ProvidersConfig } from "./hooks";
import { useAppScheme, type SchemeSetting } from "./scheme";

type CanvasTokenPair = { accessToken: string; refreshToken: string };
type CanvasControlPayload = {
  sessionId?: "signed-in" | "signed-out";
  tokens?: CanvasTokenPair | null;
  theme?: "light" | "dark";
  route?: string;
};
type CanvasBridgeState = {
  isAuthenticated: boolean;
  isLoading: boolean;
  pathname: string;
  route: string;
  theme: "light" | "dark";
};
type CanvasBridgeApi = {
  applyHandoff: (url: string) => Promise<CanvasBridgeState>;
  setSession: (tokens: CanvasTokenPair | null) => Promise<CanvasBridgeState>;
  clearSession: () => Promise<CanvasBridgeState>;
  navigate: (route: string) => Promise<CanvasBridgeState>;
  setTheme: (theme: SchemeSetting) => Promise<CanvasBridgeState>;
  currentRoute: () => string;
  getState: () => CanvasBridgeState;
};

type EphemeralTokenStorage = TokenStorage & {
  enableCanvasMemory?: () => void;
};

function createCanvasTokenStorage(
  base: TokenStorage,
  startEphemeral: boolean,
): EphemeralTokenStorage {
  const canvasMemory = new InMemoryStorage();
  let useCanvasMemory = startEphemeral;
  return {
    enableCanvasMemory: () => {
      useCanvasMemory = true;
    },
    getItem: (k) => (useCanvasMemory ? canvasMemory.getItem(k) : base.getItem(k)),
    setItem: (k, v) => (useCanvasMemory ? canvasMemory.setItem(k, v) : base.setItem(k, v)),
    removeItem: (k) => (useCanvasMemory ? canvasMemory.removeItem(k) : base.removeItem(k)),
  };
}

function normalizeBridgePathname(raw: string): string {
  const pathOnly = stripOriginForBridge(raw).split(/[?#]/)[0] || "/";
  const clean = pathOnly.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  return clean === "/index" ? "/" : clean;
}

function normalizeBridgeQuery(rawQuery: string, sortKeys = false): string {
  const trimmed = rawQuery.replace(/^\?+/, "");
  if (!trimmed) return "";
  const pairs: Array<[string, string, string]> = [];
  for (const part of trimmed.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const rawKey = eq >= 0 ? part.slice(0, eq) : part;
    const rawVal = eq >= 0 ? part.slice(eq + 1) : "";
    try {
      const k = decodeURIComponent(rawKey.replace(/\+/g, " "));
      const v = decodeURIComponent(rawVal.replace(/\+/g, " "));
      pairs.push([k, v, `${encodeURIComponent(k)}=${encodeURIComponent(v)}`]);
    } catch {
      /* preserve raw segment verbatim if percent-encoding is malformed */
      pairs.push([rawKey, rawVal, `${rawKey}=${rawVal}`]);
    }
  }
  if (sortKeys) {
    // Sort stably by key only so repeated keys preserve their value order (/?step=a&step=b != /?step=b&step=a).
    pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }
  return pairs.map(([, , encoded]) => encoded).join("&");
}

function stripOriginForBridge(raw: string): string {
  const trimmed = String(raw || "/").trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      /* fall through */
    }
  }
  return trimmed;
}

function normalizeBridgeRoute(raw: string): string {
  const stripped = stripOriginForBridge(raw);
  const hashIdx = stripped.indexOf("#");
  const withoutHash = hashIdx >= 0 ? stripped.slice(0, hashIdx) : stripped;
  const qIdx = withoutHash.indexOf("?");
  const pathOnly = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  const rawQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : "";
  const pathname = normalizeBridgePathname(pathOnly);
  const qs = normalizeBridgeQuery(rawQuery, false);
  return qs ? `${pathname}?${qs}` : pathname;
}

function canonicalBridgeRoute(raw: string): string {
  const normalized = normalizeBridgeRoute(raw);
  const qIdx = normalized.indexOf("?");
  if (qIdx < 0) return normalized;
  const pathname = normalized.slice(0, qIdx);
  const qs = normalizeBridgeQuery(normalized.slice(qIdx + 1), true);
  return qs ? `${pathname}?${qs}` : pathname;
}

function parseCanvasControlUrl(rawUrl: string): { port: number; nonce: string } | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl);
    const combined = `/${parsed.hostname}${parsed.pathname}`
      .replace(/\/+/g, "/")
      .replace(/\/+$/, "");
    if (combined !== "/__canvas/control" && combined !== "/__canvas") return null;
    const port = Number(parsed.searchParams.get("port"));
    const nonce = (parsed.searchParams.get("nonce") || "").trim();
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (!/^[a-f0-9]{16,128}$/i.test(nonce)) return null;
    return { port, nonce };
  } catch {
    return null;
  }
}

function waitTwoAnimationFrames(): Promise<void> {
  if (typeof requestAnimationFrame === "function") {
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 32));
}

function NativeCanvasControlBridgeImpl({
  setSessionFn,
  isAuthenticated,
  isLoading,
  enableCanvasMemory,
}: {
  setSessionFn: ((session: CanvasTokenPair | null) => Promise<void>) | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  enableCanvasMemory?: () => void;
}) {
  const router = useRouter();
  const routeValues = useRouteValues();
  const rawHref = useCurrent(routeValues.href);
  const rawPathname = useCurrent(routeValues.pathname);
  const appScheme = useAppScheme();

  const normalizedRoute = normalizeBridgeRoute(rawHref || rawPathname || "/");
  const normalizedPathname = normalizeBridgePathname(rawPathname || rawHref || "/");

  const stateRef = useRef<CanvasBridgeState>({
    isAuthenticated,
    isLoading,
    pathname: normalizedPathname,
    route: normalizedRoute,
    theme: appScheme.value,
  });
  const waitersRef = useRef<Set<() => void>>(new Set());
  const handledNoncesRef = useRef<Set<string>>(new Set());
  const opQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const actionsRef = useRef({ setSessionFn, router, appScheme, enableCanvasMemory });
  actionsRef.current = { setSessionFn, router, appScheme, enableCanvasMemory };

  stateRef.current = {
    isAuthenticated,
    isLoading,
    pathname: normalizedPathname,
    route: normalizedRoute,
    theme: appScheme.value,
  };

  useEffect(() => {
    for (const notify of waitersRef.current) notify();
  }, [isAuthenticated, isLoading, normalizedPathname, normalizedRoute, appScheme.value]);

  useEffect(() => {
    const clearPersistedMacosScheme = () => {
      if (One.platform !== "macos") return;
      try {
        One.Storage?.removeItem?.("disposabl.macos.scheme");
      } catch {
        /* ignore outside storage context */
      }
    };

    const waitForCondition = async (
      predicate: (state: CanvasBridgeState) => boolean,
      timeoutMs = 6000,
      label = "state settle",
    ) => {
      if (!predicate(stateRef.current)) {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (err?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            waitersRef.current.delete(check);
            if (err) reject(err);
            else resolve();
          };
          const check = () => {
            if (predicate(stateRef.current)) finish();
          };
          const timer = setTimeout(
            () =>
              finish(
                new Error(
                  `Timed out waiting for Canvas ${label} (state=${JSON.stringify(stateRef.current)}).`,
                ),
              ),
            timeoutMs,
          );
          waitersRef.current.add(check);
          check();
        });
      }
      await waitTwoAnimationFrames();
      if (!predicate(stateRef.current)) {
        throw new Error(
          `Canvas ${label} drifted before paint (state=${JSON.stringify(stateRef.current)}).`,
        );
      }
      return { ...stateRef.current };
    };

    const enqueue = <T,>(fn: () => Promise<T>): Promise<T> => {
      const next = opQueueRef.current.then(fn, fn);
      opQueueRef.current = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    };

    const applyTokens = async (tokens: CanvasTokenPair | null): Promise<CanvasBridgeState> => {
      const { setSessionFn: applySession, enableCanvasMemory: enableMem } = actionsRef.current;
      enableMem?.();
      if (!applySession) {
        await waitTwoAnimationFrames();
        return { ...stateRef.current };
      }
      const valid =
        tokens &&
        typeof tokens.accessToken === "string" &&
        tokens.accessToken.length > 0 &&
        typeof tokens.refreshToken === "string" &&
        tokens.refreshToken.length > 0;
      if (valid) {
        await applySession({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken });
        return waitForCondition(
          (s) => !s.isLoading && s.isAuthenticated === true,
          6000,
          "authenticated session",
        );
      }
      await applySession(null);
      return waitForCondition(
        (s) => !s.isLoading && s.isAuthenticated === false,
        4000,
        "signed-out session",
      );
    };

    const applyRoute = async (route: string): Promise<CanvasBridgeState> => {
      if (typeof route !== "string" || !route.startsWith("/")) {
        return { ...stateRef.current };
      }
      const expectedRoute = normalizeBridgeRoute(route);
      const expectedCanonical = canonicalBridgeRoute(expectedRoute);
      if (canonicalBridgeRoute(stateRef.current.route) !== expectedCanonical) {
        await actionsRef.current.router.replace(expectedRoute as never);
      }
      return waitForCondition(
        (s) => canonicalBridgeRoute(s.route) === expectedCanonical,
        4000,
        `route ${expectedRoute}`,
      );
    };

    const applyTheme = async (theme: SchemeSetting): Promise<CanvasBridgeState> => {
      if (theme !== "light" && theme !== "dark" && theme !== "system") {
        return { ...stateRef.current };
      }
      actionsRef.current.appScheme.set(theme);
      clearPersistedMacosScheme();
      return waitForCondition(
        (s) => theme === "system" || s.theme === theme,
        2000,
        `theme ${theme}`,
      );
    };

    const applyHandoff = async (rawUrl: string): Promise<CanvasBridgeState> => {
      const parsed = parseCanvasControlUrl(rawUrl);
      if (!parsed) return { ...stateRef.current };
      if (handledNoncesRef.current.has(parsed.nonce)) return { ...stateRef.current };
      handledNoncesRef.current.add(parsed.nonce);
      if (handledNoncesRef.current.size > 128) {
        const oldest = handledNoncesRef.current.values().next().value;
        if (oldest) handledNoncesRef.current.delete(oldest);
      }
      const baseUrl = `http://127.0.0.1:${parsed.port}/api/canvas-control/${encodeURIComponent(parsed.nonce)}`;
      let ackOk = false;
      let ackError: string | undefined;
      try {
        const res = await fetch(baseUrl, { method: "GET", cache: "no-store" });
        if (!res.ok) throw new Error(`Canvas control fetch failed (HTTP ${res.status})`);
        const payload = (await res.json()) as CanvasControlPayload;

        if (payload.theme === "light" || payload.theme === "dark") {
          actionsRef.current.appScheme.set(payload.theme);
          clearPersistedMacosScheme();
        }

        let expectedAuth: boolean | null = null;
        const { setSessionFn: applySession, enableCanvasMemory: enableMem } = actionsRef.current;
        if (payload.tokens !== undefined || payload.sessionId !== undefined) {
          enableMem?.();
          if (applySession) {
            const hasTokens =
              Boolean(payload.tokens) &&
              typeof payload.tokens?.accessToken === "string" &&
              payload.tokens.accessToken.length > 0 &&
              typeof payload.tokens?.refreshToken === "string" &&
              payload.tokens.refreshToken.length > 0;
            if (hasTokens && payload.tokens) {
              expectedAuth = true;
              await applySession({
                accessToken: payload.tokens.accessToken,
                refreshToken: payload.tokens.refreshToken,
              });
            } else if (payload.sessionId === "signed-out" || payload.tokens === null) {
              expectedAuth = false;
              await applySession(null);
            }
          }
        }

        let expectedRoute: string | null = null;
        let expectedCanonicalRoute: string | null = null;
        if (typeof payload.route === "string" && payload.route.startsWith("/")) {
          expectedRoute = normalizeBridgeRoute(payload.route);
          expectedCanonicalRoute = canonicalBridgeRoute(expectedRoute);
          if (canonicalBridgeRoute(stateRef.current.route) !== expectedCanonicalRoute) {
            await actionsRef.current.router.replace(expectedRoute as never);
          }
        }

        const expectedTheme =
          payload.theme === "light" || payload.theme === "dark" ? payload.theme : null;
        await waitForCondition(
          (s) =>
            !s.isLoading &&
            (expectedAuth === null || s.isAuthenticated === expectedAuth) &&
            (expectedCanonicalRoute === null ||
              canonicalBridgeRoute(s.route) === expectedCanonicalRoute) &&
            (expectedTheme === null || s.theme === expectedTheme),
          8000,
          `handoff (auth=${String(expectedAuth)}, route=${expectedRoute ?? "*"}, theme=${expectedTheme ?? "*"})`,
        );
        ackOk = true;
      } catch (err) {
        ackError = err instanceof Error ? err.message : String(err);
      } finally {
        try {
          await fetch(`${baseUrl}/ack`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ok: ackOk,
              state: stateRef.current,
              ...(ackError ? { error: ackError } : {}),
            }),
          });
        } catch {
          /* ignore unreachable control server on teardown */
        }
      }
      if (!ackOk) {
        throw new Error(ackError || "Canvas control handoff failed.");
      }
      return { ...stateRef.current };
    };

    const bridge: CanvasBridgeApi = {
      applyHandoff: (url) => enqueue(() => applyHandoff(url)),
      setSession: (tokens) => enqueue(() => applyTokens(tokens)),
      clearSession: () => enqueue(() => applyTokens(null)),
      navigate: (route) => enqueue(() => applyRoute(route)),
      setTheme: (theme) => enqueue(() => applyTheme(theme)),
      currentRoute: () => stateRef.current.route,
      getState: () => ({ ...stateRef.current }),
    };

    const g = globalThis as unknown as { __disposablCanvasBridge?: CanvasBridgeApi };
    g.__disposablCanvasBridge = bridge;

    let unsub: (() => void) | undefined;
    try {
      void Promise.resolve(One.Linking?.initialURL?.())
        .then((initialUrl) => {
          if (initialUrl && parseCanvasControlUrl(initialUrl)) {
            void bridge.applyHandoff(initialUrl).catch(() => {});
          }
        })
        .catch(() => {});
      if (typeof One.Linking?.subscribe === "function") {
        unsub = One.Linking.subscribe((url) => {
          if (parseCanvasControlUrl(url)) void bridge.applyHandoff(url).catch(() => {});
        });
      }
    } catch {
      /* Linking unavailable in headless test environments */
    }

    return () => {
      unsub?.();
      if (g.__disposablCanvasBridge === bridge) {
        delete g.__disposablCanvasBridge;
      }
    };
  }, []);

  return null;
}

function NativeCanvasAuthBridge({ enableCanvasMemory }: { enableCanvasMemory?: () => void }) {
  const { setSession } = useAuthActions();
  const { isAuthenticated, isLoading } = useConvexAuth();
  return (
    <NativeCanvasControlBridgeImpl
      setSessionFn={(tokens) => setSession(tokens as never)}
      isAuthenticated={isAuthenticated}
      isLoading={isLoading}
      enableCanvasMemory={enableCanvasMemory}
    />
  );
}

function NativeCanvasNoAuthBridge() {
  return (
    <NativeCanvasControlBridgeImpl setSessionFn={null} isAuthenticated={false} isLoading={false} />
  );
}

function tokenStorage(): EphemeralTokenStorage {
  const memory = new InMemoryStorage();
  if (!isMobilePlatform && One.platform !== "macos") return memory;
  const opts = { keychainAccessible: "whenUnlockedThisDeviceOnly" } as const;
  const secureStore = One.SecureStore as typeof One.SecureStore & {
    getItemSync?: (key: string, options?: typeof opts) => string | null;
    setItemSync?: (key: string, value: string, options?: typeof opts) => void;
    deleteItemSync?: (key: string, options?: typeof opts) => void;
  };
  let secureOk = true;
  const run = async <T,>(
    syncFn: (() => T) | null,
    asyncFn: () => Promise<T>,
    fallback: () => Promise<T> | T,
  ): Promise<T> => {
    if (!secureOk) return fallback();
    if (syncFn) {
      try {
        return syncFn();
      } catch {
        /* fall through to async + memory fallback */
      }
    }
    try {
      return await new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("SecureStore timed out")), 1500);
        Promise.resolve(asyncFn()).then(
          (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          },
        );
      });
    } catch {
      secureOk = false;
      return fallback();
    }
  };
  const baseStorage: TokenStorage = {
    getItem: (k) =>
      run(
        typeof secureStore.getItemSync === "function"
          ? () => secureStore.getItemSync!(k, opts)
          : null,
        () => One.SecureStore.getItem(k, opts),
        () => memory.getItem(k),
      ),
    setItem: (k, v) =>
      run(
        typeof secureStore.setItemSync === "function"
          ? () => {
              secureStore.setItemSync!(k, v, opts);
            }
          : null,
        () => One.SecureStore.setItem(k, v, opts),
        () => memory.setItem(k, v),
      ),
    removeItem: (k) =>
      run(
        typeof secureStore.deleteItemSync === "function"
          ? () => {
              secureStore.deleteItemSync!(k, opts);
            }
          : null,
        () => One.SecureStore.deleteItem(k, opts),
        () => memory.removeItem(k),
      ),
  };
  if (
    process.env.NODE_ENV === "development" ||
    process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV === "1"
  ) {
    return createCanvasTokenStorage(
      baseStorage,
      process.env.ONE_PUBLIC_DISPOSABL_CANVAS_EPHEMERAL === "1",
    );
  }
  return baseStorage;
}

const AccountApiContext = createContext<BaseAuthApi | null>(null);
export function useNativeAuthApi<T extends BaseAuthApi = AuthApi>(): T | null {
  return useContext(AccountApiContext) as T | null;
}
export { NativeRootLayout, isMobilePlatform };

export function useNativeAuthState(
  api: Pick<AccountApi, "account"> & Pick<SocialAuthApi, "providers">,
): {
  isAuthenticated: boolean;
  isLoading: boolean;
  providers: ProvidersConfig | undefined;
  account: AccountInfo | null | undefined;
  site: string | undefined;
  enabled: boolean;
  isMobile: boolean;
} {
  const { isAuthenticated, isLoading } = useConvexAuth(),
    providers = useQuery(api.providers),
    account = useQuery(api.account, isAuthenticated ? {} : "skip");
  return {
    isAuthenticated,
    isLoading,
    providers,
    account,
    site: providers?.site,
    enabled: providers?.enabled !== false,
    isMobile: isMobilePlatform,
  };
}

export function NativeAuthProvider({
  auth,
  deleteAccount,
  features,
  installMacMenu = false,
  children,
}: {
  auth: BaseAuthApi;
  deleteAccount?: DeleteAccountMutation;
  features: AuthClientConfig;
  installMacMenu?: boolean;
  children?: ReactNode;
}) {
  const client = useAppClient(),
    { authenticationEnabled } = features;
  useEffect(() => {
    try {
      if (!One.Updates.isEnabled) return;
      const download = () => void One.Updates.fetch().catch(() => {});
      download();
      return One.AppState.subscribe((state) => {
        if (state === "active") download();
      });
    } catch {
      return undefined;
    }
  }, []);

  const [storage] = useState<EphemeralTokenStorage | undefined>(() =>
    authenticationEnabled && client ? tokenStorage() : undefined,
  );
  const wrapped = (
    <AuthClientConfigContext.Provider value={features}>
      <AccountDeletionContext.Provider value={deleteAccount ?? null}>
        {children ?? <NativeRootLayout installMacMenu={installMacMenu} />}
      </AccountDeletionContext.Provider>
    </AuthClientConfigContext.Provider>
  );
  if (!client) {
    return (
      <>
        {process.env.NODE_ENV === "development" ||
        process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV === "1" ? (
          <NativeCanvasNoAuthBridge />
        ) : null}
        {wrapped}
      </>
    );
  }
  const connected = (
    <ConvexAvailableContext.Provider value={true}>{wrapped}</ConvexAvailableContext.Provider>
  );
  if (!authenticationEnabled) {
    return (
      <ConvexProvider client={client}>
        {process.env.NODE_ENV === "development" ||
        process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV === "1" ? (
          <NativeCanvasNoAuthBridge />
        ) : null}
        {connected}
      </ConvexProvider>
    );
  }
  return (
    <ConvexAuthProvider client={client} api={auth} storage={storage} ambientSignIns={[]}>
      {process.env.NODE_ENV === "development" ||
      process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV === "1" ? (
        <NativeCanvasAuthBridge enableCanvasMemory={storage?.enableCanvasMemory} />
      ) : null}
      <AccountApiContext.Provider value={auth}>{connected}</AccountApiContext.Provider>
    </ConvexAuthProvider>
  );
}
