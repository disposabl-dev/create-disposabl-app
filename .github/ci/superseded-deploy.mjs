#!/usr/bin/env bun
// Shared fail-closed verifier for genuinely superseded `main` deployments.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const buildNumberOffset = (repo) => repo === "disposabl-dev/disposabl" ? 200 : 0;

function ghJson(path) {
  const res = spawnSync("gh", ["api", path], { encoding: "utf8" });
  if (res.status !== 0) return null;
  try { return JSON.parse(res.stdout); } catch { return null; }
}

function listNewerMainDeployRuns(repo, { currentRunId = null, currentRunNumber = null } = {}) {
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return [];
  let minRun = Number(currentRunNumber);
  if (!Number.isSafeInteger(minRun) || minRun < 1) {
    if (!currentRunId || !/^[1-9]\d*$/.test(String(currentRunId))) return [];
    const cur = ghJson(`repos/${repo}/actions/runs/${currentRunId}`);
    if (!Number.isSafeInteger(cur?.run_number)) return [];
    minRun = Number(cur.run_number);
  }
  const list = ghJson(`repos/${repo}/actions/workflows/deploy.yml/runs?branch=main&event=push&per_page=20`);
  const runs = Array.isArray(list?.workflow_runs) ? list.workflow_runs : [];
  return runs.filter((r) => r && String(r.id) !== String(currentRunId ?? "") &&
    (r.status === "in_progress" || r.status === "completed" || (r.status == null && r.conclusion === "success")) &&
    r.conclusion !== "cancelled" && Number.isSafeInteger(Number(r.run_number)) && Number(r.run_number) > minRun);
}

function findSupersedingRelease(repo, runId, currentBuildNumber, platform, assetName) {
  const curBuild = Number(currentBuildNumber);
  if (!Number.isSafeInteger(curBuild) || curBuild < 1) return null;
  const offset = buildNumberOffset(repo);
  const newerBuilds = new Set(listNewerMainDeployRuns(repo, { currentRunId: runId }).map((r) => Number(r.run_number) + offset));
  if (!newerBuilds.size) return null;
  const releases = ghJson(`repos/${repo}/releases?per_page=25`), re = new RegExp(`^exact-${platform}-v\\d+\\.\\d+\\.\\d+-b(\\d+)$`);
  if (!Array.isArray(releases)) return null;
  for (const rel of releases) {
    if (!rel || rel.draft || rel.prerelease) continue;
    const m = re.exec(rel.tag_name ?? "");
    const relBuild = m ? Number(m[1]) : 0;
    if (relBuild > curBuild && newerBuilds.has(relBuild) && (rel.assets ?? []).some((a) => a?.name === assetName && a?.state === "uploaded")) return relBuild;
  }
  return null;
}

export const findSupersedingIosRelease = (repo, runId, currentBuildNumber) => findSupersedingRelease(repo, runId, currentBuildNumber, "ios", "app.ipa");
export const findSupersedingAndroidRelease = (repo, runId, currentBuildNumber) => findSupersedingRelease(repo, runId, currentBuildNumber, "android", "app.aab");

export function findSupersedingMacosCandidate(repo, runId, currentBuildNumber) {
  const curBuild = Number(currentBuildNumber);
  if (!Number.isSafeInteger(curBuild) || curBuild < 1) return null;
  const offset = buildNumberOffset(repo);
  for (const r of listNewerMainDeployRuns(repo, { currentRunId: runId, currentRunNumber: curBuild - offset }).slice(0, 8)) {
    const buildNum = Number(r.run_number) + offset;
    if (buildNum <= curBuild) continue;
    const name = `exact-macos-candidate-${r.id}-${r.run_attempt || 1}`;
    if ((ghJson(`repos/${repo}/actions/runs/${r.id}/artifacts?name=${name}`)?.artifacts ?? []).some((a) => a?.name === name && !a.expired)) return buildNum;
  }
  return null;
}

export function findSupersedingAppDropBuild(repo, currentBuildNumber, liveBuildNumber, { expectedBundleId = "", liveBundleId = "", platform = "", currentSha = "", liveLabel = "" } = {}) {
  const curBuild = Number(currentBuildNumber), liveBuild = Number(liveBuildNumber);
  if (!Number.isSafeInteger(curBuild) || curBuild < 1 || !Number.isSafeInteger(liveBuild) || liveBuild <= curBuild) return null;
  if ((expectedBundleId || liveBundleId) && (!expectedBundleId || expectedBundleId !== liveBundleId)) return null;
  const offset = buildNumberOffset(repo);
  const match = listNewerMainDeployRuns(repo, { currentRunNumber: curBuild - offset }).find((r) => Number(r.run_number) + offset === liveBuild);
  if (match) {
    if (platform === "macos" && match.status === "completed") {
      const name = `exact-macos-candidate-${match.id}-${match.run_attempt || 1}`;
      const found = ghJson(`repos/${repo}/actions/runs/${match.id}/artifacts?name=${name}`);
      if (found && !(found.artifacts ?? []).some((a) => a?.name === name && !a.expired)) return null;
    }
    return liveBuild;
  }
  if (/^(android|ios|macos)$/.test(platform)) {
    const releases = ghJson(`repos/${repo}/releases?per_page=25`), re = new RegExp(`^exact-${platform}-v\\d+\\.\\d+\\.\\d+-b(\\d+)$`);
    if (Array.isArray(releases)) {
      for (const rel of releases) {
        if (!rel || rel.draft || rel.prerelease) continue;
        const m = re.exec(rel.tag_name ?? "");
        if (m && Number(m[1]) === liveBuild && (rel.assets ?? []).some((a) => a?.state === "uploaded")) return liveBuild;
      }
    }
  }
  if (/^[0-9a-f]{40}$/i.test(currentSha) && expectedBundleId && liveBundleId === expectedBundleId) {
    const commits = ghJson(`repos/${repo}/commits?sha=main&per_page=20`);
    const curIdx = Array.isArray(commits) && commits.length > 1 ? commits.findIndex((c) => typeof c?.sha === "string" && c.sha.toLowerCase() === currentSha.toLowerCase()) : -1;
    if (curIdx > 0) {
      const label = typeof liveLabel === "string" ? liveLabel.trim().toLowerCase() : "";
      if (!/^[0-9a-f]{7,40}$/.test(label)) return liveBuild;
      return commits.slice(0, curIdx).some((c) => typeof c?.sha === "string" && c.sha.toLowerCase().startsWith(label)) ? liveBuild : null;
    }
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [cmd, currentBuild, liveBuild, expectedBundleId = "", liveBundleId = "", platform = "", liveLabel = ""] = process.argv.slice(2);
  if (cmd !== "appdrop") { console.error("Usage: superseded-deploy.mjs appdrop <currentBuild> <liveBuild> <expectedBundleId> <liveBundleId> [platform] [liveLabel]"); process.exit(2); }
  if (!expectedBundleId || !liveBundleId) process.exit(1);
  const newer = findSupersedingAppDropBuild(process.env.GITHUB_REPOSITORY || "", currentBuild, liveBuild, { expectedBundleId, liveBundleId, platform, currentSha: process.env.GITHUB_SHA || "", liveLabel });
  if (newer !== null) { console.log(String(newer)); process.exit(0); }
  process.exit(1);
}
