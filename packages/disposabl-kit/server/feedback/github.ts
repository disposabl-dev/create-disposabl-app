import type { FeedbackPayload } from "../feedback";
import { enc, FINGERPRINT_RE, toBase64 } from "./format";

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

const PRIORITY_RANK: Record<string, number> = {
  "priority:low": 1,
  "priority:medium": 2,
  "priority:high": 3,
  "priority:critical": 4,
};
const KIND_LABELS = new Set(["bug", "feedback"]);
const b64u = (bytes: Uint8Array) => toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const pemBytes = (pem: string) =>
  Uint8Array.from(atob(pem.replaceAll("\\n", "\n").replace(/-----[^-]+-----|\s+/g, "")), (c) => c.charCodeAt(0));

async function gh(token: string, path: string, method = "GET", body?: unknown, fetchImpl: typeof fetch = fetch) {
  const res = await fetchImpl(`https://api.github.com${path}`, {
    method,
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "disposabl-feedback",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return {
    ok: res.ok,
    status: res.status,
    data: (await res.json().catch(() => null)) as Record<string, any> | null,
  };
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
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemBytes(privateKey),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const jwt = `${data}.${b64u(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(data))))}`;
  const isId = "installationId" in target;
  const inst = isId
    ? null
    : await gh(jwt, `/repos/${target.owner}/${target.repo}/installation`, "GET", undefined, fetchImpl);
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
  const missing = new Set(
    labelNames.map((name) => name.toLowerCase()).filter((name) => Object.hasOwn(FEEDBACK_LABELS, name)),
  );
  if (!missing.size) return;
  // One catalog read avoids a failed write per existing label on every report.
  if (missing.size > 1) {
    const catalog = await gh(
      token,
      `/repos/${owner}/${repo}/labels?per_page=100`,
      "GET",
      undefined,
      fetchImpl,
    ).catch(() => null);
    if (catalog?.ok && Array.isArray(catalog.data)) {
      for (const label of catalog.data) {
        if (typeof label?.name === "string") missing.delete(label.name.toLowerCase());
      }
    }
  }
  await Promise.all(
    [...missing].map((name) =>
      gh(token, `/repos/${owner}/${repo}/labels`, "POST", { name, ...FEEDBACK_LABELS[name] }, fetchImpl).catch(
        () => null,
      ),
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
  const existingPriorities = existingNames.filter((n) => Object.hasOwn(PRIORITY_RANK, n.toLowerCase()));
  const maxExistingPriorityRank = existingPriorities.reduce(
    (max, n) => Math.max(max, PRIORITY_RANK[n.toLowerCase()] ?? 0),
    0,
  );
  const hasExistingKind = existingNames.some((n) => KIND_LABELS.has(n.toLowerCase()));

  let bestIncomingPriority: { label: string; rank: number } | null = null;
  const labelsToAdd: string[] = [];
  for (const label of incomingLabels) {
    const lower = label.toLowerCase();
    if (Object.hasOwn(PRIORITY_RANK, lower)) {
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
      const blob = await gh(
        token,
        `/repos/${owner}/${repo}/git/blobs`,
        "POST",
        { content: "Feedback attachments\n", encoding: "utf-8" },
        fetchImpl,
      );
      const tree =
        blob.data?.sha &&
        (await gh(
          token,
          `/repos/${owner}/${repo}/git/trees`,
          "POST",
          { tree: [{ path: "README.md", mode: "100644", type: "blob", sha: blob.data.sha }] },
          fetchImpl,
        ));
      const commit =
        tree?.data?.sha &&
        (await gh(
          token,
          `/repos/${owner}/${repo}/git/commits`,
          "POST",
          { message: "Init feedback assets", tree: tree.data.sha, parents: [] },
          fetchImpl,
        ));
      if (commit?.data?.sha)
        await gh(
          token,
          `/repos/${owner}/${repo}/git/refs`,
          "POST",
          { ref: `refs/heads/${branch}`, sha: commit.data.sha },
          fetchImpl,
        );
    }
    const day = new Date().toISOString().slice(0, 10);
    for (const [i, file] of payload.attachments.entries()) {
      const safe = (file.filename.split(/[/\\]/).pop() ?? `file-${i + 1}`)
        .replace(/[^a-zA-Z0-9._-]+/g, "-")
        .slice(0, 80);
      const path = `reports/${day}/${payload.reportId}/${i + 1}-${safe}`;
      if (
        (
          await gh(
            token,
            `/repos/${owner}/${repo}/contents/${path}`,
            "PUT",
            { message: `Feedback ${payload.reportId}`, content: file.base64, branch },
            fetchImpl,
          )
        ).ok
      ) {
        const img = file.contentType.startsWith("image/");
        uploaded.push(
          `${img ? "!" : ""}[${safe}](https://github.com/${owner}/${repo}/blob/${branch}/${path}${img ? "?raw=true" : ""})`,
        );
      }
    }
  }

  const fingerprint =
    payload.fingerprint && FINGERPRINT_RE.test(payload.fingerprint) ? payload.fingerprint.toLowerCase() : null;
  const fpMarker = fingerprint ? `<!-- disposabl-fingerprint:${fingerprint} -->` : null;
  const attachmentSection = uploaded.length ? `\n\n### Attachments\n${uploaded.join("\n")}` : "";

  // Deduplicate recurring runtime errors / bug reports directly against open GitHub Issues (zero DB tables).
  if (fpMarker) {
    const query = encodeURIComponent(
      `repo:${owner}/${repo} is:issue is:open "disposabl-fingerprint:${fingerprint}"`,
    );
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
          const added = await gh(
            token,
            `/repos/${owner}/${repo}/issues/${existing.number}/labels`,
            "POST",
            { labels: labelsToAdd },
            fetchImpl,
          ).catch(() => null);
          if (added?.ok && labelsToRemove.length) {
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
  const issue = await gh(
    token,
    `/repos/${owner}/${repo}/issues`,
    "POST",
    { title: payload.title, body, labels: payload.labels },
    fetchImpl,
  );
  if (!issue.ok || !issue.data?.number) throw new Error(`GitHub issue failed (HTTP ${issue.status})`);
  return {
    issueNumber: Number(issue.data.number),
    issueUrl: String(issue.data.html_url ?? ""),
    deduplicated: false,
  };
}
