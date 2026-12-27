import { sha256Hex } from "../lib/encoding";
import type { FeedbackDecisionTriage, FeedbackKind, FeedbackSource } from "./decision";

export const FINGERPRINT_RE = /^[a-f0-9]{8,64}$/i;

export function deriveFeedbackTitle(
  message: string,
  kind: FeedbackKind,
  explicitTitle?: string,
): string {
  const raw = explicitTitle?.trim()
    ? scrubSecrets(explicitTitle)
    : (scrubSecrets(message)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean)
        ?.replace(/^#+\s+/, "") ?? "");
  const single = raw.replace(/\s+/g, " ").trim();
  return !single ? kind : single.length <= 100 ? single : `${single.slice(0, 99).trimEnd()}…`;
}

function formatContextBlock(rawContext?: string): string | undefined {
  const scrubbed = rawContext ? scrubSecrets(rawContext).trim() : "";
  if (!scrubbed) return undefined;
  let lang = "",
    content = scrubbed;
  try {
    const parsed: unknown = JSON.parse(scrubbed);
    if (parsed !== null && typeof parsed === "object") {
      lang = "json";
      content = scrubSecrets(JSON.stringify(parsed, null, 2));
    }
  } catch {
    /* plain text */
  }
  return `### Context\n\n\`\`\`${lang}\n${content.slice(0, 4000).replaceAll("```", "` ` `")}\n\`\`\``;
}

export function formatFeedbackBody({
  reportId,
  kind,
  source,
  platform,
  message,
  context,
  triage,
}: {
  reportId: string;
  kind: FeedbackKind;
  source: FeedbackSource;
  platform: string;
  message: string;
  context?: string;
  triage: FeedbackDecisionTriage | null;
}): string {
  const scored = (label: string, conf = 0) =>
    conf > 0
      ? `\`${label}\` (${Math.round(Math.max(0, Math.min(1, conf)) * 100)}%)`
      : `\`${label}\``;
  const rows = [
    ["Type", scored(kind, triage?.confidence.kind)],
    ...(triage ? [["Priority", scored(triage.priority, triage.confidence.priority)]] : []),
    ["Source", `\`${source}\``],
    ["Platform", `\`${platform}\``],
    ["Report ID", `\`${reportId}\``],
    ["Triage", triage ? `\`${triage.model}\`` : "`direct fallback`"],
  ];
  return [
    ["| Field | Value |", "| --- | --- |", ...rows.map(([k, v]) => `| **${k}** | ${v} |`)].join(
      "\n",
    ),
    `### Description\n\n${message}`,
    formatContextBlock(context),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const scrubSecrets = (text: string) =>
  text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[redacted]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted]")
    .replace(
      /\b(?:am_sk_(?:test|live)_[A-Za-z0-9_-]+|sk_(?:test|live)_[A-Za-z0-9_-]+|dsp_(?:publish|feedback|api)?_[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|(?:prod|preview):[a-z0-9:_-]+\|[A-Za-z0-9+/=_-]{16,})\b/g,
      "[redacted]",
    )
    .replace(/([?&](?:token|key|secret|password|code|session)=)[^&#\s]+/gi, "$1[redacted]")
    .replace(/\/(?:Users|home)\/[^/\s"'`]+/g, "/[redacted]");

export const computeFeedbackFingerprint = (input: {
  kind?: string;
  message: string;
  platform?: string;
}): Promise<string> => {
  const normalized = scrubSecrets(input.message)
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<uuid>")
    .replace(/\b0x[0-9a-f]+\b/g, "<hex>")
    .replace(/:\d+:\d+/g, ":<line>:<col>")
    .replace(/\b\d{4,}\b/g, "<num>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  return sha256Hex(
    `${input.kind ?? "bug"}|${(input.platform ?? "unknown").toLowerCase()}|${normalized}`,
    8,
  );
};
