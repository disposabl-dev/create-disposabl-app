import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const DELIVER = resolve(".github/ci/play-deliver.mjs");
const AAB_DIGEST = "sha256:" + createHash("sha256").update(Buffer.from("fake-aab-bytes")).digest("hex");
const tmp = (t, p) => { const d = mkdtempSync(join(tmpdir(), p)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

function runPlay(t, fetchCode, { args = [], env = {}, gh, rawFetch = false } = {}) {
  const dir = tmp(t, "play-test-"), preload = join(dir, "mock.mjs");
  writeFileSync(preload, rawFetch ? fetchCode : `globalThis.fetch = async (url, options) => { const u = new URL(url); if (u.hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' }); ${fetchCode} };`);
  if (gh) writeFileSync(join(dir, "gh"), gh, { mode: 0o755 });
  return spawnSync("bun", ["--preload", preload, DELIVER, ...args], {
    encoding: "utf8",
    env: {
      ...process.env, PATH: gh ? `${dir}:${process.env.PATH}` : process.env.PATH, CI_RETRY_DELAY_MS: "0",
      GITHUB_REPOSITORY: "owner/repo", PLAY_PACKAGE: "com.example.app", PLAY_HEAD: "a".repeat(40),
      PLAY_VERSION: "1.2.3", PLAY_VERSION_CODE: "56", PLAY_ASSET_ID: "34", PLAY_ASSET_DIGEST: "sha256:" + "a".repeat(64),
      DEPLOY_RUN_ID: "12", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test", ...env,
    },
  });
}

test("play-candidate binds successful main deployment to app.aab asset and tag commit", t => {
  const dir = tmp(t, "play-candidate-test-"), sha = "a".repeat(40), digest = "sha256:" + "b".repeat(64);
  const gh = `#!/bin/bash\ncase "$2" in\n  */actions/runs/42) printf '%s' '${JSON.stringify({ name: "Deploy app", event: "push", head_branch: "main", conclusion: "success", head_repository: { full_name: "owner/repo" }, head_sha: sha, run_number: 7 })}' ;;\n  */contents/*) printf '%s' '${Buffer.from(JSON.stringify({ version: "1.2.3", id: "dev.example.app", host: { android: { id: "com.example.android_app" } } })).toString("base64")}' ;;\n  */git/ref/tags/*) printf '%s' '${sha}' ;;\n  *) exit 1 ;;\nesac\n`;
  const curl = `#!/bin/bash\nwhile (($#)); do if [[ "$1" == --output ]]; then out=$2; shift 2; else shift; fi; done\nprintf '%s' '${JSON.stringify({ tag_name: "exact-android-v1.2.3-b7", draft: false, prerelease: false, assets: [{ name: "app.apk", state: "uploaded", digest: "sha256:" + "c".repeat(64), id: 98 }, { name: "app.aab", state: "uploaded", digest, id: 99 }] })}' > "$out"\nprintf 200\n`;
  for (const [n, b] of [["gh", gh], ["curl", curl]]) writeFileSync(join(dir, n), b, { mode: 0o755 });
  const out = join(dir, "outputs"), run = spawnSync("bash", [resolve(".github/ci/play-candidate.sh")], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: "fake", GITHUB_REPOSITORY: "owner/repo", DEPLOY_RUN_ID: "42", GITHUB_OUTPUT: out } });
  assert.equal(run.status, 0, run.stderr);
  const res = readFileSync(out, "utf8");
  for (const re of [/number=7\n/, /package=com\.example\.android_app\n/, /asset=99\n/, new RegExp(`digest=${digest}`)]) assert.match(res, re);
});
test("play-deliver policy requires explicit ready state and passes packageName via GitHub OIDC", t => {
  const readyCode = `const b = JSON.parse(options.body); if (b.operation !== 'policy' || b.packageName !== 'com.example.app') throw Error('expected policy operation with packageName'); return Response.json({ enabled: true, state: 'ready' });`;
  const r1 = runPlay(t, readyCode, { args: ["policy", "com.example.app"] }); assert.equal(r1.status, 0, r1.stderr); assert.equal(r1.stdout.trim(), "true");
  const r2 = runPlay(t, `return Response.json({ enabled: true });`, { args: ["policy", "com.example.app"] }); assert.equal(r2.status, 0, r2.stderr); assert.equal(r2.stdout.trim(), "false");
  const r3 = runPlay(t, readyCode, { args: ["policy"] }); assert.equal(r3.status, 1); assert.match(r3.stderr, /Missing or invalid Android package name/);
});
test("POST /edits 404 skips cleanly when APK fallback exists, and fails loudly when Play-only", t => {
  for (const [pkg, code, hasApkFallback, status, msg, exit, stream, re] of [
    ["com.example.newapp", "1", true, 404, "Package not found: com.example.newapp", 0, "stdout", /keeping APK\/AppDrop install/],
    ["com.example.liveapp", "2", false, 403, "The caller does not have permission", 1, "stderr", /HTTP 403/],
  ]) {
    const run = runPlay(t, `if (u.hostname === 'www.disposabl.dev') return Response.json({ status: 'ready', packageName: '${pkg}', accessToken: 'ya29.tok', retry: false, hasApkFallback: ${hasApkFallback} }); return Response.json({ error: { message: '${msg}' } }, { status: ${status} });`, { env: { PLAY_PACKAGE: pkg, PLAY_VERSION_CODE: code } });
    assert.equal(run.status, exit, run.stderr); assert.match(run[stream], re);
  }
});
test("unlinked handoff sends exact deploy identity and skips Google Play", t => {
  const run = runPlay(t, `let calls = 0; globalThis.fetch = async (url, options) => {
    if (++calls === 1) { if (new URL(url).searchParams.get('audience') !== 'https://www.disposabl.dev/github/play-production') throw Error('wrong audience'); return Response.json({ value: 'oidc-fixture' }); }
    if (String(url) !== 'https://www.disposabl.dev/github/play-production' || options.redirect !== 'error') throw Error('wrong endpoint');
    if (JSON.stringify(JSON.parse(options.body)) !== JSON.stringify({ deploymentRunId: '12', releaseAssetId: '34', assetDigest: 'sha256:' + 'a'.repeat(64), packageName: 'com.example.app', version: '1.2.3', versionCode: '56' })) throw Error('wrong body');
    return Response.json({ status: 'unlinked' });
  };`, { rawFetch: true });
  assert.equal(run.status, 0, run.stderr); assert.match(run.stdout, /not linked/);
});
test("uploads verified AAB, updates internal track to completed, and commits edit", t => {
  const run = runPlay(t, `
    if (u.hostname === 'www.disposabl.dev') {
      const b = JSON.parse(options.body);
      if (b.operation === 'upload') return Response.json({ status: 'reserved' });
      if (b.operation === 'finish') { if (b.releaseStatus !== 'completed') throw Error('finish must explicitly certify releaseStatus: completed'); return Response.json({ status: 'recorded', url: 'https://play.google.com/apps/testing/com.example.app' }); }
      return Response.json({ status: 'ready', packageName: 'com.example.app', accessToken: 'ya29.tok', retry: false });
    }
    if (u.hostname === 'androidpublisher.googleapis.com') {
      if (options.headers.Authorization !== 'Bearer ya29.tok') throw Error('missing bearer');
      if (options.method === 'POST' && u.pathname.endsWith('/edits')) return Response.json({ id: 'edit-1' });
      if (options.method === 'GET' && u.pathname.endsWith('/edits/edit-1/bundles')) return Response.json({ bundles: [] });
      if (options.method === 'POST' && u.pathname.includes('/upload/') && u.pathname.endsWith('/edits/edit-1/bundles')) return Response.json({ versionCode: 56 });
      if (options.method === 'PUT' && u.pathname.endsWith('/edits/edit-1/tracks/internal')) { const body = JSON.parse(options.body); if (body.releases[0].status !== 'completed') throw Error('expected completed status'); return Response.json(body); }
      if (options.method === 'POST' && u.pathname.endsWith('/edits/edit-1:commit')) return Response.json({ id: 'edit-1' });
    }
    throw Error('Unexpected request: ' + options.method + ' ' + url);`, { gh: "#!/bin/sh\nprintf 'fake-aab-bytes'\n", env: { PLAY_ASSET_DIGEST: AAB_DIGEST } });
  assert.equal(run.status, 0, run.stderr); assert.match(run.stdout, /Google Play internal testing confirmed for Android 1\.2\.3 \(56\)/);
});
test("falls back to draft status on brand-new draft Play Console apps only when APK fallback exists", t => {
  const gh = "#!/bin/sh\nprintf 'fake-aab-bytes'\n";
  const draftMock = (hasApkFallback, editId) => `let lastStatus = '', deleted = false;
    globalThis.fetch = async (url, options) => {
      const u = new URL(url);
      if (u.hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
      if (u.hostname === 'www.disposabl.dev') {
        const b = JSON.parse(options.body);
        if (b.operation === 'upload') return Response.json({ status: 'reserved' });
        if (b.operation === 'finish') throw Error('draft upload must not overwrite APK fallback URL');
        return Response.json({ status: 'ready', packageName: 'com.example.app', accessToken: 'ya29.tok', retry: false, hasApkFallback: ${hasApkFallback} });
      }
      if (options.method === 'POST' && u.pathname.endsWith('/edits')) return Response.json({ id: '${editId}' });
      if (options.method === 'GET' && u.pathname.endsWith('/edits/${editId}/bundles')) return Response.json({ bundles: [] });
      if (options.method === 'POST' && u.pathname.includes('/upload/')) return Response.json({ versionCode: 56 });
      if (options.method === 'PUT' && u.pathname.endsWith('/tracks/internal')) { lastStatus = JSON.parse(options.body).releases[0].status; if (!${hasApkFallback} && lastStatus === 'draft') throw Error('must not attempt draft commit without APK fallback'); return Response.json({}); }
      if (options.method === 'POST' && u.pathname.endsWith(':commit')) return (${hasApkFallback} && lastStatus !== 'completed') ? Response.json({ id: '${editId}' }) : Response.json({ error: { message: 'Only releases with status draft may be created on draft app.' } }, { status: 400 });
      if (options.method === 'DELETE' && u.pathname.endsWith('/edits/${editId}')) { deleted = true; return new Response(null, { status: 204 }); }
      throw Error('Unexpected request: ' + options.method + ' ' + url);
    };
    ${hasApkFallback ? "" : "process.on('exit', () => { if (!deleted) process.stderr.write('EDIT_NOT_DELETED'); });"}`;
  const ok = runPlay(t, draftMock(true, "edit-2"), { rawFetch: true, gh, env: { PLAY_ASSET_DIGEST: AAB_DIGEST } });
  assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /Google Play internal testing draft uploaded for Android 1\.2\.3 \(56\)/);
  const fail = runPlay(t, draftMock(false, "edit-2b"), { rawFetch: true, gh, env: { PLAY_ASSET_DIGEST: AAB_DIGEST } });
  assert.equal(fail.status, 1); assert.match(fail.stderr, /Only releases with status draft may be created on draft app/); assert.doesNotMatch(fail.stderr, /EDIT_NOT_DELETED/);
});
test("rejects collision when versionCode already exists in Play without a retry reservation", t => {
  const run = runPlay(t, `
    if (u.hostname === 'www.disposabl.dev') return Response.json({ status: 'ready', packageName: 'com.example.app', accessToken: 'ya29.tok', retry: false });
    if (options.method === 'POST' && u.pathname.endsWith('/edits')) return Response.json({ id: 'edit-3' });
    if (options.method === 'GET' && u.pathname.endsWith('/bundles')) return Response.json({ bundles: [{ versionCode: 56 }] });
    if (options.method === 'DELETE' && u.pathname.endsWith('/edits/edit-3')) return new Response(null, { status: 204 });
    throw Error('Unexpected request: ' + options.method + ' ' + url);`);
  assert.equal(run.status, 1); assert.match(run.stderr, /Google Play already has versionCode 56 without a matching upload reservation/);
});
test("skips cleanly when HTTP 409 latest-native mismatch is superseded by a newer verified Android AAB release", t => {
  const gh = `#!/bin/sh\ncase "$2" in\n  */actions/runs/12) printf '%s' '{"id":12,"run_number":56}' ;;\n  */workflows/deploy.yml/runs*) printf '%s' '{"workflow_runs":[{"id":13,"run_number":57,"conclusion":"success"}]}' ;;\n  */releases*) printf '%s' '[{"tag_name":"exact-android-v1.2.3-b57","draft":false,"prerelease":false,"assets":[{"name":"app.aab","state":"uploaded"}]}]' ;;\n  *) exit 1 ;;\nesac\n`;
  const run = runPlay(t, `return Response.json({ status: 'superseded', message: 'A newer native deployment has superseded this build.' }, { status: 409 });`, { gh });
  assert.equal(run.status, 0, run.stderr); assert.match(run.stdout, /superseded by newer verified Android release build #57/);
});
