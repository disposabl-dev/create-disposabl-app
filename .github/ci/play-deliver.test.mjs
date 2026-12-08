import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

test("play-candidate binds successful main deployment to app.aab asset and tag commit", () => {
  const dir = mkdtempSync(join(tmpdir(), "play-candidate-test-"));
  try {
    const sha = "a".repeat(40);
    const digest = "sha256:" + "b".repeat(64);
    const gh = `#!/bin/bash
case "$2" in
  */actions/runs/42) printf '%s' '${JSON.stringify({ name: "Deploy app", event: "push", head_branch: "main", conclusion: "success", head_repository: { full_name: "owner/repo" }, head_sha: sha, run_number: 7 })}' ;;
  */contents/*) printf '%s' '${Buffer.from(JSON.stringify({ version: "1.2.3", id: "dev.example.app", host: { android: { id: "com.example.android_app" } } })).toString("base64")}' ;;
  */git/ref/tags/*) printf '%s' '${sha}' ;;
  *) exit 1;;
esac
`;
    const curl = `#!/bin/bash
while (($#)); do if [[ "$1" == --output ]]; then out=$2; shift 2; else shift; fi; done
printf '%s' '${JSON.stringify({ tag_name: "exact-android-v1.2.3-b7", draft: false, prerelease: false, assets: [{ name: "app.apk", state: "uploaded", digest: "sha256:" + "c".repeat(64), id: 98 }, { name: "app.aab", state: "uploaded", digest, id: 99 }] })}' > "$out"
printf 200
`;
    for (const [name, body] of [["gh", gh], ["curl", curl]]) writeFileSync(join(dir, name), body, { mode: 0o755 });
    const out = join(dir, "outputs");
    const run = spawnSync("bash", [resolve(".github/ci/play-candidate.sh")], {
      encoding: "utf8",
      env: { ...process.env, PATH: dir + ":" + process.env.PATH, GH_TOKEN: "fake", GITHUB_REPOSITORY: "owner/repo", DEPLOY_RUN_ID: "42", GITHUB_OUTPUT: out },
    });
    assert.equal(run.status, 0, run.stderr);
    const result = readFileSync(out, "utf8");
    assert.match(result, /number=7\n/);
    assert.match(result, /package=com\.example\.android_app\n/);
    assert.match(result, /asset=99\n/);
    assert.match(result, new RegExp(`digest=${digest}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("play-deliver policy requires explicit ready state and passes packageName via GitHub OIDC", () => {
  const dir = mkdtempSync(join(tmpdir(), "play-policy-test-"));
  try {
    const preloadReady = join(dir, "mock-ready.mjs");
    writeFileSync(preloadReady, `
      globalThis.fetch = async (url, options) => {
        if (new URL(url).hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        const body = JSON.parse(options.body);
        if (body.operation !== 'policy' || body.packageName !== 'com.example.app') throw Error('expected policy operation with packageName');
        return Response.json({ enabled: true, state: 'ready' });
      };
    `);
    const readyRun = spawnSync("bun", ["--preload", preloadReady, resolve(".github/ci/play-deliver.mjs"), "policy", "com.example.app"], {
      encoding: "utf8",
      env: { ...process.env, CI_RETRY_DELAY_MS: "0", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test" },
    });
    assert.equal(readyRun.status, 0, readyRun.stderr);
    assert.equal(readyRun.stdout.trim(), "true");

    // Older backend returning enabled:true without explicit state:'ready' must stay on APK fallback.
    const preloadLegacy = join(dir, "mock-legacy.mjs");
    writeFileSync(preloadLegacy, `
      globalThis.fetch = async (url) => {
        if (new URL(url).hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        return Response.json({ enabled: true });
      };
    `);
    const legacyRun = spawnSync("bun", ["--preload", preloadLegacy, resolve(".github/ci/play-deliver.mjs"), "policy", "com.example.app"], {
      encoding: "utf8",
      env: { ...process.env, CI_RETRY_DELAY_MS: "0", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test" },
    });
    assert.equal(legacyRun.status, 0, legacyRun.stderr);
    assert.equal(legacyRun.stdout.trim(), "false");

    const missingPkgRun = spawnSync("bun", ["--preload", preloadReady, resolve(".github/ci/play-deliver.mjs"), "policy"], {
      encoding: "utf8",
      env: { ...process.env, CI_RETRY_DELAY_MS: "0", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test" },
    });
    assert.equal(missingPkgRun.status, 1);
    assert.match(missingPkgRun.stderr, /Missing or invalid Android package name/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /edits 404 skips cleanly when APK fallback exists, and fails loudly when Play-only", () => {
  const dir = mkdtempSync(join(tmpdir(), "play-404-fallback-test-"));
  try {
    const preloadWithApk = join(dir, "mock-with-apk.mjs");
    writeFileSync(preloadWithApk, `
      globalThis.fetch = async (url) => {
        const u = new URL(url);
        if (u.hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        if (u.hostname === 'www.disposabl.dev') {
          return Response.json({ status: 'ready', packageName: 'com.example.newapp', accessToken: 'ya29.tok', retry: false, hasApkFallback: true });
        }
        return Response.json({ error: { message: 'Package not found: com.example.newapp' } }, { status: 404 });
      };
    `);
    const skipRun = spawnSync("bun", ["--preload", preloadWithApk, resolve(".github/ci/play-deliver.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env, CI_RETRY_DELAY_MS: "0", GITHUB_REPOSITORY: "owner/repo", PLAY_PACKAGE: "com.example.newapp",
        PLAY_HEAD: "a".repeat(40), PLAY_VERSION: "1.0.0", PLAY_VERSION_CODE: "1",
        PLAY_ASSET_ID: "34", PLAY_ASSET_DIGEST: "sha256:" + "a".repeat(64),
        DEPLOY_RUN_ID: "12", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
      },
    });
    assert.equal(skipRun.status, 0, skipRun.stderr);
    assert.match(skipRun.stdout, /keeping APK\/AppDrop install/);

    const preloadPlayOnly = join(dir, "mock-play-only.mjs");
    writeFileSync(preloadPlayOnly, `
      globalThis.fetch = async (url) => {
        const u = new URL(url);
        if (u.hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        if (u.hostname === 'www.disposabl.dev') {
          return Response.json({ status: 'ready', packageName: 'com.example.liveapp', accessToken: 'ya29.tok', retry: false, hasApkFallback: false });
        }
        return Response.json({ error: { message: 'The caller does not have permission' } }, { status: 403 });
      };
    `);
    const failRun = spawnSync("bun", ["--preload", preloadPlayOnly, resolve(".github/ci/play-deliver.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env, CI_RETRY_DELAY_MS: "0", GITHUB_REPOSITORY: "owner/repo", PLAY_PACKAGE: "com.example.liveapp",
        PLAY_HEAD: "a".repeat(40), PLAY_VERSION: "1.0.0", PLAY_VERSION_CODE: "2",
        PLAY_ASSET_ID: "34", PLAY_ASSET_DIGEST: "sha256:" + "a".repeat(64),
        DEPLOY_RUN_ID: "12", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
      },
    });
    assert.equal(failRun.status, 1);
    assert.match(failRun.stderr, /HTTP 403/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unlinked handoff sends exact deploy identity and skips Google Play", () => {
  const dir = mkdtempSync(join(tmpdir(), "play-handoff-test-"));
  try {
    const preload = join(dir, "mock.mjs");
    writeFileSync(preload, `
      let calls = 0;
      globalThis.fetch = async (url, options) => {
        calls++;
        if (calls === 1) {
          if (new URL(url).searchParams.get('audience') !== 'https://www.disposabl.dev/github/play-production') throw Error('wrong audience');
          return Response.json({ value: 'oidc-fixture' });
        }
        if (String(url) !== 'https://www.disposabl.dev/github/play-production' || options.redirect !== 'error') throw Error('wrong endpoint');
        const b = JSON.parse(options.body);
        if (JSON.stringify(b) !== JSON.stringify({ deploymentRunId: '12', releaseAssetId: '34', assetDigest: 'sha256:' + 'a'.repeat(64), packageName: 'com.example.app', version: '1.2.3', versionCode: '56' })) throw Error('wrong body');
        return Response.json({ status: 'unlinked' });
      };
    `);
    const run = spawnSync("bun", ["--preload", preload, resolve(".github/ci/play-deliver.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env, GITHUB_REPOSITORY: "owner/repo", PLAY_PACKAGE: "com.example.app",
        PLAY_HEAD: "a".repeat(40), PLAY_VERSION: "1.2.3", PLAY_VERSION_CODE: "56",
        PLAY_ASSET_ID: "34", PLAY_ASSET_DIGEST: "sha256:" + "a".repeat(64),
        DEPLOY_RUN_ID: "12", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /not linked/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("uploads verified AAB, updates internal track to completed, and commits edit", () => {
  const dir = mkdtempSync(join(tmpdir(), "play-upload-test-"));
  try {
    const bundlePayload = Buffer.from("fake-aab-bytes");
    const digest = "sha256:" + createHash("sha256").update(bundlePayload).digest("hex");
    const gh = `#!/bin/sh
printf 'fake-aab-bytes'
`;
    writeFileSync(join(dir, "gh"), gh, { mode: 0o755 });
    const preload = join(dir, "mock.mjs");
    writeFileSync(preload, `
      const log = [];
      globalThis.fetch = async (url, options) => {
        const u = new URL(url);
        if (u.hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        if (u.hostname === 'www.disposabl.dev') {
          const b = JSON.parse(options.body);
          if (b.operation === 'upload') return Response.json({ status: 'reserved' });
          if (b.operation === 'finish') {
            if (b.releaseStatus !== 'completed') throw Error('finish must explicitly certify releaseStatus: completed');
            return Response.json({ status: 'recorded', url: 'https://play.google.com/apps/testing/com.example.app' });
          }
          return Response.json({ status: 'ready', packageName: 'com.example.app', accessToken: 'ya29.tok', retry: false });
        }
        if (u.hostname === 'androidpublisher.googleapis.com') {
          if (options.headers.Authorization !== 'Bearer ya29.tok') throw Error('missing bearer');
          if (options.method === 'POST' && u.pathname.endsWith('/edits')) return Response.json({ id: 'edit-1' });
          if (options.method === 'GET' && u.pathname.endsWith('/edits/edit-1/bundles')) return Response.json({ bundles: [] });
          if (options.method === 'POST' && u.pathname.includes('/upload/') && u.pathname.endsWith('/edits/edit-1/bundles')) {
            return Response.json({ versionCode: 56 });
          }
          if (options.method === 'PUT' && u.pathname.endsWith('/edits/edit-1/tracks/internal')) {
            const body = JSON.parse(options.body);
            if (body.releases[0].status !== 'completed') throw Error('expected completed status');
            return Response.json(body);
          }
          if (options.method === 'POST' && u.pathname.endsWith('/edits/edit-1:commit')) {
            return Response.json({ id: 'edit-1' });
          }
        }
        throw Error('Unexpected request: ' + options.method + ' ' + url);
      };
    `);
    const run = spawnSync("bun", ["--preload", preload, resolve(".github/ci/play-deliver.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, CI_RETRY_DELAY_MS: "0",
        GITHUB_REPOSITORY: "owner/repo", PLAY_PACKAGE: "com.example.app",
        PLAY_HEAD: "a".repeat(40), PLAY_VERSION: "1.2.3", PLAY_VERSION_CODE: "56",
        PLAY_ASSET_ID: "34", PLAY_ASSET_DIGEST: digest,
        DEPLOY_RUN_ID: "12", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Google Play internal testing confirmed for Android 1\.2\.3 \(56\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("falls back to draft status on brand-new draft Play Console apps only when APK fallback exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "play-draft-test-"));
  try {
    const bundlePayload = Buffer.from("fake-aab-bytes");
    const digest = "sha256:" + createHash("sha256").update(bundlePayload).digest("hex");
    writeFileSync(join(dir, "gh"), `#!/bin/sh\nprintf 'fake-aab-bytes'\n`, { mode: 0o755 });
    const preload = join(dir, "mock.mjs");
    writeFileSync(preload, `
      let lastStatus = '';
      globalThis.fetch = async (url, options) => {
        const u = new URL(url);
        if (u.hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        if (u.hostname === 'www.disposabl.dev') {
          const b = JSON.parse(options.body);
          if (b.operation === 'upload') return Response.json({ status: 'reserved' });
          if (b.operation === 'finish') throw Error('draft upload must not overwrite APK fallback URL');
          return Response.json({ status: 'ready', packageName: 'com.example.app', accessToken: 'ya29.tok', retry: false, hasApkFallback: true });
        }
        if (options.method === 'POST' && u.pathname.endsWith('/edits')) return Response.json({ id: 'edit-2' });
        if (options.method === 'GET' && u.pathname.endsWith('/edits/edit-2/bundles')) return Response.json({ bundles: [] });
        if (options.method === 'POST' && u.pathname.includes('/upload/')) return Response.json({ versionCode: 56 });
        if (options.method === 'PUT' && u.pathname.endsWith('/tracks/internal')) {
          lastStatus = JSON.parse(options.body).releases[0].status;
          return Response.json({});
        }
        if (options.method === 'POST' && u.pathname.endsWith(':commit')) {
          if (lastStatus === 'completed') {
            return Response.json({ error: { message: 'Only releases with status draft may be created on draft app.' } }, { status: 400 });
          }
          return Response.json({ id: 'edit-2' });
        }
        throw Error('Unexpected request: ' + options.method + ' ' + url);
      };
    `);
    const run = spawnSync("bun", ["--preload", preload, resolve(".github/ci/play-deliver.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, CI_RETRY_DELAY_MS: "0",
        GITHUB_REPOSITORY: "owner/repo", PLAY_PACKAGE: "com.example.app",
        PLAY_HEAD: "a".repeat(40), PLAY_VERSION: "1.2.3", PLAY_VERSION_CODE: "56",
        PLAY_ASSET_ID: "34", PLAY_ASSET_DIGEST: digest,
        DEPLOY_RUN_ID: "12", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Google Play internal testing draft uploaded for Android 1\.2\.3 \(56\)/);

    // Without an APK fallback, a draft-app rejection must fail loudly and clean up the edit.
    const preloadPlayOnly = join(dir, "mock-play-only-draft.mjs");
    writeFileSync(preloadPlayOnly, `
      let deleted = false;
      globalThis.fetch = async (url, options) => {
        const u = new URL(url);
        if (u.hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        if (u.hostname === 'www.disposabl.dev') {
          const b = JSON.parse(options.body);
          if (b.operation === 'upload') return Response.json({ status: 'reserved' });
          return Response.json({ status: 'ready', packageName: 'com.example.app', accessToken: 'ya29.tok', retry: false, hasApkFallback: false });
        }
        if (options.method === 'POST' && u.pathname.endsWith('/edits')) return Response.json({ id: 'edit-2b' });
        if (options.method === 'GET' && u.pathname.endsWith('/edits/edit-2b/bundles')) return Response.json({ bundles: [] });
        if (options.method === 'POST' && u.pathname.includes('/upload/')) return Response.json({ versionCode: 56 });
        if (options.method === 'PUT' && u.pathname.endsWith('/tracks/internal')) {
          if (JSON.parse(options.body).releases[0].status === 'draft') throw Error('must not attempt draft commit without APK fallback');
          return Response.json({});
        }
        if (options.method === 'POST' && u.pathname.endsWith(':commit')) {
          return Response.json({ error: { message: 'Only releases with status draft may be created on draft app.' } }, { status: 400 });
        }
        if (options.method === 'DELETE' && u.pathname.endsWith('/edits/edit-2b')) {
          deleted = true;
          return new Response(null, { status: 204 });
        }
        throw Error('Unexpected request: ' + options.method + ' ' + url);
      };
      process.on('exit', () => { if (!deleted) process.stderr.write('EDIT_NOT_DELETED'); });
    `);
    const failRun = spawnSync("bun", ["--preload", preloadPlayOnly, resolve(".github/ci/play-deliver.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, CI_RETRY_DELAY_MS: "0",
        GITHUB_REPOSITORY: "owner/repo", PLAY_PACKAGE: "com.example.app",
        PLAY_HEAD: "a".repeat(40), PLAY_VERSION: "1.2.3", PLAY_VERSION_CODE: "56",
        PLAY_ASSET_ID: "34", PLAY_ASSET_DIGEST: digest,
        DEPLOY_RUN_ID: "12", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
      },
    });
    assert.equal(failRun.status, 1);
    assert.match(failRun.stderr, /Only releases with status draft may be created on draft app/);
    assert.doesNotMatch(failRun.stderr, /EDIT_NOT_DELETED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects collision when versionCode already exists in Play without a retry reservation", () => {
  const dir = mkdtempSync(join(tmpdir(), "play-collision-test-"));
  try {
    const preload = join(dir, "mock.mjs");
    writeFileSync(preload, `
      globalThis.fetch = async (url, options) => {
        const u = new URL(url);
        if (u.hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        if (u.hostname === 'www.disposabl.dev') {
          return Response.json({ status: 'ready', packageName: 'com.example.app', accessToken: 'ya29.tok', retry: false });
        }
        if (options.method === 'POST' && u.pathname.endsWith('/edits')) return Response.json({ id: 'edit-3' });
        if (options.method === 'GET' && u.pathname.endsWith('/bundles')) return Response.json({ bundles: [{ versionCode: 56 }] });
        if (options.method === 'DELETE' && u.pathname.endsWith('/edits/edit-3')) return new Response(null, { status: 204 });
        throw Error('Unexpected request: ' + options.method + ' ' + url);
      };
    `);
    const run = spawnSync("bun", ["--preload", preload, resolve(".github/ci/play-deliver.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env, CI_RETRY_DELAY_MS: "0",
        GITHUB_REPOSITORY: "owner/repo", PLAY_PACKAGE: "com.example.app",
        PLAY_HEAD: "a".repeat(40), PLAY_VERSION: "1.2.3", PLAY_VERSION_CODE: "56",
        PLAY_ASSET_ID: "34", PLAY_ASSET_DIGEST: "sha256:" + "a".repeat(64),
        DEPLOY_RUN_ID: "12", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
      },
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Google Play already has versionCode 56 without a matching upload reservation/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("skips cleanly when HTTP 409 latest-native mismatch is superseded by a newer verified Android AAB release", () => {
  const dir = mkdtempSync(join(tmpdir(), "play-superseded-test-"));
  try {
    const preload = join(dir, "mock.mjs");
    writeFileSync(preload, `
      globalThis.fetch = async (url) => {
        if (new URL(url).hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        return Response.json({ status: 'superseded', message: 'A newer native deployment has superseded this build.' }, { status: 409 });
      };
    `);
    const gh = `#!/bin/sh
case "$2" in
  */actions/runs/12) printf '%s' '{"id":12,"run_number":56}' ;;
  */workflows/deploy.yml/runs*) printf '%s' '{"workflow_runs":[{"id":13,"run_number":57,"conclusion":"success"}]}' ;;
  */releases*) printf '%s' '[{"tag_name":"exact-android-v1.2.3-b57","draft":false,"prerelease":false,"assets":[{"name":"app.aab","state":"uploaded"}]}]' ;;
  *) exit 1 ;;
esac
`;
    writeFileSync(join(dir, "gh"), gh, { mode: 0o755 });
    const run = spawnSync("bun", ["--preload", preload, resolve(".github/ci/play-deliver.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, CI_RETRY_DELAY_MS: "0",
        GITHUB_REPOSITORY: "owner/repo", PLAY_PACKAGE: "com.example.app",
        PLAY_HEAD: "a".repeat(40), PLAY_VERSION: "1.2.3", PLAY_VERSION_CODE: "56",
        PLAY_ASSET_ID: "34", PLAY_ASSET_DIGEST: "sha256:" + "a".repeat(64),
        DEPLOY_RUN_ID: "12", ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /superseded by newer verified Android release build #57/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
