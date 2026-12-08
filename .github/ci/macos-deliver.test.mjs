import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve(".github/ci/macos-deliver.mjs");
const tmp = (t, p) => { const d = mkdtempSync(join(tmpdir(), p)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

function candidate(t, mode) {
  const dir = tmp(t, "apple-macos-candidate-"), bin = join(dir, "bin"); mkdirSync(bin);
  const run = { id: 42, run_number: 56, run_attempt: 1, name: "Deploy app", path: ".github/workflows/deploy.yml", event: "push", head_branch: "main", conclusion: "success", head_repository: { full_name: "owner/repo" }, head_sha: "a".repeat(40) };
  const sha = createHash("sha256").update("original archive").digest("hex");
  const artifacts = mode === "absent" ? [] : [{ id: 99, name: "exact-macos-candidate-42-1", expired: false, digest: `sha256:${sha}` }];
  const content = Buffer.from(JSON.stringify({ version: "1.2.3", app: { id: "example.app" } })).toString("base64");
  writeFileSync(join(bin, "gh"), `#!/bin/sh\ncase "$2" in\n  */actions/runs/42) printf '%s' '${JSON.stringify(run)}' ;;\n  */artifacts?name=*) printf '%s' '${JSON.stringify({ artifacts })}' ;;\n  */contents/apps/apps/app.json*) printf '%s' '${JSON.stringify({ content })}' ;;\n  */actions/artifacts/99/zip) printf '%s' 'changed archive' ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o700 });
  return spawnSync("bun", ["--no-env-file", script], { encoding: "utf8", env: { ...process.env, DEPLOY_RUN_ID: "42", GITHUB_REPOSITORY: "owner/repo", RUNNER_TEMP: dir, PATH: `${bin}:${process.env.PATH}` } });
}
function appdrop(t, currentVersion, extraEnv = {}) {
  const dir = tmp(t, "apple-macos-appdrop-"), text = "verified release", sha = createHash("sha256").update(text).digest("hex"), preload = join(dir, "mock.mjs");
  writeFileSync(preload, `globalThis.fetch = async (resource, options) => {
    const url = new URL(resource);
    if (url.hostname === 'oidc.example') return Response.json({ value: 'fixture' });
    if (url.hostname === 'www.disposabl.dev') { const b = JSON.parse(options.body); if (b.operation === 'prepare') return Response.json({ url: 'https://appdrop.app/d/example', manageKey: 'fixture' }); if (b.operation === 'finish' && b.url === 'https://appdrop.app/d/example' && b.buildNumber === '56') return Response.json({ url: b.url }); }
    if (url.pathname === '/api/drops/example') return Response.json({ version: '${currentVersion}', revision: 4, bundleId: 'example.app', label: 'aaaaaaa' });
    if (url.pathname === '/api/drops/example/file' && url.searchParams.get('revision') === '4') return new Response('${text}');
    throw new Error('Unexpected request');
  };`);
  return spawnSync("bun", ["--no-env-file", "--preload", preload, resolve(".github/ci/macos-appdrop.mjs"), "publish", "verified.zip"], {
    encoding: "utf8", env: { ...process.env, DEPLOY_RUN_ID: "42", RELEASE_BUILD: "56", RELEASE_BUNDLE: "example.app", RELEASE_DIGEST: sha, RELEASE_HEAD: "a".repeat(40), GITHUB_STEP_SUMMARY: join(dir, "summary"), ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture", CI_RETRY_DELAY_MS: "0", ...extraEnv },
  });
}

test("Apple production skips deployments without a Mac binary", t => {
  const r = candidate(t, "absent"); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /did not build a new Mac binary/);
});
test("Apple production rejects a Mac archive whose digest changed before requesting credentials", t => {
  const r = candidate(t, "tampered"); assert.equal(r.status, 1, r.stderr); assert.match(r.stderr, /Mac archive digest changed/);
});
test("AppDrop preserves a verified notarized revision on release retry", t => {
  const r = appdrop(t, "56"); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /AppDrop is serving the notarized macOS build 56/);
});
test("AppDrop rejects an older archive when a newer build is live", t => {
  const r = appdrop(t, "57"); assert.equal(r.status, 1, r.stderr); assert.match(r.stderr, /has a newer build/);
});
test("AppDrop skips cleanly when a newer live build is verified as a superseding main deploy", t => {
  const dir = tmp(t, "apple-macos-appdrop-superseded-");
  writeFileSync(join(dir, "gh"), `#!/bin/sh\ncase "$2" in\n  repos/owner/repo/actions/workflows/deploy.yml/runs*) printf '%s' '{"workflow_runs":[{"id":43,"run_number":57,"status":"in_progress","conclusion":null}]}' ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
  const r = appdrop(t, "57", { GITHUB_REPOSITORY: "owner/repo", PATH: `${dir}:${process.env.PATH}` });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /already serves newer verified main build #57/);
});
