import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve(".github/ci/superseded-deploy.mjs");
const tmp = (t, p = "superseded-deploy-test-") => { const d = mkdtempSync(join(tmpdir(), p)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const fakeGh = (t, cases) => {
  const dir = tmp(t);
  writeFileSync(join(dir, "gh"), `#!/bin/sh\ncase "$2" in\n${cases}\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
  return dir;
};
const runCli = (bin, args, env = {}) => spawnSync("bun", ["--no-env-file", script, ...args], {
  encoding: "utf8", env: { ...process.env, ...(bin ? { PATH: `${bin}:${process.env.PATH}` } : {}), ...env },
});
const runFn = (bin, fn, call) => spawnSync("bun", ["--no-env-file", "-e", `import { ${fn} } from ${JSON.stringify(script)}; console.log(JSON.stringify(${call}));`], {
  encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
});

test("appdrop CLI confirms newer active/completed main deploy with matching bundleId and rejects queued/foreign/mismatched drops", t => {
  const bin = fakeGh(t, `  repos/disposabl-dev/disposabl/actions/workflows/deploy.yml/runs*) printf '%s' '{"workflow_runs":[{"id":903,"run_number":306,"status":"queued","conclusion":null},{"id":902,"run_number":305,"status":"in_progress","conclusion":null},{"id":901,"run_number":300,"status":"completed","conclusion":"success"}]}' ;;`);
  const env = { GITHUB_REPOSITORY: "disposabl-dev/disposabl" };
  for (const [args, status, out] of [
    [["appdrop", "500", "505", "dev.disposabl.app", "dev.disposabl.app", "android"], 0, "505"],
    [["appdrop", "500", "506", "dev.disposabl.app", "dev.disposabl.app", "android"], 1],
    [["appdrop", "500", "505", "dev.disposabl.app", "com.other.app", "android"], 1],
    [["appdrop", "500", "505"], 1],
    [["appdrop", "500", "999", "dev.disposabl.app", "dev.disposabl.app", "android"], 1],
  ]) {
    const r = runCli(bin, args, env);
    assert.equal(r.status, status, r.stderr);
    if (out !== undefined) assert.equal(r.stdout.trim(), out);
  }
});

test("appdrop CLI falls back to GitHub releases when actions API is unavailable on private repos", t => {
  const bin = fakeGh(t, `  repos/owner/private-app/actions/workflows/deploy.yml/runs*) exit 1 ;;\n  repos/owner/private-app/releases*) printf '%s' '[{"tag_name":"exact-android-v1.0.0-b42","draft":false,"prerelease":false,"assets":[{"name":"app.apk","state":"uploaded"}]}]' ;;`);
  const ok = runCli(bin, ["appdrop", "40", "42", "dev.private.app", "dev.private.app", "android"], { GITHUB_REPOSITORY: "owner/private-app" });
  assert.equal(ok.status, 0, ok.stderr); assert.equal(ok.stdout.trim(), "42");
});

test("appdrop CLI verifies private-repo supersession via main commits when actions API and release are both absent (macOS / upload window)", t => {
  const oldSha = "a".repeat(40), newSha = "b".repeat(40);
  const bin = fakeGh(t, `  repos/owner/private-app/actions/workflows/deploy.yml/runs*) exit 1 ;;\n  repos/owner/private-app/releases*) printf '%s' '[]' ;;\n  repos/owner/private-app/commits?sha=main*) printf '%s' '[{"sha":"${newSha}"},{"sha":"${oldSha}"}]' ;;`);
  for (const [sha, label, status, out] of [[oldSha, "bbbbbbb", 0, "42"], [newSha, "bbbbbbb", 1], [oldSha, "ccccccc", 1]]) {
    const r = runCli(bin, ["appdrop", "40", "42", "dev.private.app", "dev.private.app", "macos", label], { GITHUB_REPOSITORY: "owner/private-app", GITHUB_SHA: sha });
    assert.equal(r.status, status, r.stderr);
    if (out !== undefined) assert.equal(r.stdout.trim(), out);
  }
});

test("CLI entry point fails closed even when invoked from a path containing spaces", t => {
  const sub = join(tmp(t, "superseded space test-"), "sp ace");
  mkdirSync(sub, { recursive: true });
  const copied = join(sub, "superseded-deploy.mjs");
  copyFileSync(script, copied);
  const res = spawnSync("bun", ["--no-env-file", copied, "appdrop", "5", "6", "dev.app", "dev.app", "android"], { encoding: "utf8", env: { ...process.env, GITHUB_REPOSITORY: "owner/repo" } });
  assert.equal(res.status, 1); assert.equal(res.stdout.trim(), "");
});

test("findSupersedingIosRelease recognizes newer in-progress run with uploaded IPA and ignores queued/cancelled", t => {
  const bin = fakeGh(t, `  repos/owner/repo/actions/runs/12) printf '%s' '{"id":12,"run_number":56}' ;;\n  repos/owner/repo/actions/workflows/deploy.yml/runs*) printf '%s' '{"workflow_runs":[{"id":15,"run_number":59,"status":"queued","conclusion":null},{"id":14,"run_number":58,"status":"completed","conclusion":"cancelled"},{"id":13,"run_number":57,"status":"in_progress","conclusion":null}]}' ;;\n  repos/owner/repo/releases*) printf '%s' '[{"tag_name":"exact-ios-v1.2.3-b57","draft":false,"prerelease":false,"assets":[{"name":"app.ipa","state":"uploaded"}]}]' ;;`);
  const r = runFn(bin, "findSupersedingIosRelease", 'findSupersedingIosRelease("owner/repo", "12", "56")');
  assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), "57");
});

test("findSupersedingMacosCandidate recognizes newer in-progress run with valid artifact and skips expired", t => {
  const bin = fakeGh(t, `  repos/owner/repo/actions/workflows/deploy.yml/runs*) printf '%s' '{"workflow_runs":[{"id":15,"run_number":59,"run_attempt":1,"status":"completed","conclusion":"success"},{"id":14,"run_number":58,"run_attempt":2,"status":"in_progress","conclusion":null}]}' ;;\n  repos/owner/repo/actions/runs/15/artifacts?name=exact-macos-candidate-15-1) printf '%s' '{"artifacts":[{"id":1,"name":"exact-macos-candidate-15-1","expired":true}]}' ;;\n  repos/owner/repo/actions/runs/14/artifacts?name=exact-macos-candidate-14-2) printf '%s' '{"artifacts":[{"id":2,"name":"exact-macos-candidate-14-2","expired":false}]}' ;;`);
  const r = runFn(bin, "findSupersedingMacosCandidate", 'findSupersedingMacosCandidate("owner/repo", "12", "56")');
  assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), "58");
});
