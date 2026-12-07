import { internalMutation } from "@disposabl-kit/server";
import { feedbackArgs, feedbackResult, handleSubmit, handleUploadUrl, uploadUrlResult } from "@disposabl-kit/server/feedback.ts";

export const uploadUrl = internalMutation({
  platforms: true,
  description: "Get a one-time upload URL for attaching a file to a bug or feedback report.",
  args: {},
  returns: uploadUrlResult,
  handler: (ctx) => handleUploadUrl(ctx),
});

export const submit = internalMutation({
  platforms: true,
  description: "Submit a bug report or feedback with optional attachments. Returns immediately while redaction, labeling, and GitHub Issue creation run asynchronously.",
  args: feedbackArgs,
  returns: feedbackResult,
  handler: (ctx, args) => handleSubmit(ctx, args),
});
