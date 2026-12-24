import { actionGeneric, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import type { ComponentApi } from "../files/_generated/component";
import { uploadResult } from "../files/schema";
import { requireUserId } from "./auth";

export const fileInfoResult = v.object({
  url: v.string(),
  contentType: v.string(),
  size: v.optional(v.number()),
});

export function fileApi(files: ComponentApi) {
  return {
    generateUploadUrl: mutationGeneric({
      args: { contentType: v.optional(v.string()) },
      returns: uploadResult,
      handler: async (ctx, args) =>
        ctx.runMutation(files.lib.generateUploadUrl, { ...args, userId: await requireUserId(ctx) }),
    }),
    /** Pass the POST response’s storageId for immediate access. Later reads need only fileId. */
    getFile: actionGeneric({
      args: { fileId: v.string(), storageId: v.optional(v.string()) },
      returns: v.string(),
      handler: async (ctx, args) => {
        const userId = await requireUserId(ctx);
        if (args.storageId === undefined) {
          return ctx.runQuery(files.lib.getFileUrl, { fileId: args.fileId, userId });
        }
        return ctx.runMutation(files.lib.getFile, { ...args, userId });
      },
    }),
    fileInfo: queryGeneric({
      args: { fileId: v.string() },
      returns: fileInfoResult,
      handler: async (ctx, { fileId }) =>
        ctx.runQuery(files.lib.fileInfo, { fileId, userId: await requireUserId(ctx) }),
    }),
    deleteFile: mutationGeneric({
      args: { fileId: v.string() },
      returns: v.boolean(),
      handler: async (ctx, { fileId }) =>
        (await ctx.runMutation(files.lib.deleteFiles, { userId: await requireUserId(ctx), fileIds: [fileId] })) > 0,
    }),
  };
}
