import { defineTable } from "convex/server";
import { v } from "convex/values";

export const desktopRequestState = v.union(
  v.object({ kind: v.literal("pending"), attempts: v.number(), expiresAt: v.number() }),
  v.object({
    kind: v.literal("approved"),
    userId: v.id("users"),
    sealed: v.bytes(),
    expiresAt: v.number(),
  }),
  v.object({ kind: v.literal("collected") }),
  v.object({ kind: v.literal("cancelled") }),
  v.object({ kind: v.literal("locked") }),
  v.object({ kind: v.literal("expired") }),
);

export const authTables = {
  users: defineTable({
    provider: v.optional(v.union(v.literal("google"), v.literal("apple"))),
    verifiedEmail: v.optional(v.string()),
    storeToken: v.optional(v.string()),
  })
    .index("by_storeToken", ["storeToken"])
    .index("by_verifiedEmail", ["verifiedEmail"]),
  desktopRequests: defineTable({
    publicKey: v.bytes(),
    proofHash: v.string(),
    codeHash: v.string(),
    state: desktopRequestState,
  })
    .index("by_state_expiresAt", ["state.kind", "state.expiresAt"])
    .index("by_user", ["state.userId"]),
};
