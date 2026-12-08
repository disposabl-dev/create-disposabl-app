import { setupGoogle, vGoogleProfile } from "@convex-dev/auth/methods/google/server";
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server";
import { getAuthUserId, setupConvexAuth } from "@convex-dev/auth/server";
import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import type { RegisteredMutation } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "../../backend/convex/_generated/api";
import type { Id } from "../../backend/convex/_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx } from "../../backend/convex/_generated/server";
import { GOOGLE_NATIVE_RETURN, GOOGLE_WEB_RETURN, googleComponent, googleEnabled, siteOrigin } from "./authSettings";
import { platform } from "./platform";

const auth = setupConvexAuth({ component: components.auth, refreshInactivityTimeoutSeconds: 7 * 86_400 });
const sessionArgs = { refreshToken: v.string() };
export const refreshSession: typeof auth.refreshSession = platform.authentication ? auth.refreshSession : mutation({
  args: sessionArgs, returns: v.object({ kind: v.literal("noSession") }), handler: () => ({ kind: "noSession" as const }),
});
export const signOut = platform.authentication ? auth.signOut : mutation({ args: sessionArgs, returns: v.null(), handler: () => null });

const password = setupUsernamePassword(auth, { component: components.authPassword, usernameComponent: components.authUsername })
  .attachUserCallbacks({ createUser: internal.auth.createPasswordUser });
const google = setupGoogle(auth, { component: googleComponent, allowedRedirectOrigins: [siteOrigin()] })
  .attachUserCallbacks({ createUser: internal.auth.createGoogleUser });

const limits = new RateLimiter(components.rateLimiter, {
  signup: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 15, shards: 5 },
  googleStart: { kind: "token bucket", rate: 120, period: MINUTE, capacity: 30, shards: 5 },
});

export const createPasswordUser = internalMutation({
  args: { method: v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }) },
  returns: v.id("users"),
  handler: ctx => ctx.db.insert("users", {}),
});

export const createGoogleUser = internalMutation({
  args: { method: v.object({ name: v.literal("google"), profile: vGoogleProfile }) },
  returns: v.id("users"),
  handler: (ctx, { method: { profile } }) => ctx.db.insert("users", {
    name: profile.name?.slice(0, 120), email: profile.email?.slice(0, 254), image: profile.picture?.slice(0, 2048),
  }),
});

export const viewer = query({
  args: {},
  returns: v.union(v.null(), v.object({ name: v.string(), email: v.string(), image: v.string() })),
  handler: async ctx => {
    if (!platform.authentication) return null;
    const userId = await getAuthUserId(ctx);
    const user = userId ? await ctx.db.get("users", userId) : null;
    if (!user || !userId) return null;
    const username = await ctx.runQuery(components.authUsername.public.getUsername, { userId });
    return { name: user.name ?? username ?? "Account", email: user.email ?? username ?? "", image: user.image ?? "" };
  },
});

export async function deleteAccountForUser(ctx: MutationCtx, userId: Id<"users">): Promise<null> {
  if (!platform.authentication) return null;
  const sessions = await ctx.runQuery(components.auth.public.listSessions, { userId });
  if (sessions.length) await ctx.runMutation(components.auth.public.revokeSessions, { sessionIds: sessions.map(s => s.sessionId) });
  await ctx.runMutation(components.authUsername.public.deleteUsername, { userId });
  if (googleEnabled()) await ctx.runMutation(googleComponent.provider.deleteUser, { userId }).catch(() => null);
  if (await ctx.db.get("users", userId)) await ctx.db.delete("users", userId);
  return null;
}

export const deleteAccount = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: (ctx, { userId }) => deleteAccountForUser(ctx, userId),
});

export const viewerId = query({
  args: {},
  returns: v.union(v.id("users"), v.null()),
  handler: async ctx => {
    if (!platform.authentication) return null;
    const userId = await getAuthUserId(ctx);
    return userId && await ctx.db.get("users", userId) ? userId : null;
  },
});

const authResult = v.union(
  v.object({ tokens: v.object({ accessToken: v.string(), refreshToken: v.string(), refreshTokenExpiresAt: v.number(), userId: v.string() }) }),
  v.object({ error: v.string() }),
);
const runAuth = <Args extends Record<string, unknown>, Res>(m: RegisteredMutation<"public", Args, Res>, ctx: MutationCtx, args: Args): Res =>
  (m as unknown as { _handler(ctx: MutationCtx, args: Args): Res })._handler(ctx, args);

export const passwordSession = internalMutation({
  args: { create: v.boolean(), username: v.string(), password: v.string() },
  returns: authResult,
  handler: async (ctx, { create, username, password: secret }) => {
    if (!platform.authentication) return { error: "AUTH_DISABLED" };
    if (create) {
      if ([...secret].length < 15) return { error: "PASSWORD_TOO_SHORT" };
      if (!(await limits.limit(ctx, "signup")).ok) return { error: "RATE_LIMITED" };
      const res = await runAuth(password.signUpWithUsernamePassword, ctx, { username: username.trim(), password: secret });
      return res.status === "complete" ? { tokens: res.tokens } : { error: res.userError.error };
    }
    const res = await runAuth(password.signInWithUsernamePassword, ctx, { username: username.trim(), password: secret });
    return res.status === "complete" ? { tokens: res.tokens } : { error: res.userError.error === "RATE_LIMITED" ? "RATE_LIMITED" : "INVALID_CREDENTIALS" };
  },
});

export const beginGoogle = internalMutation({
  args: { web: v.boolean(), callbackState: v.string() },
  returns: v.union(v.object({ redirect: v.string(), state: v.string() }), v.object({ error: v.string() })),
  handler: async (ctx, { web, callbackState }) => {
    if (!googleEnabled()) return { error: "GOOGLE_DISABLED" };
    if (!(await limits.limit(ctx, "googleStart")).ok) return { error: "RATE_LIMITED" };
    const redirect = new URL(web ? GOOGLE_WEB_RETURN : GOOGLE_NATIVE_RETURN, siteOrigin());
    redirect.searchParams.set("state", callbackState);
    return runAuth(google.startSignInWithGoogle, ctx, { redirectTo: redirect.href });
  },
});

export const finishGoogle = internalMutation({
  args: { code: v.string(), state: v.string() },
  returns: authResult,
  handler: async (ctx, args) => {
    if (!googleEnabled()) return { error: "GOOGLE_DISABLED" };
    const res = await runAuth(google.completeSignInWithGoogle, ctx, args);
    return res.status === "complete" ? { tokens: res.tokens } : { error: res.userError.error };
  },
});
