import {
  defineTable,
  internalMutationGeneric,
  internalQueryGeneric,
  makeFunctionReference,
  signJwt,
  type GenericQueryCtx,
} from "convex/server";
import { v, type GenericId, type Infer } from "convex/values";

const optStr = v.optional(v.string());
export const feedbackKind = v.union(v.literal("bug"), v.literal("feedback"));
export const feedbackSource = v.union(v.literal("human"), v.literal("agent"), v.literal("runtime"));
export const feedbackStatus = v.union(v.literal("pending"), v.literal("forwarded"));
export const feedbackAttachment = v.object({ storageId: v.id("_storage"), filename: v.string(), contentType: optStr });

export const feedbackReportFields = {
  reportId: v.string(), kind: feedbackKind, title: optStr, message: v.string(),
  source: feedbackSource, platform: v.string(), context: optStr, fingerprint: optStr,
  attachments: v.array(feedbackAttachment), status: feedbackStatus, attempts: v.number(), createdAt: v.number(),
  forwardedAt: v.optional(v.number()), issueNumber: v.optional(v.number()), issueUrl: optStr,
  aiProcessed: v.optional(v.boolean()), deduplicated: v.optional(v.boolean()), lastError: optStr,
};

export const feedbackReportDoc = v.object(feedbackReportFields);
export type FeedbackReportDoc = Infer<typeof feedbackReportDoc>;
type StoredReportRow = FeedbackReportDoc & { _id: GenericId<"feedbackReports">; _creationTime: number };

export const feedbackForwardMeta = {
  reportId: v.string(), aiProcessed: v.boolean(), deduplicated: v.optional(v.boolean()),
  issueNumber: v.optional(v.number()), issueUrl: optStr,
};
export type FeedbackForwardMeta = Infer<ReturnType<typeof v.object<typeof feedbackForwardMeta>>>;

export const feedbackTables = {
  feedbackReports: defineTable(feedbackReportFields).index("by_report", ["reportId"]).index("by_status_created", ["status", "createdAt"]),
};

export const getRef = makeFunctionReference<"query", { reportId: string }, FeedbackReportDoc | null>("feedback:get");
export const markForwardedRef = makeFunctionReference<"mutation", FeedbackForwardMeta, null>("feedback:markForwarded");
export const recordFailureRef = makeFunctionReference<"mutation", { reportId: string; error: string }, null>("feedback:recordFailure");
export const signTokenRef = makeFunctionReference<"mutation", { audience: string; reportId: string; bodyHash: string }, string>("feedback:signToken");

const findReport = (ctx: Pick<GenericQueryCtx<any>, "db">, reportId: string): Promise<StoredReportRow | null> =>
  ctx.db.query("feedbackReports").withIndex("by_report", (q) => q.eq("reportId", reportId)).unique();

export const signFeedbackRelayToken = internalMutationGeneric({
  args: { audience: v.string(), reportId: v.string(), bodyHash: v.string() },
  returns: v.string(),
  handler: async (_ctx, { audience, reportId, bodyHash }) =>
    signJwt({ claims: { aud: audience, reportId, bodyHash }, expiresInSeconds: 300 }),
});

export const getFeedbackReport = internalQueryGeneric({
  args: { reportId: v.string() },
  returns: v.union(v.null(), feedbackReportDoc),
  handler: async (ctx, { reportId }): Promise<FeedbackReportDoc | null> => {
    const row = await findReport(ctx, reportId);
    if (!row) return null;
    const { _id: _ignoredId, _creationTime: _ignoredTime, ...doc } = row;
    return doc;
  },
});

export const markFeedbackForwarded = internalMutationGeneric({
  args: feedbackForwardMeta,
  returns: v.null(),
  handler: async (ctx, { reportId, aiProcessed, deduplicated, issueNumber, issueUrl }) => {
    const row = await findReport(ctx, reportId);
    if (!row || row.status === "forwarded") return null;
    for (const { storageId } of row.attachments) {
      if (await ctx.storage.getUrl(storageId)) await ctx.storage.delete(storageId).catch(() => null);
    }
    await ctx.db.patch("feedbackReports", row._id, {
      status: "forwarded", attachments: [], attempts: row.attempts + 1, forwardedAt: Date.now(), aiProcessed,
      ...(deduplicated !== undefined ? { deduplicated } : {}),
      ...(issueNumber !== undefined ? { issueNumber } : {}),
      ...(issueUrl !== undefined ? { issueUrl } : {}),
      lastError: undefined,
    });
    return null;
  },
});

export const recordFeedbackFailure = internalMutationGeneric({
  args: { reportId: v.string(), error: v.string() },
  returns: v.null(),
  handler: async (ctx, { reportId, error }) => {
    const row = await findReport(ctx, reportId);
    if (!row || row.status === "forwarded") return null;
    await ctx.db.patch("feedbackReports", row._id, { attempts: row.attempts + 1, lastError: error.slice(0, 500) });
    return null;
  },
});
