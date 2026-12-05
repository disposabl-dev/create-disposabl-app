import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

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
