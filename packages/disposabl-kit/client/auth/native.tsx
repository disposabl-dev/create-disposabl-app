import { ConvexAuthProvider, type TokenStorage } from "@convex-dev/auth/react";
import { InMemoryStorage } from "@convex-dev/auth/browser";
import { ConvexProvider, useConvexAuth, useQuery } from "convex/react";
import { One } from "one";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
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
  const options = { keychainAccessible: "whenUnlockedThisDeviceOnly" } as const;
  // A host without a working secure store gets a process-only session.
  // Never fall back to a file, preferences, or unencrypted local storage.
  let secureOk = true;
  return {
    getItem: async (key) => {
      if (!secureOk) return memory.getItem(key);
      try {
        return await One.SecureStore.getItem(key, options);
      } catch {
        secureOk = false;
        return memory.getItem(key);
      }
    },
    setItem: async (key, value) => {
      if (!secureOk) return memory.setItem(key, value);
      try {
        await One.SecureStore.setItem(key, value, options);
      } catch {
        secureOk = false;
        await memory.setItem(key, value);
      }
    },
    removeItem: async (key) => {
      if (!secureOk) return memory.removeItem(key);
      try {
        await One.SecureStore.deleteItem(key, options);
      } catch {
        secureOk = false;
        await memory.removeItem(key);
      }
    },
  };
}

const AccountApi = createContext<AuthApi | null>(null);

export function useNativeAuthApi(): AuthApi | null {
  return useContext(AccountApi);
}

export function useNativeAuthState(api: AuthApi): {
  isAuthenticated: boolean;
  isLoading: boolean;
  providers: ProvidersConfig | undefined;
  account: { label: string; username?: string | null } | null | undefined;
  site: string | undefined;
  enabled: boolean;
  isMobile: boolean;
} {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const providers = useQuery(api.providers);
  const account = useQuery(api.account, isAuthenticated ? {} : "skip");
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

export { NativeRootLayout, isMobilePlatform };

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
  const client = useAppClient();
  const { authenticationEnabled } = features;

  useEffect(() => {
    try {
      if (!One.Updates.isEnabled) return;
      // Stage verified updates for the next launch. Offline starts use the installed app.
      const download = () => void One.Updates.fetch().catch(() => {});
      download();
      return One.AppState.subscribe((state) => {
        if (state === "active") download();
      });
    } catch {
      return undefined;
    }
  }, []);

  const [storage] = useState(() =>
    authenticationEnabled && client ? tokenStorage() : undefined,
  );
  const content = children ?? (
    <NativeRootLayout installMacMenu={installMacMenu} />
  );
  const wrapped = (
    <AuthClientConfigContext.Provider value={features}>
      <AccountDeletionContext.Provider value={deleteAccount ?? null}>
        {content}
      </AccountDeletionContext.Provider>
    </AuthClientConfigContext.Provider>
  );
  if (!client) return wrapped;
  const connected = (
    <ConvexAvailableContext.Provider value={true}>
      {wrapped}
    </ConvexAvailableContext.Provider>
  );
  if (!authenticationEnabled)
    return <ConvexProvider client={client}>{connected}</ConvexProvider>;
  return (
    <ConvexAuthProvider
      client={client}
      api={auth}
      storage={storage}
      ambientSignIns={[]}
    >
      <AccountApi.Provider value={auth}>{connected}</AccountApi.Provider>
    </ConvexAuthProvider>
  );
}
