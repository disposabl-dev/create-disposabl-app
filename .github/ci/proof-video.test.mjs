import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { test } from "node:test";
import { buildNativeVideoBlock, buildVerificationBlock, findCirroLauncher, mergePrBody } from "./proof-video.mjs";

test("buildNativeVideoBlock renders standalone native GitHub video player cleanly", () => {
  const block = buildNativeVideoBlock({
    sha: "abc1234",
    videoUrl: "https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555",
    previewUrl: "https://demo-pr-1.disposabl.xyz",
    platforms: ["Desktop Web (1280×800)", "iOS"],
    durationSec: 12.4,
  });
  assert.match(block, /<!-- disposabl:verification:sha=abc1234 -->/);
  assert.match(block, /^https:\/\/github\.com\/user-attachments\/assets\/11111111/m);
  assert.match(block, /12s · \[Live preview\]\(https:\/\/demo-pr-1\.disposabl\.xyz\) · Desktop Web \(1280×800\) · iOS/);
});

test("buildNativeVideoBlock renders side-by-side Before / After table players", () => {
  const block = buildNativeVideoBlock({
    sha: "def5678",
    beforeUrl: "https://github.com/user-attachments/assets/before-id",
    afterUrl: "https://github.com/user-attachments/assets/after-id",
    beforeCaption: "Old footer links visible",
    afterCaption: "Footer links removed cleanly",
    previewUrl: "https://demo-pr-2.disposabl.xyz",
  });
  assert.match(block, /\| Before \| After \|/);
  assert.match(block, /\| Old footer links visible \| Footer links removed cleanly \|/);
  assert.match(block, /\| \[Watch before\]\(https:\/\/github\.com\/user-attachments\/assets\/before-id\) \| \[Watch after\]\(https:\/\/github\.com\/user-attachments\/assets\/after-id\) \|/);
});

test("mergePrBody replaces existing managed verification block without duplicating", () => {
  const oldBlock = buildVerificationBlock({
    repo: "disposabl-dev/demo",
    pr: 5,
    sha: "1111111",
    meta: { durationSec: 8, inlineFile: "verify.webp", platforms: ["Web"] },
    previewUrl: "https://demo-pr-5.disposabl.xyz",
  });
  const newBlock = buildNativeVideoBlock({
    sha: "2222222",
    videoUrl: "https://github.com/user-attachments/assets/new-id",
    previewUrl: "https://demo-pr-5.disposabl.xyz",
  });
  const merged = mergePrBody(`Summary line.\n\n${oldBlock}\n`, newBlock);
  assert.equal((merged.match(/<!-- disposabl:verification:start -->/g) || []).length, 1);
  assert.match(merged, /sha=2222222/);
  assert.doesNotMatch(merged, /sha=1111111/);
});

test("findCirroLauncher returns structured status across all harnesses", () => {
  const status = findCirroLauncher();
  assert.equal(typeof status.available, "boolean");
  assert.equal(typeof status.codexInstalled, "boolean");
  if (status.available) {
    assert.ok(status.launcher);
    assert.ok(status.version);
  } else {
    assert.match(status.installHint, /capture@openai-curated-remote/);
  }
});

test("proof-video.mjs and capture-walkthrough.mjs pass syntax checks", () => {
  for (const script of [
    ".github/ci/proof-video.mjs",
    ".github/ci/capture-walkthrough.mjs",
    "packages/skills/disposabl-verify-preview/scripts/proof-video.mjs",
    "packages/skills/disposabl-verify-preview/scripts/capture-walkthrough.mjs",
  ]) {
    const res = spawnSync("node", ["--check", resolve(script)], { encoding: "utf8" });
    assert.equal(res.status, 0, `${script}: ${res.stderr}`);
  }
});
