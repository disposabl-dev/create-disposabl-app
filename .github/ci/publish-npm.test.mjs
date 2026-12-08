import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compareSemver, hashTarballContents, isTrustedPublisherAuthError, normalizePackageJsonForHash, resolveNextVersion, resolveSdkOrigin } from "./publish-npm.mjs";

const tmp = (t, p) => { const d = mkdtempSync(join(tmpdir(), p)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test("compareSemver and resolveNextVersion auto-bump patch when published >= manifest", () => {
  assert.ok(compareSemver("5.1.3", "5.1.2") > 0 && compareSemver("5.1.2", "5.1.2") === 0 && compareSemver("3.0.0", "3.0.1") < 0);
  for (const [m, p, want] of [["0.1.0", null, "0.1.0"], ["5.2.0", "5.1.2", "5.2.0"], ["5.1.2", "5.1.2", "5.1.3"], ["0.1.0", "3.0.4", "3.0.5"]]) assert.equal(resolveNextVersion(m, p), want);
});
test("normalizePackageJsonForHash ignores version/gitHead so version bumps alone don't alter content hash", () => {
  assert.equal(normalizePackageJsonForHash(JSON.stringify({ name: "@disposabl/cli", version: "5.1.2", main: "index.mjs" })), normalizePackageJsonForHash(JSON.stringify({ main: "index.mjs", version: "5.1.3", gitHead: "abc123", name: "@disposabl/cli" })));
});
test("hashTarballContents produces identical hashes when only package.json version differs", t => {
  const dir = tmp(t, "disposabl-npm-test-");
  const pack = (name, version, js) => {
    const pkg = join(dir, name, "package"), tgz = join(dir, `${name}.tgz`);
    mkdirSync(pkg, { recursive: true }); writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "demo-sdk", version })); writeFileSync(join(pkg, "index.js"), js);
    assert.equal(spawnSync("tar", ["-czf", tgz, "-C", join(dir, name), "package"]).status, 0); return tgz;
  };
  const t1 = pack("p1", "1.0.0", "export const ok = true;\n");
  assert.equal(hashTarballContents(t1), hashTarballContents(pack("p2", "1.0.1", "export const ok = true;\n")));
  assert.notEqual(hashTarballContents(t1), hashTarballContents(pack("p2", "1.0.1", "export const ok = false;\n")));
});
test("resolveSdkOrigin prefers explicit origin, env var, then disposabl.json apiOrigin", t => {
  const dir = tmp(t, "disposabl-origin-test-"), saved = process.env.DISPOSABL_API_ORIGIN;
  writeFileSync(join(dir, "disposabl.json"), JSON.stringify({ appSlug: "demo", apiOrigin: "https://demo.disposabl.xyz/", serviceOrigin: "https://www.disposabl.dev" }));
  assert.equal(resolveSdkOrigin(dir, "https://override.example.com/"), "https://override.example.com");
  delete process.env.DISPOSABL_API_ORIGIN; t.after(() => { if (saved !== undefined) process.env.DISPOSABL_API_ORIGIN = saved; });
  assert.equal(resolveSdkOrigin(dir, ""), "https://demo.disposabl.xyz");
});
test("isTrustedPublisherAuthError recognizes npm OIDC auth failures", () => {
  for (const [msg, want] of [["npm error code E403\n403 Forbidden - PUT", true], ["npm error code ENEEDAUTH", true], ["SyntaxError: Unexpected token", false]]) assert.equal(isTrustedPublisherAuthError(msg), want);
});
test("publish-npm.mjs passes syntax check", () => {
  const res = spawnSync("node", ["--check", resolve(".github/ci/publish-npm.mjs")], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
});
