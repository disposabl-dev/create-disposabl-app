import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve(".github/ci/macos-deliver.mjs");

test("Apple production skips deployments without a Mac binary", () => {
  const result = candidate("absent");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /did not build a new Mac binary/);
});

test("Apple production rejects a Mac archive whose digest changed before requesting credentials", () => {
  const result = candidate("tampered");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Mac archive digest changed/);
});

function candidate(mode) {
  const dir = mkdtempSync(join(tmpdir(), "apple-macos-candidate-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const run = { id: 42, run_number: 56, run_attempt: 1, name: "Deploy app",
      path: ".github/workflows/deploy.yml", event: "push", head_branch: "main", conclusion: "success",
      head_repository: { full_name: "owner/repo" }, head_sha: "a".repeat(40) };
    const sha = createHash("sha256").update("original archive").digest("hex");
    const artifacts = mode === "absent" ? [] : [{
      id: 99, name: "exact-macos-candidate-42-1", expired: false, digest: `sha256:${sha}`,
    }];
    const content = Buffer.from(JSON.stringify({ version: "1.2.3", app: { id: "example.app" } })).toString("base64");
    writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$2" in
  */actions/runs/42) printf '%s' '${JSON.stringify(run)}' ;;
  */artifacts?name=*) printf '%s' '${JSON.stringify({ artifacts })}' ;;
  */contents/apps/apps/app.json*) printf '%s' '${JSON.stringify({ content })}' ;;
  */actions/artifacts/99/zip) printf '%s' 'changed archive' ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
    return spawnSync("bun", ["--no-env-file", script], {
      encoding: "utf8", env: { ...process.env, DEPLOY_RUN_ID: "42", GITHUB_REPOSITORY: "owner/repo",
        RUNNER_TEMP: dir, PATH: `${bin}:${process.env.PATH}` },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
