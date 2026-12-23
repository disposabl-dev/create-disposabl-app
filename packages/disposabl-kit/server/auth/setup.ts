import { setupConvexAuth, getAuthUserId } from "@convex-dev/auth/server";
import { setupEmailPassword } from "@convex-dev/auth/methods/email-password/server";
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server";
import { setupGoogle, vGoogleProfile } from "@convex-dev/auth/methods/google/server";
import { setupApple, vAppleProfile } from "@convex-dev/auth/methods/apple/server";
import {
  internalMutationGeneric,
  mutationGeneric,
  queryGeneric,
  type ApiFromModules,
  type FunctionReference,
  type RegisteredMutation,
  type RegisteredQuery,
} from "convex/server";
import { ConvexError, type PropertyValidators, v } from "convex/values";
import { emailSenderSettings, providerLabel, providerSettings } from "./providers";

type EmailPasswordOptions = Parameters<typeof setupEmailPassword>[1];

type Components = {
  auth: Parameters<typeof setupConvexAuth>[0]["component"];
  authUsername: Parameters<typeof setupUsernamePassword>[1]["usernameComponent"];
  authPassword: Parameters<typeof setupUsernamePassword>[1]["component"];
  authGoogle: Parameters<typeof setupGoogle>[1]["component"];
  authApple: Parameters<typeof setupApple>[1]["component"];
};

type EmailPasswordComponents = {
  auth: Parameters<typeof setupConvexAuth>[0]["component"];
  authEmail: EmailPasswordOptions["component"];
  authPassword: EmailPasswordOptions["passwordComponent"];
  resend: { lib: { sendEmail: EmailPasswordOptions["emailSender"]["sendEmail"] } };
  authGoogle: Parameters<typeof setupGoogle>[1]["component"];
  authApple: Parameters<typeof setupApple>[1]["component"];
  authUsername?: {
    public: {
      getUsername: FunctionReference<"query", "internal", { userId: string }, string | null>;
    };
  };
};

const method = v.union(
  v.object({ name: v.literal("emailPassword"), profile: v.object({}) }),
  v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }),
  v.object({ name: v.literal("google"), profile: vGoogleProfile }),
  v.object({ name: v.literal("apple"), profile: vAppleProfile }),
);

export const createUser = internalMutationGeneric({
  args: { method },
  returns: v.id("users"),
  handler: async (ctx, { method }) => {
    if (method.name === "emailPassword" || method.name === "usernamePassword") {
      return ctx.db.insert("users", {});
    }
    // Never merge identities by email. Keep a display label for consent.
    const { email, emailVerified } = method.profile;
    return ctx.db.insert("users", {
      provider: method.name,
      verifiedEmail: emailVerified ? email : undefined,
    });
  },
});

// Keep OAuth validators stable when deployment variables change. Refuse a
// ticket issued before a provider was disabled, including on first sign-up.
export function checkProvider(
  env: Parameters<typeof providerSettings>[0],
  options: { enabled?: boolean } = {},
) {
  const enabled = options.enabled ?? true;
  return internalMutationGeneric({
    args: { method, userId: v.id("users") },
    returns: v.null(),
    handler: (_ctx, { method }) => {
      const settings = providerSettings(env, enabled);
      const isPassword = method.name === "emailPassword" || method.name === "usernamePassword";
      if (!settings.enabled || (!isPassword && !settings[method.name])) {
        throw new ConvexError("Sign-in is unavailable.");
      }
      return null;
    },
  });
}

// Keep the same exported API and component names across feature changes.
// A disabled endpoint rejects before invoking any credential/session operation.
function gate<A extends Record<string, unknown>, R>(
  fn: RegisteredMutation<"public", A, R>,
  args: PropertyValidators,
  enabled: boolean,
  errorMessage = "This sign-in method is unavailable.",
): RegisteredMutation<"public", A, R> {
  if (enabled) return fn;
  return mutationGeneric({
    args,
    returns: v.null(),
    handler: () => {
      throw new ConvexError(errorMessage);
    },
  });
}

function gateQuery<A extends Record<string, unknown>, R>(
  fn: RegisteredQuery<"public", A, R>,
  args: PropertyValidators,
  enabled: boolean,
): RegisteredQuery<"public", A, R> {
  if (enabled) return fn;
  return queryGeneric({
    args,
    returns: v.object({
      success: v.literal(false),
      userError: v.object({ error: v.literal("INVALID_CHALLENGE") }),
    }),
    handler: async () => ({
      success: false as const,
      userError: { error: "INVALID_CHALLENGE" as const },
    }),
  });
}

export function setupAuth(
  components: Components,
  callbacks: ApiFromModules<{
    auth: { createUser: typeof createUser; onSignIn: ReturnType<typeof checkProvider> };
  }>["auth"],
  env: Parameters<typeof providerSettings>[0],
  options: { enabled?: boolean } = {},
) {
  const enabled = options.enabled ?? true;
  const credentials = { username: v.string(), password: v.string() };
  const settings = providerSettings(env, enabled);
  const { google, apple, site } = settings;
  const auth = setupConvexAuth({ component: components.auth, accessTokenTtlSeconds: 1800 });
  const password = setupUsernamePassword(auth, {
    component: components.authPassword,
    usernameComponent: components.authUsername,
  }).attachUserCallbacks(callbacks);
  // With no allowed origins the library declines all start requests.
  const googleAuth = setupGoogle(auth, {
    component: components.authGoogle,
    allowedRedirectOrigins: google ? [site] : [],
  }).attachUserCallbacks(callbacks);
  const appleAuth = setupApple(auth, {
    component: components.authApple,
    allowedRedirectOrigins: apple ? [site] : [],
  }).attachUserCallbacks(callbacks);

  const providers = queryGeneric({
    args: {},
    returns: v.object({
      enabled: v.boolean(),
      google: v.boolean(),
      apple: v.boolean(),
      email: v.boolean(),
      site: v.string(),
      mobileReturn: v.string(),
    }),
    handler: () => ({ ...settings, email: false }),
  });
  const account = queryGeneric({
    args: {},
    returns: v.union(v.null(), v.object({ label: v.string(), username: v.union(v.null(), v.string()) })),
    handler: async (ctx) => {
      const userId = enabled ? await getAuthUserId(ctx) : null;
      if (!userId) return null;
      const user = await ctx.db.get("users", userId);
      if (!user) return null;
      const username = user.provider
        ? null
        : await ctx.runQuery(components.authUsername.public.getUsername, { userId });
      return { username, label: username ?? user.verifiedEmail ?? providerLabel(user.provider) };
    },
  });
  return {
    providers,
    account,
    signOut: auth.signOut,
    refreshSession: gate(auth.refreshSession, { refreshToken: v.string() }, enabled),
    isAuthenticated: enabled
      ? auth.isAuthenticated
      : queryGeneric({ args: {}, returns: v.boolean(), handler: async () => false }),
    signUpWithUsernamePassword: gate(password.signUpWithUsernamePassword, credentials, enabled),
    signInWithUsernamePassword: gate(password.signInWithUsernamePassword, credentials, enabled),
    changePassword: gate(password.changePassword, {
      currentPassword: v.string(),
      newPassword: v.string(),
      signOutOtherSessions: v.optional(v.boolean()),
    }, enabled),
    ...googleAuth,
    ...appleAuth,
  };
}

export function setupEmailPasswordAuth(
  components: EmailPasswordComponents,
  callbacks: ApiFromModules<{
    auth: { createUser: typeof createUser; onSignIn: ReturnType<typeof checkProvider> };
  }>["auth"],
  env: Parameters<typeof providerSettings>[0],
  options: { enabled?: boolean; appName?: string; fallbackDomain?: string } = {},
) {
  const enabled = options.enabled ?? true;
  const credentials = { email: v.string(), password: v.string() };
  const linkArgs = { emailCode: v.string(), browserSecret: v.string() };
  const emailOptions = {
    appName: options.appName,
    fallbackDomain: options.fallbackDomain,
  };
  const settings = providerSettings(env, enabled, emailOptions);
  const { google, apple, email: emailConfigured, site } = settings;
  const sender = emailSenderSettings(env, site, emailOptions);
  const auth = setupConvexAuth({ component: components.auth, accessTokenTtlSeconds: 1800 });
  const emailPassword = setupEmailPassword(auth, {
    component: components.authEmail,
    passwordComponent: components.authPassword,
    emailSender: {
      kind: "resend",
      sendEmail: components.resend.lib.sendEmail,
      apiKey: sender.apiKey,
      from: sender.from || "App <auth@invalid.local>",
    },
    urls: {
      signUp: `${site}/validate-email`,
      changeEmail: `${site}/confirm-email-change`,
      recovery: `${site}/reset-password`,
    },
  }).attachUserCallbacks(callbacks);

  const googleAuth = setupGoogle(auth, {
    component: components.authGoogle,
    allowedRedirectOrigins: google ? [site] : [],
  }).attachUserCallbacks(callbacks);
  const appleAuth = setupApple(auth, {
    component: components.authApple,
    allowedRedirectOrigins: apple ? [site] : [],
  }).attachUserCallbacks(callbacks);

  const providers = queryGeneric({
    args: {},
    returns: v.object({
      enabled: v.boolean(),
      google: v.boolean(),
      apple: v.boolean(),
      email: v.boolean(),
      site: v.string(),
      mobileReturn: v.string(),
    }),
    handler: () => settings,
  });

  const account = queryGeneric({
    args: {},
    returns: v.union(
      v.null(),
      v.object({
        label: v.string(),
        email: v.union(v.null(), v.string()),
        hasPassword: v.boolean(),
      }),
    ),
    handler: async (ctx) => {
      const userId = enabled ? await getAuthUserId(ctx) : null;
      if (!userId) return null;
      const user = await ctx.db.get("users", userId);
      if (!user) return null;
      const email = user.provider
        ? null
        : await ctx.runQuery(components.authEmail.verifiedEmails.getPrimaryEmail, { userId });
      const legacyUsername =
        !email && !user.provider && components.authUsername
          ? await ctx.runQuery(components.authUsername.public.getUsername, { userId })
          : null;
      return {
        email: email ?? user.verifiedEmail ?? null,
        hasPassword: !user.provider,
        label: email ?? legacyUsername ?? user.verifiedEmail ?? providerLabel(user.provider),
      };
    },
  });

  const emailUnavailable = "Email delivery is unavailable right now. Please try again later.";
  const canSendEmail = enabled && emailConfigured;

  return {
    providers,
    account,
    signOut: auth.signOut,
    refreshSession: gate(auth.refreshSession, { refreshToken: v.string() }, enabled),
    isAuthenticated: enabled
      ? auth.isAuthenticated
      : queryGeneric({ args: {}, returns: v.boolean(), handler: async () => false }),
    signUpWithEmailPassword: gate(
      emailPassword.signUpWithEmailPassword,
      credentials,
      canSendEmail,
      emailUnavailable,
    ),
    completeSignUpWithEmailPassword: gate(
      emailPassword.completeSignUpWithEmailPassword,
      linkArgs,
      enabled,
    ),
    signInWithEmailPassword: gate(emailPassword.signInWithEmailPassword, credentials, enabled),
    changePassword: gate(
      emailPassword.changePassword,
      {
        currentPassword: v.string(),
        newPassword: v.string(),
        signOutOtherSessions: v.optional(v.boolean()),
      },
      enabled,
    ),
    startChangeEmail: gate(
      emailPassword.startChangeEmail,
      { newEmail: v.string(), currentPassword: v.string() },
      canSendEmail,
      emailUnavailable,
    ),
    completeChangeEmail: gate(emailPassword.completeChangeEmail, linkArgs, enabled),
    startPasswordRecovery: gate(
      emailPassword.startPasswordRecovery,
      { email: v.string() },
      canSendEmail,
      emailUnavailable,
    ),
    checkPasswordRecovery: gateQuery(emailPassword.checkPasswordRecovery, linkArgs, enabled),
    completePasswordRecovery: gate(
      emailPassword.completePasswordRecovery,
      { ...linkArgs, newPassword: v.string() },
      enabled,
    ),
    ...googleAuth,
    ...appleAuth,
  };
}
