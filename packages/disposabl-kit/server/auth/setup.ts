import { getAuthUserId, setupConvexAuth } from "@convex-dev/auth/server";
import { setupApple, vAppleProfile } from "@convex-dev/auth/methods/apple/server";
import { setupEmailPassword } from "@convex-dev/auth/methods/email-password/server";
import { setupGoogle, vGoogleProfile } from "@convex-dev/auth/methods/google/server";
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server";
import {
  internalMutationGeneric,
  mutationGeneric,
  queryGeneric,
  type ApiFromModules,
  type FunctionReference,
  type GenericQueryCtx,
  type RegisteredMutation,
  type RegisteredQuery,
} from "convex/server";
import {
  ConvexError,
  v,
  type GenericId,
  type GenericValidator,
  type Infer,
  type PropertyValidators,
} from "convex/values";
import { emailSenderSettings, providerLabel, providerSettings } from "./providers";

type EmailPasswordOptions = Parameters<typeof setupEmailPassword>[1];
type AuthEnv = Parameters<typeof providerSettings>[0];
type UserCallbacks = ApiFromModules<{
  auth: { createUser: typeof createUser; onSignIn: ReturnType<typeof checkProvider> };
}>["auth"];
type SharedComponents = {
  auth: Parameters<typeof setupConvexAuth>[0]["component"];
  authGoogle: Parameters<typeof setupGoogle>[1]["component"];
  authApple: Parameters<typeof setupApple>[1]["component"];
};
type Components = SharedComponents & {
  authUsername: Parameters<typeof setupUsernamePassword>[1]["usernameComponent"];
  authPassword: Parameters<typeof setupUsernamePassword>[1]["component"];
};
type EmailPasswordComponents = SharedComponents & {
  authEmail: EmailPasswordOptions["component"];
  authPassword: EmailPasswordOptions["passwordComponent"];
  resend: { lib: { sendEmail: EmailPasswordOptions["emailSender"]["sendEmail"] } };
  authUsername?: {
    public: {
      getUsername: FunctionReference<"query", "internal", { userId: string }, string | null>;
    };
  };
};
type UserRecord = { provider?: "google" | "apple"; verifiedEmail?: string };

const method = v.union(
  v.object({ name: v.literal("emailPassword"), profile: v.object({}) }),
  v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }),
  v.object({ name: v.literal("google"), profile: vGoogleProfile }),
  v.object({ name: v.literal("apple"), profile: vAppleProfile }),
);
const changePasswordArgs = {
  currentPassword: v.string(),
  newPassword: v.string(),
  signOutOtherSessions: v.optional(v.boolean()),
};

export const createUser = internalMutationGeneric({
  args: { method },
  returns: v.id("users"),
  handler: async (ctx, { method }) =>
    method.name === "emailPassword" || method.name === "usernamePassword"
      ? ctx.db.insert("users", {})
      : ctx.db.insert("users", {
          provider: method.name,
          verifiedEmail: method.profile.emailVerified ? method.profile.email : undefined,
        }),
});

export function checkProvider(env: AuthEnv, options: { enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  return internalMutationGeneric({
    args: { method, userId: v.id("users") },
    returns: v.null(),
    handler: (_ctx, { method }) => {
      const settings = providerSettings(env, enabled),
        isPassword = method.name === "emailPassword" || method.name === "usernamePassword";
      if (!settings.enabled || (!isPassword && !settings[method.name]))
        throw new ConvexError("Sign-in is unavailable.");
      return null;
    },
  });
}

function gate<A extends Record<string, unknown>, R>(
  fn: RegisteredMutation<"public", A, R>,
  args: PropertyValidators,
  enabled: boolean,
  errorMessage = "This sign-in method is unavailable.",
): RegisteredMutation<"public", A, R> {
  return enabled
    ? fn
    : mutationGeneric({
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
  return enabled
    ? fn
    : queryGeneric({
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

function makeAccountQuery<V extends GenericValidator>(
  enabled: boolean,
  itemValidator: V,
  resolve: (
    ctx: GenericQueryCtx<any>,
    userId: GenericId<"users">,
    user: UserRecord,
  ) => Promise<Infer<V>>,
) {
  return queryGeneric({
    args: {},
    returns: v.union(v.null(), itemValidator),
    handler: async (ctx) => {
      const userId = enabled ? await getAuthUserId(ctx) : null,
        user = userId ? ((await ctx.db.get("users", userId)) as UserRecord | null) : null;
      return userId && user ? resolve(ctx, userId, user) : null;
    },
  });
}

function buildSharedAuth(
  components: SharedComponents,
  callbacks: UserCallbacks,
  env: AuthEnv,
  enabled: boolean,
  emailOptions?: { appName?: string; fallbackDomain?: string },
) {
  const settings = providerSettings(env, enabled, emailOptions),
    { google, apple, site } = settings;
  const auth = setupConvexAuth({ component: components.auth, accessTokenTtlSeconds: 1800 });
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
    handler: () => (emailOptions ? settings : { ...settings, email: false }),
  });
  return {
    auth,
    settings,
    common: {
      providers,
      signOut: auth.signOut,
      refreshSession: gate(auth.refreshSession, { refreshToken: v.string() }, enabled),
      isAuthenticated: enabled
        ? auth.isAuthenticated
        : queryGeneric({ args: {}, returns: v.boolean(), handler: async () => false }),
      ...googleAuth,
      ...appleAuth,
    },
  };
}

export function setupAuth(
  components: Components,
  callbacks: UserCallbacks,
  env: AuthEnv,
  options: { enabled?: boolean } = {},
) {
  const enabled = options.enabled ?? true,
    credentials = { username: v.string(), password: v.string() };
  const { auth, common } = buildSharedAuth(components, callbacks, env, enabled);
  const password = setupUsernamePassword(auth, {
    component: components.authPassword,
    usernameComponent: components.authUsername,
  }).attachUserCallbacks(callbacks);
  const account = makeAccountQuery(
    enabled,
    v.object({ label: v.string(), username: v.union(v.null(), v.string()) }),
    async (ctx, userId, user) => {
      const username = user.provider
        ? null
        : await ctx.runQuery(components.authUsername.public.getUsername, { userId });
      return { username, label: username ?? user.verifiedEmail ?? providerLabel(user.provider) };
    },
  );
  return {
    ...common,
    account,
    signUpWithUsernamePassword: gate(password.signUpWithUsernamePassword, credentials, enabled),
    signInWithUsernamePassword: gate(password.signInWithUsernamePassword, credentials, enabled),
    changePassword: gate(password.changePassword, changePasswordArgs, enabled),
  };
}

export function setupEmailPasswordAuth(
  components: EmailPasswordComponents,
  callbacks: UserCallbacks,
  env: AuthEnv,
  options: { enabled?: boolean; appName?: string; fallbackDomain?: string } = {},
) {
  const enabled = options.enabled ?? true,
    credentials = { email: v.string(), password: v.string() },
    linkArgs = { emailCode: v.string(), browserSecret: v.string() };
  const emailOptions = { appName: options.appName, fallbackDomain: options.fallbackDomain };
  const { auth, settings, common } = buildSharedAuth(
    components,
    callbacks,
    env,
    enabled,
    emailOptions,
  );
  const sender = emailSenderSettings(env, settings.site, emailOptions);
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
      signUp: `${settings.site}/validate-email`,
      changeEmail: `${settings.site}/confirm-email-change`,
      recovery: `${settings.site}/reset-password`,
    },
  }).attachUserCallbacks(callbacks);
  const account = makeAccountQuery(
    enabled,
    v.object({ label: v.string(), email: v.union(v.null(), v.string()), hasPassword: v.boolean() }),
    async (ctx, userId, user) => {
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
  );
  const emailUnavailable = "Email delivery is unavailable right now. Please try again later.",
    canSendEmail = enabled && settings.email;
  return {
    ...common,
    account,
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
    changePassword: gate(emailPassword.changePassword, changePasswordArgs, enabled),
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
  };
}
