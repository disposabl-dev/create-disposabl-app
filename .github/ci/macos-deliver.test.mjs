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

test("AppDrop preserves a verified notarized revision on release retry", () => {
  const run = appdrop("56");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /AppDrop is serving the notarized macOS build 56/);
});

test("AppDrop rejects an older archive when a newer build is live", () => {
  const run = appdrop("57");
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /has a newer build/);
});

test("AppDrop skips cleanly when a newer live build is verified as a superseding main deploy", () => {
  const dir = mkdtempSync(join(tmpdir(), "apple-macos-appdrop-superseded-"));
  try {
    const gh = `#!/bin/sh
case "$2" in
  repos/owner/repo/actions/workflows/deploy.yml/runs*)
    printf '%s' '{"workflow_runs":[{"id":43,"run_number":57,"status":"in_progress","conclusion":null}]}' ;;
  *) exit 1 ;;
esac
`;
    writeFileSync(join(dir, "gh"), gh, { mode: 0o755 });
    const run = appdrop("57", { GITHUB_REPOSITORY: "owner/repo", PATH: `${dir}:${process.env.PATH}` });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /already serves newer verified main build #57/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function appdrop(currentVersion, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "apple-macos-appdrop-"));
  try {
    const text = "verified release";
    const sha = createHash("sha256").update(text).digest("hex");
    const preload = join(dir, "mock.mjs");
    writeFileSync(preload, `
      globalThis.fetch = async (resource, options) => {
        const url = new URL(resource);
        if (url.hostname === 'oidc.example') return Response.json({ value: 'fixture' });
        if (url.hostname === 'www.disposabl.dev') {
          const body = JSON.parse(options.body);
          if (body.operation === 'prepare') return Response.json({ url: 'https://appdrop.app/d/example', manageKey: 'fixture' });
          if (body.operation === 'finish' && body.url === 'https://appdrop.app/d/example' && body.buildNumber === '56') {
            return Response.json({ url: body.url });
          }
        }
        if (url.pathname === '/api/drops/example') {
          return Response.json({ version: '${currentVersion}', revision: 4, bundleId: 'example.app', label: 'aaaaaaa' });
        }
        if (url.pathname === '/api/drops/example/file' && url.searchParams.get('revision') === '4') {
          return new Response('${text}');
        }
        throw new Error('Unexpected request');
      };
    `);
    return spawnSync("bun", ["--no-env-file", "--preload", preload, resolve(".github/ci/macos-appdrop.mjs"), "publish", "verified.zip"], {
      encoding: "utf8", env: { ...process.env, DEPLOY_RUN_ID: "42", RELEASE_BUILD: "56", RELEASE_BUNDLE: "example.app",
        RELEASE_DIGEST: sha, RELEASE_HEAD: "a".repeat(40), GITHUB_STEP_SUMMARY: join(dir, "summary"), ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture", CI_RETRY_DELAY_MS: "0", ...extraEnv },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
