import {
  defineTable,
  internalMutationGeneric,
  internalQueryGeneric,
  type GenericDataModel,
  type GenericMutationCtx,
} from "convex/server";
import { ConvexError, v, type GenericId } from "convex/values";

export const paymentTables = {
  storeAccounts: defineTable({ userId: v.id("users"), token: v.string() })
    .index("by_user", ["userId"])
    .index("by_token", ["token"]),
};

type AccountCtx = Pick<GenericMutationCtx<GenericDataModel>, "db">;
type UserId = GenericId<"users">;

async function accountFor(ctx: AccountCtx, userId: UserId) {
  const row = await ctx.db
    .query("storeAccounts")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
  if (!row) return null;
  const id = typeof row._id === "string" && ctx.db.normalizeId("storeAccounts", row._id);
  if (!id || typeof row.token !== "string") throw new ConvexError("Invalid store account.");
  return { id, token: row.token };
}

export async function deleteStoreAccount(ctx: AccountCtx, userId: UserId) {
  const row = await accountFor(ctx, userId);
  if (row) await ctx.db.delete("storeAccounts", row.id);
}

// Use an opaque, stable store token. Never accept an account binding from a client.
export const storeAccount = internalMutationGeneric({
  args: { userId: v.id("users") },
  returns: v.string(),
  handler: async (ctx, { userId }) => {
    if (!(await ctx.db.get("users", userId))) throw new ConvexError("Account unavailable.");
    const existing = await accountFor(ctx, userId);
    if (existing) return existing.token;
    const token = crypto.randomUUID();
    await ctx.db.insert("storeAccounts", { userId, token });
    return token;
  },
});

export const owner = internalQueryGeneric({
  args: { token: v.string() },
  returns: v.union(v.id("users"), v.null()),
  handler: async (ctx, { token }) => {
    const row = await ctx.db
      .query("storeAccounts")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    return row && (await ctx.db.get("users", row.userId)) ? row.userId : null;
  },
});
