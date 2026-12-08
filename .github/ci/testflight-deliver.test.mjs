import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('App Store signing accepts a scalar Associated Domains wildcard', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apple-entitlements-test-'));
  try {
    const signer = readFileSync('.github/ci/testflight-sign.sh', 'utf8').split("<<'PY'\n")[1].split('\nPY\n')[0];
    const fixtures = `
import datetime, os, plistlib, sys
from pathlib import Path

scratch = Path(sys.argv[2])
domain = "com.apple.developer.associated-domains"
app_id = "TEAM.example.app"
base = {
    "application-identifier": app_id, "com.apple.developer.team-identifier": "TEAM",
    "get-task-allow": False, "beta-reports-active": True, "keychain-access-groups": ["TEAM.*"],
}
app_info = dict(CFBundleIdentifier="example.app", CFBundleVersion="56",
                CFBundleShortVersionString="1.2.3", ITSAppUsesNonExemptEncryption=False)
for grant, accept in [("*", True), (["webcredentials:other.example"], False), (None, False)]:
    allowed = base if grant is None else {**base, domain: grant}
    profile = dict(TeamIdentifier=["TEAM"], Entitlements=allowed, ExpirationDate=datetime.datetime(2099, 1, 1))
    for name, payload in [("Info.plist", app_info), ("profile.plist", profile),
                          ("original-entitlements.plist", {domain: ["webcredentials:site.example"]})]:
        (scratch / name).write_bytes(plistlib.dumps(payload))
    try:
        exec(compile(os.environ["SIGNER"], "testflight-sign.sh", "exec"), {"__name__": "__main__"})
    except SystemExit as error:
        assert not accept and str(error) == "App Store profile does not authorize entitlement " + domain, error
    else:
        assert accept
        assert plistlib.loads((scratch / "entitlements.plist").read_bytes())[domain] == ["webcredentials:site.example"]
`;
    const run = spawnSync('python3', ['-c', fixtures, dir, dir, 'example.app'], {
      encoding: 'utf8', env: { ...process.env, SIGNER: signer, TESTFLIGHT_VERSION: '1.2.3', TESTFLIGHT_BUILD: '56' },
    });
    assert.equal(run.status, 0, run.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('unlinked handoff sends exact deploy identity and skips Apple', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apple-handoff-test-'));
  try {
    const preload = join(dir, 'mock.mjs');
    writeFileSync(preload, `
      let calls = 0;
      globalThis.fetch = async (url, options) => {
        calls++;
        if (calls === 1) {
          if (new URL(url).searchParams.get('audience') !== 'https://www.disposabl.dev/github/apple-production') throw Error('wrong audience');
          return Response.json({value:'oidc-fixture'});
        }
        if (String(url) !== 'https://www.disposabl.dev/github/apple-production' || options.redirect !== 'error') throw Error('wrong endpoint');
        const b = JSON.parse(options.body);
        if (JSON.stringify(b) !== JSON.stringify({deploymentRunId:'12',releaseAssetId:'34',assetDigest:'sha256:'+'a'.repeat(64),bundleId:'example.app',version:'1.2.3',buildNumber:'56'})) throw Error('wrong body');
        return Response.json({status:'unlinked'});
      };
    `);
    const run = spawnSync('bun', ['--preload', preload, resolve('.github/ci/testflight-deliver.mjs')], { encoding:'utf8', env: { ...process.env, GITHUB_REPOSITORY:'owner/repo', TESTFLIGHT_BUNDLE:'example.app', TESTFLIGHT_HEAD:'a'.repeat(40), TESTFLIGHT_VERSION:'1.2.3', TESTFLIGHT_BUILD:'56', TESTFLIGHT_ASSET_ID:'34', TESTFLIGHT_ASSET_DIGEST:'sha256:'+'a'.repeat(64), DEPLOY_RUN_ID:'12', ACTIONS_ID_TOKEN_REQUEST_URL:'https://oidc.example/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN:'test' } });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /not linked/);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});

test('app_not_created handoff skips TestFlight cleanly while keeping IPA fallback', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apple-not-created-test-'));
  try {
    const preload = join(dir, 'mock.mjs');
    writeFileSync(preload, `
      globalThis.fetch = async (url) => {
        if (new URL(url).hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        return Response.json({ status: 'app_not_created', message: 'Create an App Store Connect app.' });
      };
    `);
    const run = spawnSync('bun', ['--preload', preload, resolve('.github/ci/testflight-deliver.mjs')], {
      encoding: 'utf8',
      env: {
        ...process.env, GITHUB_REPOSITORY: 'owner/repo', TESTFLIGHT_BUNDLE: 'example.newapp',
        TESTFLIGHT_HEAD: 'a'.repeat(40), TESTFLIGHT_VERSION: '1.0.0', TESTFLIGHT_BUILD: '1',
        TESTFLIGHT_ASSET_ID: '34', TESTFLIGHT_ASSET_DIGEST: 'sha256:' + 'a'.repeat(64),
        DEPLOY_RUN_ID: '12', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'test',
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /keeping IPA\/AppDrop install/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('detects an existing iOS build on a later Apple results page before uploading', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apple-collision-test-'));
  try {
    const preload = join(dir, 'mock.mjs');
    writeFileSync(preload, `
      import { generateKeyPairSync } from 'node:crypto';
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      globalThis.fetch = async (url, options) => {
        const { hostname, pathname, searchParams } = new URL(url);
        if (hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        if (hostname === 'www.disposabl.dev' && !JSON.parse(options.body).operation) {
          return Response.json({
            status: 'ready', bundleId: 'example.app', retry: false,
            keyId: 'KEY0000001', issuerId: '00000000-0000-0000-0000-000000000001',
            privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }),
            p12: 'test', password: 'test', profile: 'test', internalGroupId: 'group',
          });
        }
        if (pathname === '/v1/apps') return Response.json({ data: [{ id: 'app', attributes: { bundleId: 'example.app' } }] });
        if (pathname === '/v1/apps/app/betaGroups') return Response.json({ data: [{ id: 'group', attributes: { isInternalGroup: true } }] });
        if (pathname !== '/v1/builds') throw Error('Unexpected resource');
        const nextPage = searchParams.has('cursor');
        const release = nextPage ? 'ios-release' : 'mac-release';
        return Response.json({
          data: [{ attributes: { version: '56' }, relationships: { preReleaseVersion: { data: { id: release } } } }],
          included: [{ id: release, attributes: { version: '1.2.3', platform: nextPage ? 'IOS' : 'MAC_OS' } }],
          links: { next: nextPage ? null : '/v1/builds?cursor=page-2' },
        });
      };
    `);
    const run = spawnSync('bun', ['--preload', preload, resolve('.github/ci/testflight-deliver.mjs')], {
      encoding: 'utf8',
      env: {
        ...process.env, GITHUB_REPOSITORY: 'owner/repo', TESTFLIGHT_BUNDLE: 'example.app',
        TESTFLIGHT_HEAD: 'a'.repeat(40), TESTFLIGHT_VERSION: '1.2.3',
        TESTFLIGHT_BUILD: '56', TESTFLIGHT_ASSET_ID: '34', TESTFLIGHT_ASSET_DIGEST: 'sha256:' + 'a'.repeat(64),
        DEPLOY_RUN_ID: '12', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'test',
      },
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Apple already has this version and build without a matching upload reservation/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('candidate binds successful main deployment to release asset and tag commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apple-candidate-test-'));
  try {
    const sha = 'a'.repeat(40), digest = 'sha256:' + 'b'.repeat(64);
    const gh = `#!/bin/bash
case "$2" in
  */actions/runs/42) printf '%s' '${JSON.stringify({name:'Deploy app',event:'push',head_branch:'main',conclusion:'success',head_repository:{full_name:'owner/repo'},head_sha:'a'.repeat(40),run_number:7})}' ;;
  */contents/*) printf '%s' '${Buffer.from(JSON.stringify({version:'1.2.3',app:{id:'example.app'}})).toString('base64')}' ;;
  */git/ref/tags/*) printf '%s' '${sha}' ;;
  *) exit 1;;
esac
`;
    const curl = `#!/bin/bash
while (($#)); do if [[ "$1" == --output ]]; then out=$2; shift 2; else shift; fi; done
printf '%s' '${JSON.stringify({tag_name:'exact-ios-v1.2.3-b7',draft:false,prerelease:false,assets:[{name:'app.ipa',state:'uploaded',digest:'sha256:'+'b'.repeat(64),id:99}]})}' > "$out"
printf 200
`;
    for (const [name, body] of [['gh', gh], ['curl', curl]]) writeFileSync(join(dir, name), body, {mode:0o755});
    const out = join(dir, 'outputs');
    const run = spawnSync('bash', [resolve('.github/ci/testflight-candidate.sh')], {encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,GH_TOKEN:'fake',GITHUB_REPOSITORY:'owner/repo',DEPLOY_RUN_ID:'42',GITHUB_OUTPUT:out}});
    assert.equal(run.status, 0, run.stderr);
    const result = readFileSync(out, 'utf8');
    assert.match(result, /number=7\n/); assert.match(result, /bundle=example\.app\n/);
    assert.match(result, new RegExp(`digest=${digest}`));
  } finally { rmSync(dir, {recursive:true, force:true}); }
});

test('retries transient App Store Connect TimeoutError instead of failing after upload', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apple-retry-test-'));
  try {
    const preload = join(dir, 'mock.mjs');
    writeFileSync(preload, `
      import { generateKeyPairSync } from 'node:crypto';
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      let appsCalls = 0;
      globalThis.fetch = async (url, options) => {
        const { hostname, pathname } = new URL(url);
        if (hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        if (hostname === 'www.disposabl.dev') {
          return Response.json({
            status: 'ready', bundleId: 'example.app', retry: true,
            keyId: 'KEY0000001', issuerId: '00000000-0000-0000-0000-000000000001',
            privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }),
            p12: 'test', password: 'test', profile: 'test', internalGroupId: 'group',
          });
        }
        if (pathname === '/v1/apps') {
          appsCalls++;
          if (appsCalls === 1) throw new DOMException('The operation timed out.', 'TimeoutError');
          return Response.json({ data: [{ id: 'app', attributes: { bundleId: 'example.app' } }] });
        }
        if (pathname === '/v1/apps/app/betaGroups') return Response.json({ data: [{ id: 'group', attributes: { isInternalGroup: true, hasAccessToAllBuilds: true } }] });
        if (pathname === '/v1/builds') {
          return Response.json({
            data: [{ id: 'build-1', attributes: { version: '56', processingState: 'VALID', expired: false }, relationships: { preReleaseVersion: { data: { id: 'rel-1' } } } }],
            included: [{ id: 'rel-1', attributes: { version: '1.2.3', platform: 'IOS' } }],
          });
        }
        if (pathname === '/v1/builds/build-1/buildBetaDetail') {
          return Response.json({ data: { attributes: { internalBuildState: 'IN_BETA_TESTING' } } });
        }
        throw Error('Unexpected path: ' + pathname);
      };
    `);
    const run = spawnSync('bun', ['--preload', preload, resolve('.github/ci/testflight-deliver.mjs')], {
      encoding: 'utf8',
      env: {
        ...process.env, CI_RETRY_DELAY_MS: '0', GITHUB_REPOSITORY: 'owner/repo', TESTFLIGHT_BUNDLE: 'example.app',
        TESTFLIGHT_HEAD: 'a'.repeat(40), TESTFLIGHT_VERSION: '1.2.3', TESTFLIGHT_BUILD: '56',
        TESTFLIGHT_ASSET_ID: '34', TESTFLIGHT_ASSET_DIGEST: 'sha256:' + 'a'.repeat(64),
        DEPLOY_RUN_ID: '12', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'test',
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Internal TestFlight confirmed for iOS 1\.2\.3 \(56\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('skips cleanly when HTTP 409 latest-native mismatch is superseded by a newer verified iOS release', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apple-superseded-test-'));
  try {
    const preload = join(dir, 'mock.mjs');
    writeFileSync(preload, `
      globalThis.fetch = async (url) => {
        if (new URL(url).hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        return Response.json({ message: 'The binary does not match this app’s latest native deployment.' }, { status: 409 });
      };
    `);
    const gh = `#!/bin/sh
case "$2" in
  */actions/runs/12) printf '%s' '{"id":12,"run_number":56}' ;;
  */workflows/deploy.yml/runs*) printf '%s' '{"workflow_runs":[{"id":13,"run_number":57,"conclusion":"success"}]}' ;;
  */releases*) printf '%s' '[{"tag_name":"exact-ios-v1.2.3-b57","draft":false,"prerelease":false,"assets":[{"name":"app.ipa","state":"uploaded"}]}]' ;;
  *) exit 1 ;;
esac
`;
    writeFileSync(join(dir, 'gh'), gh, { mode: 0o755 });
    const run = spawnSync('bun', ['--preload', preload, resolve('.github/ci/testflight-deliver.mjs')], {
      encoding: 'utf8',
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, CI_RETRY_DELAY_MS: '0',
        GITHUB_REPOSITORY: 'owner/repo', TESTFLIGHT_BUNDLE: 'example.app',
        TESTFLIGHT_HEAD: 'a'.repeat(40), TESTFLIGHT_VERSION: '1.2.3', TESTFLIGHT_BUILD: '56',
        TESTFLIGHT_ASSET_ID: '34', TESTFLIGHT_ASSET_DIGEST: 'sha256:' + 'a'.repeat(64),
        DEPLOY_RUN_ID: '12', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'test',
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /superseded by newer verified iOS release build #57/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fails loudly on HTTP 409 when newer main deploy did not publish a newer iOS binary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apple-not-superseded-test-'));
  try {
    const preload = join(dir, 'mock.mjs');
    writeFileSync(preload, `
      globalThis.fetch = async (url) => {
        if (new URL(url).hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
        return Response.json({ message: 'The binary does not match this app’s latest native deployment.' }, { status: 409 });
      };
    `);
    const gh = `#!/bin/sh
case "$2" in
  */actions/runs/12) printf '%s' '{"id":12,"run_number":56}' ;;
  */workflows/deploy.yml/runs*) printf '%s' '{"workflow_runs":[{"id":13,"run_number":57,"conclusion":"success"}]}' ;;
  */releases*) printf '%s' '[{"tag_name":"exact-ios-v1.2.3-b56","draft":false,"prerelease":false,"assets":[{"name":"app.ipa","state":"uploaded"}]}]' ;;
  *) exit 1 ;;
esac
`;
    writeFileSync(join(dir, 'gh'), gh, { mode: 0o755 });
    const run = spawnSync('bun', ['--preload', preload, resolve('.github/ci/testflight-deliver.mjs')], {
      encoding: 'utf8',
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, CI_RETRY_DELAY_MS: '0',
        GITHUB_REPOSITORY: 'owner/repo', TESTFLIGHT_BUNDLE: 'example.app',
        TESTFLIGHT_HEAD: 'a'.repeat(40), TESTFLIGHT_VERSION: '1.2.3', TESTFLIGHT_BUILD: '56',
        TESTFLIGHT_ASSET_ID: '34', TESTFLIGHT_ASSET_DIGEST: 'sha256:' + 'a'.repeat(64),
        DEPLOY_RUN_ID: '12', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'test',
      },
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /HTTP 409/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
