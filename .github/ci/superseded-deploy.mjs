#!/usr/bin/env bun
/**
 * Shared verifier for genuinely superseded `main` deployments.
 *
 * When rapid pushes land on `main`, an older `native-fallback` or `Production delivery`
 * run can finish after a newer `Deploy app` run has already uploaded a higher build number
 * or updated the app's latest native deployment. Instead of failing GitHub Actions red (and
 * overwriting Disposabl's live deployment status with `error`), CI scripts call this module
 * to verify concrete GitHub evidence that a newer `main` push actually supersedes this build.
 *
 * Fails closed on any ambiguity, invalid input, mismatched bundle ID, or missing newer run.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function buildNumberOffset(repo) {
  return repo === "disposabl-dev/disposabl" ? 200 : 0;
}

function ghJson(path) {
  const res = spawnSync("gh", ["api", path], { encoding: "utf8" });
  if (res.status !== 0) return null;
  try {
    return JSON.parse(res.stdout);
  } catch {
    return null;
  }
}

function listNewerActiveOrCompletedMainDeployRuns(repo, { currentRunId = null, currentRunNumber = null } = {}) {
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return [];
  let minRunNumber = Number(currentRunNumber);
  if (!Number.isSafeInteger(minRunNumber) || minRunNumber < 1) {
    if (!currentRunId || !/^[1-9]\d*$/.test(String(currentRunId))) return [];
    const current = ghJson(`repos/${repo}/actions/runs/${currentRunId}`);
    if (!Number.isSafeInteger(current?.run_number)) return [];
    minRunNumber = Number(current.run_number);
  }
  // Do NOT require status=completed or conclusion=success: a newer main push can already have
  // published iOS/macOS/Android while another platform's fallback is still in_progress or failed.
  // Exclude merely queued runs (which cannot have uploaded anything yet) and cancelled runs.
  const list = ghJson(`repos/${repo}/actions/workflows/deploy.yml/runs?branch=main&event=push&per_page=20`);
  const runs = Array.isArray(list?.workflow_runs) ? list.workflow_runs : [];
  return runs.filter(
    (r) =>
      r &&
      String(r.id) !== String(currentRunId ?? "") &&
      (r.status === "in_progress" || r.status === "completed" || (r.status == null && r.conclusion === "success")) &&
      r.conclusion !== "cancelled" &&
      Number.isSafeInteger(Number(r.run_number)) &&
      Number(r.run_number) > minRunNumber,
  );
}

/**
 * Confirm a newer main `Deploy app` run actually published a newer verified iOS release IPA.
 * Returns the superseding build number, or `null` if not confirmed.
 */
export function findSupersedingIosRelease(repo, runId, currentBuildNumber) {
  const curBuild = Number(currentBuildNumber);
  if (!Number.isSafeInteger(curBuild) || curBuild < 1) return null;
  const offset = buildNumberOffset(repo);
  const newerRuns = listNewerActiveOrCompletedMainDeployRuns(repo, { currentRunId: runId });
  const newerBuilds = new Set(newerRuns.map((r) => Number(r.run_number) + offset));
  if (newerBuilds.size === 0) return null;

  const releases = ghJson(`repos/${repo}/releases?per_page=25`);
  if (!Array.isArray(releases)) return null;
  for (const rel of releases) {
    if (!rel || rel.draft || rel.prerelease) continue;
    const match = /^exact-ios-v\d+\.\d+\.\d+-b(\d+)$/.exec(rel.tag_name ?? "");
    if (!match) continue;
    const relBuild = Number(match[1]);
    if (relBuild <= curBuild || !newerBuilds.has(relBuild)) continue;
    const hasIpa = (rel.assets ?? []).some((a) => a?.name === "app.ipa" && a?.state === "uploaded");
    if (hasIpa) return relBuild;
  }
  return null;
}

/**
 * Confirm a newer main `Deploy app` run actually published a newer verified Android App Bundle (.aab).
 * Returns the superseding build number, or `null` if not confirmed.
 */
export function findSupersedingAndroidRelease(repo, runId, currentBuildNumber) {
  const curBuild = Number(currentBuildNumber);
  if (!Number.isSafeInteger(curBuild) || curBuild < 1) return null;
  const offset = buildNumberOffset(repo);
  const newerRuns = listNewerActiveOrCompletedMainDeployRuns(repo, { currentRunId: runId });
  const newerBuilds = new Set(newerRuns.map((r) => Number(r.run_number) + offset));
  if (newerBuilds.size === 0) return null;

  const releases = ghJson(`repos/${repo}/releases?per_page=25`);
  if (!Array.isArray(releases)) return null;
  for (const rel of releases) {
    if (!rel || rel.draft || rel.prerelease) continue;
    const match = /^exact-android-v\d+\.\d+\.\d+-b(\d+)$/.exec(rel.tag_name ?? "");
    if (!match) continue;
    const relBuild = Number(match[1]);
    if (relBuild <= curBuild || !newerBuilds.has(relBuild)) continue;
    const hasAab = (rel.assets ?? []).some((a) => a?.name === "app.aab" && a?.state === "uploaded");
    if (hasAab) return relBuild;
  }
  return null;
}

/**
 * Confirm a newer main `Deploy app` run actually uploaded a newer verified macOS candidate artifact.
 * Returns the superseding build number, or `null` if not confirmed.
 */
export function findSupersedingMacosCandidate(repo, runId, currentBuildNumber) {
  const curBuild = Number(currentBuildNumber);
  if (!Number.isSafeInteger(curBuild) || curBuild < 1) return null;
  const offset = buildNumberOffset(repo);
  const newerRuns = listNewerActiveOrCompletedMainDeployRuns(repo, {
    currentRunId: runId,
    currentRunNumber: curBuild - offset,
  }).slice(0, 8);
  for (const r of newerRuns) {
    const buildNum = Number(r.run_number) + offset;
    if (buildNum <= curBuild) continue;
    const artifactName = `exact-macos-candidate-${r.id}-${r.run_attempt || 1}`;
    const found = ghJson(`repos/${repo}/actions/runs/${r.id}/artifacts?name=${artifactName}`);
    if ((found?.artifacts ?? []).some((a) => a && a.name === artifactName && !a.expired)) {
      return buildNum;
    }
  }
  return null;
}

/**
 * Confirm an AppDrop `liveBuildNumber > currentBuildNumber` corresponds to a real newer
 * active/completed `Deploy app` push run on `main` for the SAME app bundle ID (never swallowing
 * a misconfigured or foreign AppDrop link or a queued run).
 * Returns the matching newer build number, or `null` if not confirmed.
 */
export function findSupersedingAppDropBuild(
  repo,
  currentBuildNumber,
  liveBuildNumber,
  { expectedBundleId = "", liveBundleId = "", platform = "", currentSha = "", liveLabel = "" } = {},
) {
  const curBuild = Number(currentBuildNumber);
  const liveBuild = Number(liveBuildNumber);
  if (!Number.isSafeInteger(curBuild) || curBuild < 1 || !Number.isSafeInteger(liveBuild) || liveBuild <= curBuild) {
    return null;
  }
  if (expectedBundleId || liveBundleId) {
    if (!expectedBundleId || !liveBundleId || expectedBundleId !== liveBundleId) return null;
  }
  const offset = buildNumberOffset(repo);
  const newerRuns = listNewerActiveOrCompletedMainDeployRuns(repo, { currentRunNumber: curBuild - offset });
  const match = newerRuns.find((r) => Number(r.run_number) + offset === liveBuild);
  if (match) {
    // When a platform is specified for a completed run, prefer extra artifact confirmation when available,
    // while still accepting an in-progress run whose upload to this verified bundleId drop just landed.
    if (platform === "macos" && match.status === "completed") {
      const artifactName = `exact-macos-candidate-${match.id}-${match.run_attempt || 1}`;
      const found = ghJson(`repos/${repo}/actions/runs/${match.id}/artifacts?name=${artifactName}`);
      if (found && !(found.artifacts ?? []).some((a) => a && a.name === artifactName && !a.expired)) {
        return null;
      }
    }
    return liveBuild;
  }

  // Fallback for private repos whose reusable deploy workflow has `contents: write` without `actions: read`:
  // 1) Confirm a non-draft/non-prerelease GitHub release exists for this platform and exact live build number.
  if (platform && /^(android|ios|macos)$/.test(platform)) {
    const releases = ghJson(`repos/${repo}/releases?per_page=25`);
    if (Array.isArray(releases)) {
      const tagRe = new RegExp(`^exact-${platform}-v\\d+\\.\\d+\\.\\d+-b(\\d+)$`);
      for (const rel of releases) {
        if (!rel || rel.draft || rel.prerelease) continue;
        const m = tagRe.exec(rel.tag_name ?? "");
        if (!m || Number(m[1]) !== liveBuild) continue;
        if ((rel.assets ?? []).some((a) => a?.state === "uploaded")) return liveBuild;
      }
    }
  }

  // 2) For macOS AppDrop (which publishes before notarized GitHub releases) or Android/iOS during the
  //    brief window between AppDrop upload and GitHub release creation, verify via `contents: read` that
  //    `main` has strictly newer commits past `currentSha` (and that any commit-SHA drop label matches one).
  if (/^[0-9a-f]{40}$/i.test(currentSha) && expectedBundleId && liveBundleId === expectedBundleId) {
    const commits = ghJson(`repos/${repo}/commits?sha=main&per_page=20`);
    if (Array.isArray(commits) && commits.length > 1) {
      const curIdx = commits.findIndex((c) => typeof c?.sha === "string" && c.sha.toLowerCase() === currentSha.toLowerCase());
      if (curIdx > 0) {
        const newerCommits = commits.slice(0, curIdx);
        const normalizedLabel = typeof liveLabel === "string" ? liveLabel.trim().toLowerCase() : "";
        if (/^[0-9a-f]{7,40}$/.test(normalizedLabel)) {
          if (newerCommits.some((c) => typeof c?.sha === "string" && c.sha.toLowerCase().startsWith(normalizedLabel))) {
            return liveBuild;
          }
          return null;
        }
        return liveBuild;
      }
    }
  }
  return null;
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const [cmd, currentBuild, liveBuild, expectedBundleId = "", liveBundleId = "", platform = "", liveLabel = ""] = process.argv.slice(2);
  const repo = process.env.GITHUB_REPOSITORY || "";
  const currentSha = process.env.GITHUB_SHA || "";
  if (cmd === "appdrop") {
    // CLI callers MUST pass both expected and live bundle IDs so foreign AppDrop drops can never pass.
    if (!expectedBundleId || !liveBundleId) {
      process.exit(1);
    }
    const newer = findSupersedingAppDropBuild(repo, currentBuild, liveBuild, {
      expectedBundleId,
      liveBundleId,
      platform,
      currentSha,
      liveLabel,
    });
    if (newer !== null) {
      console.log(String(newer));
      process.exit(0);
    }
    process.exit(1);
  }
  console.error("Usage: superseded-deploy.mjs appdrop <currentBuild> <liveBuild> <expectedBundleId> <liveBundleId> [platform] [liveLabel]");
  process.exit(2);
}
