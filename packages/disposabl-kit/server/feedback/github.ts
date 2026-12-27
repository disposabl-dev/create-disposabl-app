import type { FeedbackPayload } from "../feedback";
import { signPkcs8Jwt } from "../lib/jwt";
import { FINGERPRINT_RE } from "./format";

export type FeedbackLabelSpec = { color: string; description: string };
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
const PRIORITY_RANK: Record<string, number> = { "priority:low": 1, "priority:medium": 2, "priority:high": 3, "priority:critical": 4 };
const KIND_LABELS = new Set(["bug", "feedback"]);

async function gh(token: string, path: string, method = "GET", body?: unknown, fetchImpl: typeof fetch = fetch) {
  const res = await fetchImpl(`https://api.github.com${path}`, {
    method, signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "disposabl-feedback", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: res.ok, status: res.status, data: (await res.json().catch(() => null)) as Record<string, any> | null };
}

export async function mintGitHubAppToken(
  appId: string, privateKey: string, target: { owner: string; repo: string } | { installationId: string; repositoryId: number },
  withContents: boolean, fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = await signPkcs8Jwt({ privateKey, alg: "RS256", typ: "JWT", iss: appId, iat: now - 60, exp: now + 540 });
  const isId = "installationId" in target;
  const inst = isId ? null : await gh(jwt, `/repos/${target.owner}/${target.repo}/installation`, "GET", undefined, fetchImpl);
  const id = Number(isId ? target.installationId : inst?.data?.id);
  if ((!isId && !inst?.ok) || !Number.isSafeInteger(id)) return null;
  const tok = await gh(jwt, `/app/installations/${id}/access_tokens`, "POST", {
    ...(isId ? { repository_ids: [target.repositoryId] } : { repositories: [target.repo] }),
    permissions: withContents ? { issues: "write", contents: "write" } : { issues: "write" },
  }, fetchImpl);
  return tok.ok && typeof tok.data?.token === "string" ? tok.data.token : null;
}

type RepoGh = (path: string, method?: string, body?: unknown) => ReturnType<typeof gh>;

async function ensureFeedbackLabels(repoGh: RepoGh, labelNames: readonly string[]) {
  const missing = new Set(labelNames.map((n) => n.toLowerCase()).filter((n) => Object.hasOwn(FEEDBACK_LABELS, n)));
  if (!missing.size) return;
  if (missing.size > 1) {
    const catalog = await repoGh("/labels?per_page=100").catch(() => null);
    if (catalog?.ok && Array.isArray(catalog.data)) {
      for (const label of catalog.data) if (typeof label?.name === "string") missing.delete(label.name.toLowerCase());
    }
  }
  await Promise.all([...missing].map((name) => repoGh("/labels", "POST", { name, ...FEEDBACK_LABELS[name] }).catch(() => null)));
}

function planDeduplicatedLabelUpdate(existingRaw: unknown, incoming: readonly string[]) {
  const existingNames = (Array.isArray(existingRaw) ? existingRaw : [])
    .map((l: unknown) => (typeof l === "string" ? l : l && typeof l === "object" && typeof (l as { name?: unknown }).name === "string" ? (l as { name: string }).name : ""))
    .filter(Boolean);
  const existingLower = new Set(existingNames.map((n) => n.toLowerCase()));
  const existingPriorities = existingNames.filter((n) => Object.hasOwn(PRIORITY_RANK, n.toLowerCase()));
  const maxRank = existingPriorities.reduce((max, n) => Math.max(max, PRIORITY_RANK[n.toLowerCase()] ?? 0), 0);
  const hasKind = existingNames.some((n) => KIND_LABELS.has(n.toLowerCase()));
  let bestPriority: { label: string; rank: number } | null = null;
  const labelsToAdd: string[] = [];
  for (const label of incoming) {
    const lower = label.toLowerCase();
    if (Object.hasOwn(PRIORITY_RANK, lower)) {
      const rank = PRIORITY_RANK[lower] ?? 0;
      if (!bestPriority || rank > bestPriority.rank) bestPriority = { label, rank };
    } else if (!(KIND_LABELS.has(lower) && hasKind) && !existingLower.has(lower)) labelsToAdd.push(label);
  }
  const labelsToRemove: string[] = [];
  if (bestPriority && bestPriority.rank > maxRank) {
    if (maxRank > 0) labelsToRemove.push(...existingPriorities);
    labelsToAdd.push(bestPriority.label);
  }
  return { labelsToAdd, labelsToRemove };
}

export async function publishToGitHub(token: string, owner: string, repo: string, payload: FeedbackPayload, fetchImpl: typeof fetch = fetch) {
  const repoGh: RepoGh = (path, method = "GET", body) => gh(token, `/repos/${owner}/${repo}${path}`, method, body, fetchImpl);
  const uploaded: string[] = [];
  if (payload.attachments.length) {
    const branch = "feedback-assets";
    const ref = await repoGh(`/git/ref/heads/${branch}`);
    if (!ref.ok && ref.status === 404) {
      const blob = await repoGh("/git/blobs", "POST", { content: "Feedback attachments\n", encoding: "utf-8" });
      const tree = blob.data?.sha && (await repoGh("/git/trees", "POST", { tree: [{ path: "README.md", mode: "100644", type: "blob", sha: blob.data.sha }] }));
      const commit = tree?.data?.sha && (await repoGh("/git/commits", "POST", { message: "Init feedback assets", tree: tree.data.sha, parents: [] }));
      if (commit?.data?.sha) await repoGh("/git/refs", "POST", { ref: `refs/heads/${branch}`, sha: commit.data.sha });
    }
    const day = new Date().toISOString().slice(0, 10);
    for (const [i, file] of payload.attachments.entries()) {
      const safe = (file.filename.split(/[/\\]/).pop() ?? `file-${i + 1}`).replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80);
      const path = `reports/${day}/${payload.reportId}/${i + 1}-${safe}`;
      if ((await repoGh(`/contents/${path}`, "PUT", { message: `Feedback ${payload.reportId}`, content: file.base64, branch })).ok) {
        const img = file.contentType.startsWith("image/");
        uploaded.push(`${img ? "!" : ""}[${safe}](https://github.com/${owner}/${repo}/blob/${branch}/${path}${img ? "?raw=true" : ""})`);
      }
    }
  }

  const fingerprint = payload.fingerprint && FINGERPRINT_RE.test(payload.fingerprint) ? payload.fingerprint.toLowerCase() : null;
  const fpMarker = fingerprint ? `<!-- disposabl-fingerprint:${fingerprint} -->` : null;
  const attachmentSection = uploaded.length ? `\n\n### Attachments\n${uploaded.join("\n")}` : "";

  if (fpMarker) {
    const q = encodeURIComponent(`repo:${owner}/${repo} is:issue is:open "disposabl-fingerprint:${fingerprint}"`);
    const search = await gh(token, `/search/issues?q=${q}&per_page=1`, "GET", undefined, fetchImpl);
    const existing = Array.isArray(search.data?.items) ? search.data.items[0] : null;
    if (search.ok && typeof existing?.number === "number") {
      const commented = await repoGh(`/issues/${existing.number}/comments`, "POST", {
        body: `### New Occurrence (\`${payload.reportId}\`)\n\n${payload.body}${attachmentSection}`,
      });
      if (commented.ok) {
        const { labelsToAdd, labelsToRemove } = planDeduplicatedLabelUpdate(existing.labels, payload.labels);
        if (labelsToAdd.length) {
          await ensureFeedbackLabels(repoGh, labelsToAdd);
          const added = await repoGh(`/issues/${existing.number}/labels`, "POST", { labels: labelsToAdd }).catch(() => null);
          if (added?.ok && labelsToRemove.length) {
            await Promise.all(labelsToRemove.map((label) => repoGh(`/issues/${existing.number}/labels/${encodeURIComponent(label)}`, "DELETE").catch(() => null)));
          }
        }
        return { issueNumber: Number(existing.number), issueUrl: String(existing.html_url ?? ""), deduplicated: true };
      }
    }
  }

  const body = [fpMarker, payload.body].filter(Boolean).join("\n\n") + attachmentSection;
  await ensureFeedbackLabels(repoGh, payload.labels);
  const issue = await repoGh("/issues", "POST", { title: payload.title, body, labels: payload.labels });
  if (!issue.ok || !issue.data?.number) throw new Error(`GitHub issue failed (HTTP ${issue.status})`);
  return { issueNumber: Number(issue.data.number), issueUrl: String(issue.data.html_url ?? ""), deduplicated: false };
}
