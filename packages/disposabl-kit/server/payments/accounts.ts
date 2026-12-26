import {
  defineTable,
  internalMutationGeneric,
  internalQueryGeneric,
  type GenericDataModel,
  type GenericMutationCtx,
  type GenericQueryCtx,
} from "convex/server";
import { ConvexError, v, type GenericId } from "convex/values";

/**
 * Deprecated: new apps do not need any separate payment tables because store tokens
 * live directly on `authTables.users` (`storeToken` + `by_storeToken`).
 * Kept intact so existing apps spreading `...paymentTables` keep their `storeAccounts`
 * indexes until they run `migrateStoreAccounts` and remove `...paymentTables` from `schema.ts`.
 */
export const paymentTables = {
  storeAccounts: defineTable({ userId: v.id("users"), token: v.string() })
    .index("by_user", ["userId"])
    .index("by_token", ["token"]),
};

type AccountReadCtx = Pick<GenericQueryCtx<GenericDataModel>, "db">;
type AccountCtx = Pick<GenericMutationCtx<GenericDataModel>, "db">;
type UserId = GenericId<"users">;

async function legacyAccountForUser(ctx: AccountReadCtx, userId: UserId) {
  try {
    const row = await ctx.db
      .query("storeAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (!row) return null;
    const raw = row as { _id?: unknown; token?: unknown };
    const id = typeof raw._id === "string" ? ctx.db.normalizeId("storeAccounts", raw._id) : null;
    const token = typeof raw.token === "string" ? raw.token.trim().toLowerCase() : "";
    return id && token ? { id, token } : null;
  } catch {
    // New apps omit the deprecated `storeAccounts` table from schema.ts.
    return null;
  }
}

async function legacyOwnerForToken(ctx: AccountReadCtx, normalizedToken: string): Promise<UserId | null> {
  try {
    const row = await ctx.db
      .query("storeAccounts")
      .withIndex("by_token", (q) => q.eq("token", normalizedToken))
      .unique();
    if (!row) return null;
    const raw = row as { userId?: unknown };
    const userId = typeof raw.userId === "string" ? ctx.db.normalizeId("users", raw.userId) : null;
    return userId && (await ctx.db.get("users", userId)) ? userId : null;
  } catch {
    // New apps omit the deprecated `storeAccounts` table from schema.ts.
    return null;
  }
}

/**
 * Deprecated: `storeToken` lives on the `users` document and is removed atomically when
 * the `users` document is deleted. Also cleans up any legacy `storeAccounts` row if present.
 */
export async function deleteStoreAccount(ctx: AccountCtx, userId: UserId) {
  const legacy = await legacyAccountForUser(ctx, userId);
  if (legacy) await ctx.db.delete("storeAccounts", legacy.id);
}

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
    // Preserve any existing binding from a legacy `storeAccounts` table before minting a new UUID.
    const legacy = await legacyAccountForUser(ctx, userId);
    const token = legacy?.token ?? crypto.randomUUID();
    await ctx.db.patch("users", userId, { storeToken: token });
    if (legacy) await ctx.db.delete("storeAccounts", legacy.id);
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
    if (user) return user._id as UserId;
    return legacyOwnerForToken(ctx, normalized);
  },
});

/**
 * Idempotent cursor-paginated migration for apps upgrading from the old `storeAccounts` table.
 * Call repeatedly with the returned `continueCursor` while `hasMore` is `true`, then remove
 * `...paymentTables` / `storeAccounts` from `schema.ts`.
 */
export const migrateStoreAccounts = internalMutationGeneric({
  args: {
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    deleteMigrated: v.optional(v.boolean()),
  },
  returns: v.object({
    migrated: v.number(),
    skipped: v.number(),
    deleted: v.number(),
    hasMore: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, { batchSize = 100, cursor = null, deleteMigrated = true }) => {
    const limit = Math.max(1, Math.min(500, Math.floor(batchSize)));
    const { page, isDone, continueCursor } = await ctx.db
      .query("storeAccounts")
      .paginate({ numItems: limit, cursor });
    let migrated = 0;
    let skipped = 0;
    let deleted = 0;
    for (const raw of page) {
      const row = raw as { _id: GenericId<"storeAccounts">; userId?: unknown; token?: unknown };
      const userId =
        typeof row.userId === "string" ? ctx.db.normalizeId("users", row.userId) : null;
      const token = typeof row.token === "string" ? row.token.trim().toLowerCase() : "";
      if (userId && token) {
        const user = await ctx.db.get("users", userId);
        const existing = (user as { storeToken?: unknown } | null)?.storeToken;
        if (user && (typeof existing !== "string" || existing.length === 0)) {
          await ctx.db.patch("users", userId, { storeToken: token });
          migrated += 1;
        } else {
          skipped += 1;
        }
      } else {
        skipped += 1;
      }
      if (deleteMigrated) {
        await ctx.db.delete("storeAccounts", row._id);
        deleted += 1;
      }
    }
    return { migrated, skipped, deleted, hasMore: !isDone, continueCursor };
  },
});
