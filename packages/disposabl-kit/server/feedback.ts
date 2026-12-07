import { checkValue } from "@convex-dev/mcp";
import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import type { HttpRouter } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../../backend/convex/_generated/api";
import { httpAction, type MutationCtx } from "../../backend/convex/_generated/server";
import { isAppRequest, readBody, reply } from "./requests";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const feedbackAttachment = v.object({
  storageId: v.id("_storage"),
  filename: v.string(),
  contentType: v.optional(v.string()),
});
export const feedbackArgs = {
  kind: v.union(v.literal("bug"), v.literal("feedback")),
  message: v.string(),
  source: v.optional(v.union(v.literal("human"), v.literal("agent"))),
  platform: v.optional(v.string()),
  context: v.optional(v.string()),
  attachments: v.optional(v.array(feedbackAttachment)),
};
export const feedbackResult = v.object({ accepted: v.literal(true), reportId: v.string() });
export const uploadUrlResult = v.object({ uploadUrl: v.string(), maxBytes: v.number() });
export const relayFeedbackPayload = v.object({
  reportId: v.string(),
  title: v.string(),
  body: v.string(),
  labels: v.array(v.string()),
  attachments: v.array(v.object({ filename: v.string(), contentType: v.string(), base64: v.string(), redacted: v.boolean() })),
});

const _submitValidator = v.object(feedbackArgs);
const limits = new RateLimiter(components.rateLimiter, {
  feedbackUpload: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 15, shards: 5 },
  feedbackSubmit: { kind: "token bucket", rate: 15, period: MINUTE, capacity: 10, shards: 5 },
});

export async function handleUploadUrl(ctx: MutationCtx): Promise<Infer<typeof uploadUrlResult>> {
  if (!(await limits.limit(ctx, "feedbackUpload")).ok) throw new ConvexError("RATE_LIMITED");
  return { uploadUrl: await ctx.storage.generateUploadUrl(), maxBytes: MAX_ATTACHMENT_BYTES };
}

export async function handleSubmit(ctx: MutationCtx, args: Infer<typeof _submitValidator>): Promise<Infer<typeof feedbackResult>> {
  const message = args.message.trim();
  if (!message || message.length > 16_000) throw new ConvexError("INVALID_FEEDBACK");
  if ((args.attachments?.length ?? 0) > 5) throw new ConvexError("TOO_MANY_ATTACHMENTS");
  if (!(await limits.limit(ctx, "feedbackSubmit")).ok) throw new ConvexError("RATE_LIMITED");

  const hex = Array.from(crypto.getRandomValues(new Uint8Array(4)), b => b.toString(16).padStart(2, "0")).join("");
  const reportId = `fb_${Date.now().toString(36)}_${hex}`;
  await ctx.scheduler.runAfter(0, internal.feedbackNode.process, {
    ...args,
    message,
    reportId,
    source: args.source ?? "agent",
    platform: args.platform ?? "unknown",
  });
  return { accepted: true as const, reportId };
}

const feedbackEndpoint = httpAction(async (ctx, request) => {
  const web = new URL(request.url).pathname.endsWith("/web");
  if (!isAppRequest(request, web)) return reply({ error: "FORBIDDEN" }, 403);
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return reply({ error: "INVALID_REQUEST" }, 415);
  }
  const body = await readBody(request, 64_000);
  if (!body) return reply({ error: "INVALID_REQUEST" }, 400);
  try {
    if (body.operation === "uploadUrl") return reply(await ctx.runMutation(internal.feedback.uploadUrl, {}));
    if (body.operation === "submit") {
      const { operation: _op, ...raw } = body;
      const parsed = checkValue(_submitValidator, raw);
      if (!parsed.ok) return reply({ error: "INVALID_REQUEST" }, 400);
      const input = parsed.value as Infer<typeof _submitValidator>;
      return reply(await ctx.runMutation(internal.feedback.submit, { ...input, source: input.source ?? "human" }));
    }
    return reply({ error: "INVALID_REQUEST" }, 400);
  } catch (error) {
    if (error instanceof ConvexError && typeof error.data === "string") {
      return reply({ error: error.data }, error.data === "RATE_LIMITED" ? 429 : 400);
    }
    throw error;
  }
});

export function registerFeedback(http: HttpRouter, web: boolean, native: boolean) {
  if (web) http.route({ path: "/api/feedback/web", method: "POST", handler: feedbackEndpoint });
  if (native) http.route({ path: "/api/feedback/native", method: "POST", handler: feedbackEndpoint });
}
