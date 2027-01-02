import { afterEach, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { DesktopApprovalApi, DesktopAuthApi, SocialAuthApi } from "../client/auth/client";
import { deviceKeys, openSession } from "../client/auth/transfer";
import * as oneShim from "../client/one-mcp-shim.web";

const mockAuthState = {
  isAuthenticated: true,
  isLoading: false,
  status: null as { id: string; publicKey: ArrayBuffer; approved: boolean } | null | undefined,
  account: { label: "alice@example.com" } as { label: string } | null | undefined,
  approveResult: "approved" as "approved" | "incorrect" | "expired",
  approveCalls: [] as Array<{ id: string; code: string; sealed: ArrayBuffer }>,
  startDesktopResult: {
    id: "req_mac_1",
    code: "CAFE1234",
    proof: "proof_mac_1",
    expiresAt: Date.now() + 300_000,
  },
  openedUrls: [] as string[],
};

const apiStub = {
  desktopStatus: "desktopStatus",
  account: "account",
  approveDesktop: "approveDesktop",
  startDesktop: "startDesktop",
  takeDesktop: "takeDesktop",
  refreshSession: "refreshSession",
  providers: "providers",
} as unknown as DesktopApprovalApi & SocialAuthApi & DesktopAuthApi;

mock.module("convex/react", () => ({
  ConvexProvider: ({ children }: { children: unknown }) => children,
  useConvexAuth: () => ({
    isAuthenticated: mockAuthState.isAuthenticated,
    isLoading: mockAuthState.isLoading,
  }),
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    if (ref === "desktopStatus") return mockAuthState.status;
    if (ref === "account") return mockAuthState.account;
    if (ref === "providers")
      return {
        enabled: true,
        google: false,
        apple: false,
        email: false,
        site: "https://example.test",
        mobileReturn: "",
      };
    return undefined;
  },
  useMutation: (ref: unknown) => {
    if (ref === "approveDesktop") {
      return async (args: { id: string; code: string; sealed: ArrayBuffer }) => {
        mockAuthState.approveCalls.push(args);
        return mockAuthState.approveResult;
      };
    }
    if (ref === "startDesktop") {
      return async () => mockAuthState.startDesktopResult;
    }
    return async () => null;
  },
  useConvex: () => ({}),
}));

mock.module("@convex-dev/auth/react", () => ({
  ConvexAuthProvider: ({ children }: { children: unknown }) => children,
  useAuthActions: () => ({
    signOut: async () => {},
    setSession: async () => {},
  }),
}));

mock.module("@convex-dev/auth/methods/google/react", () => ({
  useSignInWithGoogle: () => ({ signIn: async () => ({ status: "redirect" }) }),
}));
mock.module("@convex-dev/auth/methods/apple/react", () => ({
  useSignInWithApple: () => ({ signIn: async () => ({ status: "redirect" }) }),
}));
mock.module("@convex-dev/auth/methods/oauth/react", () => ({
  useOauth: () => ({ flowError: null }),
}));

mock.module("one", () => ({
  ...oneShim,
  One: {
    ...oneShim.One,
    Linking: {
      open: async (url: string) => {
        mockAuthState.openedUrls.push(url);
      },
    },
    Clipboard: {
      setString: async () => true,
    },
  },
}));
mock.module("one/ui", () => oneShim);
mock.module("one/values", () => ({
  useCurrent: <T,>(v: T) => v,
  useDerive: <T,>(fn: () => T) => fn(),
}));

const { DesktopApprovalSection } = await import("../client/auth/ui/AuthPage.web");
const { DesktopSignInPanel } = await import("../client/auth/ui/AuthForm");
const { readStoredDeviceCode } = await import("../client/auth/ui/DeviceCodeInput");

async function withDom(
  url: string,
  run: (ctx: {
    win: Window;
    container: HTMLElement;
    replacedUrls: string[];
  }) => Promise<void> | void,
) {
  const win = new Window({ url });
  const replacedUrls: string[] = [];
  const originalReplace = win.location.replace.bind(win.location);
  Object.defineProperty(win.location, "replace", {
    configurable: true,
    value: (nextUrl: string) => {
      replacedUrls.push(nextUrl);
      try {
        originalReplace(nextUrl);
      } catch {
        /* ignore navigation errors in happy-dom */
      }
    },
  });
  const keys = [
    "window",
    "document",
    "HTMLElement",
    "HTMLInputElement",
    "Node",
    "Event",
    "MouseEvent",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>(
    keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const assign = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  assign("window", win);
  assign("document", win.document);
  assign("HTMLElement", win.HTMLElement);
  assign("HTMLInputElement", win.HTMLInputElement);
  assign("Node", win.Node);
  assign("Event", win.Event);
  assign("MouseEvent", win.MouseEvent);
  assign("IS_REACT_ACT_ENVIRONMENT", true);
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  try {
    await run({ win, container: container as unknown as HTMLElement, replacedUrls });
  } finally {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    await win.happyDOM.close();
  }
}

afterEach(() => {
  mockAuthState.isAuthenticated = true;
  mockAuthState.isLoading = false;
  mockAuthState.status = null;
  mockAuthState.account = { label: "alice@example.com" };
  mockAuthState.approveResult = "approved";
  mockAuthState.approveCalls = [];
  mockAuthState.openedUrls = [];
});

describe("One-click device approval UI", () => {
  test("renders zero manual input boxes when code is present and approves with one click", async () => {
    const { publicKey, privateKey } = await deviceKeys();
    mockAuthState.status = { id: "req_1", publicKey, approved: false };

    await withDom(
      "https://example.test/device?request=req_1&code=ab12-cd34&client=cli",
      async ({ container, replacedUrls }) => {
        const root = createRoot(container);
        try {
          await act(async () => {
            root.render(
              <DesktopApprovalSection
                api={apiStub}
                request="req_1"
                code="ab12-cd34"
                token={() => "refresh_tok_123"}
                isCli
              />,
            );
          });

          expect(container.querySelectorAll("input").length).toBe(0);
          expect(
            container.querySelector('[data-testid="device-confirmation-code"]')?.textContent,
          ).toBe("AB12-CD34");
          expect(container.textContent).toContain("alice@example.com");
          expect(readStoredDeviceCode("req_1")).toBe("AB12CD34");

          const codeEl = container.querySelector('[data-testid="device-confirmation-code"]');
          expect(codeEl?.hasAttribute("data-ph-block")).toBe(true);
          expect(codeEl?.hasAttribute("data-ph-mask")).toBe(true);

          const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
          expect(submitBtn).toBeTruthy();
          expect(submitBtn.disabled).toBe(false);
          expect(submitBtn.textContent).toContain("Approve CLI sign-in");

          await act(async () => {
            submitBtn.click();
            await new Promise((r) => setTimeout(r, 30));
          });

          expect(mockAuthState.approveCalls.length).toBe(1);
          expect(mockAuthState.approveCalls[0]!.id).toBe("req_1");
          expect(mockAuthState.approveCalls[0]!.code).toBe("AB12CD34");
          expect(await openSession(privateKey, mockAuthState.approveCalls[0]!.sealed)).toBe(
            "refresh_tok_123",
          );
          expect(readStoredDeviceCode("req_1")).toBe("");
          expect(replacedUrls).toEqual(["/device?complete=1&client=cli"]);
        } finally {
          await act(async () => {
            root.unmount();
          });
        }
      },
    );
  });

  test("retains code in sessionStorage across OAuth sign-in redirect when query param is dropped", async () => {
    const { publicKey } = await deviceKeys();
    mockAuthState.status = { id: "req_oauth", publicKey, approved: false };
    mockAuthState.isAuthenticated = false;

    await withDom(
      "https://example.test/device?request=req_oauth&code=DEADBEEF&client=cli",
      async ({ container }) => {
        const root = createRoot(container);
        try {
          // Step 1: User lands signed out with ?code=DEADBEEF -> persisted before OAuth redirect
          await act(async () => {
            root.render(
              <DesktopApprovalSection
                api={apiStub}
                request="req_oauth"
                code="DEADBEEF"
                token={() => null}
                isCli
                renderSignInSection={() => <div data-testid="signin-form">Sign in</div>}
              />,
            );
          });
          expect(container.querySelector('[data-testid="signin-form"]')).toBeTruthy();
          expect(readStoredDeviceCode("req_oauth")).toBe("DEADBEEF");

          // Unmount to simulate full-page OAuth redirect away
          await act(async () => {
            root.unmount();
          });

          // Step 2: User returns signed in, even if &code= was stripped from URL
          mockAuthState.isAuthenticated = true;
          const root2 = createRoot(container);
          try {
            await act(async () => {
              root2.render(
                <DesktopApprovalSection
                  api={apiStub}
                  request="req_oauth"
                  code={null}
                  token={() => "oauth_refresh_tok"}
                  isCli
                />,
              );
            });

            expect(container.querySelectorAll("input").length).toBe(0);
            expect(
              container.querySelector('[data-testid="device-confirmation-code"]')?.textContent,
            ).toBe("DEAD-BEEF");
            const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
            expect(submitBtn.disabled).toBe(false);
            await act(async () => {
              submitBtn.click();
              await new Promise((r) => setTimeout(r, 30));
            });
            expect(mockAuthState.approveCalls.length).toBe(1);
            expect(mockAuthState.approveCalls[0]!.code).toBe("DEADBEEF");
          } finally {
            await act(async () => {
              root2.unmount();
            });
          }
        } finally {
          await act(async () => {
            root.unmount();
          });
        }
      },
    );
  });

  test("handles expired, malformed code, and incorrect-code server error states cleanly", async () => {
    const { publicKey } = await deviceKeys();

    await withDom("https://example.test/device?request=req_err&code=BAD", async ({ container }) => {
      const root = createRoot(container);
      try {
        // Malformed URL code shows immediate error without sign-in/approve form
        mockAuthState.status = { id: "req_err", publicKey, approved: false };
        mockAuthState.isAuthenticated = false;
        await act(async () => {
          root.render(
            <DesktopApprovalSection
              api={apiStub}
              request="req_err"
              code="BAD"
              token={() => null}
              isCli
              renderSignInSection={() => <div data-testid="signin-form">Sign in</div>}
            />,
          );
        });
        expect(container.textContent).toContain("invalid code");
        expect(container.querySelector('[data-testid="signin-form"]')).toBeNull();

        // Expired request clears sessionStorage and renders status message
        mockAuthState.status = null;
        mockAuthState.isAuthenticated = true;
        await act(async () => {
          root.render(
            <DesktopApprovalSection
              api={apiStub}
              request="req_exp"
              code="11223344"
              token={() => "tok"}
              isCli
            />,
          );
        });
        expect(container.textContent).toContain("sign-in request has ended");
        expect(readStoredDeviceCode("req_exp")).toBe("");

        // Server rejects prefilled code ("incorrect") -> error stays visible after storage clear
        mockAuthState.status = { id: "req_bad_srv", publicKey, approved: false };
        mockAuthState.approveResult = "incorrect";
        await act(async () => {
          root.render(
            <DesktopApprovalSection
              api={apiStub}
              request="req_bad_srv"
              code="11223344"
              token={() => "tok"}
              isCli
            />,
          );
        });
        const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
        await act(async () => {
          submitBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
        expect(container.textContent).toContain("invalid code");
        expect(readStoredDeviceCode("req_bad_srv")).toBe("");
      } finally {
        await act(async () => {
          root.unmount();
        });
      }
    });
  });

  test("renders legacy manual-code fallback when older client omits &code=", async () => {
    const { publicKey } = await deviceKeys();
    mockAuthState.status = { id: "req_legacy", publicKey, approved: false };

    await withDom(
      "https://example.test/device?request=req_legacy&client=cli",
      async ({ container }) => {
        const root = createRoot(container);
        try {
          await act(async () => {
            root.render(
              <DesktopApprovalSection
                api={apiStub}
                request="req_legacy"
                code={null}
                token={() => "legacy_tok"}
                isCli
              />,
            );
          });

          expect(container.textContent).toContain("didn’t include a code");
          expect(container.querySelectorAll("input").length).toBe(8);
          const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
          expect(submitBtn.disabled).toBe(true);
        } finally {
          await act(async () => {
            root.unmount();
          });
        }
      },
    );
  });

  test("DesktopSignInPanel builds one-click URL including code and displays formatted confirmation code", async () => {
    const { publicKey } = await deviceKeys();
    mockAuthState.status = { id: "req_mac_1", publicKey, approved: false };
    await withDom("https://example.test", async ({ container }) => {
      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(
            <DesktopSignInPanel
              api={apiStub}
              loading={false}
              config={{
                enabled: true,
                google: false,
                apple: false,
                email: false,
                site: "https://example.test",
                mobileReturn: "",
              }}
            />,
          );
        });

        const beginBtn = container.querySelector("button") as HTMLButtonElement;
        await act(async () => {
          beginBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });

        expect(mockAuthState.openedUrls).toEqual([
          "https://example.test/device?request=req_mac_1&code=CAFE1234",
        ]);
        expect(container.textContent).toContain("CAFE-1234");
        expect(container.textContent).not.toContain("Enter this code");
        const blockedCode = container.querySelector("[data-ph-block][data-ph-mask]");
        expect(blockedCode?.textContent).toContain("CAFE-1234");
      } finally {
        await act(async () => {
          root.unmount();
        });
      }
    });
  });
});
