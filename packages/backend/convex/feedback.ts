import {
  createUploadUrl, feedbackApi, feedbackArgs, feedbackProcessArgs, feedbackProcessResult,
  feedbackResult, processFeedback, submitFeedback, uploadUrlResult,
  type FeedbackResult, type UploadUrlResult,
} from "@disposabl/kit/server/feedback";
import { v } from "convex/values";
import { env, internalAction } from "./_generated/server";
import { platform } from "./functions";

export const { uploadUrl, submit } = feedbackApi();
export const process = internalAction({ args: feedbackProcessArgs, returns: feedbackProcessResult, handler: (ctx, args) => processFeedback(ctx, args, env) });
export const createUploadUrlForAgent = platform.internalMutation({
  platforms: true,
  description:
    "Get a one-time upload URL (max 10 MB) for attaching screenshots, logs, or files to a bug or feedback report.",
  args: { userId: v.id("users") },
  returns: uploadUrlResult,
  handler: (ctx): Promise<UploadUrlResult> => createUploadUrl(ctx),
});
export const report = platform.internalMutation({
  platforms: true,
  description:
    "Submit a bug report or product feedback with optional title, structured JSON context, deduplication fingerprint, and attachments. Reports are automatically triaged with Gemini Decision 2 and synced to GitHub Issues.",
  args: { userId: v.id("users"), ...feedbackArgs },
  returns: feedbackResult,
  handler: (ctx, { userId: _userId, ...args }): Promise<FeedbackResult> => submitFeedback(ctx, { ...args, source: args.source ?? "agent" }),
});
