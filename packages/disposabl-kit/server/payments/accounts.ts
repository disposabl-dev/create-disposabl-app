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

/**
 * Idempotent one-time migration for apps upgrading from the old `storeAccounts` table.
 * Run before removing `storeAccounts` from `schema.ts` so existing Apple/Google
 * subscribers keep their original UUID on `users.storeToken`.
 */
export const migrateStoreAccounts = internalMutationGeneric({
  args: {
    batchSize: v.optional(v.number()),
    deleteMigrated: v.optional(v.boolean()),
  },
  returns: v.object({
    migrated: v.number(),
    skipped: v.number(),
    deleted: v.number(),
    hasMore: v.boolean(),
  }),
  handler: async (ctx, { batchSize = 100, deleteMigrated = true }) => {
    const limit = Math.max(1, Math.min(500, Math.floor(batchSize)));
    const rows = await ctx.db.query("storeAccounts" as never).take(limit + 1);
    const hasMore = rows.length > limit;
    const batch = hasMore ? rows.slice(0, limit) : rows;
    let migrated = 0;
    let skipped = 0;
    let deleted = 0;
    for (const raw of batch) {
      const row = raw as { _id: GenericId<"storeAccounts">; userId?: unknown; token?: unknown };
      const userId =
        typeof row.userId === "string" ? ctx.db.normalizeId("users", row.userId) : null;
      const token = typeof row.token === "string" ? row.token.trim().toLowerCase() : "";
      if (userId && token) {
        const user = await ctx.db.get("users", userId);
        const existing = (user as { storeToken?: unknown } | null)?.storeToken;
        if (user && (typeof existing !== "string" || existing.length === 0)) {
          await ctx.db.patch("users", userId, { storeToken: token } as never);
          migrated += 1;
        } else {
          skipped += 1;
        }
      } else {
        skipped += 1;
      }
      if (deleteMigrated) {
        await ctx.db.delete("storeAccounts" as never, row._id as never);
        deleted += 1;
      }
    }
    return { migrated, skipped, deleted, hasMore };
  },
});
