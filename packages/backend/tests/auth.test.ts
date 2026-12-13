import { expect, test } from "bun:test";
import { DEFAULT_MIN_PASSWORD_LENGTH } from "@convex-dev/auth/methods/username-password";
import { defineTestApp } from "convex-test";
import { defineSchema, httpRouter, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { authenticationEnabled, hasAuthentication, mobileCallback } from "@disposabl/kit/features";
import { desktopAuth, expireDesktop } from "@disposabl/kit/server/auth/desktop";
import { mobileReturn, providerSettings } from "@disposabl/kit/server/auth/providers";
import { deviceKeys, openSession, sealSession } from "../../disposabl-kit/client/auth/transfer";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";

test("the installed password method matches the signup hint", () => {
  expect(DEFAULT_MIN_PASSWORD_LENGTH).toBe(15);
});

test("authentication is opt-in and can be toggled without a schema change", () => {
  for (const config of [
    undefined,
    {},
    { features: [] },
    { features: ["files"] },
    { features: { authentication: false } },
  ]) {
    expect(hasAuthentication(config)).toBe(false);
  }
  expect(hasAuthentication({ features: ["authentication"] })).toBe(true);
  expect(hasAuthentication({ features: { authentication: true } })).toBe(true);
});

const env = {
  CONVEX_SITE_URL: "https://example.convex.site",
  SITE_URL: "https://app.example/",
  AUTH_GOOGLE_CLIENT_ID: "example-client",
  AUTH_GOOGLE_CLIENT_SECRET: "example-secret",
  AUTH_APPLE_CLIENT_ID: "example-service",
  AUTH_APPLE_TEAM_ID: "example-team",
  AUTH_APPLE_KEY_ID: "example-key",
  AUTH_APPLE_PRIVATE_KEY: "example-private",
};

test("provider settings require every credential and only disclose capabilities and origins", () => {
  expect(providerSettings(env, true)).toEqual({
    enabled: true,
    google: true,
    apple: true,
    site: "https://app.example",
    mobileReturn: "https://example.convex.site/auth/mobile",
  });
  for (const key of Object.keys(env).filter((key) => key.startsWith("AUTH_"))) {
    const result = providerSettings({ ...env, [key]: " " }, true);
    expect(result.google).toBe(!key.includes("GOOGLE"));
    expect(result.apple).toBe(!key.includes("APPLE"));
  }
  expect(providerSettings(env, false)).toMatchObject({ google: false, apple: false });
  expect(providerSettings({ ...env, CONVEX_SITE_URL: "http://localhost:3211" }, true).apple).toBe(false);
  expect(() => providerSettings({ ...env, SITE_URL: "http://insecure.example" }, true)).toThrow();
});

const http = httpRouter();
http.route({ path: "/auth/mobile", method: "GET", handler: mobileReturn });
const { createTest, api } = defineTestApp({ schema }).defineModules({
  auth: { ...desktopAuth(internal.auth.expireDesktop, true), expireDesktop },
  off: desktopAuth(internal.auth.expireDesktop, false),
  http: { default: http },
});

async function setup() {
  const t = createTest();
  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  const getSession = queryGeneric({
    args: { sessionId: v.string() },
    handler: (_ctx, { sessionId }) => (sessionId === "browser" ? { userId } : null),
  });
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.ts": async () => ({}),
    "./public.ts": async () => ({ getSession }),
  });
  const browser = t.withIdentity({ subject: "browser" });
  const { publicKey, privateKey } = await deviceKeys();
  const { id, proof, code } = await t.mutation(api.auth.startDesktop, { publicKey });
  const sealed = await sealSession(publicKey, "test-only");
  return { t, browser, id, proof, code, sealed, publicKey, privateKey, userId };
}

test("desktop requires browser authentication, matching code, device proof and private key", async () => {
  const { t, browser, id, proof, code, sealed, publicKey, privateKey, userId } = await setup();
  expect(await t.query(api.auth.desktopStatus, { request: id })).toEqual({ id, publicKey, approved: false });
  await expect(t.mutation(api.auth.approveDesktop, { id, code, sealed })).rejects.toThrow();
  expect(await t.mutation(api.auth.takeDesktop, { id, proof, cancel: false })).toBeNull();
  expect(await browser.mutation(api.auth.approveDesktop, { id, code: "XXXXXXXX", sealed })).toBe("incorrect");
  expect(await browser.mutation(api.auth.approveDesktop, { id, code, sealed })).toBe("approved");
  expect(await browser.mutation(api.auth.approveDesktop, { id, code, sealed })).toBe("expired");
  expect(await t.mutation(api.auth.takeDesktop, { id, proof: "x".repeat(44), cancel: false })).toBeNull();
  const result = await t.mutation(api.auth.takeDesktop, { id, proof, cancel: false });
  expect(result?.userId).toBe(userId);
  expect(await openSession(privateKey, result!.sealed)).toBe("test-only");
  await expect(openSession((await deviceKeys()).privateKey, result!.sealed)).rejects.toThrow();
  expect(await t.mutation(api.auth.takeDesktop, { id, proof, cancel: false })).toBeNull();
});

test("cancelled, expired, disabled and locked-out requests cannot be approved", async () => {
  const { t, browser, id, proof, code, sealed, publicKey } = await setup();
  await expect(t.mutation(api.off.startDesktop, { publicKey })).rejects.toThrow();
  expect(await t.query(api.auth.desktopStatus, { request: "bad-id" })).toBeNull();
  await t.mutation(api.auth.takeDesktop, { id, proof, cancel: true });
  expect(await browser.mutation(api.auth.approveDesktop, { id, code, sealed })).toBe("expired");
  const expired = await t.mutation(api.auth.startDesktop, { publicKey });
  await t.run((ctx) => ctx.db.patch("desktopRequests", expired.id, { expiresAt: 0 }));
  expect(await browser.mutation(api.auth.approveDesktop, { id: expired.id, code: expired.code, sealed })).toBe(
    "expired",
  );
  const locked = await t.mutation(api.auth.startDesktop, { publicKey });
  for (let i = 0; i < 5; i++) {
    await browser.mutation(api.auth.approveDesktop, { id: locked.id, code: "XXXXXXXX", sealed });
  }
  expect(await t.query(api.auth.desktopStatus, { request: locked.id })).toBeNull();
});

test("the mobile callback forwards only the one-time code to the registered app", async () => {
  const t = createTest();
  const code = "a".repeat(43);
  const response = await t.fetch(
    "/auth/mobile?convexAuthCode=" + code + "&redirectTo=https://example.com&state=private",
  );
  if (!authenticationEnabled) {
    expect(response.status).toBe(404);
    return;
  }
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe(mobileCallback + "?code=" + code);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const invalid = await t.fetch("/auth/mobile?convexAuthCode=invalid");
  expect(invalid.headers.get("Location")).toBe(mobileCallback + "?error=cancelled");
});
