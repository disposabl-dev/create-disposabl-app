import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve(".github/ci/superseded-deploy.mjs");

function withFakeGh(ghBody, fn) {
  const dir = mkdtempSync(join(tmpdir(), "superseded-deploy-test-"));
  try {
    writeFileSync(join(dir, "gh"), ghBody, { mode: 0o755 });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("appdrop CLI confirms newer active/completed main deploy with matching bundleId and rejects queued/foreign/mismatched drops", () => {
  const gh = `#!/bin/sh
case "$2" in
  repos/disposabl-dev/disposabl/actions/workflows/deploy.yml/runs*)
    printf '%s' '{"workflow_runs":[{"id":903,"run_number":306,"status":"queued","conclusion":null},{"id":902,"run_number":305,"status":"in_progress","conclusion":null},{"id":901,"run_number":300,"status":"completed","conclusion":"success"}]}' ;;
  *) exit 1 ;;
esac
`;
  withFakeGh(gh, (bin) => {
    const baseEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "disposabl-dev/disposabl" };

    // Valid newer in-progress main deploy with matching bundleId (+200 offset)
    const ok = spawnSync("bun", ["--no-env-file", script, "appdrop", "500", "505", "dev.disposabl.app", "dev.disposabl.app", "android"], {
      encoding: "utf8",
      env: baseEnv,
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), "505");

    // Queued run must NOT supersede (has not uploaded anything yet)
    const queued = spawnSync("bun", ["--no-env-file", script, "appdrop", "500", "506", "dev.disposabl.app", "dev.disposabl.app", "android"], {
      encoding: "utf8",
      env: baseEnv,
    });
    assert.equal(queued.status, 1);

    // Mismatched bundleId must fail closed
    const wrongBundle = spawnSync("bun", ["--no-env-file", script, "appdrop", "500", "505", "dev.disposabl.app", "com.other.app", "android"], {
      encoding: "utf8",
      env: baseEnv,
    });
    assert.equal(wrongBundle.status, 1);

    // Missing bundleId args must fail closed
    const missingBundle = spawnSync("bun", ["--no-env-file", script, "appdrop", "500", "505"], {
      encoding: "utf8",
      env: baseEnv,
    });
    assert.equal(missingBundle.status, 1);

    // Foreign or unmatched AppDrop build number must NOT be treated as superseded
    const foreign = spawnSync("bun", ["--no-env-file", script, "appdrop", "500", "999", "dev.disposabl.app", "dev.disposabl.app", "android"], {
      encoding: "utf8",
      env: baseEnv,
    });
    assert.equal(foreign.status, 1);
  });
});

test("appdrop CLI falls back to GitHub releases when actions API is unavailable on private repos", () => {
  const gh = `#!/bin/sh
case "$2" in
  repos/owner/private-app/actions/workflows/deploy.yml/runs*)
    exit 1 ;;
  repos/owner/private-app/releases*)
    printf '%s' '[{"tag_name":"exact-android-v1.0.0-b42","draft":false,"prerelease":false,"assets":[{"name":"app.apk","state":"uploaded"}]}]' ;;
  *) exit 1 ;;
esac
`;
  withFakeGh(gh, (bin) => {
    const ok = spawnSync("bun", ["--no-env-file", script, "appdrop", "40", "42", "dev.private.app", "dev.private.app", "android"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "owner/private-app" },
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), "42");
  });
});

test("appdrop CLI verifies private-repo supersession via main commits when actions API and release are both absent (macOS / upload window)", () => {
  const oldSha = "a".repeat(40);
  const newSha = "b".repeat(40);
  const gh = `#!/bin/sh
case "$2" in
  repos/owner/private-app/actions/workflows/deploy.yml/runs*)
    exit 1 ;;
  repos/owner/private-app/releases*)
    printf '%s' '[]' ;;
  repos/owner/private-app/commits?sha=main*)
    printf '%s' '[{"sha":"${newSha}"},{"sha":"${oldSha}"}]' ;;
  *) exit 1 ;;
esac
`;
  withFakeGh(gh, (bin) => {
    const baseEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "owner/private-app" };
    // Strictly older commit on main with matching bundleId and matching newer label -> superseded
    const ok = spawnSync("bun", ["--no-env-file", script, "appdrop", "40", "42", "dev.private.app", "dev.private.app", "macos", "bbbbbbb"], {
      encoding: "utf8",
      env: { ...baseEnv, GITHUB_SHA: oldSha },
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), "42");

    // Current commit IS tip of main (no newer commit exists) -> must fail closed even if AppDrop has higher build
    const tip = spawnSync("bun", ["--no-env-file", script, "appdrop", "40", "42", "dev.private.app", "dev.private.app", "macos", "bbbbbbb"], {
      encoding: "utf8",
      env: { ...baseEnv, GITHUB_SHA: newSha },
    });
    assert.equal(tip.status, 1);

    // Foreign commit label that does not match any newer main commit -> must fail closed
    const badLabel = spawnSync("bun", ["--no-env-file", script, "appdrop", "40", "42", "dev.private.app", "dev.private.app", "macos", "ccccccc"], {
      encoding: "utf8",
      env: { ...baseEnv, GITHUB_SHA: oldSha },
    });
    assert.equal(badLabel.status, 1);
  });
});

test("CLI entry point fails closed even when invoked from a path containing spaces", () => {
  const dir = mkdtempSync(join(tmpdir(), "superseded space test-"));
  try {
    const sub = join(dir, "sp ace");
    mkdirSync(sub, { recursive: true });
    const copied = join(sub, "superseded-deploy.mjs");
    copyFileSync(script, copied);
    const res = spawnSync("bun", ["--no-env-file", copied, "appdrop", "5", "6", "dev.app", "dev.app", "android"], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_REPOSITORY: "owner/repo" },
    });
    assert.equal(res.status, 1);
    assert.equal(res.stdout.trim(), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("findSupersedingIosRelease recognizes newer in-progress run with uploaded IPA and ignores queued/cancelled", () => {
  const gh = `#!/bin/sh
case "$2" in
  repos/owner/repo/actions/runs/12)
    printf '%s' '{"id":12,"run_number":56}' ;;
  repos/owner/repo/actions/workflows/deploy.yml/runs*)
    printf '%s' '{"workflow_runs":[{"id":15,"run_number":59,"status":"queued","conclusion":null},{"id":14,"run_number":58,"status":"completed","conclusion":"cancelled"},{"id":13,"run_number":57,"status":"in_progress","conclusion":null}]}' ;;
  repos/owner/repo/releases*)
    printf '%s' '[{"tag_name":"exact-ios-v1.2.3-b57","draft":false,"prerelease":false,"assets":[{"name":"app.ipa","state":"uploaded"}]}]' ;;
  *) exit 1 ;;
esac
`;
  withFakeGh(gh, (bin) => {
    const run = spawnSync(
      "bun",
      [
        "--no-env-file",
        "-e",
        `import { findSupersedingIosRelease } from ${JSON.stringify(script)}; console.log(JSON.stringify(findSupersedingIosRelease("owner/repo", "12", "56")));`,
      ],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), "57");
  });
});

test("findSupersedingMacosCandidate recognizes newer in-progress run with valid artifact and skips expired", () => {
  const gh = `#!/bin/sh
case "$2" in
  repos/owner/repo/actions/workflows/deploy.yml/runs*)
    printf '%s' '{"workflow_runs":[{"id":15,"run_number":59,"run_attempt":1,"status":"completed","conclusion":"success"},{"id":14,"run_number":58,"run_attempt":2,"status":"in_progress","conclusion":null}]}' ;;
  repos/owner/repo/actions/runs/15/artifacts?name=exact-macos-candidate-15-1)
    printf '%s' '{"artifacts":[{"id":1,"name":"exact-macos-candidate-15-1","expired":true}]}' ;;
  repos/owner/repo/actions/runs/14/artifacts?name=exact-macos-candidate-14-2)
    printf '%s' '{"artifacts":[{"id":2,"name":"exact-macos-candidate-14-2","expired":false}]}' ;;
  *) exit 1 ;;
esac
`;
  withFakeGh(gh, (bin) => {
    const run = spawnSync(
      "bun",
      [
        "--no-env-file",
        "-e",
        `import { findSupersedingMacosCandidate } from ${JSON.stringify(script)}; console.log(JSON.stringify(findSupersedingMacosCandidate("owner/repo", "12", "56")));`,
      ],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), "58");
  });
});
