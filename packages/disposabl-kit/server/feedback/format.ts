import type { FeedbackDecisionTriage, FeedbackKind, FeedbackSource } from "./decision";

export const FINGERPRINT_RE = /^[a-f0-9]{8,64}$/i;
export const enc = new TextEncoder();
export const dec = new TextDecoder();

export function toBase64(bytes: Uint8Array) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function formatPct(score: number): string {
  return `${Math.round(Math.max(0, Math.min(1, score)) * 100)}%`;
}

export function deriveFeedbackTitle(message: string, kind: FeedbackKind, explicitTitle?: string): string {
  const raw = explicitTitle?.trim()
    ? scrubSecrets(explicitTitle)
    : (scrubSecrets(message)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean)
        ?.replace(/^#+\s+/, "") ?? "");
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

export function formatFeedbackBody(args: {
  reportId: string;
  kind: FeedbackKind;
  source: FeedbackSource;
  platform: string;
  message: string;
  context?: string;
  triage: FeedbackDecisionTriage | null;
}): string {
  const { reportId, kind, source, platform, message, context, triage } = args;
  const scored = (label: string, confidence = 0) =>
    confidence > 0 ? `\`${label}\` (${formatPct(confidence)})` : `\`${label}\``;
  const rows = [["Type", scored(kind, triage?.confidence.kind)]];
  if (triage) rows.push(["Priority", scored(triage.priority, triage.confidence.priority)]);
  rows.push(
    ["Source", `\`${source}\``],
    ["Platform", `\`${platform}\``],
    ["Report ID", `\`${reportId}\``],
    ["Triage", triage ? `\`${triage.model}\`` : "`direct fallback`"],
  );
  const table = ["| Field | Value |", "| --- | --- |", ...rows.map(([k, v]) => `| **${k}** | ${v} |`)].join("\n");
  const contextSection = formatContextBlock(context);
  return [table, `### Description\n\n${message}`, contextSection].filter(Boolean).join("\n\n");
}

export const scrubSecrets = (text: string) =>
  text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted]")
    .replace(
      /\b(?:am_sk_(?:test|live)_[A-Za-z0-9_-]+|sk_(?:test|live)_[A-Za-z0-9_-]+|dsp_(?:publish|feedback|api)?_[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|(?:prod|preview):[a-z0-9:_-]+\|[A-Za-z0-9+/=_-]{16,})\b/g,
      "[redacted]",
    )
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
