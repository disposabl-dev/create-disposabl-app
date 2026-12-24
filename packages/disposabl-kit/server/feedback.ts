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
  dec,
  deriveFeedbackTitle,
  enc,
  FINGERPRINT_RE,
  formatFeedbackBody,
  scrubSecrets,
  toBase64,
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
const MAX_ENCODED_ATTACHMENT_LENGTH = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4;
const MAX_RELAY_BODY_LENGTH = MAX_ATTACHMENTS * MAX_ENCODED_ATTACHMENT_LENGTH + 128_000;
export const MAX_FEEDBACK_TITLE_LENGTH = 200;
const MAX_FEEDBACK_MESSAGE_LENGTH = 16_000;
const MAX_FEEDBACK_CONTEXT_LENGTH = 16_000;
const REPORT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export const feedbackEnv = {
  ...deploymentEnv,
  FEEDBACK_GITHUB_REPO: v.optional(v.string()),
  GITHUB_TOKEN: v.optional(v.string()),
};

export const feedbackArgs = {
  kind: feedbackKind,
  title: v.optional(v.string()),
  message: v.string(),
  source: v.optional(feedbackSource),
  platform: v.optional(v.string()),
  context: v.optional(v.string()),
  fingerprint: v.optional(v.string()),
  attachments: v.optional(v.array(feedbackAttachment)),
};
export const feedbackProcessArgs = { reportId: v.string(), ...feedbackArgs };
export const feedbackResult = v.object({ accepted: v.literal(true), reportId: v.string() });
export const uploadUrlResult = v.object({ uploadUrl: v.string(), maxBytes: v.number() });
export const feedbackProcessResult = v.object({
  delivered: v.boolean(),
  aiProcessed: v.boolean(),
  deduplicated: v.optional(v.boolean()),
  issueNumber: v.optional(v.number()),
  issueUrl: v.optional(v.string()),
});
export const feedbackEncodedAttachment = v.object({
  filename: v.string(),
  contentType: v.string(),
  base64: v.string(),
});
export const feedbackRelayPayload = v.object({
  reportId: v.string(),
  kind: feedbackKind,
  source: feedbackSource,
  platform: v.string(),
  title: v.optional(v.string()),
  message: v.string(),
  context: v.optional(v.string()),
  fingerprint: v.optional(v.string()),
  attachments: v.array(feedbackEncodedAttachment),
});
export const feedbackPayload = v.object({
  reportId: v.string(),
  title: v.string(),
  body: v.string(),
  labels: v.array(v.string()),
  fingerprint: v.optional(v.string()),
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
  resolveIssuer?: (issuer: string) => Promise<FeedbackRelayTarget | null> | FeedbackRelayTarget | null;
  allowedIssuers?: readonly string[];
  jwks?: JSONWebKeySet;
};

type SubmitInput = Infer<ReturnType<typeof v.object<typeof feedbackArgs>>>;
type ProcessInput = Infer<ReturnType<typeof v.object<typeof feedbackProcessArgs>>>;
type ValidatableInput = Omit<SubmitInput, "attachments"> & {
  attachments?: ReadonlyArray<{ filename: string; contentType?: string }>;
};

const processRef = makeFunctionReference<"action", { reportId: string }, ProcessFeedbackResult>(
  "feedback:process",
);

export const feedbackRelayPath = "/api/feedback";

function hasAnyGithubConfig(env: FeedbackEnv) {
  return Boolean(
    env.FEEDBACK_GITHUB_REPO?.trim() ||
      env.GITHUB_TOKEN?.trim() ||
      env.GITHUB_CLIENT_ID?.trim() ||
      env.GITHUB_APP_PRIVATE_KEY?.trim(),
  );
}

// Direct GitHub mode is used only when repo/auth vars are explicitly configured;
// malformed or partial GitHub config fails closed instead of forwarding to the relay.
export function feedbackDestination(env: FeedbackEnv) {
  if (hasAnyGithubConfig(env)) return githubDestination(env);
  return { kind: "relay" as const, url: new URL(feedbackRelayPath, deploymentOrigin(env)).href };
}

function githubDestination(env: FeedbackEnv) {
  const match = /^([\w-]+)\/([\w.-]+)$/.exec(env.FEEDBACK_GITHUB_REPO?.trim() ?? "");
  if (!match || match[2] === "." || match[2] === "..") return null;
  const [, owner, repo] = match;
  const appId = env.GITHUB_CLIENT_ID?.trim();
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim();
  const token = env.GITHUB_TOKEN?.trim();
  if (!token && !(appId && privateKey)) return null;
  return { kind: "github" as const, owner, repo, token, appId, privateKey };
}

function validateFeedbackInput(args: ValidatableInput) {
  const message = args.message.trim();
  if (!message || message.length > MAX_FEEDBACK_MESSAGE_LENGTH) throw new ConvexError("INVALID_FEEDBACK");
  if (
    (args.context?.length ?? 0) > MAX_FEEDBACK_CONTEXT_LENGTH ||
    (args.platform?.length ?? 0) > 64 ||
    (args.fingerprint?.length ?? 0) > 64 ||
    args.attachments?.some((file) => file.filename.length > 255 || (file.contentType?.length ?? 0) > 255)
  ) {
    throw new ConvexError("INVALID_FEEDBACK");
  }
  const title = args.title?.trim();
  if (title && title.length > MAX_FEEDBACK_TITLE_LENGTH) throw new ConvexError("INVALID_FEEDBACK");
  if ((args.attachments?.length ?? 0) > MAX_ATTACHMENTS) throw new ConvexError("TOO_MANY_ATTACHMENTS");
  return { message, title: title || undefined };
}

function normalizeReport(args: ProcessInput) {
  const source: FeedbackSource = args.source ?? "human";
  const platform =
    args.platform && /^[a-z0-9-]{1,20}$/i.test(args.platform) ? args.platform.toLowerCase() : "unknown";
  const message = scrubSecrets(args.message);
  const context = args.context ? scrubSecrets(args.context) : undefined;
  const explicitTitle = args.title?.trim() ? scrubSecrets(args.title.trim()) : undefined;
  return { source, platform, message, context, explicitTitle };
}

async function resolveFingerprint(args: {
  kind: FeedbackRelayPayload["kind"];
  source: FeedbackSource;
  platform: string;
  message: string;
  fingerprint?: string;
}) {
  if (args.fingerprint && FINGERPRINT_RE.test(args.fingerprint)) return args.fingerprint.toLowerCase();
  return args.source === "runtime"
    ? computeFeedbackFingerprint({ kind: args.kind, message: args.message, platform: args.platform })
    : undefined;
}

export async function buildFeedbackIssue(
  args: ProcessInput,
  triage: FeedbackDecisionTriage | null,
): Promise<Omit<FeedbackPayload, "attachments">> {
  const { source, platform, message, context, explicitTitle } = normalizeReport(args);
  const kind = triage?.kind ?? args.kind;
  const title = deriveFeedbackTitle(message, kind, explicitTitle);
  const labels = new Set<string>([
    kind,
    `source:${source}`,
    "triage:needed",
    ...(source === "runtime" ? ["crash"] : []),
    ...(platform !== "unknown" ? [`platform:${platform}`] : []),
  ]);
  if (triage) {
    labels.add(`priority:${triage.priority}`);
    for (const category of triage.labels) labels.add(category);
    if (triage.needsRepro) labels.add("needs-repro");
  }
  const fingerprint = await resolveFingerprint({
    kind,
    source,
    platform,
    message,
    fingerprint: args.fingerprint,
  });
  return {
    reportId: args.reportId,
    title,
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

export async function encodeAttachment(blob: Blob, ref: { filename: string; contentType?: string }) {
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

async function publishReport(
  target: NonNullable<ReturnType<typeof githubDestination>>,
  payload: FeedbackPayload,
  fetchImpl: typeof fetch,
) {
  const { owner, repo, appId, privateKey } = target;
  const token =
    appId && privateKey
      ? await mintGitHubAppToken(appId, privateKey, { owner, repo }, payload.attachments.length > 0, fetchImpl)
      : target.token;
  if (!token) throw new Error("GitHub feedback authorization failed.");
  return publishToGitHub(token, owner, repo, payload, fetchImpl);
}

async function triageAndPublish(
  target: NonNullable<ReturnType<typeof githubDestination>>,
  report: ProcessInput,
  attachments: FeedbackPayload["attachments"],
  opts?: ProcessFeedbackOptions,
) {
  const { source, platform, message, context, explicitTitle } = normalizeReport(report);
  const triage = await triageFeedbackWithDecisionModel(
    {
      kind: report.kind,
      source,
      platform,
      ...(explicitTitle ? { title: explicitTitle } : {}),
      message,
      ...(context ? { context: context.slice(0, 4000) } : {}),
      hasAttachments: attachments.length > 0,
    },
    {
      ...(opts?.model ? { model: opts.model } : {}),
      ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...opts?.decision,
    },
  );
  const issue = await buildFeedbackIssue(report, triage);
  const published = await publishReport(target, { ...issue, attachments }, opts?.fetchImpl ?? fetch);
  return { aiProcessed: Boolean(triage), ...published };
}

// The relay verifies the deployment-signed ES256 JWT against the registered
// issuer's JWKS, triages via Decision 2 when available, and publishes to GitHub.
export function feedbackRelay(env: FeedbackEnv, opts?: FeedbackRelayOptions) {
  const allowedIssuers = new Set(
    (opts?.allowedIssuers ?? [])
      .map((issuer) => normalizeIssuerOrigin(issuer))
      .filter((issuer): issuer is string => issuer !== null),
  );
  return httpActionGeneric(async (_ctx, request) => {
    const envTarget = githubDestination(env);
    if (!opts?.resolveIssuer && !envTarget) return new Response(null, { status: 503 });

    const jwt = extractBearerToken(request.headers.get("Authorization"));
    const issuer = jwt ? readUnverifiedFeedbackIssuer(jwt) : null;
    if (!jwt || !issuer) return new Response(null, { status: 401 });

    let publishTarget: NonNullable<ReturnType<typeof githubDestination>>;
    let verifyIssuer = issuer;
    let expectedAudiences: readonly string[] = [requestAudience(request.url)];
    let jwks = opts?.jwks;

    if (opts?.resolveIssuer) {
      const resolved = await opts.resolveIssuer(issuer);
      const resolvedIssuer = resolved ? normalizeIssuerOrigin(resolved.issuer) : null;
      if (!resolved || !resolvedIssuer || resolvedIssuer !== issuer) {
        return new Response(null, { status: 401 });
      }
      const token = resolved.token?.trim() || env.GITHUB_TOKEN?.trim();
      const appId = resolved.appId?.trim() || env.GITHUB_CLIENT_ID?.trim();
      const privateKey = resolved.privateKey?.trim() || env.GITHUB_APP_PRIVATE_KEY?.trim();
      if (!token && !(appId && privateKey)) return new Response(null, { status: 503 });
      publishTarget = {
        kind: "github",
        owner: resolved.owner,
        repo: resolved.repo,
        token,
        appId,
        privateKey,
      };
      verifyIssuer = resolvedIssuer;
      if (resolved.expectedAudiences?.length) expectedAudiences = resolved.expectedAudiences;
      if (resolved.jwks) jwks = resolved.jwks;
    } else if (allowedIssuers.has(issuer) && envTarget) {
      publishTarget = envTarget;
    } else {
      return new Response(null, { status: 401 });
    }

    const rawBody = await request.text();
    if (rawBody.length > MAX_RELAY_BODY_LENGTH) return new Response(null, { status: 413 });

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
      return new Response(null, { status: 401 });
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return new Response(null, { status: 400 });
    }
    const parsed = checkValue(feedbackRelayPayload, rawJson);
    if (!parsed.ok) return new Response(null, { status: 400 });
    const payload = parsed.value as FeedbackRelayPayload;
    if (verified.reportId !== payload.reportId) return new Response(null, { status: 401 });
    if (
      !REPORT_ID_RE.test(payload.reportId) ||
      payload.attachments.some((file) => file.base64.length > MAX_ENCODED_ATTACHMENT_LENGTH)
    ) {
      return new Response(null, { status: 400 });
    }
    let normalized: ReturnType<typeof validateFeedbackInput>;
    try {
      normalized = validateFeedbackInput(payload);
    } catch {
      return new Response(null, { status: 400 });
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
    const result = await triageAndPublish(publishTarget, report, payload.attachments, opts);
    return Response.json({ status: "ok", ...result });
  });
}

export async function createUploadUrl(
  ctx: Pick<GenericMutationCtx<GenericDataModel>, "storage">,
): Promise<UploadUrlResult> {
  return { uploadUrl: await ctx.storage.generateUploadUrl(), maxBytes: MAX_ATTACHMENT_BYTES };
}

export async function submitFeedback(
  ctx: Pick<GenericMutationCtx<GenericDataModel>, "scheduler" | "db">,
  args: SubmitInput,
): Promise<FeedbackResult> {
  const { message, title } = validateFeedbackInput(args);
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  const reportId = `fb_${Date.now().toString(36)}_${hex}`;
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

  const { source, platform, message, context, explicitTitle } = normalizeReport(args);
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const attachments: FeedbackRelayPayload["attachments"] = [];
  for (const ref of (args.attachments ?? []).slice(0, MAX_ATTACHMENTS)) {
    const blob = await ctx.storage.get(ref.storageId);
    const encoded = blob && (await encodeAttachment(blob, ref));
    if (encoded) attachments.push(encoded);
  }

  // Relay mode forwards the scrubbed report so Disposabl runs Decision 2 triage
  // and publishes with its GitHub App installation token.
  if (destination.kind === "relay") {
    const fingerprint = await resolveFingerprint({
      kind: args.kind,
      source,
      platform,
      message,
      fingerprint: args.fingerprint,
    });
    const payload: FeedbackRelayPayload = {
      reportId: args.reportId,
      kind: args.kind,
      source,
      platform,
      ...(explicitTitle ? { title: explicitTitle } : {}),
      message,
      ...(context ? { context } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      attachments,
    };
    const body = JSON.stringify(payload);
    const token = await signFeedbackToken({
      audience: destination.url,
      reportId: payload.reportId,
      body,
      signTokenFn: opts?.signToken,
    });
    const res = await fetchImpl(destination.url, {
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
    ) {
      throw new Error("Invalid feedback relay response");
    }
    return {
      delivered: true,
      aiProcessed: Boolean(relayJson.aiProcessed),
      ...(relayJson.deduplicated !== undefined ? { deduplicated: Boolean(relayJson.deduplicated) } : {}),
      ...(typeof relayJson.issueNumber === "number" ? { issueNumber: relayJson.issueNumber } : {}),
      ...(typeof relayJson.issueUrl === "string" && /^https:\/\//.test(relayJson.issueUrl)
        ? { issueUrl: relayJson.issueUrl }
        : {}),
    };
  }

  const result = await triageAndPublish(destination, args, attachments, opts);
  return { delivered: true, ...result };
}

export const feedbackApi = (env?: FeedbackEnv) => ({
  uploadUrl: mutationGeneric({
    args: {},
    returns: uploadUrlResult,
    handler: createUploadUrl,
  }),
  submit: mutationGeneric({
    args: feedbackArgs,
    returns: feedbackResult,
    handler: submitFeedback,
  }),
  get: getFeedbackReport,
  markForwarded: markFeedbackForwarded,
  recordFailure: recordFeedbackFailure,
  signToken: signFeedbackRelayToken,
  process: internalActionGeneric({
    args: { reportId: v.string() },
    returns: feedbackProcessResult,
    handler: async (ctx, { reportId }): Promise<ProcessFeedbackResult> => {
      const row = await ctx.runQuery(getRef, { reportId });
      if (!row) return { delivered: false, aiProcessed: false };
      if (row.status === "forwarded") {
        return {
          delivered: true,
          aiProcessed: Boolean(row.aiProcessed),
          ...(row.deduplicated !== undefined ? { deduplicated: row.deduplicated } : {}),
          ...(row.issueNumber !== undefined ? { issueNumber: row.issueNumber } : {}),
          ...(row.issueUrl !== undefined ? { issueUrl: row.issueUrl } : {}),
        };
      }
      try {
        const result = await processFeedback(ctx, row, env ?? {}, {
          signToken: (args) => ctx.runMutation(signTokenRef, args),
        });
        if (result.delivered) {
          await ctx.runMutation(markForwardedRef, {
            reportId,
            aiProcessed: result.aiProcessed,
            ...(result.deduplicated !== undefined ? { deduplicated: result.deduplicated } : {}),
            ...(result.issueNumber !== undefined ? { issueNumber: result.issueNumber } : {}),
            ...(result.issueUrl !== undefined ? { issueUrl: result.issueUrl } : {}),
          });
        }
        return result;
      } catch (err) {
        const error = scrubSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500);
        await ctx.runMutation(recordFailureRef, { reportId, error });
        throw err;
      }
    },
  }),
});
