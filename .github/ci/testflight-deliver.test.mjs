import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const DELIVER = resolve('.github/ci/testflight-deliver.mjs');
const tmp = (t, p) => { const d = mkdtempSync(join(tmpdir(), p)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
function runTf(t, preloadBody, { env = {}, gh } = {}) {
  const dir = tmp(t, 'apple-tf-test-'), preload = join(dir, 'mock.mjs');
  writeFileSync(preload, preloadBody);
  if (gh) writeFileSync(join(dir, 'gh'), gh, { mode: 0o755 });
  return spawnSync('bun', ['--preload', preload, DELIVER], {
    encoding: 'utf8',
    env: {
      ...process.env, PATH: gh ? `${dir}:${process.env.PATH}` : process.env.PATH, CI_RETRY_DELAY_MS: '0',
      GITHUB_REPOSITORY: 'owner/repo', TESTFLIGHT_BUNDLE: 'example.app', TESTFLIGHT_HEAD: 'a'.repeat(40),
      TESTFLIGHT_VERSION: '1.2.3', TESTFLIGHT_BUILD: '56', TESTFLIGHT_ASSET_ID: '34', TESTFLIGHT_ASSET_DIGEST: 'sha256:' + 'a'.repeat(64),
      DEPLOY_RUN_ID: '12', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'test', ...env,
    },
  });
}
const ecReady = (retry) => `import { generateKeyPairSync } from 'node:crypto';
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const readyPayload = { status: 'ready', bundleId: 'example.app', retry: ${retry}, keyId: 'KEY0000001', issuerId: '00000000-0000-0000-0000-000000000001', privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }), p12: 'test', password: 'test', profile: 'test', internalGroupId: 'group' };`;
const mock409 = `globalThis.fetch = async (url) => new URL(url).hostname === 'oidc.example' ? Response.json({ value: 'oidc-fixture' }) : Response.json({ message: 'The binary does not match this app’s latest native deployment.' }, { status: 409 });`;
const gh409 = (tag) => `#!/bin/sh\ncase "$2" in\n  */actions/runs/12) printf '%s' '{"id":12,"run_number":56}' ;;\n  */workflows/deploy.yml/runs*) printf '%s' '{"workflow_runs":[{"id":13,"run_number":57,"conclusion":"success"}]}' ;;\n  */releases*) printf '%s' '[{"tag_name":"${tag}","draft":false,"prerelease":false,"assets":[{"name":"app.ipa","state":"uploaded"}]}]' ;;\n  *) exit 1 ;;\nesac\n`;

test('App Store signing accepts a scalar Associated Domains wildcard', t => {
  const dir = tmp(t, 'apple-entitlements-test-'), signer = readFileSync('.github/ci/testflight-sign.sh', 'utf8').split("<<'PY'\n")[1].split('\nPY\n')[0];
  const fixtures = `import datetime, os, plistlib, sys
from pathlib import Path
scratch, domain = Path(sys.argv[2]), "com.apple.developer.associated-domains"
base = {"application-identifier": "TEAM.example.app", "com.apple.developer.team-identifier": "TEAM", "get-task-allow": False, "beta-reports-active": True, "keychain-access-groups": ["TEAM.*"]}
app_info = dict(CFBundleIdentifier="example.app", CFBundleVersion="56", CFBundleShortVersionString="1.2.3", ITSAppUsesNonExemptEncryption=False)
for grant, accept in [("*", True), (["webcredentials:other.example"], False), (None, False)]:
    profile = dict(TeamIdentifier=["TEAM"], Entitlements=base if grant is None else {**base, domain: grant}, ExpirationDate=datetime.datetime(2099, 1, 1))
    for n, p in [("Info.plist", app_info), ("profile.plist", profile), ("original-entitlements.plist", {domain: ["webcredentials:site.example"]})]: (scratch / n).write_bytes(plistlib.dumps(p))
    try: exec(compile(os.environ["SIGNER"], "testflight-sign.sh", "exec"), {"__name__": "__main__"})
    except SystemExit as e: assert not accept and str(e) == "App Store profile does not authorize entitlement " + domain, e
    else: assert accept and plistlib.loads((scratch / "entitlements.plist").read_bytes())[domain] == ["webcredentials:site.example"]`;
  const run = spawnSync('python3', ['-c', fixtures, dir, dir, 'example.app'], { encoding: 'utf8', env: { ...process.env, SIGNER: signer, TESTFLIGHT_VERSION: '1.2.3', TESTFLIGHT_BUILD: '56' } });
  assert.equal(run.status, 0, run.stderr);
});

test('unlinked handoff sends exact deploy identity and skips Apple', t => {
  const run = runTf(t, `let calls = 0; globalThis.fetch = async (url, options) => {
    if (++calls === 1) { if (new URL(url).searchParams.get('audience') !== 'https://www.disposabl.dev/github/apple-production') throw Error('wrong audience'); return Response.json({ value: 'oidc-fixture' }); }
    if (String(url) !== 'https://www.disposabl.dev/github/apple-production' || options.redirect !== 'error') throw Error('wrong endpoint');
    if (JSON.stringify(JSON.parse(options.body)) !== JSON.stringify({ deploymentRunId: '12', releaseAssetId: '34', assetDigest: 'sha256:' + 'a'.repeat(64), bundleId: 'example.app', version: '1.2.3', buildNumber: '56' })) throw Error('wrong body');
    return Response.json({ status: 'unlinked' });
  };`);
  assert.equal(run.status, 0, run.stderr); assert.match(run.stdout, /not linked/);
});

test('app_not_created handoff skips TestFlight cleanly while keeping IPA fallback', t => {
  const run = runTf(t, `globalThis.fetch = async (url) => new URL(url).hostname === 'oidc.example' ? Response.json({ value: 'oidc-fixture' }) : Response.json({ status: 'app_not_created', message: 'Create an App Store Connect app.' });`,
    { env: { TESTFLIGHT_BUNDLE: 'example.newapp', TESTFLIGHT_VERSION: '1.0.0', TESTFLIGHT_BUILD: '1' } });
  assert.equal(run.status, 0, run.stderr); assert.match(run.stdout, /keeping IPA\/AppDrop install/);
});

test('detects an existing iOS build on a later Apple results page before uploading', t => {
  const run = runTf(t, `${ecReady(false)}
    globalThis.fetch = async (url, options) => {
      const { hostname, pathname, searchParams } = new URL(url);
      if (hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
      if (hostname === 'www.disposabl.dev' && !JSON.parse(options.body).operation) return Response.json(readyPayload);
      if (pathname === '/v1/apps') return Response.json({ data: [{ id: 'app', attributes: { bundleId: 'example.app' } }] });
      if (pathname === '/v1/apps/app/betaGroups') return Response.json({ data: [{ id: 'group', attributes: { isInternalGroup: true } }] });
      if (pathname !== '/v1/builds') throw Error('Unexpected resource');
      const next = searchParams.has('cursor'), rel = next ? 'ios-release' : 'mac-release';
      return Response.json({ data: [{ attributes: { version: '56' }, relationships: { preReleaseVersion: { data: { id: rel } } } }], included: [{ id: rel, attributes: { version: '1.2.3', platform: next ? 'IOS' : 'MAC_OS' } }], links: { next: next ? null : '/v1/builds?cursor=page-2' } });
    };`);
  assert.equal(run.status, 1); assert.match(run.stderr, /Apple already has this version and build without a matching upload reservation/);
});

test('candidate binds successful main deployment to release asset and tag commit', t => {
  const dir = tmp(t, 'apple-candidate-test-'), sha = 'a'.repeat(40), digest = 'sha256:' + 'b'.repeat(64);
  const gh = `#!/bin/bash\ncase "$2" in\n  */actions/runs/42) printf '%s' '${JSON.stringify({ name: 'Deploy app', event: 'push', head_branch: 'main', conclusion: 'success', head_repository: { full_name: 'owner/repo' }, head_sha: sha, run_number: 7 })}' ;;\n  */contents/*) printf '%s' '${Buffer.from(JSON.stringify({ version: '1.2.3', app: { id: 'example.app' } })).toString('base64')}' ;;\n  */git/ref/tags/*) printf '%s' '${sha}' ;;\n  *) exit 1 ;;\nesac\n`;
  const curl = `#!/bin/bash\nwhile (($#)); do if [[ "$1" == --output ]]; then out=$2; shift 2; else shift; fi; done\nprintf '%s' '${JSON.stringify({ tag_name: 'exact-ios-v1.2.3-b7', draft: false, prerelease: false, assets: [{ name: 'app.ipa', state: 'uploaded', digest, id: 99 }] })}' > "$out"\nprintf 200\n`;
  for (const [n, b] of [['gh', gh], ['curl', curl]]) writeFileSync(join(dir, n), b, { mode: 0o755 });
  const out = join(dir, 'outputs'), run = spawnSync('bash', [resolve('.github/ci/testflight-candidate.sh')], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: 'fake', GITHUB_REPOSITORY: 'owner/repo', DEPLOY_RUN_ID: '42', GITHUB_OUTPUT: out } });
  assert.equal(run.status, 0, run.stderr);
  const res = readFileSync(out, 'utf8');
  assert.match(res, /number=7\n/); assert.match(res, /bundle=example\.app\n/); assert.match(res, new RegExp(`digest=${digest}`));
});

test('retries transient App Store Connect TimeoutError instead of failing after upload', t => {
  const run = runTf(t, `${ecReady(true)}
    let appsCalls = 0;
    globalThis.fetch = async (url, options) => {
      const { hostname, pathname } = new URL(url);
      if (hostname === 'oidc.example') return Response.json({ value: 'oidc-fixture' });
      if (hostname === 'www.disposabl.dev') { const p = JSON.parse(options?.body ?? '{}'); if (p.operation === 'finish') { if (p.appleAppId !== 'app') throw Error('Unexpected appleAppId: ' + p.appleAppId); return Response.json({ status: 'recorded', url: 'https://beta.itunes.apple.com/v1/app/6741234567' }); } return Response.json(readyPayload); }
      if (pathname === '/v1/apps') { if (++appsCalls === 1) throw new DOMException('The operation timed out.', 'TimeoutError'); return Response.json({ data: [{ id: 'app', attributes: { bundleId: 'example.app' } }] }); }
      if (pathname === '/v1/apps/app/betaGroups') return Response.json({ data: [{ id: 'group', attributes: { isInternalGroup: true, hasAccessToAllBuilds: true } }] });
      if (pathname === '/v1/builds') return Response.json({ data: [{ id: 'build-1', attributes: { version: '56', processingState: 'VALID', expired: false }, relationships: { preReleaseVersion: { data: { id: 'rel-1' } } } }], included: [{ id: 'rel-1', attributes: { version: '1.2.3', platform: 'IOS' } }] });
      if (pathname === '/v1/builds/build-1/buildBetaDetail') return Response.json({ data: { attributes: { internalBuildState: 'IN_BETA_TESTING' } } });
      throw Error('Unexpected path: ' + pathname);
    };`);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Internal TestFlight confirmed for iOS 1\.2\.3 \(56\)/);
  assert.match(run.stdout, /Link: https:\/\/beta\.itunes\.apple\.com\/v1\/app\/6741234567\./);
});

test('skips cleanly when HTTP 409 latest-native mismatch is superseded by a newer verified iOS release', t => {
  const r = runTf(t, mock409, { gh: gh409('exact-ios-v1.2.3-b57') }); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /superseded by newer verified iOS release build #57/);
});
test('fails loudly on HTTP 409 when newer main deploy did not publish a newer iOS binary', t => {
  const r = runTf(t, mock409, { gh: gh409('exact-ios-v1.2.3-b56') }); assert.equal(r.status, 1); assert.match(r.stderr, /HTTP 409/);
});
