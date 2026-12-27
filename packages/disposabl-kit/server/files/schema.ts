import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const opt = v.optional(v.string());
export const fileEnv = {
  B2_BUCKET: opt,
  B2_ENDPOINT: opt,
  B2_ACCESS_KEY_ID: opt,
  B2_SECRET_ACCESS_KEY: opt,
  R2_BUCKET: opt,
  R2_ENDPOINT: opt,
  R2_ACCESS_KEY_ID: opt,
  R2_SECRET_ACCESS_KEY: opt,
};
export const uploadResult = v.object({
  fileId: v.string(),
  url: v.string(),
  method: v.union(v.literal("PUT"), v.literal("POST")),
  contentType: v.string(),
});

export default defineSchema({
  files: defineTable({
    userId: v.string(),
    bucket: opt,
    contentType: opt,
    disposition: opt,
    uploadKey: opt,
    storageId: v.optional(v.id("_storage")),
    state: v.union(v.literal("pending"), v.literal("ready"), v.literal("deleting")),
    cleanupAt: v.optional(v.number()),
  })
    .index("by_userId", ["userId"])
    .index("by_uploadKey", ["uploadKey"])
    .index("by_storageId", ["storageId"])
    .index("by_cleanupAt", ["cleanupAt"]),
  storageScan: defineTable({ scannedBefore: v.number() }),
});
