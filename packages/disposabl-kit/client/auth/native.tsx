import { ConvexAuthProvider, type TokenStorage } from "@convex-dev/auth/react";
import { InMemoryStorage } from "@convex-dev/auth/browser";
import { ConvexProvider, useConvexAuth, useQuery } from "convex/react";
import { One } from "one";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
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

function tokenStorage(): TokenStorage {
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
  return {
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

  const [storage] = useState(() => (authenticationEnabled && client ? tokenStorage() : undefined));
  const wrapped = (
    <AuthClientConfigContext.Provider value={features}>
      <AccountDeletionContext.Provider value={deleteAccount ?? null}>
        {children ?? <NativeRootLayout installMacMenu={installMacMenu} />}
      </AccountDeletionContext.Provider>
    </AuthClientConfigContext.Provider>
  );
  if (!client) return wrapped;
  const connected = (
    <ConvexAvailableContext.Provider value={true}>{wrapped}</ConvexAvailableContext.Provider>
  );
  if (!authenticationEnabled) return <ConvexProvider client={client}>{connected}</ConvexProvider>;
  return (
    <ConvexAuthProvider client={client} api={auth} storage={storage} ambientSignIns={[]}>
      <AccountApiContext.Provider value={auth}>{connected}</AccountApiContext.Provider>
    </ConvexAuthProvider>
  );
}
