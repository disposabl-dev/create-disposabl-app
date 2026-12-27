import { actionGeneric, mutationGeneric, queryGeneric } from "convex/server";
import { ConvexError, v } from "convex/values";
import type { ComponentApi } from "../files/_generated/component";
import { uploadResult } from "../files/schema";
import { requireUserId } from "./auth";

export const fileInfoResult = v.object({
  url: v.string(),
  contentType: v.string(),
  size: v.optional(v.number()),
});

export function fileApi(files: ComponentApi, options?: { enabled?: boolean | (() => boolean) }) {
  const userFor = async (ctx: Parameters<typeof requireUserId>[0]) => {
    const active =
      typeof options?.enabled === "function" ? options.enabled() : (options?.enabled ?? true);
    if (!active) throw new ConvexError("Files are unavailable.");
    return requireUserId(ctx);
  };
  return {
    generateUploadUrl: mutationGeneric({
      args: { contentType: v.optional(v.string()) },
      returns: uploadResult,
      handler: async (ctx, args) => {
        const userId = await userFor(ctx);
        return ctx.runMutation(files.lib.generateUploadUrl, { ...args, userId });
      },
    }),
    getFile: actionGeneric({
      args: { fileId: v.string(), storageId: v.optional(v.string()) },
      returns: v.string(),
      handler: async (ctx, args) => {
        const userId = await userFor(ctx);
        return args.storageId === undefined
          ? ctx.runQuery(files.lib.getFileUrl, { fileId: args.fileId, userId })
          : ctx.runMutation(files.lib.getFile, { ...args, userId });
      },
    }),
    fileInfo: queryGeneric({
      args: { fileId: v.string() },
      returns: fileInfoResult,
      handler: async (ctx, { fileId }) => {
        const userId = await userFor(ctx);
        return ctx.runQuery(files.lib.fileInfo, { fileId, userId });
      },
    }),
    deleteFile: mutationGeneric({
      args: { fileId: v.string() },
      returns: v.boolean(),
      handler: async (ctx, { fileId }) => {
        const userId = await userFor(ctx);
        return (await ctx.runMutation(files.lib.deleteFiles, { userId, fileIds: [fileId] })) > 0;
      },
    }),
  };
}
