import { describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import * as oneShim from "../client/one-mcp-shim.web";
import type { RootShellProps } from "../client/shell";
import { definePaymentsCatalog } from "../payments";

let syncResult: { status: "synced" | "cancelled" } = { status: "synced" };
let entitlementsCalls = 0;
let unfinishedCalls = 0;
let refreshCalls = 0;

const stableAction = async () => {
  refreshCalls += 1;
  return { credits: 100, plan: null, source: null, apple: true, google: false };
};

mock.module("convex/react", () => ({
  useAction: () => stableAction,
}));
mock.module("one", () => ({
  ...oneShim,
  Slot: () => <div data-slot="root" />,
  SchemeProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  MetaTheme: ({ lightColor, darkColor }: { lightColor?: string; darkColor?: string }) => (
    <meta name="theme-color" data-light={lightColor} data-dark={darkColor} />
  ),
  One: {
    ...oneShim.One,
    AppState: { subscribe: () => () => {} },
    Purchases: {
      ...oneShim.One.Purchases,
      sync: async () => syncResult,
      getCurrentEntitlements: async () => {
        entitlementsCalls += 1;
        return [];
      },
      getUnfinishedTransactions: async () => {
        unfinishedCalls += 1;
        return [];
      },
      addTransactionListener: () => () => {},
      getProducts: async () => [],
      purchase: async () => ({ status: "cancelled" as const }),
      finishTransaction: async () => {},
      showManageSubscriptions: async () => {},
    },
    Notifications: {
      ...oneShim.One.Notifications,
      isPushAvailable: () => true,
      requestPermissions: async () => {
        throw new oneShim.One.Notifications.PermissionError("Denied");
      },
      getPermissions: async () => ({ granted: false }),
      getDevicePushToken: async () => ({ type: "ios", data: "tok" }),
      setChannel: async () => {},
    },
  },
}));
mock.module("one/ui", () => oneShim);

const { nativeNotifications } = await import("../client/notifications/index");
const { createAppleStore } = await import("../client/payments/apple");
const { paymentErrorMessage, usePayments } = await import("../client/payments/index");
const { RootShell } = await import("../client/shell");
const { RootShell: WebRootShell } = await import("../client/ShellRoot.web");
const {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} = await import("../client/ui/alert-dialog");

const catalog = definePaymentsCatalog({
  creditFeature: "credits",
  plans: [
    {
      id: "pro_monthly",
      kind: "subscription",
      name: "Pro",
      tagline: "1,000 credits",
      dollars: 10,
      credits: 1000,
    },
  ],
  topups: [],
});

describe("One v3.28/v3.29 compatibility", () => {
  test("kit styles.css opts into light dark color-scheme on :root", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles.css"), "utf8");
    expect(css).toMatch(/:root\s*\{[^}]*color-scheme:\s*light dark;/);
  });

  test("Apple store restore exits quietly without reading entitlements when One.Purchases.sync is cancelled", async () => {
    const store = createAppleStore(catalog);
    let cancelled = 0;
    let failed = 0;
    const events = {
      deliver: async () => {},
      restoreRequired: () => {},
      pending: () => {},
      cancel: () => {
        cancelled += 1;
      },
      fail: () => {
        failed += 1;
      },
    };

    syncResult = { status: "cancelled" };
    entitlementsCalls = 0;
    unfinishedCalls = 0;
    await store.restore(events);
    expect(cancelled).toBe(1);
    expect(failed).toBe(0);
    expect(entitlementsCalls).toBe(0);
    expect(unfinishedCalls).toBe(0);

    syncResult = { status: "synced" };
    await store.restore(events);
    expect(cancelled).toBe(1);
    expect(entitlementsCalls).toBe(1);
    expect(unfinishedCalls).toBe(1);
  });

  test("paymentErrorMessage surfaces typed One.Purchases.ConnectionError", () => {
    const err = new oneShim.One.Purchases.ConnectionError("Offline");
    expect(err instanceof oneShim.One.Error).toBe(true);
    expect(err.code).toBe("E_PURCHASE_CONNECTION");
    expect(paymentErrorMessage(err, "Fallback")).toBe(
      "Couldn’t reach the store. Check your connection and try again.",
    );
    expect(paymentErrorMessage(new Error("boom"), "Fallback")).toBe("Fallback");
  });

  test("nativeNotifications.enable cleans up and normalizes One.Notifications.PermissionError", async () => {
    let removed = 0;
    const client = {
      key: async () => "k",
      save: async () => {},
      remove: async () => {
        removed += 1;
      },
    };
    const api = nativeNotifications(client, "production");
    await expect(api.enable(true)).rejects.toThrow("Allow notifications in device settings.");
    expect(removed).toBe(1);
  });

  test("usePayments.restore stays quiet and skips refresh when store restore cancels", async () => {
    const win = new Window({ url: "https://example.test" });
    const keys = [
      "window",
      "document",
      "HTMLElement",
      "Node",
      "Event",
      "MouseEvent",
      "IS_REACT_ACT_ENVIRONMENT",
    ] as const;
    const saved = new Map(
      keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
    );
    const assign = (key: string, value: unknown) =>
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    assign("window", win);
    assign("document", win.document);
    assign("HTMLElement", win.HTMLElement);
    assign("Node", win.Node);
    assign("Event", win.Event);
    assign("MouseEvent", win.MouseEvent);
    assign("IS_REACT_ACT_ENVIRONMENT", true);
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    let latestSession: ReturnType<typeof usePayments> | null = null;
    const store = createAppleStore(catalog);
    const dummyApi = { current: {}, open: {}, prepare: {}, sync: {} } as any;
    function Harness() {
      latestSession = usePayments({ api: dummyApi, catalog, store, enabled: true });
      return null;
    }
    try {
      refreshCalls = 0;
      await act(async () => {
        root.render(<Harness />);
      });
      const beforeRestoreRefreshes = refreshCalls;
      syncResult = { status: "cancelled" };
      await act(async () => {
        await latestSession!.restore();
      });
      expect(latestSession!.notice).toBe("");
      expect(refreshCalls).toBe(beforeRestoreRefreshes);

      syncResult = { status: "synced" };
      await act(async () => {
        await latestSession!.restore();
      });
      expect(latestSession!.notice).toBe("Purchases synced.");
      expect(refreshCalls).toBe(beforeRestoreRefreshes + 1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      await win.happyDOM.close();
    }
  });

  test("AlertDialog wraps one/ui directly and supports preventOneHandler on AlertDialogAction", async () => {
    const markup = renderToStaticMarkup(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete item?</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction destructive>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    );
    expect(markup).toContain("Delete item?");
    expect(markup).toContain("This cannot be undone.");
    expect(markup).toContain("Cancel");
    expect(markup).toContain("Delete");

    const win = new Window({ url: "https://example.test" });
    const keys = [
      "window",
      "document",
      "HTMLElement",
      "Node",
      "Event",
      "MouseEvent",
      "IS_REACT_ACT_ENVIRONMENT",
    ] as const;
    const saved = new Map(
      keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
    );
    const assign = (key: string, value: unknown) =>
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    assign("window", win);
    assign("document", win.document);
    assign("HTMLElement", win.HTMLElement);
    assign("Node", win.Node);
    assign("Event", win.Event);
    assign("MouseEvent", win.MouseEvent);
    assign("IS_REACT_ACT_ENVIRONMENT", true);
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    let openChanges = 0;
    let actionClicks = 0;
    const root = createRoot(container as unknown as HTMLElement);
    try {
      await act(async () => {
        root.render(
          <AlertDialog
            open
            onOpenChange={() => {
              openChanges += 1;
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Confirm</AlertDialogTitle>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogAction
                  destructive
                  onClick={(e) => {
                    (e as { preventOneHandler?: () => void } | undefined)?.preventOneHandler?.();
                    actionClicks += 1;
                  }}
                >
                  Confirm
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>,
        );
      });
      const btn = container.querySelector("button") as HTMLButtonElement;
      await act(async () => {
        btn.click();
      });
      expect(actionClicks).toBe(1);
      expect(openChanges).toBe(0);
    } finally {
      await act(async () => {
        root.unmount();
      });
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      await win.happyDOM.close();
    }
  });

  test("RootShell accepts lightColor, darkColor, lang, appleAppId, and head props across native and web exports", () => {
    const props: RootShellProps = {
      lang: "en",
      lightColor: "#faf9f6",
      darkColor: "#0c1220",
      appleAppId: "6805446871",
      head: <meta name="custom-head" content="1" />,
    };
    expect(renderToStaticMarkup(<RootShell {...props} />)).toContain('data-slot="root"');
    const webHtml = renderToStaticMarkup(<WebRootShell {...props} />);
    expect(webHtml).toContain('data-light="#faf9f6"');
    expect(webHtml).toContain('data-dark="#0c1220"');
    expect(webHtml).toContain('<meta name="apple-itunes-app" content="app-id=6805446871"/>');
    expect(webHtml).toContain('name="custom-head"');

    const withArg = renderToStaticMarkup(
      <WebRootShell appleAppId="id6805446871" appleAppArgument="https://example.com/open" />,
    );
    expect(withArg).toContain(
      '<meta name="apple-itunes-app" content="app-id=6805446871, app-argument=https://example.com/open"/>',
    );

    const placeholder = renderToStaticMarkup(<WebRootShell appleAppId="YOUR_APP_ID" />);
    expect(placeholder).not.toContain("apple-itunes-app");
  });
});
