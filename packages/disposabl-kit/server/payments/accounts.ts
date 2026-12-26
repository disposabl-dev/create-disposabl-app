import {
  internalMutationGeneric,
  internalQueryGeneric,
  type GenericDataModel,
  type GenericMutationCtx,
} from "convex/server";
import { ConvexError, v, type GenericId } from "convex/values";

/**
 * Deprecated: store tokens now live directly on `authTables.users` (`storeToken` + `by_storeToken`),
 * so apps need zero separate payment tables. Kept as an empty object for backwards compatibility.
 */
export const paymentTables = {};

type AccountCtx = Pick<GenericMutationCtx<GenericDataModel>, "db">;
type UserId = GenericId<"users">;

/**
 * Deprecated no-op: `storeToken` lives on the `users` document and is removed atomically
 * when the `users` document is deleted.
 */
export async function deleteStoreAccount(_ctx: AccountCtx, _userId: UserId) {}

// Use an opaque, stable RFC 4122 UUID stored on the user document (required by
// Apple StoreKit 2 `appAccountToken` and reused for Google Play `obfuscatedAccountId`).
// Never accept an account binding from a client.
export const storeAccount = internalMutationGeneric({
  args: { userId: v.id("users") },
  returns: v.string(),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get("users", userId);
    if (!user) throw new ConvexError("Account unavailable.");
    const existing = (user as { storeToken?: unknown }).storeToken;
    if (typeof existing === "string" && existing.length > 0) return existing;
    const token = crypto.randomUUID();
    await ctx.db.patch("users", userId, { storeToken: token } as never);
    return token;
  },
});

export const owner = internalQueryGeneric({
  args: { token: v.string() },
  returns: v.union(v.id("users"), v.null()),
  handler: async (ctx, { token }) => {
    const normalized = token.trim().toLowerCase();
    if (!normalized) return null;
    const user = await ctx.db
      .query("users")
      .withIndex("by_storeToken", (q) => q.eq("storeToken", normalized))
      .unique();
    return user ? (user._id as UserId) : null;
  },
});
