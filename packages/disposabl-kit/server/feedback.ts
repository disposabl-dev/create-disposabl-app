import { checkValue } from "@convex-dev/mcp";
import {
  httpActionGeneric,
  internalActionGeneric,
  makeFunctionReference,
  mutationGeneric,
  type GenericActionCtx,
  type GenericDataModel,
  type GenericMutationCtx,
} from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import type { JSONWebKeySet } from "jose";
import {
  extractBearerToken,
  normalizeIssuerOrigin,
  readUnverifiedFeedbackIssuer,
  requestAudience,
  signFeedbackToken,
  verifyFeedbackJwt,
  type SignFeedbackTokenFn,
} from "./feedback/auth";
import {
  triageFeedbackWithDecisionModel,
  type FeedbackDecisionOptions,
  type FeedbackDecisionTriage,
  type FeedbackSource,
} from "./feedback/decision";
import {
  computeFeedbackFingerprint,
  deriveFeedbackTitle,
  FINGERPRINT_RE,
  formatFeedbackBody,
  scrubSecrets,
} from "./feedback/format";
import { mintGitHubAppToken, publishToGitHub } from "./feedback/github";
import {
  feedbackAttachment,
  feedbackKind,
  feedbackSource,
  getFeedbackReport,
  getRef,
  markFeedbackForwarded,
  markForwardedRef,
  recordFailureRef,
  recordFeedbackFailure,
  signFeedbackRelayToken,
  signTokenRef,
} from "./feedback/store";
import { deploymentEnv, deploymentOrigin, type DeploymentEnv } from "./lib/deployment";
import { dec, enc, toBase64, toHex } from "./lib/encoding";

export * from "./feedback/auth";
export * from "./feedback/decision";
export * from "./feedback/github";
export { computeFeedbackFingerprint, scrubSecrets } from "./feedback/format";
export {
  feedbackTables,
  feedbackReportDoc,
  feedbackReportFields,
  type FeedbackReportDoc,
} from "./feedback/store";

export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_FEEDBACK_TITLE_LENGTH = 200;
export const feedbackRelayPath = "/api/feedback";
const MAX_ENCODED_ATTACHMENT_LENGTH = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4;
const MAX_RELAY_BODY_LENGTH = MAX_ATTACHMENTS * MAX_ENCODED_ATTACHMENT_LENGTH + 128_000;
const REPORT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

const str = v.string(),
  optStr = v.optional(str);
export const feedbackEnv = { ...deploymentEnv, FEEDBACK_GITHUB_REPO: optStr, GITHUB_TOKEN: optStr };
export const feedbackArgs = {
  kind: feedbackKind,
  title: optStr,
  message: str,
  source: v.optional(feedbackSource),
  platform: optStr,
  context: optStr,
  fingerprint: optStr,
  attachments: v.optional(v.array(feedbackAttachment)),
};
export const feedbackProcessArgs = { reportId: str, ...feedbackArgs };
export const feedbackResult = v.object({ accepted: v.literal(true), reportId: str });
export const uploadUrlResult = v.object({ uploadUrl: str, maxBytes: v.number() });
export const feedbackProcessResult = v.object({
  delivered: v.boolean(),
  aiProcessed: v.boolean(),
  deduplicated: v.optional(v.boolean()),
  issueNumber: v.optional(v.number()),
  issueUrl: optStr,
});
export const feedbackEncodedAttachment = v.object({ filename: str, contentType: str, base64: str });
export const feedbackRelayPayload = v.object({
  reportId: str,
  kind: feedbackKind,
  source: feedbackSource,
  platform: str,
  title: optStr,
  message: str,
  context: optStr,
  fingerprint: optStr,
  attachments: v.array(feedbackEncodedAttachment),
});
export const feedbackPayload = v.object({
  reportId: str,
  title: str,
  body: str,
  labels: v.array(str),
  fingerprint: optStr,
  attachments: v.array(feedbackEncodedAttachment),
});

export type FeedbackRelayPayload = Infer<typeof feedbackRelayPayload>;
export type FeedbackPayload = Infer<typeof feedbackPayload>;
export type FeedbackResult = Infer<typeof feedbackResult>;
export type UploadUrlResult = Infer<typeof uploadUrlResult>;
export type ProcessFeedbackResult = Infer<typeof feedbackProcessResult>;
export type FeedbackEnv = DeploymentEnv &
  Partial<
    Record<
      "FEEDBACK_GITHUB_REPO" | "GITHUB_TOKEN" | "GITHUB_CLIENT_ID" | "GITHUB_APP_PRIVATE_KEY",
      string
    >
  >;
export type ProcessFeedbackOptions = {
  model?: string;
  fetchImpl?: typeof fetch;
  decision?: FeedbackDecisionOptions;
  signToken?: SignFeedbackTokenFn;
};
export type FeedbackRelayTarget = {
  owner: string;
  repo: string;
  issuer: string;
  expectedAudiences?: readonly string[];
  token?: string;
  appId?: string;
  privateKey?: string;
  jwks?: JSONWebKeySet;
};
export type FeedbackRelayOptions = ProcessFeedbackOptions & {
  resolveIssuer?: (
    issuer: string,
  ) => Promise<FeedbackRelayTarget | null> | FeedbackRelayTarget | null;
  allowedIssuers?: readonly string[];
  jwks?: JSONWebKeySet;
};

type SubmitInput = Infer<ReturnType<typeof v.object<typeof feedbackArgs>>>;
type ProcessInput = Infer<ReturnType<typeof v.object<typeof feedbackProcessArgs>>>;
type ValidatableInput = Omit<SubmitInput, "attachments"> & {
  attachments?: ReadonlyArray<{ filename: string; contentType?: string }>;
};
type GithubTarget = {
  kind: "github";
  owner: string;
  repo: string;
  token?: string;
  appId?: string;
  privateKey?: string;
};
type NormalizedReport = {
  source: FeedbackSource;
  platform: string;
  message: string;
  context?: string;
  explicitTitle?: string;
};

const processRef = makeFunctionReference<"action", { reportId: string }, ProcessFeedbackResult>(
  "feedback:process",
);
const statusRes = (status: number) => new Response(null, { status });

function githubTarget(
  owner: string,
  repo: string,
  env: FeedbackEnv,
  override?: Pick<FeedbackRelayTarget, "token" | "appId" | "privateKey">,
): GithubTarget | null {
  const token = override?.token?.trim() || env.GITHUB_TOKEN?.trim(),
    appId = override?.appId?.trim() || env.GITHUB_CLIENT_ID?.trim(),
    privateKey = override?.privateKey?.trim() || env.GITHUB_APP_PRIVATE_KEY?.trim();
  return token || (appId && privateKey)
    ? { kind: "github", owner, repo, token, appId, privateKey }
    : null;
}

function githubDestination(env: FeedbackEnv): GithubTarget | null {
  const m = /^([\w-]+)\/([\w.-]+)$/.exec(env.FEEDBACK_GITHUB_REPO?.trim() ?? "");
  return m && m[2] !== "." && m[2] !== ".." ? githubTarget(m[1], m[2], env) : null;
}

// Malformed or partial GitHub config fails closed instead of forwarding to the relay.
export function feedbackDestination(env: FeedbackEnv) {
  if (
    env.FEEDBACK_GITHUB_REPO?.trim() ||
    env.GITHUB_TOKEN?.trim() ||
    env.GITHUB_CLIENT_ID?.trim() ||
    env.GITHUB_APP_PRIVATE_KEY?.trim()
  )
    return githubDestination(env);
  return { kind: "relay" as const, url: new URL(feedbackRelayPath, deploymentOrigin(env)).href };
}

function extractProcessResult(
  src: { aiProcessed?: unknown; deduplicated?: unknown; issueNumber?: unknown; issueUrl?: unknown },
  requireHttpsUrl = false,
): Omit<ProcessFeedbackResult, "delivered"> {
  const url =
    typeof src.issueUrl === "string" && (!requireHttpsUrl || /^https:\/\//.test(src.issueUrl))
      ? src.issueUrl
      : undefined;
  return {
    aiProcessed: Boolean(src.aiProcessed),
    ...(src.deduplicated !== undefined ? { deduplicated: Boolean(src.deduplicated) } : {}),
    ...(typeof src.issueNumber === "number" ? { issueNumber: src.issueNumber } : {}),
    ...(url !== undefined ? { issueUrl: url } : {}),
  };
}

function validateFeedbackInput(args: ValidatableInput) {
  const message = args.message.trim(),
    title = args.title?.trim();
  if (
    !message ||
    message.length > 16_000 ||
    (args.context?.length ?? 0) > 16_000 ||
    (args.platform?.length ?? 0) > 64 ||
    (args.fingerprint?.length ?? 0) > 64 ||
    (title && title.length > MAX_FEEDBACK_TITLE_LENGTH) ||
    args.attachments?.some((f) => f.filename.length > 255 || (f.contentType?.length ?? 0) > 255)
  )
    throw new ConvexError("INVALID_FEEDBACK");
  if ((args.attachments?.length ?? 0) > MAX_ATTACHMENTS)
    throw new ConvexError("TOO_MANY_ATTACHMENTS");
  return { message, title: title || undefined };
}

const normalizeReport = (args: ProcessInput): NormalizedReport => ({
  source: args.source ?? "human",
  platform:
    args.platform && /^[a-z0-9-]{1,20}$/i.test(args.platform)
      ? args.platform.toLowerCase()
      : "unknown",
  message: scrubSecrets(args.message),
  context: args.context ? scrubSecrets(args.context) : undefined,
  explicitTitle: args.title?.trim() ? scrubSecrets(args.title.trim()) : undefined,
});

const resolveFingerprint = (args: {
  kind: FeedbackRelayPayload["kind"];
  source: FeedbackSource;
  platform: string;
  message: string;
  fingerprint?: string;
}) =>
  args.fingerprint && FINGERPRINT_RE.test(args.fingerprint)
    ? Promise.resolve(args.fingerprint.toLowerCase())
    : args.source === "runtime"
      ? computeFeedbackFingerprint({
          kind: args.kind,
          message: args.message,
          platform: args.platform,
        })
      : Promise.resolve(undefined);

async function buildIssueFromNormalized(
  args: ProcessInput,
  norm: NormalizedReport,
  triage: FeedbackDecisionTriage | null,
): Promise<Omit<FeedbackPayload, "attachments">> {
  const { source, platform, message, context, explicitTitle } = norm,
    kind = triage?.kind ?? args.kind;
  const labels = new Set<string>([
    kind,
    `source:${source}`,
    "triage:needed",
    ...(source === "runtime" ? ["crash"] : []),
    ...(platform !== "unknown" ? [`platform:${platform}`] : []),
    ...(triage
      ? [
          `priority:${triage.priority}`,
          ...triage.labels,
          ...(triage.needsRepro ? ["needs-repro"] : []),
        ]
      : []),
  ]);
  const fingerprint = await resolveFingerprint({
    kind,
    source,
    platform,
    message,
    fingerprint: args.fingerprint,
  });
  return {
    reportId: args.reportId,
    title: deriveFeedbackTitle(message, kind, explicitTitle),
    body: formatFeedbackBody({
      reportId: args.reportId,
      kind,
      source,
      platform,
      message,
      context,
      triage,
    }),
    labels: [...labels].sort(),
    ...(fingerprint ? { fingerprint } : {}),
  };
}

export const buildFeedbackIssue = (args: ProcessInput, triage: FeedbackDecisionTriage | null) =>
  buildIssueFromNormalized(args, normalizeReport(args), triage);

export async function encodeAttachment(
  blob: Blob,
  ref: { filename: string; contentType?: string },
) {
  if (!blob.size || blob.size > MAX_ATTACHMENT_BYTES) return null;
  const contentType = (ref.contentType || blob.type || "application/octet-stream")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const base64 =
    contentType.startsWith("text/") || contentType === "application/json"
      ? toBase64(enc.encode(scrubSecrets(dec.decode(bytes))))
      : toBase64(bytes);
  return { filename: ref.filename, contentType, base64 };
}

async function triageAndPublish(
  target: GithubTarget,
  report: ProcessInput,
  attachments: FeedbackPayload["attachments"],
  opts?: ProcessFeedbackOptions,
) {
  const norm = normalizeReport(report),
    { source, platform, message, context, explicitTitle } = norm;
  const triage = await triageFeedbackWithDecisionModel(
    {
      kind: report.kind,
      source,
      platform,
      message,
      hasAttachments: attachments.length > 0,
      ...(explicitTitle ? { title: explicitTitle } : {}),
      ...(context ? { context: context.slice(0, 4000) } : {}),
    },
    {
      ...(opts?.model ? { model: opts.model } : {}),
      ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...opts?.decision,
    },
  );
  const issue = await buildIssueFromNormalized(report, norm, triage),
    fetchImpl = opts?.fetchImpl ?? fetch;
  const token =
    target.appId && target.privateKey
      ? await mintGitHubAppToken(
          target.appId,
          target.privateKey,
          { owner: target.owner, repo: target.repo },
          attachments.length > 0,
          fetchImpl,
        )
      : target.token;
  if (!token) throw new Error("GitHub feedback authorization failed.");
  return {
    aiProcessed: Boolean(triage),
    ...(await publishToGitHub(
      token,
      target.owner,
      target.repo,
      { ...issue, attachments },
      fetchImpl,
    )),
  };
}

// Verifies the deployment-signed ES256 JWT via JWKS, runs AI triage when available, and publishes to GitHub.
export function feedbackRelay(env: FeedbackEnv, opts?: FeedbackRelayOptions) {
  const allowedIssuers = new Set(
    (opts?.allowedIssuers ?? []).map(normalizeIssuerOrigin).filter((v): v is string => v !== null),
  );
  return httpActionGeneric(async (_ctx, request) => {
    const envTarget = githubDestination(env);
    if (!opts?.resolveIssuer && !envTarget) return statusRes(503);
    const jwt = extractBearerToken(request.headers.get("Authorization")),
      issuer = jwt ? readUnverifiedFeedbackIssuer(jwt) : null;
    if (!jwt || !issuer) return statusRes(401);

    let publishTarget: GithubTarget,
      verifyIssuer = issuer,
      expectedAudiences: readonly string[] = [requestAudience(request.url)],
      jwks = opts?.jwks;
    if (opts?.resolveIssuer) {
      const resolved = await opts.resolveIssuer(issuer),
        resolvedIssuer = resolved ? normalizeIssuerOrigin(resolved.issuer) : null;
      if (!resolved || !resolvedIssuer || resolvedIssuer !== issuer) return statusRes(401);
      const target = githubTarget(resolved.owner, resolved.repo, env, resolved);
      if (!target) return statusRes(503);
      publishTarget = target;
      verifyIssuer = resolvedIssuer;
      if (resolved.expectedAudiences?.length) expectedAudiences = resolved.expectedAudiences;
      if (resolved.jwks) jwks = resolved.jwks;
    } else if (allowedIssuers.has(issuer) && envTarget) publishTarget = envTarget;
    else return statusRes(401);

    const rawBody = await request.text();
    if (rawBody.length > MAX_RELAY_BODY_LENGTH) return statusRes(413);
    let verified: Awaited<ReturnType<typeof verifyFeedbackJwt>>;
    try {
      verified = await verifyFeedbackJwt(jwt, {
        issuer: verifyIssuer,
        expectedAudiences,
        rawBody,
        ...(jwks ? { jwks } : {}),
        ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      });
    } catch {
      return statusRes(401);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return statusRes(400);
    }
    const parsed = checkValue(feedbackRelayPayload, rawJson);
    if (!parsed.ok) return statusRes(400);
    const payload = parsed.value as FeedbackRelayPayload;
    if (verified.reportId !== payload.reportId) return statusRes(401);
    if (
      !REPORT_ID_RE.test(payload.reportId) ||
      payload.attachments.some((f) => f.base64.length > MAX_ENCODED_ATTACHMENT_LENGTH)
    )
      return statusRes(400);
    let normalized: ReturnType<typeof validateFeedbackInput>;
    try {
      normalized = validateFeedbackInput(payload);
    } catch {
      return statusRes(400);
    }
    const report: ProcessInput = {
      reportId: payload.reportId,
      kind: payload.kind,
      source: payload.source,
      platform: payload.platform,
      message: normalized.message,
      ...(normalized.title ? { title: normalized.title } : {}),
      ...(payload.context ? { context: payload.context } : {}),
      ...(payload.fingerprint ? { fingerprint: payload.fingerprint } : {}),
    };
    return Response.json({
      status: "ok",
      ...(await triageAndPublish(publishTarget, report, payload.attachments, opts)),
    });
  });
}

export const createUploadUrl = async (
  ctx: Pick<GenericMutationCtx<GenericDataModel>, "storage">,
): Promise<UploadUrlResult> => ({
  uploadUrl: await ctx.storage.generateUploadUrl(),
  maxBytes: MAX_ATTACHMENT_BYTES,
});

export async function submitFeedback(
  ctx: Pick<GenericMutationCtx<GenericDataModel>, "scheduler" | "db">,
  args: SubmitInput,
): Promise<FeedbackResult> {
  const { message, title } = validateFeedbackInput(args);
  const reportId = `fb_${Date.now().toString(36)}_${toHex(crypto.getRandomValues(new Uint8Array(4)))}`;
  await ctx.db.insert("feedbackReports", {
    reportId,
    kind: args.kind,
    ...(title ? { title: scrubSecrets(title) } : {}),
    message: scrubSecrets(message),
    source: args.source ?? "human",
    platform: args.platform ?? "unknown",
    ...(args.context ? { context: scrubSecrets(args.context) } : {}),
    ...(args.fingerprint ? { fingerprint: args.fingerprint } : {}),
    attachments: args.attachments ?? [],
    status: "pending",
    attempts: 0,
    createdAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, processRef, { reportId });
  return { accepted: true as const, reportId };
}

export async function processFeedback(
  ctx: Pick<GenericActionCtx<GenericDataModel>, "storage">,
  args: ProcessInput,
  env: FeedbackEnv,
  opts?: ProcessFeedbackOptions,
): Promise<ProcessFeedbackResult> {
  const destination = feedbackDestination(env);
  if (!destination) return { delivered: false, aiProcessed: false };
  const attachments: FeedbackRelayPayload["attachments"] = [];
  for (const ref of (args.attachments ?? []).slice(0, MAX_ATTACHMENTS)) {
    const blob = await ctx.storage.get(ref.storageId),
      encoded = blob && (await encodeAttachment(blob, ref));
    if (encoded) attachments.push(encoded);
  }
  if (destination.kind === "relay") {
    const { source, platform, message, context, explicitTitle } = normalizeReport(args);
    const fingerprint = await resolveFingerprint({
      kind: args.kind,
      source,
      platform,
      message,
      fingerprint: args.fingerprint,
    });
    const body = JSON.stringify({
      reportId: args.reportId,
      kind: args.kind,
      source,
      platform,
      message,
      attachments,
      ...(explicitTitle ? { title: explicitTitle } : {}),
      ...(context ? { context } : {}),
      ...(fingerprint ? { fingerprint } : {}),
    } satisfies FeedbackRelayPayload);
    const token = await signFeedbackToken({
      audience: destination.url,
      reportId: args.reportId,
      body,
      signTokenFn: opts?.signToken,
    });
    const res = await (opts?.fetchImpl ?? fetch)(destination.url, {
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body,
    });
    if (!res.ok) throw new Error(`Feedback relay failed (HTTP ${res.status})`);
    const relayJson = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (
      !relayJson ||
      typeof relayJson !== "object" ||
      Array.isArray(relayJson) ||
      ("status" in relayJson && relayJson.status !== "ok") ||
      "error" in relayJson
    )
      throw new Error("Invalid feedback relay response");
    return { delivered: true, ...extractProcessResult(relayJson, true) };
  }
  return { delivered: true, ...(await triageAndPublish(destination, args, attachments, opts)) };
}

export const feedbackApi = (env?: FeedbackEnv) => ({
  uploadUrl: mutationGeneric({ args: {}, returns: uploadUrlResult, handler: createUploadUrl }),
  submit: mutationGeneric({ args: feedbackArgs, returns: feedbackResult, handler: submitFeedback }),
  get: getFeedbackReport,
  markForwarded: markFeedbackForwarded,
  recordFailure: recordFeedbackFailure,
  signToken: signFeedbackRelayToken,
  process: internalActionGeneric({
    args: { reportId: str },
    returns: feedbackProcessResult,
    handler: async (ctx, { reportId }): Promise<ProcessFeedbackResult> => {
      const row = await ctx.runQuery(getRef, { reportId });
      if (!row) return { delivered: false, aiProcessed: false };
      if (row.status === "forwarded") return { delivered: true, ...extractProcessResult(row) };
      try {
        const result = await processFeedback(ctx, row, env ?? {}, {
          signToken: (args) => ctx.runMutation(signTokenRef, args),
        });
        if (result.delivered)
          await ctx.runMutation(markForwardedRef, { reportId, ...extractProcessResult(result) });
        return result;
      } catch (err) {
        await ctx.runMutation(recordFailureRef, {
          reportId,
          error: scrubSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500),
        });
        throw err;
      }
    },
  }),
});
