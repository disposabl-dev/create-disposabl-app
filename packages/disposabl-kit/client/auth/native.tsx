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
  type AuthApi,
  type AuthClientConfig,
  type DeleteAccountMutation,
} from "./client";
import { NativeRootLayout, isMobilePlatform } from "./native-layout";
import type { ProvidersConfig } from "./hooks";

function tokenStorage(): TokenStorage {
  const memory = new InMemoryStorage();
  if (!isMobilePlatform && One.platform !== "macos") return memory;
  const opts = { keychainAccessible: "whenUnlockedThisDeviceOnly" } as const;
  let secureOk = true;
  const wrap = async <T,>(secure: () => Promise<T>, fallback: () => Promise<T> | T): Promise<T> => {
    if (!secureOk) return fallback();
    try {
      return await secure();
    } catch {
      secureOk = false;
      return fallback();
    }
  };
  return {
    getItem: (k) =>
      wrap(
        () => One.SecureStore.getItem(k, opts),
        () => memory.getItem(k),
      ),
    setItem: (k, v) =>
      wrap(
        () => One.SecureStore.setItem(k, v, opts),
        () => memory.setItem(k, v),
      ),
    removeItem: (k) =>
      wrap(
        () => One.SecureStore.deleteItem(k, opts),
        () => memory.removeItem(k),
      ),
  };
}

const AccountApi = createContext<AuthApi | null>(null);
export const useNativeAuthApi = (): AuthApi | null => useContext(AccountApi);
export { NativeRootLayout, isMobilePlatform };

export function useNativeAuthState(api: AuthApi): {
  isAuthenticated: boolean;
  isLoading: boolean;
  providers: ProvidersConfig | undefined;
  account: { label: string; username?: string | null } | null | undefined;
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
  auth: AuthApi;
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
      <AccountApi.Provider value={auth}>{connected}</AccountApi.Provider>
    </ConvexAuthProvider>
  );
}
