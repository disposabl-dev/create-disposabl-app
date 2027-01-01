import { afterEach, describe, expect, test } from "bun:test";
import { emailAuthErrorMessage, formatAuthError, maskIdentity } from "../client/auth/client";
import {
  applyDeviceCodeChars,
  createReturnToHelpers,
  formatDeviceCode,
  formatDeviceCodeCopy,
  normalizeDeviceCode,
  readStoredDeviceCode,
  sanitizeReturnTo,
  writeStoredDeviceCode,
} from "../client/auth/ui/DeviceCodeInput";

const originalWindow = globalThis.window;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    globalThis.window = originalWindow;
  }
});

describe("auth UI helpers", () => {
  test("formatAuthError handles username, email, and custom fallback errors", () => {
    expect(formatAuthError({ error: "USERNAME_TAKEN" })).toContain("username is taken");
    expect(formatAuthError({ error: "EMAIL_TAKEN" })).toContain("email already exists");
    expect(formatAuthError({ error: "INVALID_EMAIL" })).toContain("valid email");
    expect(formatAuthError({ error: "MISSING_SECRET" })).toContain("same browser or app");
    expect(formatAuthError({ error: "PASSWORD_TOO_SHORT", minimumLength: 10 })).toBe(
      "Use at least 10 characters.",
    );
    expect(formatAuthError({ error: "PASSWORD_TOO_LONG", maximumLength: 64 })).toBe(
      "Use at most 64 characters.",
    );
    expect(formatAuthError({ error: "RATE_LIMITED", retryAfterMs: 2500 })).toBe(
      "Too many attempts. Try again in 3 seconds.",
    );
    expect(formatAuthError({ error: "UNKNOWN_CODE" })).toBe(
      "Check your username and password and try again.",
    );
    expect(formatAuthError({ error: "USER_NOT_FOUND" })).toBe(
      "Check your username and password and try again.",
    );
    expect(emailAuthErrorMessage({ error: "USER_NOT_FOUND" })).toBe(
      "No account found with that email address.",
    );
    expect(formatAuthError({ error: "UNKNOWN_CODE" }, "Custom fallback")).toBe("Custom fallback");
  });

  test("maskIdentity masks emails, usernames, and short strings", () => {
    expect(maskIdentity("alice@example.com")).toBe("a••••@example.com");
    expect(maskIdentity("  bob@disposabl.dev  ")).toBe("b••••@disposabl.dev");
    expect(maskIdentity("a@b.co")).toBe("a@••••");
    expect(maskIdentity("username")).toBe("us••••");
    expect(maskIdentity("ab")).toBe("••••");
  });

  test("applyDeviceCodeChars and formatDeviceCodeCopy normalize hex input and hyphenation", () => {
    const empty = Array<string>(8).fill("");
    expect(applyDeviceCodeChars(empty, 0, "---")).toBeNull();

    const pasted = applyDeviceCodeChars(empty, 3, "a1b2-c3d4");
    expect(pasted).toEqual({
      next: ["A", "1", "B", "2", "C", "3", "D", "4"],
      focusIndex: 7,
    });
    expect(formatDeviceCodeCopy(pasted!.next)).toBe("A1B2-C3D4");

    const partial = applyDeviceCodeChars(empty, 1, "9f");
    expect(partial).toEqual({
      next: ["", "9", "F", "", "", "", "", ""],
      focusIndex: 3,
    });
    expect(formatDeviceCodeCopy(["A", "1", "B", "", "", "", "", ""])).toBe("A1B");
  });

  test("sanitizeReturnTo and createReturnToHelpers enforce patterns and TTL expiry", () => {
    expect(sanitizeReturnTo("/connect?request=abc_123-XYZ")).toBe("/connect?request=abc_123-XYZ");
    expect(sanitizeReturnTo("https://evil.example/connect?request=abc")).toBeUndefined();
    expect(sanitizeReturnTo("/apps/app_123")).toBeUndefined();
    expect(sanitizeReturnTo("/apps/app_123", [/^\/apps\/[A-Za-z0-9_-]+$/])).toBe("/apps/app_123");
    expect(sanitizeReturnTo("//evil.example", [/^\/[\w/.-]+$/])).toBeUndefined();
    expect(sanitizeReturnTo("/\\evil.example", [/^\/.+$/])).toBeUndefined();

    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    };

    const helpers = createReturnToHelpers("test.returnTo.v1", [/^\/apps\/[A-Za-z0-9_-]+$/], 1_000);
    helpers.write("/apps/my-app", 10_000);
    expect(helpers.read(10_500)).toBe("/apps/my-app");
    expect(helpers.read(11_001)).toBeUndefined();
    expect(store.has("test.returnTo.v1")).toBe(false);

    helpers.write("/connect?request=req_1", 20_000);
    helpers.write(undefined);
    expect(helpers.read(20_000)).toBeUndefined();
  });

  test("normalizeDeviceCode, formatDeviceCode, and sessionStorage helpers round-trip safely", () => {
    expect(normalizeDeviceCode("ab12-cd34")).toBe("AB12CD34");
    expect(normalizeDeviceCode("  ab12 cd34  ")).toBe("AB12CD34");
    expect(normalizeDeviceCode("short")).toBe("");
    expect(normalizeDeviceCode("ZZZZ1234")).toBe("");
    expect(normalizeDeviceCode(null)).toBe("");

    expect(formatDeviceCode("ab12cd34")).toBe("AB12-CD34");
    expect(formatDeviceCode("invalid")).toBe("");

    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    };

    writeStoredDeviceCode("req_1", "de12-fa34");
    expect(readStoredDeviceCode("req_1")).toBe("DE12FA34");
    expect(readStoredDeviceCode("req_2")).toBe("");

    writeStoredDeviceCode("req_1", undefined);
    expect(readStoredDeviceCode("req_1")).toBe("");

    // Storage errors are swallowed cleanly
    (globalThis as { window?: unknown }).window = {
      sessionStorage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("denied");
        },
        removeItem: () => {
          throw new Error("denied");
        },
      },
    };
    expect(() => writeStoredDeviceCode("req_1", "ABCD1234")).not.toThrow();
    expect(readStoredDeviceCode("req_1")).toBe("");
  });
});
