import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const ci = (name) => resolve(".github/ci", name);
const wf = (name) => resolve(".github/workflows", name);

test("all core CI shell scripts pass bash -n syntax check", () => {
  const scripts = [
    "boat.sh",
    "cache-build.sh",
    "deploy-all.sh",
    "deploy-fallback.sh",
    "macos-release-cache.sh",
    "native.sh",
    "r2-kit.sh",
    "r2-publish.sh",
    "play-candidate.sh",
    "testflight-candidate.sh",
  ];
  for (const name of scripts) {
    const res = spawnSync("bash", ["-n", ci(name)], { encoding: "utf8" });
    assert.equal(res.status, 0, `${name} failed bash -n:\n${res.stderr}`);
  }
});

test("r2-publish.sh passes exact_linux::Services::default() for 4-arg run_composed", () => {
  const src = readFileSync(ci("r2-publish.sh"), "utf8");
  assert.match(src, /exact_linux::run_composed::<AppData>\(&p\.plan, &p\.compat, composed, exact_linux::Services::default\(\)\)/);
  assert.match(src, /exact_linux_update::run_composed::<AppData>\(&p\.plan, &p\.compat, composed, exact_linux_update::Services::default\(\)\)/);
});

test("boat.sh requires configured environment without broken holdsCreatorLogins=true gate and uses --yes on delete", () => {
  const src = readFileSync(ci("boat.sh"), "utf8");
  assert.match(src, /\.sandbox\.environment == \$env/);
  assert.doesNotMatch(src, /holdsCreatorLogins == true/);
  const deletes = [...src.matchAll(/\bboat delete\b[^\n]*/g)].map((m) => m[0]);
  assert.ok(deletes.length >= 2, "expected boat delete calls in boat.sh");
  for (const line of deletes) {
    assert.match(line, /boat delete --yes\b/, `boat delete must pass --yes in CI: ${line}`);
  }
});

test("refresh.yml pins push maintenance to already-qualified Exact ref and sets job timeouts", () => {
  const src = readFileSync(wf("refresh.yml"), "utf8");
  assert.match(src, /if \[\[ "\$EVENT_NAME" == push && "\$latest_exact" =~ \^\[0-9a-f\]\{40\}\$ \]\]; then/);
  assert.match(src, /r2-repack-kit:[\s\S]*?timeout-minutes:\s*\d+/);
  assert.match(src, /r2-macos-cache:[\s\S]*?timeout-minutes:\s*\d+/);
});

test("reusable deploy.yml exports workflow_call outputs, stays compatible with existing callers, and enforces fallback timeout", () => {
  const src = readFileSync(wf("deploy.yml"), "utf8");
  // Existing generated apps call deploy.yml@main with { contents: write, id-token: write }; never add actions: read here.
  assert.doesNotMatch(src, /actions:\s*read/);
  // When run inside create-disposabl-app, deploy.yml is the reusable workflow source of truth.
  if (src.includes("workflow_call:")) {
    for (const out of ["web_url", "preview_origin", "ui_changed", "exact_ref", "r2_common_prefix"]) {
      assert.match(src, new RegExp(`\\b${out}:\\s*\\n\\s*value:\\s*\\$\\{\\{\\s*jobs\\.deploy\\.outputs\\.${out}\\s*\\}\\}`), `missing workflow_call output ${out}`);
    }
    assert.match(src, /build_plugins_on_pr:/);
    assert.match(src, /native-fallback:[\s\S]*?timeout-minutes:\s*\d+/);
  } else {
    // When run inside disposabl, deploy.yml must delegate to create-disposabl-app's reusable workflow.
    assert.match(src, /uses:\s*disposabl-dev\/create-disposabl-app\/\.github\/workflows\/deploy\.yml@main/);
  }
});

test("macos-release-cache.sh validates warm archive integrity with zstd -tq and resets missing/changed Rust pin before setup", () => {
  const src = readFileSync(ci("macos-release-cache.sh"), "utf8");
  assert.match(src, /zstd -tq "\$prev_archive"/);
  assert.match(src, /if \[\[ "\$prev_pin" != "\$pin" \]\]; then/);
});

test("publish-macos.yml passes GH_TOKEN to macos-appdrop.mjs for superseded deploy verification", () => {
  if (!existsSync(wf("publish-macos.yml"))) return;
  const src = readFileSync(wf("publish-macos.yml"), "utf8");
  assert.match(src, /Update the stable AppDrop download[\s\S]*?GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
});
