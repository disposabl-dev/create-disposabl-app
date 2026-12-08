import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  compareSemver,
  hashTarballContents,
  isTrustedPublisherAuthError,
  normalizePackageJsonForHash,
  resolveNextVersion,
  resolveSdkOrigin,
} from "./publish-npm.mjs";

test("compareSemver and resolveNextVersion auto-bump patch when published >= manifest", () => {
  assert.ok(compareSemver("5.1.3", "5.1.2") > 0);
  assert.equal(compareSemver("5.1.2", "5.1.2"), 0);
  assert.ok(compareSemver("3.0.0", "3.0.1") < 0);

  assert.equal(resolveNextVersion("0.1.0", null), "0.1.0");
  assert.equal(resolveNextVersion("5.2.0", "5.1.2"), "5.2.0");
  assert.equal(resolveNextVersion("5.1.2", "5.1.2"), "5.1.3");
  assert.equal(resolveNextVersion("0.1.0", "3.0.4"), "3.0.5");
});

test("normalizePackageJsonForHash ignores version/gitHead so version bumps alone don't alter content hash", () => {
  const a = normalizePackageJsonForHash(JSON.stringify({ name: "@disposabl/cli", version: "5.1.2", main: "index.mjs" }));
  const b = normalizePackageJsonForHash(JSON.stringify({ main: "index.mjs", version: "5.1.3", gitHead: "abc123", name: "@disposabl/cli" }));
  assert.equal(a, b);
});

test("hashTarballContents produces identical hashes when only package.json version differs", () => {
  const dir = mkdtempSync(join(tmpdir(), "disposabl-npm-test-"));
  try {
    const p1 = join(dir, "p1/package");
    const p2 = join(dir, "p2/package");
    mkdirSync(p1, { recursive: true });
    mkdirSync(p2, { recursive: true });
    writeFileSync(join(p1, "package.json"), JSON.stringify({ name: "demo-sdk", version: "1.0.0" }));
    writeFileSync(join(p2, "package.json"), JSON.stringify({ name: "demo-sdk", version: "1.0.1" }));
    writeFileSync(join(p1, "index.js"), "export const ok = true;\n");
    writeFileSync(join(p2, "index.js"), "export const ok = true;\n");
    const t1 = join(dir, "t1.tgz");
    const t2 = join(dir, "t2.tgz");
    assert.equal(spawnSync("tar", ["-czf", t1, "-C", join(dir, "p1"), "package"]).status, 0);
    assert.equal(spawnSync("tar", ["-czf", t2, "-C", join(dir, "p2"), "package"]).status, 0);
    assert.equal(hashTarballContents(t1), hashTarballContents(t2));

    writeFileSync(join(p2, "index.js"), "export const ok = false;\n");
    assert.equal(spawnSync("tar", ["-czf", t2, "-C", join(dir, "p2"), "package"]).status, 0);
    assert.notEqual(hashTarballContents(t1), hashTarballContents(t2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSdkOrigin prefers explicit origin, env var, then disposabl.json apiOrigin", () => {
  const dir = mkdtempSync(join(tmpdir(), "disposabl-origin-test-"));
  try {
    writeFileSync(join(dir, "disposabl.json"), JSON.stringify({
      appSlug: "demo",
      apiOrigin: "https://demo.disposabl.xyz/",
      serviceOrigin: "https://www.disposabl.dev",
    }));
    assert.equal(resolveSdkOrigin(dir, "https://override.example.com/"), "https://override.example.com");
    const saved = process.env.DISPOSABL_API_ORIGIN;
    delete process.env.DISPOSABL_API_ORIGIN;
    try {
      assert.equal(resolveSdkOrigin(dir, ""), "https://demo.disposabl.xyz");
    } finally {
      if (saved !== undefined) process.env.DISPOSABL_API_ORIGIN = saved;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isTrustedPublisherAuthError recognizes npm OIDC auth failures", () => {
  assert.equal(isTrustedPublisherAuthError("npm error code E403\n403 Forbidden - PUT"), true);
  assert.equal(isTrustedPublisherAuthError("npm error code ENEEDAUTH"), true);
  assert.equal(isTrustedPublisherAuthError("SyntaxError: Unexpected token"), false);
});

test("publish-npm.mjs passes syntax check", () => {
  const res = spawnSync("node", ["--check", resolve(".github/ci/publish-npm.mjs")], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
});
