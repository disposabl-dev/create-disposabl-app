import { internalMutationGeneric, internalQueryGeneric } from "convex/server";
import { ConvexError, v, type GenericId } from "convex/values";

// Opaque RFC 4122 UUID on `authTables.users` (Apple appAccountToken & Google Play obfuscatedAccountId).
export const storeAccount = internalMutationGeneric({
  args: { userId: v.id("users") },
  returns: v.string(),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get("users", userId);
    if (!user) throw new ConvexError("Account unavailable.");
    const existing = (user as { storeToken?: unknown }).storeToken;
    if (typeof existing === "string" && existing.length > 0) return existing;
    const token = crypto.randomUUID();
    await ctx.db.patch("users", userId, { storeToken: token });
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
    return user ? (user._id as GenericId<"users">) : null;
  },
});
