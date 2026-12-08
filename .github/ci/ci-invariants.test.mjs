import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const ci = n => resolve(".github/ci", n), wf = n => resolve(".github/workflows", n), read = p => readFileSync(p, "utf8");

test("all CI shell scripts pass bash -n syntax check", () => {
  const scripts = readdirSync(resolve(".github/ci")).filter(n => n.endsWith(".sh")).sort();
  assert.ok(scripts.length > 0, "expected CI shell scripts");
  for (const name of scripts) { const r = spawnSync("bash", ["-n", ci(name)], { encoding: "utf8" }); assert.equal(r.status, 0, `${name}:\n${r.stderr}`); }
});
test("r2-publish.sh passes exact_linux::Services::default() for 4-arg run_composed", () => {
  const src = read(ci("r2-publish.sh"));
  for (const m of ["exact_linux", "exact_linux_update"]) assert.match(src, new RegExp(`${m}::run_composed::<AppData>\\(&p\\.plan, &p\\.compat, composed, ${m}::Services::default\\(\\)\\)`));
});
test("boat.sh requires configured environment without broken holdsCreatorLogins=true gate and uses --yes on delete", () => {
  const src = read(ci("boat.sh")), deletes = [...src.matchAll(/\bboat delete\b[^\n]*/g)].map(m => m[0]);
  assert.match(src, /\.sandbox\.environment == \$env/); assert.doesNotMatch(src, /holdsCreatorLogins == true/); assert.ok(deletes.length >= 2);
  for (const line of deletes) assert.match(line, /boat delete --yes\b/, `boat delete must pass --yes: ${line}`);
});
test("refresh.yml pins push maintenance to already-qualified Exact ref and sets job timeouts", () => {
  const src = read(wf("refresh.yml"));
  for (const re of [/if \[\[ "\$EVENT_NAME" == push && "\$latest_exact" =~ \^\[0-9a-f\]\{40\}\$ \]\]; then/, /r2-repack-kit:[\s\S]*?timeout-minutes:\s*\d+/, /r2-macos-cache:[\s\S]*?timeout-minutes:\s*\d+/]) assert.match(src, re);
});
test("reusable deploy.yml exports workflow_call outputs, stays compatible with existing callers, and enforces fallback timeout", () => {
  const src = read(wf("deploy.yml"));
  assert.doesNotMatch(src, /actions:\s*read/);
  if (src.includes("workflow_call:")) {
    for (const out of ["web_url", "preview_origin", "ui_changed", "exact_ref", "r2_common_prefix"]) assert.match(src, new RegExp(`\\b${out}:\\s*\\n\\s*value:\\s*\\$\\{\\{\\s*jobs\\.deploy\\.outputs\\.${out}\\s*\\}\\}`), `missing ${out}`);
    assert.match(src, /build_plugins_on_pr:/); assert.match(src, /native-fallback:[\s\S]*?timeout-minutes:\s*\d+/);
  } else {
    assert.match(src, /uses:\s*disposabl-dev\/create-disposabl-app\/\.github\/workflows\/deploy\.yml@main/);
  }
});
test("macos-release-cache.sh validates warm archive integrity with zstd -tq and resets missing/changed Rust pin before setup", () => {
  const src = read(ci("macos-release-cache.sh"));
  assert.match(src, /zstd -tq "\$prev_archive"/); assert.match(src, /if \[\[ "\$prev_pin" != "\$pin" \]\]; then/);
});
test("publish-macos.yml passes GH_TOKEN to macos-appdrop.mjs for superseded deploy verification", () => {
  if (existsSync(wf("publish-macos.yml"))) assert.match(read(wf("publish-macos.yml")), /Update the stable AppDrop download[\s\S]*?GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
});
