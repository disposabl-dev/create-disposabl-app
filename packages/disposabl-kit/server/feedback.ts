import {
  getServiceToken,
  getServiceUrl,
  makeFunctionReference,
  mutationGeneric,
  type GenericActionCtx,
  type GenericDataModel,
  type GenericMutationCtx,
} from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";

export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_FEEDBACK_TITLE_LENGTH = 200;
export const DEFAULT_FEEDBACK_MODEL = "google/gemini-decision-2";
export const DEFAULT_FEEDBACK_RELAY_URL = "https://patient-giraffe-483.convex.site/github/feedback";

export type FeedbackKind = "bug" | "feedback";
export type FeedbackSource = "human" | "agent" | "runtime";
export type FeedbackPriority = "critical" | "high" | "medium" | "low";
export type FeedbackCategory = "enhancement" | "ux" | "crash" | "performance" | "docs" | "security";

export type FeedbackLabelSpec = {
  color: string;
  description: string;
};

export const FEEDBACK_LABELS: Record<string, FeedbackLabelSpec> = {
  bug: { color: "d73a4a", description: "Software defect, broken behavior, or regression" },
  feedback: { color: "0e8a16", description: "Feature request, UX suggestion, or product feedback" },
  crash: { color: "b60205", description: "Uncaught exception, crash, or fatal runtime error" },
  security: { color: "ee0701", description: "Security vulnerability, auth flaw, or secret exposure" },
  performance: { color: "fbca04", description: "Latency, memory, rendering, or throughput issue" },
  ux: { color: "d4c5f9", description: "Usability, layout, accessibility, or visual polish" },
  enhancement: { color: "a2eeef", description: "New feature or improvement request" },
  docs: { color: "0075ca", description: "Documentation clarity, error, or gap" },
  "priority:critical": { color: "b60205", description: "Crash, data loss, security flaw, or core blocker" },
  "priority:high": { color: "d93f0b", description: "Major broken workflow or severe UX/perf impact" },
  "priority:medium": { color: "fbca04", description: "Noticeable bug, UX friction, or strong enhancement" },
  "priority:low": { color: "c5def5", description: "Minor polish, cosmetic tweak, or nice-to-have" },
  "source:human": { color: "1d76db", description: "Submitted by a human user" },
  "source:agent": { color: "5319e7", description: "Submitted by an AI agent via MCP/API" },
  "source:runtime": { color: "e99695", description: "Captured automatically from runtime error telemetry" },
  "triage:needed": { color: "ededed", description: "Awaiting human or automated review" },
  "needs-repro": { color: "fef2c0", description: "Needs clearer reproduction steps or context" },
};

const CATEGORY_LABELS: readonly FeedbackCategory[] = ["crash", "security", "performance", "ux", "enhancement", "docs"];
const PRIORITIES = new Set<FeedbackPriority>(["critical", "high", "medium", "low"]);
const PRIORITY_RANK: Record<string, number> = {
  "priority:low": 1,
  "priority:medium": 2,
  "priority:high": 3,
  "priority:critical": 4,
};
const KIND_LABELS = new Set(["bug", "feedback"]);
const CATEGORY_THRESHOLD = 0.65;
const MAX_CATEGORY_LABELS = 3;
const KIND_OVERRIDE_THRESHOLD = 0.7;
const NEEDS_REPRO_THRESHOLD = 0.7;
const FINGERPRINT_RE = /^[a-f0-9]{8,64}$/i;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const feedbackEnv = {
  DISPOSABL_FEEDBACK_KEY: v.optional(v.string()),
  DISPOSABL_FEEDBACK_URL: v.optional(v.string()),
  FEEDBACK_GITHUB_REPO: v.optional(v.string()),
  GITHUB_TOKEN: v.optional(v.string()),
};

export const feedbackArgs = {
  kind: v.union(v.literal("bug"), v.literal("feedback")),
  title: v.optional(v.string()),
  message: v.string(),
  source: v.optional(v.union(v.literal("human"), v.literal("agent"), v.literal("runtime"))),
  platform: v.optional(v.string()),
  context: v.optional(v.string()),
  fingerprint: v.optional(v.string()),
  attachments: v.optional(
    v.array(v.object({ storageId: v.id("_storage"), filename: v.string(), contentType: v.optional(v.string()) })),
  ),
};
export const feedbackProcessArgs = { reportId: v.string(), ...feedbackArgs };
export const feedbackResult = v.object({ accepted: v.literal(true), reportId: v.string() });
export const uploadUrlResult = v.object({ uploadUrl: v.string(), maxBytes: v.number() });
export const feedbackProcessResult = v.object({
  delivered: v.boolean(),
  aiProcessed: v.boolean(),
  deduplicated: v.optional(v.boolean()),
});
export const feedbackPayload = v.object({
  reportId: v.string(),
  title: v.string(),
  body: v.string(),
  labels: v.array(v.string()),
  fingerprint: v.optional(v.string()),
  attachments: v.array(v.object({ filename: v.string(), contentType: v.string(), base64: v.string() })),
});

export type FeedbackDecisionInput = {
  kind: FeedbackKind;
  source: FeedbackSource;
  platform: string;
  title?: string;
  message: string;
  context?: string;
  hasAttachments?: boolean;
};

export type FeedbackDecisionOptions = {
  model?: string;
  baseUrl?: string | null;
  token?: string | null;
  fetchImpl?: typeof fetch;
};

export type FeedbackDecisionTriage = {
  model: string;
  kind: FeedbackKind;
  priority: FeedbackPriority;
  labels: FeedbackCategory[];
  needsRepro: boolean;
  confidence: {
    kind: number;
    priority: number;
    needsRepro: number;
    labels: Partial<Record<FeedbackCategory, number>>;
  };
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cost?: number;
  };
};

export type ProcessFeedbackOptions = {
  model?: string;
  fetchImpl?: typeof fetch;
  decision?: FeedbackDecisionOptions;
};

export type FeedbackPayload = Infer<typeof feedbackPayload>;
export type FeedbackResult = Infer<typeof feedbackResult>;
export type UploadUrlResult = Infer<typeof uploadUrlResult>;
export type FeedbackEnv = Partial<
  Record<
    | "DISPOSABL_FEEDBACK_KEY"
    | "DISPOSABL_FEEDBACK_URL"
    | "FEEDBACK_GITHUB_REPO"
    | "GITHUB_TOKEN"
    | "GITHUB_CLIENT_ID"
    | "GITHUB_APP_PRIVATE_KEY",
    string
  >
>;

type SubmitInput = Infer<ReturnType<typeof v.object<typeof feedbackArgs>>>;
type ProcessInput = Infer<ReturnType<typeof v.object<typeof feedbackProcessArgs>>>;

const processRef = makeFunctionReference<"action", ProcessInput, Infer<typeof feedbackProcessResult>>("feedback:process");

function toBase64(bytes: Uint8Array) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const b64u = (bytes: Uint8Array) => toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const pemBytes = (pem: string) =>
  Uint8Array.from(atob(pem.replaceAll("\\n", "\n").replace(/-----[^-]+-----|\s+/g, "")), (c) => c.charCodeAt(0));

function clamp01(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(1, value));
}

function formatPct(score: number): string {
  return `${Math.round(Math.max(0, Math.min(1, score)) * 100)}%`;
}

function deriveFeedbackTitle(message: string, kind: FeedbackKind, explicitTitle?: string): string {
  const raw = explicitTitle?.trim()
    ? scrubSecrets(explicitTitle)
    : scrubSecrets(message)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean)
        ?.replace(/^#+\s+/, "") ?? "";
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (!singleLine) return kind;
  if (singleLine.length <= 100) return singleLine;
  return `${singleLine.slice(0, 99).trimEnd()}…`;
}

function formatContextBlock(rawContext?: string): string | undefined {
  if (!rawContext) return undefined;
  const scrubbed = scrubSecrets(rawContext).trim();
  if (!scrubbed) return undefined;
  let lang = "";
  let content = scrubbed;
  try {
    const parsed: unknown = JSON.parse(scrubbed);
    if (parsed !== null && typeof parsed === "object") {
      lang = "json";
      content = scrubSecrets(JSON.stringify(parsed, null, 2));
    }
  } catch {
    // Non-JSON context stays as plain fenced text.
  }
  const safe = content.slice(0, 4000).replaceAll("```", "` ` `");
  return `### Context\n\n\`\`\`${lang}\n${safe}\n\`\`\``;
}

function formatFeedbackBody(args: {
  reportId: string;
  kind: FeedbackKind;
  source: FeedbackSource;
  platform: string;
  message: string;
  context?: string;
  triage: FeedbackDecisionTriage | null;
}): string {
  const { reportId, kind, source, platform, message, context, triage } = args;
  const rows: Array<[string, string]> = [
    ["Type", triage && triage.confidence.kind > 0 ? `\`${kind}\` (${formatPct(triage.confidence.kind)})` : `\`${kind}\``],
    ...(triage
      ? [
          [
            "Priority",
            triage.confidence.priority > 0
              ? `\`${triage.priority}\` (${formatPct(triage.confidence.priority)})`
              : `\`${triage.priority}\``,
          ] as [string, string],
        ]
      : []),
    ["Source", `\`${source}\``],
    ["Platform", `\`${platform}\``],
    ["Report ID", `\`${reportId}\``],
    ["Triage", triage ? `\`${triage.model}\`` : "`direct fallback`"],
  ];
  const table = ["| Field | Value |", "| --- | --- |", ...rows.map(([k, v]) => `| **${k}** | ${v} |`)].join("\n");
  const contextSection = formatContextBlock(context);
  return [table, `### Description\n\n${message}`, contextSection].filter(Boolean).join("\n\n");
}

export const scrubSecrets = (text: string) =>
  text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted]")
    .replace(/\b(?:dsp_(?:publish|feedback|api)?_[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|(?:prod|preview):[a-z0-9:_-]+\|[A-Za-z0-9+/=_-]{16,})\b/g, "[redacted]")
    .replace(/([?&](?:token|key|secret|password|code|session)=)[^&#\s]+/gi, "$1[redacted]")
    .replace(/\/(?:Users|home)\/[^/\s"'`]+/g, "/[redacted]");

/** Normalize volatile IDs/timestamps/line numbers and hash into a stable 16-char hex fingerprint. */
export async function computeFeedbackFingerprint(input: {
  kind?: string;
  message: string;
  platform?: string;
}): Promise<string> {
  const normalized = scrubSecrets(input.message)
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<uuid>")
    .replace(/\b0x[0-9a-f]+\b/g, "<hex>")
    .replace(/:\d+:\d+/g, ":<line>:<col>")
    .replace(/\b\d{4,}\b/g, "<num>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  const key = `${input.kind ?? "bug"}|${(input.platform ?? "unknown").toLowerCase()}|${normalized}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(key)));
  return Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function gh(token: string, path: string, method = "GET", body?: unknown, fetchImpl: typeof fetch = fetch) {
  const res = await fetchImpl(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "disposabl-feedback",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: res.ok, status: res.status, data: (await res.json().catch(() => null)) as Record<string, any> | null };
}

export async function mintGitHubAppToken(
  appId: string,
  privateKey: string,
  target: { owner: string; repo: string } | { installationId: string; repositoryId: number },
  withContents: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  const data = `${b64u(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })))}.${b64u(enc.encode(JSON.stringify({ iss: appId, iat: now - 60, exp: now + 540 })))}`;
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(privateKey), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const jwt = `${data}.${b64u(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(data))))}`;
  const isId = "installationId" in target;
  const inst = isId ? null : await gh(jwt, `/repos/${target.owner}/${target.repo}/installation`, "GET", undefined, fetchImpl);
  const id = Number(isId ? target.installationId : inst?.data?.id);
  if ((!isId && !inst?.ok) || !Number.isSafeInteger(id)) return null;
  const tok = await gh(
    jwt,
    `/app/installations/${id}/access_tokens`,
    "POST",
    {
      ...(isId ? { repository_ids: [target.repositoryId] } : { repositories: [target.repo] }),
      permissions: withContents ? { issues: "write", contents: "write" } : { issues: "write" },
    },
    fetchImpl,
  );
  return tok.ok && typeof tok.data?.token === "string" ? tok.data.token : null;
}

/**
 * Atomically creates missing catalog labels with their default color & description via
 * `POST /repos/{owner}/{repo}/labels`. Existing labels (422 already_exists) are left untouched so
 * repository-custom colors and descriptions are never overwritten.
 */
async function ensureFeedbackLabels(
  token: string,
  owner: string,
  repo: string,
  labelNames: readonly string[],
  fetchImpl: typeof fetch,
) {
  const seen = new Set<string>();
  const toCreate: Array<{ name: string; spec: FeedbackLabelSpec }> = [];
  for (const name of labelNames) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const spec = FEEDBACK_LABELS[key];
    if (spec) toCreate.push({ name, spec });
  }
  if (!toCreate.length) return;
  await Promise.all(
    toCreate.map(({ name, spec }) =>
      gh(
        token,
        `/repos/${owner}/${repo}/labels`,
        "POST",
        { name, color: spec.color, description: spec.description },
        fetchImpl,
      ).catch(() => null),
    ),
  );
}

function planDeduplicatedLabelUpdate(
  existingRawLabels: unknown,
  incomingLabels: readonly string[],
): { labelsToAdd: string[]; labelsToRemove: string[] } {
  const existingNames = (Array.isArray(existingRawLabels) ? existingRawLabels : [])
    .map((l: unknown) =>
      typeof l === "string"
        ? l
        : l && typeof l === "object" && typeof (l as { name?: unknown }).name === "string"
          ? (l as { name: string }).name
          : "",
    )
    .filter(Boolean);
  const existingLower = new Set(existingNames.map((n) => n.toLowerCase()));
  const existingPriorities = existingNames.filter((n) => n.toLowerCase() in PRIORITY_RANK);
  const maxExistingPriorityRank = existingPriorities.reduce(
    (max, n) => Math.max(max, PRIORITY_RANK[n.toLowerCase()] ?? 0),
    0,
  );
  const hasExistingKind = existingNames.some((n) => KIND_LABELS.has(n.toLowerCase()));

  let bestIncomingPriority: { label: string; rank: number } | null = null;
  const labelsToAdd: string[] = [];
  for (const label of incomingLabels) {
    const lower = label.toLowerCase();
    if (lower in PRIORITY_RANK) {
      const rank = PRIORITY_RANK[lower] ?? 0;
      if (!bestIncomingPriority || rank > bestIncomingPriority.rank) {
        bestIncomingPriority = { label, rank };
      }
      continue;
    }
    if (KIND_LABELS.has(lower) && hasExistingKind) continue;
    if (!existingLower.has(lower)) labelsToAdd.push(label);
  }

  const labelsToRemove: string[] = [];
  if (bestIncomingPriority) {
    if (maxExistingPriorityRank === 0) {
      labelsToAdd.push(bestIncomingPriority.label);
    } else if (bestIncomingPriority.rank > maxExistingPriorityRank) {
      // Escalate strictly higher severity and replace the lower priority:* label(s) so an issue never holds conflicting priorities.
      labelsToRemove.push(...existingPriorities);
      labelsToAdd.push(bestIncomingPriority.label);
    }
  }

  return { labelsToAdd, labelsToRemove };
}

export async function publishToGitHub(
  token: string,
  owner: string,
  repo: string,
  payload: FeedbackPayload,
  fetchImpl: typeof fetch = fetch,
) {
  const uploaded: string[] = [];
  if (payload.attachments.length) {
    const branch = "feedback-assets";
    const ref = await gh(token, `/repos/${owner}/${repo}/git/ref/heads/${branch}`, "GET", undefined, fetchImpl);
    if (!ref.ok && ref.status === 404) {
      const blob = await gh(token, `/repos/${owner}/${repo}/git/blobs`, "POST", { content: "Feedback attachments\n", encoding: "utf-8" }, fetchImpl);
      const tree = blob.data?.sha && (await gh(token, `/repos/${owner}/${repo}/git/trees`, "POST", { tree: [{ path: "README.md", mode: "100644", type: "blob", sha: blob.data.sha }] }, fetchImpl));
      const commit = tree?.data?.sha && (await gh(token, `/repos/${owner}/${repo}/git/commits`, "POST", { message: "Init feedback assets", tree: tree.data.sha, parents: [] }, fetchImpl));
      if (commit?.data?.sha) await gh(token, `/repos/${owner}/${repo}/git/refs`, "POST", { ref: `refs/heads/${branch}`, sha: commit.data.sha }, fetchImpl);
    }
    const day = new Date().toISOString().slice(0, 10);
    for (const [i, file] of payload.attachments.entries()) {
      const safe = (file.filename.split(/[/\\]/).pop() ?? `file-${i + 1}`).replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80);
      const path = `reports/${day}/${payload.reportId}/${i + 1}-${safe}`;
      if ((await gh(token, `/repos/${owner}/${repo}/contents/${path}`, "PUT", { message: `Feedback ${payload.reportId}`, content: file.base64, branch }, fetchImpl)).ok) {
        const img = file.contentType.startsWith("image/");
        uploaded.push(`${img ? "!" : ""}[${safe}](https://github.com/${owner}/${repo}/blob/${branch}/${path}${img ? "?raw=true" : ""})`);
      }
    }
  }

  const fingerprint = payload.fingerprint && FINGERPRINT_RE.test(payload.fingerprint) ? payload.fingerprint.toLowerCase() : null;
  const fpMarker = fingerprint ? `<!-- disposabl-fingerprint:${fingerprint} -->` : null;
  const attachmentSection = uploaded.length ? `\n\n### Attachments\n${uploaded.join("\n")}` : "";

  // Deduplicate recurring runtime errors / bug reports directly against open GitHub Issues (zero DB tables).
  if (fpMarker) {
    const query = encodeURIComponent(`repo:${owner}/${repo} is:issue is:open "disposabl-fingerprint:${fingerprint}"`);
    const search = await gh(token, `/search/issues?q=${query}&per_page=1`, "GET", undefined, fetchImpl);
    const existing = Array.isArray(search.data?.items) ? search.data.items[0] : null;
    if (search.ok && typeof existing?.number === "number") {
      const commentBody = `### New Occurrence (\`${payload.reportId}\`)\n\n${payload.body}${attachmentSection}`;
      const commented = await gh(
        token,
        `/repos/${owner}/${repo}/issues/${existing.number}/comments`,
        "POST",
        { body: commentBody },
        fetchImpl,
      );
      if (commented.ok) {
        const { labelsToAdd, labelsToRemove } = planDeduplicatedLabelUpdate(existing.labels, payload.labels);
        if (labelsToAdd.length) {
          await ensureFeedbackLabels(token, owner, repo, labelsToAdd, fetchImpl);
          await gh(
            token,
            `/repos/${owner}/${repo}/issues/${existing.number}/labels`,
            "POST",
            { labels: labelsToAdd },
            fetchImpl,
          ).catch(() => null);
        }
        if (labelsToRemove.length) {
          await Promise.all(
            labelsToRemove.map((label) =>
              gh(
                token,
                `/repos/${owner}/${repo}/issues/${existing.number}/labels/${encodeURIComponent(label)}`,
                "DELETE",
                undefined,
                fetchImpl,
              ).catch(() => null),
            ),
          );
        }
        return {
          issueNumber: Number(existing.number),
          issueUrl: String(existing.html_url ?? ""),
          deduplicated: true,
        };
      }
    }
  }

  const body = [fpMarker, payload.body].filter(Boolean).join("\n\n") + attachmentSection;
  await ensureFeedbackLabels(token, owner, repo, payload.labels, fetchImpl);
  const issue = await gh(token, `/repos/${owner}/${repo}/issues`, "POST", { title: payload.title, body, labels: payload.labels }, fetchImpl);
  if (!issue.ok || !issue.data?.number) throw new Error(`GitHub issue failed (HTTP ${issue.status})`);
  return { issueNumber: Number(issue.data.number), issueUrl: String(issue.data.html_url ?? ""), deduplicated: false };
}

/**
 * Single-pass zero-output-token triage via Convex AI Gateway Decisions API (`google/gemini-decision-2`).
 * Returns `null` when AI Gateway is unavailable (e.g. Convex free tier) or returns an error.
 */
export async function triageFeedbackWithDecisionModel(
  input: FeedbackDecisionInput,
  opts?: FeedbackDecisionOptions,
): Promise<FeedbackDecisionTriage | null> {
  try {
    const [baseUrl, token] = await Promise.all([
      opts?.baseUrl !== undefined ? Promise.resolve(opts.baseUrl) : getServiceUrl("ai-gateway").catch(() => undefined),
      opts?.token !== undefined ? Promise.resolve(opts.token) : getServiceToken("ai-gateway").catch(() => undefined),
    ]);
    if (!baseUrl || !token) return null;

    const model = opts?.model ?? DEFAULT_FEEDBACK_MODEL;
    const fetchImpl = opts?.fetchImpl ?? fetch;
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/alpha/decisions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        state: {
          reportedKind: input.kind,
          source: input.source,
          platform: input.platform,
          ...(input.title ? { title: input.title } : {}),
          message: input.message.slice(0, 6_000),
          ...(input.context ? { context: input.context.slice(0, 2_000) } : {}),
          hasAttachments: Boolean(input.hasAttachments),
        },
        questions: {
          kind: {
            type: "choice",
            instructions: "Classify whether this report describes a bug or general product feedback.",
            criteria: {
              bug: "Software defect, crash, broken behavior, error, or regression.",
              feedback: "Feature request, UX suggestion, praise, question, or general product feedback.",
            },
          },
          priority: {
            type: "choice",
            instructions: "Assess engineering triage priority for this report.",
            criteria: {
              critical: "App crash, data loss, security vulnerability, auth/billing broken, or blocker.",
              high: "Major broken workflow or severe UX/performance issue with no easy workaround.",
              medium: "Noticeable bug, UX friction, or high-value enhancement.",
              low: "Minor polish, cosmetic tweak, docs improvement, or nice-to-have idea.",
            },
          },
          enhancement: {
            type: "noul",
            instructions: "True if this requests a new capability, feature, or product improvement.",
          },
          ux: {
            type: "noul",
            instructions: "True if this involves usability, layout, navigation, accessibility, or visual polish.",
          },
          crash: {
            type: "noul",
            instructions: "True if this reports an uncaught exception, freeze, white screen, or app crash.",
          },
          performance: {
            type: "noul",
            instructions: "True if this reports slowness, lag, high memory/CPU usage, or poor responsiveness.",
          },
          docs: {
            type: "noul",
            instructions: "True if this concerns documentation, onboarding copy, API reference, or unclear instructions.",
          },
          security: {
            type: "noul",
            instructions: "True if this involves a security vulnerability, auth/permission bypass, or secret exposure.",
          },
          needsRepro: {
            type: "noul",
            instructions: "True if this is a bug report lacking clear reproduction steps, error details, or context.",
          },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;

    const data = (await res.json().catch(() => null)) as {
      model?: unknown;
      answers?: Record<string, { type?: unknown; choice?: unknown; probabilities?: Record<string, unknown>; noul?: unknown }>;
      usage?: { input_tokens?: number; output_tokens?: number; cost?: number };
    } | null;
    if (!data || typeof data !== "object" || !data.answers || typeof data.answers !== "object") return null;

    const answers = data.answers;
    const rawPriority = answers.priority?.choice;
    if (typeof rawPriority !== "string" || !PRIORITIES.has(rawPriority as FeedbackPriority)) return null;
    const priority = rawPriority as FeedbackPriority;
    const priorityConfidence = clamp01(answers.priority?.probabilities?.[priority]) ?? 0;

    let kind: FeedbackKind = input.kind;
    let kindConfidence = 0;
    const rawKind = answers.kind?.choice;
    if (rawKind === "bug" || rawKind === "feedback") {
      const choiceProb = clamp01(answers.kind?.probabilities?.[rawKind]);
      if (rawKind === input.kind || choiceProb === undefined || choiceProb >= KIND_OVERRIDE_THRESHOLD) {
        kind = rawKind;
        kindConfidence = choiceProb ?? 1;
      } else {
        kind = input.kind;
        kindConfidence = clamp01(answers.kind?.probabilities?.[input.kind]) ?? 1 - choiceProb;
      }
    }

    const scoredCategories = CATEGORY_LABELS.map((category) => ({
      category,
      score: clamp01(answers[category]?.noul),
    }))
      .filter((entry): entry is { category: FeedbackCategory; score: number } => entry.score !== undefined && entry.score >= CATEGORY_THRESHOLD)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_CATEGORY_LABELS);

    const labels = scoredCategories.map((entry) => entry.category);
    const labelScores: Partial<Record<FeedbackCategory, number>> = {};
    for (const entry of scoredCategories) labelScores[entry.category] = entry.score;

    const needsReproConfidence = clamp01(answers.needsRepro?.noul) ?? 0;
    const needsRepro = needsReproConfidence >= NEEDS_REPRO_THRESHOLD && kind === "bug" && input.source !== "runtime";

    return {
      model: typeof data.model === "string" && data.model.trim() ? data.model : model,
      kind,
      priority,
      labels,
      needsRepro,
      confidence: {
        kind: kindConfidence,
        priority: priorityConfidence,
        needsRepro: needsReproConfidence,
        labels: labelScores,
      },
      ...(data.usage && typeof data.usage === "object" ? { usage: data.usage } : {}),
    };
  } catch {
    return null;
  }
}

export async function createUploadUrl(ctx: Pick<GenericMutationCtx<GenericDataModel>, "storage">): Promise<UploadUrlResult> {
  return { uploadUrl: await ctx.storage.generateUploadUrl(), maxBytes: MAX_ATTACHMENT_BYTES };
}

export async function submitFeedback(ctx: Pick<GenericMutationCtx<GenericDataModel>, "scheduler">, args: SubmitInput): Promise<FeedbackResult> {
  const message = args.message.trim();
  if (!message || message.length > 16_000) throw new ConvexError("INVALID_FEEDBACK");
  const { title: rawTitle, ...rest } = args;
  const title = rawTitle?.trim();
  if (title && title.length > MAX_FEEDBACK_TITLE_LENGTH) throw new ConvexError("INVALID_FEEDBACK");
  if ((args.attachments?.length ?? 0) > MAX_ATTACHMENTS) throw new ConvexError("TOO_MANY_ATTACHMENTS");
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("");
  const reportId = `fb_${Date.now().toString(36)}_${hex}`;
  await ctx.scheduler.runAfter(0, processRef, {
    ...rest,
    ...(title ? { title } : {}),
    message,
    reportId,
    source: args.source ?? "human",
    platform: args.platform ?? "unknown",
  });
  return { accepted: true as const, reportId };
}

export async function processFeedback(
  ctx: Pick<GenericActionCtx<GenericDataModel>, "storage">,
  args: ProcessInput,
  env: FeedbackEnv,
  opts?: ProcessFeedbackOptions,
) {
  const ids = (args.attachments ?? []).map((a) => a.storageId);
  const source: FeedbackSource = args.source ?? "human";
  const platform = (args.platform ?? "unknown").toLowerCase();
  const fetchImpl = opts?.fetchImpl ?? fetch;
  try {
    const message = scrubSecrets(args.message);
    const context = args.context ? scrubSecrets(args.context) : undefined;
    const explicitTitle = args.title?.trim() ? scrubSecrets(args.title.trim()) : undefined;
    // Convex free-tier apps cannot use AI Gateway; fall back cleanly to creating a GitHub issue directly.
    const triage = await triageFeedbackWithDecisionModel(
      {
        kind: args.kind,
        source,
        platform,
        ...(explicitTitle ? { title: explicitTitle } : {}),
        message,
        ...(context ? { context: context.slice(0, 4000) } : {}),
        hasAttachments: (args.attachments?.length ?? 0) > 0,
      },
      {
        ...(opts?.model ? { model: opts.model } : {}),
        ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
        ...opts?.decision,
      },
    );
    const kind: FeedbackKind = triage?.kind ?? args.kind;
    const title = deriveFeedbackTitle(message, kind, explicitTitle);
    const labels = new Set<string>([
      kind,
      `source:${source}`,
      "triage:needed",
      ...(source === "runtime" ? ["crash"] : []),
      ...(/^[a-z0-9-]{1,20}$/.test(platform) && platform !== "unknown" ? [`platform:${platform}`] : []),
    ]);
    if (triage) {
      labels.add(`priority:${triage.priority}`);
      for (const category of triage.labels) labels.add(category);
      if (triage.needsRepro) labels.add("needs-repro");
    }
    const attachments: FeedbackPayload["attachments"] = [];
    for (const ref of (args.attachments ?? []).slice(0, MAX_ATTACHMENTS)) {
      const blob = await ctx.storage.get(ref.storageId);
      if (!blob || !blob.size || blob.size > MAX_ATTACHMENT_BYTES) continue;
      const contentType = (ref.contentType || blob.type || "application/octet-stream").split(";")[0].trim().toLowerCase();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const base64 = contentType.startsWith("text/") || contentType === "application/json" ? toBase64(enc.encode(scrubSecrets(dec.decode(bytes)))) : toBase64(bytes);
      attachments.push({ filename: ref.filename, contentType, base64 });
    }
    const fingerprint =
      args.fingerprint && FINGERPRINT_RE.test(args.fingerprint)
        ? args.fingerprint.toLowerCase()
        : source === "runtime"
          ? await computeFeedbackFingerprint({ kind, message, platform })
          : undefined;
    const payload: FeedbackPayload = {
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
      attachments,
    };
    const key = env.DISPOSABL_FEEDBACK_KEY?.trim();
    if (key) {
      const res = await fetchImpl(env.DISPOSABL_FEEDBACK_URL?.trim() || DEFAULT_FEEDBACK_RELAY_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`Feedback relay failed (HTTP ${res.status})`);
      const relayJson = (await res.json().catch(() => null)) as { deduplicated?: boolean } | null;
      return { delivered: true, aiProcessed: Boolean(triage), ...(relayJson?.deduplicated !== undefined ? { deduplicated: Boolean(relayJson.deduplicated) } : {}) };
    }
    const [owner, repo] = (env.FEEDBACK_GITHUB_REPO?.trim() || "disposabl-dev/disposabl").split("/");
    const token =
      owner && repo && env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_APP_PRIVATE_KEY?.trim()
        ? await mintGitHubAppToken(env.GITHUB_CLIENT_ID.trim(), env.GITHUB_APP_PRIVATE_KEY.trim(), { owner, repo }, attachments.length > 0, fetchImpl)
        : env.GITHUB_TOKEN?.trim() || null;
    if (owner && repo && token) {
      const published = await publishToGitHub(token, owner, repo, payload, fetchImpl);
      return { delivered: true, aiProcessed: Boolean(triage), deduplicated: published.deduplicated };
    }
    return { delivered: false, aiProcessed: Boolean(triage) };
  } finally {
    await Promise.all(ids.map((id) => ctx.storage.delete(id).catch(() => null)));
  }
}

export const feedbackApi = () => ({
  uploadUrl: mutationGeneric({ args: {}, returns: uploadUrlResult, handler: (ctx) => createUploadUrl(ctx) }),
  submit: mutationGeneric({ args: feedbackArgs, returns: feedbackResult, handler: (ctx, args) => submitFeedback(ctx, args) }),
});
